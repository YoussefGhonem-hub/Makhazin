using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Application;

/// <summary>Copy From deliveries (of one customer and currency): what is not invoiced yet of their lines, at the order's prices.</summary>
public sealed record InvoiceFromDeliveriesBody(DateOnly DocumentDate, IReadOnlyList<Guid> DeliveryIds, DateOnly? DueDate = null, string? CustomerReference = null);

/// <summary>Copy From an order: its service lines (and stock lines when the company invoices before delivery) with what remains to invoice.</summary>
public sealed record InvoiceFromOrderBody(DateOnly DocumentDate, IReadOnlyList<CopyLine>? Lines = null, DateOnly? DueDate = null);

/// <summary>
/// Sales invoices (SPEC §7 step 4): copied from deliveries or an order at the order's prices, typed (services, or a direct invoice: sale and
/// delivery in one step with its warehouse lines and the payments taken on the spot). Prices, discounts and taxes come from the pricing pipeline.
/// </summary>
public sealed class InvoiceService(
    SalesDbContext db,
    SalesDocumentPricer pricer,
    SalesLookups lookups,
    SalesProgress progress,
    SalesSettingsService settings,
    ITreasuryAccounts accounts,
    IDocumentLinks links,
    IDocumentNumbering numbering,
    PosPostingContext posContext)
{
    public async Task ApplyAsync(SalesInvoice doc, SaveSalesBody r, CancellationToken ct)
    {
        if (doc.OrderId is not null || doc.Lines.Any(l => l.DeliveryLineId is not null || l.OrderLineId is not null))
        {
            // An invoice copied from an order or deliveries keeps its lines' prices: only the quantities and the header move.
            r = r with { CustomerId = doc.CustomerId };
        }

        doc.Kind = doc.Kind == InvoiceKind.Pos ? InvoiceKind.Pos : r.Direct ? InvoiceKind.Direct : InvoiceKind.Standard;
        var pos = doc.Kind == InvoiceKind.Pos;
        var options = new SalesDocumentPricer.Options(RequireWarehouse: doc.Kind != InvoiceKind.Standard, AllowWalkIn: pos, CheckTaxOverride: !pos, TrustPrices: pos,
            Lenient: pos && posContext.Lenient);
        await pricer.ApplyHeaderAsync(doc, r, options, ct);
        doc.DueDate = r.DueDate;
        doc.BuyerName = SalesText.Trim(r.BuyerName, 200);
        doc.BuyerTaxNumber = SalesText.Trim(r.BuyerTaxNumber, 30);
        doc.TaxKind = doc.Kind == InvoiceKind.Pos ? TaxDocumentKind.SimplifiedInvoice : TaxDocumentKind.Invoice;
        await pricer.ApplyLinesAsync(doc, doc.Lines, r.Lines, options, (line, input, previous) =>
        {
            line.OrderLineId = previous?.OrderLineId;
            line.DeliveryLineId = previous?.DeliveryLineId;
            line.BatchNumber = doc.Kind == InvoiceKind.Standard ? null : TrackingNumbers.Normalize(input.BatchNumber);
            line.SerialNumbers = doc.Kind == InvoiceKind.Standard ? null : DocumentLines.Join(input.SerialNumbers);
            if (line.DeliveryLineId is not null)
            {
                line.IsStock = previous!.IsStock;
                line.WarehouseId = previous.WarehouseId;
            }
        }, ct);
        if (doc.Kind == InvoiceKind.Standard && doc.Lines.FirstOrDefault(l => l.IsStock && l.OrderLineId is null && l.DeliveryLineId is null) is { } typed)
        {
            // The goods of a typed invoice would never leave the warehouse: deliver them, or make it a direct invoice.
            throw ApiException.Validation($"lines[{typed.LineNo - 1}].itemId", SalesErrorCodes.StockNeedsDelivery);
        }

        // A POS sale was made at the till: P13 applies the cashier's limits there (a supervisor for discounts and returns).
        await pricer.CalculateAsync(doc, doc.Lines, enforce: !pos, checkOverride: !pos, ct);
        await ApplyPaymentsAsync(doc, doc.Kind == InvoiceKind.Standard ? null : r.Payments, ct);
    }

    /// <summary>Payments taken with a direct invoice (cash, transfer, card recorded): into a box or bank of the company, at most what is payable.</summary>
    public async Task ApplyPaymentsAsync(SalesInvoice doc, IReadOnlyList<SavePaymentLine>? payments, CancellationToken ct)
    {
        db.InvoicePayments.RemoveRange(doc.Payments);
        doc.Payments = [];
        for (var i = 0; i < (payments?.Count ?? 0); i++)
        {
            var p = payments![i];
            if (p.Amount <= 0)
            {
                throw ApiException.Validation($"payments[{i}].amount", "MUST_BE_POSITIVE");
            }

            var account = await accounts.FindAsync(p.TreasuryAccountId, ct) ?? throw ApiException.Validation($"payments[{i}].treasuryAccountId", TreasuryErrorCodes.AccountNotFound);
            if (account.CompanyId != doc.CompanyId)
            {
                throw ApiException.BadRequest(SalesErrorCodes.CompanyMismatch, details: new { account = account.Code });
            }

            if (p.Method == PaymentMethod.Cheque)
            {
                throw ApiException.Validation($"payments[{i}].method", TreasuryErrorCodes.InvalidMethod);
            }

            var payment = new InvoicePayment
            {
                DocumentId = doc.Id, LineNo = i + 1, TreasuryAccountId = p.TreasuryAccountId, Method = p.Method, Amount = p.Amount, Reference = SalesText.Trim(p.Reference, 100),
            };
            doc.Payments.Add(payment);
            db.InvoicePayments.Add(payment);
        }

        doc.PaidAmount = doc.Payments.Sum(p => p.Amount);
        if (doc.PaidAmount > doc.Payable)
        {
            throw ApiException.Conflict(SalesErrorCodes.PaymentsExceedTotal, details: new { payable = doc.Payable, paid = doc.PaidAmount });
        }
    }

    /// <summary>An invoice draft from posted deliveries of one customer and currency: what is not invoiced of their lines, at their order lines' prices.</summary>
    public async Task<SalesInvoice> FromDeliveriesAsync(InvoiceFromDeliveriesBody r, SalesAccess access, CancellationToken ct)
    {
        if (r.DeliveryIds is not { Count: > 0 })
        {
            throw ApiException.Validation("deliveryIds", "REQUIRED");
        }

        var ids = r.DeliveryIds.Distinct().ToList();
        var deliveries = await (await access.FilterAsync(db.Deliveries.AsNoTracking().Include(d => d.Lines), d => d.CustomerId, ct)).Where(d => ids.Contains(d.Id)).ToListAsync(ct);
        if (deliveries.Count != ids.Count)
        {
            throw ApiException.NotFound();
        }

        if (deliveries.Any(d => d.Status != DocumentStatus.Posted || d.ReversalOfId is not null))
        {
            throw ApiException.Conflict(SalesErrorCodes.SourceNotReleased);
        }

        if (deliveries.Select(d => (d.CustomerId, d.CompanyId)).Distinct().Count() > 1)
        {
            throw ApiException.BadRequest(SalesErrorCodes.CustomerMismatch);
        }

        var orderIds = deliveries.Select(d => d.OrderId).Distinct().ToList();
        var orders = await db.Orders.AsNoTracking().Include(o => o.Lines).Where(o => orderIds.Contains(o.Id)).ToListAsync(ct);
        if (orders.Select(o => o.CurrencyCode).Distinct().Count() > 1)
        {
            throw ApiException.BadRequest(SalesErrorCodes.CurrencyMismatch);
        }

        var order = orders[0];
        var doc = new SalesInvoice { TypeKey = SalesDocumentTypes.Invoice, Kind = InvoiceKind.Standard, OrderId = orders.Count == 1 ? order.Id : null };
        QuotationService.CopyHeader(order, doc);
        doc.DocumentDate = r.DocumentDate;
        doc.DueDate = r.DueDate;
        doc.CustomerReference = r.CustomerReference ?? order.CustomerReference;
        doc.Reference = string.Join(", ", deliveries.Select(d => d.Number));
        doc.ExchangeRate = await RateAsync(doc, ct);
        var deliveryLines = deliveries.SelectMany(d => d.Lines).ToList();
        var invoiced = await progress.DeliveryLinesInvoicedAsync(deliveryLines.Select(l => l.Id).ToList(), postedOnly: false, ct: ct);
        var orderState = await progress.OrderLinesAsync(deliveryLines.Select(l => l.OrderLineId).ToList(), postedOnly: false, ct: ct);
        var items = await lookups.ItemsAsync(deliveryLines.Select(l => l.ItemId), ct);
        foreach (var delivery in deliveries.OrderBy(d => d.DocumentDate).ThenBy(d => d.Number))
        {
            foreach (var dl in delivery.Lines.OrderBy(l => l.LineNo))
            {
                var orderLine = orders.SelectMany(o => o.Lines).First(l => l.Id == dl.OrderLineId);
                var p = orderState.GetValueOrDefault(orderLine.Id) ?? OrderLineProgress.None;
                // Never more than the delivery line left, nor than the order line left to invoice (it may have been invoiced before delivery).
                var left = Math.Min(dl.BaseQuantity - invoiced.GetValueOrDefault(dl.Id), orderLine.BaseQuantity - p.Invoiced - p.Closed);
                if (left <= 0)
                {
                    continue;
                }

                var factor = SalesLookups.Factor(items, dl.ItemId, dl.UnitId);
                var line = new SalesInvoiceLine { DocumentId = doc.Id, OrderLineId = orderLine.Id, DeliveryLineId = dl.Id };
                QuotationService.CopyLine(orderLine, line, Math.Round(left / factor, 6, MidpointRounding.AwayFromZero), left);
                line.LineNo = doc.Lines.Count + 1;
                line.WarehouseId = delivery.WarehouseId;
                doc.Lines.Add(line);
                links.LinkLine(delivery.TypeKey, delivery.Id, dl.Id, doc.TypeKey, doc.Id, line.Id, left);
                orderState = new Dictionary<Guid, OrderLineProgress>(orderState) { [orderLine.Id] = p with { Invoiced = p.Invoiced + left } };
            }

            links.Link(delivery.TypeKey, delivery.Id, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
        }

        if (doc.Lines.Count == 0)
        {
            throw ApiException.Conflict(SalesErrorCodes.NothingRemaining);
        }

        foreach (var o in orders)
        {
            links.Link(o.TypeKey, o.Id, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
        }

        OrderService.ReLink(doc.Lines);
        await pricer.CalculateAsync(doc, doc.Lines, enforce: true, checkOverride: false, ct);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Invoices.Add(doc);
        return doc;
    }

    /// <summary>An invoice draft from a released order: its services (and its stock lines when the company invoices before delivery), what remains of them.</summary>
    public async Task<SalesInvoice> FromOrderAsync(SalesOrder order, InvoiceFromOrderBody r, CancellationToken ct)
    {
        DeliveryService.EnsureReleased(order);
        var early = (await settings.GetAsync(order.CompanyId, ct)).InvoiceBeforeDelivery;
        var state = await progress.OrderLinesAsync(order.Lines.Select(l => l.Id).ToList(), postedOnly: false, ct: ct);
        var items = await lookups.ItemsAsync(order.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var candidates = order.Lines.Where(l => !l.IsStock || early).ToList();
        if (candidates.Count == 0)
        {
            throw ApiException.Conflict(SalesErrorCodes.NothingRemaining, "The order's stock lines are invoiced from their deliveries.");
        }

        var picked = OrderService.Pick(candidates, l => l.BaseQuantity - (state.GetValueOrDefault(l.Id) ?? OrderLineProgress.None).Invoiced
                                                         - (state.GetValueOrDefault(l.Id) ?? OrderLineProgress.None).Closed, r.Lines, items);
        var doc = new SalesInvoice { TypeKey = SalesDocumentTypes.Invoice, Kind = InvoiceKind.Standard, OrderId = order.Id };
        QuotationService.CopyHeader(order, doc);
        doc.DocumentDate = r.DocumentDate;
        doc.DueDate = r.DueDate;
        doc.Reference = order.Number;
        doc.ExchangeRate = await RateAsync(doc, ct);
        foreach (var (source, quantity, baseQuantity) in picked)
        {
            var line = new SalesInvoiceLine { DocumentId = doc.Id, OrderLineId = source.Id };
            QuotationService.CopyLine(source, line, quantity, baseQuantity);
            line.LineNo = doc.Lines.Count + 1;
            doc.Lines.Add(line);
            links.LinkLine(order.TypeKey, order.Id, source.Id, doc.TypeKey, doc.Id, line.Id, baseQuantity);
        }

        OrderService.ReLink(doc.Lines);
        links.Link(order.TypeKey, order.Id, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
        await pricer.CalculateAsync(doc, doc.Lines, enforce: true, checkOverride: false, ct);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Invoices.Add(doc);
        return doc;
    }

    /// <summary>The invoice date's rate for a copied invoice in a foreign currency (the order's when the table has none).</summary>
    private async Task<decimal> RateAsync(SalesInvoice doc, CancellationToken ct) =>
        doc.CurrencyCode == await lookups.BaseCurrencyAsync(doc.CompanyId, ct) ? 1m
            : await lookups.FindRateAsync(doc.CompanyId, doc.CurrencyCode, doc.DocumentDate, ct) ?? doc.ExchangeRate;

    /// <summary>
    /// Lines copied from deliveries or an order may take what remains: a delivery line its quantity less other invoices (drafts too), an order
    /// line its quantity less other invoices and closures.
    /// </summary>
    public async Task CheckRemainingAsync(SalesInvoice doc, CancellationToken ct)
    {
        var deliveryLineIds = doc.Lines.Where(l => l.DeliveryLineId is not null).Select(l => l.DeliveryLineId!.Value).ToList();
        if (deliveryLineIds.Count > 0)
        {
            var invoiced = await progress.DeliveryLinesInvoicedAsync(deliveryLineIds, postedOnly: false, doc.Id, ct);
            var delivered = await db.DeliveryLines.AsNoTracking().Where(l => deliveryLineIds.Contains(l.Id)).ToDictionaryAsync(l => l.Id, l => l.BaseQuantity, ct);
            foreach (var group in doc.Lines.Where(l => l.DeliveryLineId is not null).GroupBy(l => l.DeliveryLineId!.Value))
            {
                var left = delivered.GetValueOrDefault(group.Key) - invoiced.GetValueOrDefault(group.Key);
                if (group.Sum(l => l.BaseQuantity) > left)
                {
                    throw ApiException.Conflict(SalesErrorCodes.ExceedsRemaining, details: new { line = group.First().LineNo, remaining = left });
                }
            }
        }

        var orderLineIds = doc.Lines.Where(l => l.OrderLineId is not null).Select(l => l.OrderLineId!.Value).ToList();
        if (orderLineIds.Count > 0)
        {
            var state = await progress.OrderLinesAsync(orderLineIds, postedOnly: false, doc.Id, ct);
            var ordered = await db.OrderLines.AsNoTracking().Where(l => orderLineIds.Contains(l.Id)).ToDictionaryAsync(l => l.Id, l => l.BaseQuantity, ct);
            foreach (var group in doc.Lines.Where(l => l.OrderLineId is not null).GroupBy(l => l.OrderLineId!.Value))
            {
                var p = state.GetValueOrDefault(group.Key) ?? OrderLineProgress.None;
                var left = ordered.GetValueOrDefault(group.Key) - p.Invoiced - p.Closed;
                if (group.Sum(l => l.BaseQuantity) > left)
                {
                    throw ApiException.Conflict(SalesErrorCodes.ExceedsRemaining, details: new { line = group.First().LineNo, remaining = left });
                }
            }
        }
    }
}

/// <summary>
/// The e-invoice side of posting (SPEC §10.4): the readiness check (refusing when the company's adapter submits and a field is missing), the
/// document's <see cref="EInvoiceState"/> with the adapter's initial status, and the <see cref="SalesDocumentIssued"/> outbox event.
/// </summary>
public sealed class SalesEInvoicing(
    SalesDbContext db,
    ITaxAuthorityAdapters adapters,
    IEInvoiceReadiness readiness,
    IUnitCodeMappings unitCodes,
    SalesLookups lookups,
    IRequestInfo request,
    TimeProvider time)
{
    public async Task IssueAsync(string typeKey, Guid documentId, string number, TaxDocumentKind kind, Guid companyId, Guid branchId, Guid? customerId, EInvoiceParty? buyer,
        string currency, decimal rate, decimal total, decimal tax, decimal totalBase, DateTimeOffset issuedAt, IReadOnlyList<PricedLineView> lines, Guid? originalId,
        string? originalNumber, CancellationToken ct)
    {
        var adapter = await adapters.ForCompanyAsync(companyId, ct);
        var check = await readiness.CheckAsync(new EInvoiceReadinessRequest
        {
            CompanyId = companyId, BranchId = branchId, Kind = kind, PartnerId = customerId, Buyer = buyer, TotalBase = totalBase,
            Lines = await ReadinessLinesAsync(companyId, lines, ct),
        }, ct);
        if (adapter.Submits && !check.Ready)
        {
            throw ApiException.Conflict(SalesErrorCodes.EInvoiceNotReady, "The e-invoice misses mandatory fields.", new { missing = check.Missing });
        }

        var status = adapter.InitialStatus(kind);
        db.EInvoiceStates.Add(new EInvoiceState
        {
            DocumentType = typeKey, DocumentId = documentId, CompanyId = companyId, Kind = kind, Status = status, Authority = adapter.Key,
            Missing = check.Ready ? null : JsonSerializer.Serialize(check.Missing, OutboxExtensions.Json),
        });
        db.Publish(new SalesDocumentIssued(typeKey, documentId, number, kind, companyId, branchId, customerId, currency, rate, total, tax, issuedAt, status, adapter.Key,
            originalId, originalNumber), time.GetUtcNow(), request.CorrelationId);
    }

    public async Task<IReadOnlyList<EInvoiceReadinessLine>> ReadinessLinesAsync(Guid companyId, IReadOnlyList<PricedLineView> lines, CancellationToken ct)
    {
        var items = await lookups.ItemsAsync(lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var country = (await lookups.CompanyAsync(companyId, ct))?.Country ?? "EG";
        var codes = await unitCodes.ForCountryAsync(country, ct);
        return lines.Select(l =>
        {
            var item = l.ItemId is { } id ? items.GetValueOrDefault(id) : null;
            var unit = item?.Unit(l.UnitId)?.Code;
            return new EInvoiceReadinessLine(l.Description ?? item?.NameAr, l.Quantity, l.UnitPrice, l.TaxCodeIds, item?.TaxCode?.Type, item?.TaxCode?.Code,
                unit is null ? null : codes.GetValueOrDefault(unit) ?? unit);
        }).ToList();
    }

    /// <summary>The document's state: cancelled with it (refused once the authority has it: a credit note corrects it).</summary>
    public async Task CancelAsync(Guid documentId, CancellationToken ct)
    {
        var state = await db.EInvoiceStates.FirstOrDefaultAsync(s => s.DocumentId == documentId, ct);
        if (state is null)
        {
            return;
        }

        if (state.Status is EInvoiceStatus.Submitted or EInvoiceStatus.Accepted)
        {
            throw ApiException.Conflict(SalesErrorCodes.EInvoiceAccepted, "The authority has this e-invoice: correct it with a credit note.",
                new { status = state.Status.ToString(), state.AuthorityId });
        }

        state.Status = EInvoiceStatus.Cancelled;
    }
}

/// <summary>A line as the e-invoice readiness check sees it.</summary>
public sealed record PricedLineView(Guid? ItemId, string? Description, Guid? UnitId, decimal Quantity, decimal UnitPrice, IReadOnlyList<Guid> TaxCodeIds);

/// <summary>
/// Posting and cancelling invoices (ADR 0014 §7): the lines' remaining quantities, the credit check (invoices without an order) under the
/// customer's lock, a direct invoice's goods through a one-step outbound flow (COGS against Inventory), then one entry — Customer against Sales
/// (by item and customer group; at gross with the discounts apart when the company posts them so) and Output VAT (P8 register) — the customer's
/// open item with its due dates, the payments taken on the spot in a second entry settled against it (a walk-in sale's cash goes in the first),
/// the cost of the goods (from the deliveries), the e-invoice state and the outbox event. Cancelling mirrors all of it, refused once returned,
/// credited or held by the tax authority.
/// </summary>
public sealed class InvoicePosting(
    SalesDbContext db,
    SalesDocumentPricer pricer,
    InvoiceService invoices,
    CreditService credit,
    SalesSettingsService settings,
    SalesLookups lookups,
    SalesReps reps,
    SalesEInvoicing einvoicing,
    IJournalPoster poster,
    IPartnerLedger partnerLedger,
    ITaxLedger taxLedger,
    ITreasuryPostings treasury,
    IWarehouseFlows flows,
    PosPostingContext posContext,
    TimeProvider time)
{
    public const string PaymentStep = "payment";

    public async Task PostAsync(SalesInvoice doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        if (doc.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", SalesErrorCodes.LinesRequired);
        }

        await invoices.CheckRemainingAsync(doc, ct);
        var result = await pricer.CalculateAsync(doc, doc.Lines, enforce: false, checkOverride: false, ct);
        if (doc.CustomerId is null && doc.Payments.Sum(p => p.Amount) != doc.Payable)
        {
            throw ApiException.Conflict(SalesErrorCodes.WalkInMustPay, details: new { payable = doc.Payable, paid = doc.Payments.Sum(p => p.Amount) });
        }

        doc.PaidAmount = doc.Payments.Sum(p => p.Amount);
        if (doc.PaidAmount > doc.Payable)
        {
            throw ApiException.Conflict(SalesErrorCodes.PaymentsExceedTotal, details: new { payable = doc.Payable, paid = doc.PaidAmount });
        }

        // A POS sale paid in full owes nothing on credit; one made offline already happened (P13): neither is credit-checked.
        if (doc.Kind != InvoiceKind.Pos || (doc.PaidAmount < doc.Payable && !posContext.Lenient))
        {
            await credit.EnforceAtPostingAsync(doc, ct);
        }

        // A customer's sale always posts its own entry (its open item); only a walk-in sale waits for the shift summary.
        doc.JournalDeferred = doc.JournalDeferred && doc.Kind == InvoiceKind.Pos && doc.CustomerId is null;
        doc.IssuedAt ??= time.GetUtcNow();
        var baseCurrency = await lookups.BaseCurrencyAsync(doc.CompanyId, ct);
        var baseDecimals = await lookups.DecimalsAsync(baseCurrency, ct);
        var rate = doc.CurrencyCode == baseCurrency ? 1m : doc.ExchangeRate;
        var dimension = await reps.DimensionOfAsync(doc.SalesRepId, ct);
        var items = await lookups.ItemsAsync(doc.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);

        // A direct invoice (or POS sale) ships its goods now: one one-step flow per warehouse (FEFO, serials, expired refused); the listener records the cost.
        if (doc.Kind != InvoiceKind.Standard)
        {
            foreach (var line in doc.Lines)
            {
                line.CostBase = 0;
            }

            foreach (var group in doc.Lines.Where(l => l.IsStock && l.ItemId is not null).GroupBy(l => l.WarehouseId!.Value))
            {
                var flow = await flows.CreateOutboundAsync(new FlowRequest
                {
                    WarehouseId = group.Key, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, BranchId = doc.BranchId, PartnerId = doc.CustomerId,
                    Steps = 1, CompleteOn = doc.DocumentDate, Description = Title(doc),
                    NegativeStock = doc.Kind == InvoiceKind.Pos && posContext.AllowNegativeStock ? NegativeStockPolicy.Allow : NegativeStockPolicy.Default,
                    Lines = group.OrderBy(l => l.LineNo).Select(l => new FlowLineRequest
                    {
                        SourceLineKey = l.Id.ToString(), ItemId = l.ItemId!.Value, UnitId = l.UnitId, Quantity = l.Quantity, BatchNumber = l.BatchNumber,
                        SerialNumbers = l.Serials.Count == 0 ? null : l.Serials, Kind = doc.Kind == InvoiceKind.Pos ? StockMovementKind.Pos : StockMovementKind.Sale,
                        CounterPurpose = PostingPurposes.CostOfGoodsSold, PartnerGroupId = doc.PartnerGroupId, SalesRepId = dimension, CostCenterId = l.CostCenterId,
                        Description = l.Description,
                    }).ToList(),
                }, ct);
                doc.FlowId ??= flow.Id;
            }
        }
        else
        {
            // The goods left with their deliveries: the lines carry their share of the delivery cost (the margin reports read it).
            var deliveryLineIds = doc.Lines.Where(l => l.DeliveryLineId is not null).Select(l => l.DeliveryLineId!.Value).ToList();
            var delivered = await db.DeliveryLines.AsNoTracking().Where(l => deliveryLineIds.Contains(l.Id)).ToDictionaryAsync(l => l.Id, ct);
            foreach (var line in doc.Lines)
            {
                line.CostBase = line.DeliveryLineId is { } id && delivered.TryGetValue(id, out var dl) && dl.BaseQuantity != 0
                    ? SalesText.Round(dl.CostBase * line.BaseQuantity / dl.BaseQuantity, baseDecimals)
                    : 0;
            }
        }

        doc.CostTotalBase = doc.Lines.Sum(l => l.CostBase);
        var country = (await lookups.CompanyAsync(doc.CompanyId, ct))?.Country ?? "EG";
        if (doc.JournalDeferred)
        {
            // Summarized per shift (P13): the sales entry, the tax rows and the cash wait for the shift summary; the e-receipt is issued now.
            doc.TaxSnapshot = JsonSerializer.Serialize(result, OutboxExtensions.Json);
            await einvoicing.IssueAsync(doc.TypeKey, doc.Id, doc.Number!, doc.TaxKind, doc.CompanyId, doc.BranchId, doc.CustomerId, Buyer(doc, country), doc.CurrencyCode,
                rate, doc.Total, doc.TaxTotal, doc.TotalBase, doc.IssuedAt.Value, View(doc.Lines), null, null, ct);
            return;
        }

        var s = await settings.GetAsync(doc.CompanyId, ct);
        var journal = new List<JournalLineRequest>();
        foreach (var group in doc.Lines.GroupBy(l => (Group: l.ItemId is { } id && items.TryGetValue(id, out var it) ? it.GroupId : null, l.CostCenterId)))
        {
            var net = group.Sum(l => l.NetAmount);
            var gross = s.PostDiscountsSeparately ? group.Sum(l => SalesText.Round(l.EtaSalesTotal, result.Rules.CurrencyDecimals)) : net;
            var sales = await lookups.PurposeAsync(doc.CompanyId, PostingPurposes.Sales, group.Key.Group, doc.PartnerGroupId, ct);
            journal.Add(Line(doc, sales, -gross, rate, baseDecimals, "مبيعات | Sales", group.Key.CostCenterId, dimension));
            if (gross != net)
            {
                var discounts = await lookups.PurposeAsync(doc.CompanyId, PostingPurposes.SalesDiscounts, group.Key.Group, doc.PartnerGroupId, ct);
                journal.Add(Line(doc, discounts, gross - net, rate, baseDecimals, "خصم مسموح به | Sales discounts", group.Key.CostCenterId, dimension));
            }
        }

        var tax = result.Taxes.Count == 0 ? null : await taxLedger.PrepareAsync(new TaxPostingRequest
        {
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, Direction = TaxDirection.Output, Kind = doc.TaxKind, SourceType = doc.TypeKey, SourceId = doc.Id,
            SourceNumber = doc.Number, Date = doc.DocumentDate, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate, PartnerId = doc.CustomerId,
            PartnerGroupId = doc.PartnerGroupId, PartyName = doc.CustomerId is null ? doc.BuyerName : null, PartyTaxNumber = doc.CustomerId is null ? doc.BuyerTaxNumber : null,
            Reference = doc.CustomerReference, Lines = TaxPostingLine.From(result, doc.Lines.Any(l => l.IsStock) ? TaxSupplyKind.Goods : TaxSupplyKind.Services),
        }, ct);
        journal.AddRange(tax?.JournalLines ?? []);
        await RoundingAsync(doc, journal, rate, baseDecimals, ct);

        var walkInCash = new List<PreparedTreasuryMovement>();
        if (doc.CustomerId is null)
        {
            // A walk-in sale: the payments balance the entry (no open item).
            foreach (var p in doc.Payments.OrderBy(p => p.LineNo))
            {
                var movement = await treasury.PrepareAsync(Movement(doc, p, rate, ""), ct);
                walkInCash.Add(movement);
                journal.AddRange(movement.Lines);
            }

            await poster.PostAsync(Journal(doc, journal, rate, ""), ct);
            await treasury.RecordAsync(walkInCash, ct);
        }
        else
        {
            var otherBase = journal.Sum(l => BaseOf(l, rate, baseDecimals));
            var item = new PartnerItemRequest
            {
                CompanyId = doc.CompanyId, BranchId = doc.BranchId, PartnerId = doc.CustomerId.Value, Role = PartnerRole.Customer, Kind = PartnerEntryKind.Invoice,
                SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Date = doc.DocumentDate, DueDate = doc.DueDate, PaymentTermId = doc.PaymentTermId,
                CurrencyCode = doc.CurrencyCode, ExchangeRate = rate, Debit = doc.Payable, AmountBase = -otherBase, SalesRepId = doc.SalesRepId, Description = Title(doc),
                Reference = doc.CustomerReference,
            };
            var prepared = await partnerLedger.PrepareAsync(item, ct);
            journal.Add(prepared.Line);
            await poster.PostAsync(Journal(doc, journal, rate, ""), ct);
            var recorded = await partnerLedger.RecordAsync([prepared.Item], ct);
            doc.DueDate ??= recorded.Min(i => i.DueDate);
            if (doc.Payments.Count > 0)
            {
                await PayAsync(doc, recorded, rate, ct);
            }
        }

        if (tax is not null)
        {
            await taxLedger.RecordAsync(tax, ct);
        }

        doc.TaxSnapshot = JsonSerializer.Serialize(result, OutboxExtensions.Json);
        await einvoicing.IssueAsync(doc.TypeKey, doc.Id, doc.Number!, doc.TaxKind, doc.CompanyId, doc.BranchId, doc.CustomerId, Buyer(doc, country), doc.CurrencyCode, rate,
            doc.Total, doc.TaxTotal, doc.TotalBase, doc.IssuedAt.Value, View(doc.Lines), null, null, ct);
    }

    public static EInvoiceParty? Buyer(SalesInvoice doc, string country) => doc.CustomerId is null
        ? new EInvoiceParty(PartnerType.Person, doc.BuyerName, doc.BuyerTaxNumber, null, country, null)
        : null;

    public static IReadOnlyList<PricedLineView> View(IEnumerable<PricedLine> lines) =>
        lines.OrderBy(l => l.LineNo).Select(l => new PricedLineView(l.ItemId, l.Description, l.UnitId, l.Quantity, l.UnitPrice, DocumentLines.Codes(l.TaxCodeIds) ?? [])).ToList();

    /// <summary>The payments taken on the spot: a second entry (Cash / Bank against the customer, step <c>payment</c>) settled against the invoice's items.</summary>
    private async Task PayAsync(SalesInvoice doc, IReadOnlyList<PartnerItemInfo> invoiceItems, decimal rate, CancellationToken ct)
    {
        var movements = new List<PreparedTreasuryMovement>();
        var lines = new List<JournalLineRequest>();
        foreach (var p in doc.Payments.OrderBy(p => p.LineNo))
        {
            var movement = await treasury.PrepareAsync(Movement(doc, p, rate, PaymentStep), ct);
            movements.Add(movement);
            lines.AddRange(movement.Lines);
        }

        var item = new PartnerItemRequest
        {
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, PartnerId = doc.CustomerId!.Value, Role = PartnerRole.Customer, Kind = PartnerEntryKind.Payment,
            SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = PaymentStep, Date = doc.DocumentDate, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate,
            Credit = doc.PaidAmount, AmountBase = movements.Sum(m => m.AmountBase), SalesRepId = doc.SalesRepId, Description = $"تحصيل {doc.Number} | Paid with {doc.Number}",
        };
        var prepared = await partnerLedger.PrepareAsync(item, ct);
        lines.Add(prepared.Line);
        await poster.PostAsync(Journal(doc, lines, rate, PaymentStep), ct);
        var payment = await partnerLedger.RecordAsync([prepared.Item], ct);
        await treasury.RecordAsync(movements, ct);

        var allocations = new List<SettlementAllocation>();
        var left = doc.PaidAmount;
        foreach (var i in invoiceItems.OrderBy(i => i.DueDate).ThenBy(i => i.Sequence))
        {
            var take = Math.Min(left, i.Remaining);
            if (take > 0)
            {
                allocations.Add(new SettlementAllocation(i.Id, take));
                left -= take;
            }
        }

        allocations.AddRange(payment.Select(p => new SettlementAllocation(p.Id, -p.Remaining)));
        await partnerLedger.SettleAsync(new SettlementRequest
        {
            Date = doc.DocumentDate, Allocations = allocations, BranchId = doc.BranchId, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number,
            Notes = "تحصيل مع الفاتورة | Paid with the invoice",
        }, ct);
    }

    /// <summary>
    /// A payment's treasury movement. A POS sale's cash goes into the till's box on the shift's authority (P13 checked the terminal, the device and
    /// the cashier), so the user's box rights are not asked (ADR 0012: the cashier keeps no treasury screens).
    /// </summary>
    internal static TreasuryMovementRequest Movement(SalesInvoice doc, InvoicePayment p, decimal rate, string step) => new()
    {
        AccountId = p.TreasuryAccountId, Direction = TreasuryDirection.Receipt, Method = p.Method, CompanyId = doc.CompanyId, BranchId = doc.BranchId, Date = doc.DocumentDate,
        SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = step, Reference = p.Reference, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate,
        Amount = p.Amount, PartnerId = doc.CustomerId, PartnerRole = doc.CustomerId is null ? null : PartnerRole.Customer, Description = Title(doc),
        SkipAccessCheck = doc.Kind == InvoiceKind.Pos,
    };

    /// <summary>What the tax engine's rounding leaves (ZATCA payable rounding, the ETA 5-decimal remainder) goes to the rounding account.</summary>
    private async Task RoundingAsync(SalesInvoice doc, List<JournalLineRequest> journal, decimal rate, int baseDecimals, CancellationToken ct)
    {
        // The customer (or the cash) will be debited the payable: what the sales and tax lines leave apart from it is rounding.
        var difference = -(doc.Payable + journal.Sum(l => l.Debit - l.Credit));
        if (difference != 0)
        {
            var account = await lookups.PurposeAsync(doc.CompanyId, PostingPurposes.Rounding, null, null, ct);
            journal.Add(Line(doc, account, difference, rate, baseDecimals, "فروق تقريب | Rounding", null, null));
        }
    }

    /// <summary>A line in the document currency with its base amount fixed (credit when <paramref name="amount"/> is negative).</summary>
    public static JournalLineRequest Line(Document doc, Guid account, decimal amount, decimal rate, int baseDecimals, string description, Guid? costCenter, Guid? salesRep)
    {
        var amountBase = FxMath.ToBase(Math.Abs(amount), rate, baseDecimals);
        return new JournalLineRequest
        {
            AccountId = account, BranchId = doc.BranchId, Debit = amount > 0 ? amount : 0, Credit = amount < 0 ? -amount : 0, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate,
            DebitBase = amount > 0 ? amountBase : null, CreditBase = amount < 0 ? amountBase : null, Description = description, CostCenterId = costCenter, SalesRepId = salesRep,
            Reference = doc.Number,
        };
    }

    /// <summary>A line's base amount, debit-positive (lines without a fixed base at the rate).</summary>
    public static decimal BaseOf(JournalLineRequest l, decimal rate, int baseDecimals) =>
        (l.DebitBase ?? FxMath.ToBase(l.Debit, l.ExchangeRate ?? rate, baseDecimals)) - (l.CreditBase ?? FxMath.ToBase(l.Credit, l.ExchangeRate ?? rate, baseDecimals));

    private static JournalRequest Journal(SalesInvoice doc, IReadOnlyList<JournalLineRequest> lines, decimal rate, string step) => new()
    {
        CompanyId = doc.CompanyId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = step, Description = Title(doc),
        Reference = doc.CustomerReference, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate, Origin = JournalOrigin.System, Lines = lines,
    };

    /// <summary>Cancellation: the open items and both entries mirrored (payments taken with it unapplied), taxes, the cash, the flow and the e-invoice state.</summary>
    private async Task ReverseAsync(SalesInvoice reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Invoices.AsNoTracking().Include(i => i.Lines).Include(i => i.Payments).FirstAsync(i => i.Id == originalId, ct);
        if (original.JournalDeferred || original.SummaryStep is not null)
        {
            // Its sales entry is part of a shift summary (P13): a return corrects it.
            throw ApiException.Conflict(SalesErrorCodes.PosSummarized, details: new { shift = original.PosShiftId, step = original.SummaryStep });
        }

        var lineIds = original.Lines.Select(l => l.Id).ToList();
        if (await db.ReturnLines.AnyAsync(l => lineIds.Contains(l.InvoiceLineId) && db.Returns.Any(r => r.Id == l.DocumentId && r.Status != DocumentStatus.Cancelled
                                                 && r.ReversalOfId == null), ct)
            || await db.CreditNotes.AnyAsync(n => n.InvoiceId == original.Id && n.Status != DocumentStatus.Cancelled && n.ReversalOfId == null, ct))
        {
            throw ApiException.Conflict(SalesErrorCodes.InvoiceHasReturns, "Returns or credit notes were made from the invoice: cancel them first.");
        }

        await einvoicing.CancelAsync(original.Id, ct);
        reversal.Total = original.Total;
        reversal.Payable = original.Payable;
        reversal.TotalBase = original.TotalBase;
        reversal.PaidAmount = original.PaidAmount;
        var description = $"إلغاء {original.Number} | Reversal of {original.Number}";

        // The invoice's own steps only (the main entry and the payment): the flow's entries are the flow's to reverse. The journal goes first,
        // because the subledger checks its mirror items against the reversal's entries.
        foreach (var step in original.Payments.Count > 0 && original.CustomerId is not null ? new[] { "", PaymentStep } : new[] { "" })
        {
            await poster.ReverseAsync(new JournalReversalRequest
            {
                SourceType = original.TypeKey, SourceId = original.Id, Step = step, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey,
                ReversalSourceId = reversal.Id, ReversalSourceNumber = reversal.Number, Description = description,
            }, ct);
        }

        if (original.CustomerId is not null)
        {
            await partnerLedger.ReverseAsync(new PartnerReversalRequest
            {
                SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
                ReversalSourceNumber = reversal.Number, Description = description, UnapplySettlements = original.Payments.Count > 0, ReverseJournal = false,
            }, ct);
        }

        if (original.Payments.Count > 0)
        {
            await treasury.ReverseAsync(original.TypeKey, original.Id, reversal.DocumentDate, ct);
        }

        await taxLedger.ReverseAsync(new TaxReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number,
        }, ct);
        foreach (var flow in await flows.ForSourceAsync(original.TypeKey, original.Id, ct))
        {
            await flows.CancelAsync(flow.Id, description, reversal.DocumentDate, reverseDone: true, ct);
        }
    }

    public static string Title(SalesInvoice doc) => doc.TypeKey == SalesDocumentTypes.PosSale
        ? $"بيع نقطة بيع {doc.DisplayNumber} | POS sale {doc.DisplayNumber}"
        : $"فاتورة بيع {doc.DisplayNumber} | Sales invoice {doc.DisplayNumber}";
}
