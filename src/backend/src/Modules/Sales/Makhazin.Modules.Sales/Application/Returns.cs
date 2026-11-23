using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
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

/// <summary>A return line: the invoice line it returns, the quantity in that line's unit, the batch or serials coming back.</summary>
public sealed record SaveReturnLine(Guid InvoiceLineId, decimal Quantity, string? BatchNumber = null, IReadOnlyList<string>? SerialNumbers = null, Guid? Id = null);

public sealed record SaveReturnBody(DateOnly DocumentDate, IReadOnlyList<SaveReturnLine> Lines, Guid? WarehouseId = null, bool? ToInspection = null, string? Reason = null,
    string? Reference = null, string? Notes = null, string? RowVersion = null);

/// <summary>Copy From an invoice: its stock lines with what was not returned yet (or the given quantities, in the invoice line's unit).</summary>
public sealed record ReturnFromInvoiceBody(DateOnly DocumentDate, IReadOnlyList<CopyLine>? Lines = null, Guid? WarehouseId = null, bool? ToInspection = null,
    string? Reason = null);

/// <summary>
/// Sales returns (SPEC §7 "مرتجع مرتبط بفاتورة أصلية، بيطلع إذن استلام وإشعار دائن، والبضاعة المرتجعة ممكن تروح موقع فحص"): lines of one posted
/// invoice up to what was not returned, into a warehouse of the company; straight back to stock, or through inspection first (a 3-step inbound
/// flow: Receiving → Quality, rejects to Damaged → put away).
/// </summary>
public sealed class ReturnService(
    SalesDbContext db,
    SalesAccess access,
    SalesLookups lookups,
    SalesProgress progress,
    SalesSettingsService settings,
    IDocumentLinks links,
    IDocumentNumbering numbering)
{
    public static void EnsureReleased(Document doc)
    {
        if (doc.Status != DocumentStatus.Posted || doc.ReversalOfId is not null)
        {
            throw ApiException.Conflict(SalesErrorCodes.SourceNotReleased, details: new { status = doc.Status.ToString() });
        }
    }

    public async Task<SalesReturn> FromInvoiceAsync(SalesInvoice invoice, ReturnFromInvoiceBody r, CancellationToken ct)
    {
        EnsureReleased(invoice);
        var state = await progress.InvoiceLinesAsync(invoice.Lines.Select(l => l.Id).ToList(), postedOnly: false, ct: ct);
        var items = await lookups.ItemsAsync(invoice.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var picked = OrderService.Pick(invoice.Lines.Where(l => l.IsStock && l.ItemId is not null),
            l => l.BaseQuantity - (state.GetValueOrDefault(l.Id) ?? InvoiceLineProgress.None).Returned, r.Lines, items);
        var doc = new SalesReturn { TypeKey = SalesDocumentTypes.Return, InvoiceId = invoice.Id };
        await ApplyAsync(doc, invoice, new SaveReturnBody(r.DocumentDate, picked.Select(p => new SaveReturnLine(p.Line.Id, p.Quantity)).ToList(), r.WarehouseId, r.ToInspection,
            r.Reason, invoice.Number), ct);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Returns.Add(doc);
        return doc;
    }

    public async Task ApplyAsync(SalesReturn doc, SalesInvoice invoice, SaveReturnBody r, CancellationToken ct)
    {
        if (doc.FlowId is not null)
        {
            throw ApiException.Conflict(SalesErrorCodes.FlowStarted);
        }

        EnsureReleased(invoice);
        await access.EnsureBranchAsync(invoice.BranchId, ct);
        if (invoice.CustomerId is { } customer)
        {
            await access.EnsureCustomerAsync(customer, ct);
        }

        if (r.Lines is not { Count: > 0 } || r.Lines.Count > SalesDocumentPricer.MaxLines)
        {
            throw ApiException.Validation("lines", SalesErrorCodes.LinesRequired);
        }

        var items = await lookups.ItemsAsync(invoice.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var warehouseId = r.WarehouseId ?? (doc.WarehouseId != Guid.Empty ? doc.WarehouseId : (Guid?)null)
                          ?? invoice.Lines.FirstOrDefault(l => l.Id == r.Lines[0].InvoiceLineId)?.WarehouseId ?? invoice.WarehouseId
                          ?? throw ApiException.Validation("warehouseId", SalesErrorCodes.WarehouseRequired);
        await lookups.WarehouseAsync(warehouseId, invoice.CompanyId, ct);
        doc.InvoiceId = invoice.Id;
        doc.CustomerId = invoice.CustomerId ?? Guid.Empty;
        doc.PartnerGroupId = invoice.PartnerGroupId;
        doc.SalesRepId = invoice.SalesRepId;
        doc.CompanyId = invoice.CompanyId;
        doc.BranchId = invoice.BranchId;
        doc.CurrencyCode = invoice.CurrencyCode;
        doc.ExchangeRate = invoice.ExchangeRate;
        doc.DocumentDate = r.DocumentDate;
        doc.WarehouseId = warehouseId;
        doc.ToInspection = r.ToInspection ?? (await settings.GetAsync(invoice.CompanyId, ct)).ReturnsToInspection;
        doc.FlowSteps = doc.ToInspection ? 3 : 1;
        doc.Reason = SalesText.Trim(r.Reason, 500);
        doc.Reference = SalesText.Trim(r.Reference, 100) ?? invoice.Number;
        doc.Notes = SalesText.Trim(r.Notes, 2000);
        if (r.DocumentDate < invoice.DocumentDate)
        {
            throw ApiException.Validation("documentDate", "BEFORE_INVOICE");
        }

        var stored = doc.Lines.ToDictionary(l => l.Id);
        db.ReturnLines.RemoveRange(doc.Lines);
        doc.Lines = [];
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            var invoiceLine = invoice.Lines.FirstOrDefault(x => x.Id == l.InvoiceLineId) ?? throw ApiException.Validation(Field("invoiceLineId"), SalesErrorCodes.LineNotFound);
            if (!invoiceLine.IsStock || invoiceLine.ItemId is null)
            {
                throw ApiException.Validation(Field("invoiceLineId"), SalesErrorCodes.NotReturnable);
            }

            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            var item = items[invoiceLine.ItemId.Value];
            var factor = item.Unit(invoiceLine.UnitId)?.Factor ?? 1m;
            var line = new SalesReturnLine
            {
                Id = l.Id is { } keep && stored.ContainsKey(keep) ? keep : NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, InvoiceLineId = invoiceLine.Id, ItemId = item.Id,
                UnitId = invoiceLine.UnitId, Description = invoiceLine.Description, Quantity = l.Quantity,
                BaseQuantity = UnitConversion.ToBase(l.Quantity, factor, item.BaseUnit.Decimals), BatchNumber = TrackingNumbers.Normalize(l.BatchNumber),
                SerialNumbers = DocumentLines.Join(l.SerialNumbers),
            };
            doc.Lines.Add(line);
            db.ReturnLines.Add(line);
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        await CheckRemainingAsync(doc, invoice, ct);
        await links.ClearLineLinksAsync(doc.Id, ct);
        foreach (var line in doc.Lines)
        {
            links.LinkLine(invoice.TypeKey, invoice.Id, line.InvoiceLineId, doc.TypeKey, doc.Id, line.Id, line.BaseQuantity);
        }

        links.Link(invoice.TypeKey, invoice.Id, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
    }

    /// <summary>A line may return what its invoice line sold less other returns (drafts too): <c>SA_RETURN_EXCEEDS_INVOICED</c>.</summary>
    public async Task CheckRemainingAsync(SalesReturn doc, SalesInvoice invoice, CancellationToken ct)
    {
        var state = await progress.InvoiceLinesAsync(doc.Lines.Select(l => l.InvoiceLineId).ToList(), postedOnly: false, doc.Id, ct);
        foreach (var group in doc.Lines.GroupBy(l => l.InvoiceLineId))
        {
            var invoiceLine = invoice.Lines.First(l => l.Id == group.Key);
            var left = invoiceLine.BaseQuantity - (state.GetValueOrDefault(group.Key) ?? InvoiceLineProgress.None).Returned;
            if (group.Sum(l => l.BaseQuantity) > left)
            {
                throw ApiException.Conflict(SalesErrorCodes.ReturnExceedsInvoiced, details: new { line = invoiceLine.LineNo, remaining = left, asked = group.Sum(l => l.BaseQuantity) });
            }
        }
    }
}

/// <summary>
/// Posting and cancelling returns. The goods come back at the cost they left at: each line is applied to the stock entries of its delivery (or
/// its direct invoice's shipment), batch by batch and serial by serial, less what earlier returns took (<c>AppliesToEntryId</c>), through an
/// inbound flow whose receive step posts Inventory against COGS. Straight back: a one-step flow with the return; through inspection: the
/// warehouse runs the 3-step flow and its completion posts the return. Posting makes the credit note draft (at the invoice's net prices and taxes).
/// </summary>
public sealed class ReturnPosting(
    SalesDbContext db,
    ReturnService returns,
    CreditNoteService creditNotes,
    IStockLedger stock,
    IWarehouseFlows flows,
    IDocumentLinks links,
    IDocumentNumbering numbering)
{
    public async Task PostAsync(SalesReturn doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        var invoice = await db.Invoices.AsNoTracking().Include(i => i.Lines).FirstAsync(i => i.Id == doc.InvoiceId, ct);
        ReturnService.EnsureReleased(invoice);
        if (doc.FlowId is { } flowId)
        {
            var flow = await flows.FindAsync(flowId, ct);
            if (flow is not { Status: FlowStatus.Done })
            {
                throw ApiException.Conflict(SalesErrorCodes.DeliveryInWarehouseFlow, details: new { flow = flow?.Number, status = flow?.Status.ToString() });
            }
        }
        else
        {
            if (doc.ToInspection)
            {
                throw ApiException.Conflict(SalesErrorCodes.DeliveryInWarehouseFlow, "Send the return to the warehouse: its inspection flow posts it.", new { steps = doc.FlowSteps });
            }

            await returns.CheckRemainingAsync(doc, invoice, ct);
            foreach (var line in doc.Lines)
            {
                line.CostBase = 0;
            }

            var flow = await flows.CreateInboundAsync(await RequestAsync(doc, invoice, 1, doc.DocumentDate, ct), ct);
            doc.FlowId = flow.Id;
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.TotalCostBase = doc.Lines.Sum(l => l.CostBase);
        // The credit note draft: against the customer, or (a walk-in sale) to be refunded from a cash box when it is posted.
        var note = await creditNotes.FromReturnAsync(doc, invoice, ct);
        note.DraftReference = await numbering.NextDraftReferenceAsync(note.TypeKey, ct);
        db.CreditNotes.Add(note);
        doc.CreditNoteId = note.Id;
        links.Link(doc.TypeKey, doc.Id, note.TypeKey, note.Id, DocumentLinkKind.CopiedFrom);
        links.Link(invoice.TypeKey, invoice.Id, note.TypeKey, note.Id, DocumentLinkKind.Related);
    }

    /// <summary>Starts the inspection flow of a return (Receiving → Quality, rejects to Damaged → put away); its completion posts the return.</summary>
    public async Task<FlowInfo> StartFlowAsync(SalesReturn doc, CancellationToken ct)
    {
        doc.EnsureEditable();
        if (doc.FlowId is not null)
        {
            throw ApiException.Conflict(SalesErrorCodes.FlowStarted);
        }

        if (!doc.ToInspection)
        {
            throw ApiException.Conflict(SalesErrorCodes.NotMultiStep, details: new { steps = doc.FlowSteps });
        }

        var invoice = await db.Invoices.AsNoTracking().Include(i => i.Lines).FirstAsync(i => i.Id == doc.InvoiceId, ct);
        await returns.CheckRemainingAsync(doc, invoice, ct);
        var flow = await flows.CreateInboundAsync(await RequestAsync(doc, invoice, 3, null, ct), ct);
        doc.FlowId = flow.Id;
        await db.SaveChangesAsync(ct);
        return flow;
    }

    /// <summary>The inbound flow of a return: one flow line per delivery entry the goods come back to (its cost), keyed <c>{line}.{n}</c>.</summary>
    private async Task<FlowRequest> RequestAsync(SalesReturn doc, SalesInvoice invoice, int steps, DateOnly? completeOn, CancellationToken ct)
    {
        var flowLines = new List<FlowLineRequest>();
        var applied = await AppliedAsync(invoice, doc.Id, ct);
        var deliveryLineIds = invoice.Lines.Where(l => l.DeliveryLineId is not null).Select(l => l.DeliveryLineId!.Value).ToList();
        var deliveryOf = await db.DeliveryLines.AsNoTracking().Where(l => deliveryLineIds.Contains(l.Id)).ToDictionaryAsync(l => l.Id, l => l.DocumentId, ct);
        var entriesBySource = new Dictionary<Guid, IReadOnlyList<StockEntryInfo>>();
        foreach (var line in doc.Lines.OrderBy(l => l.LineNo))
        {
            var invoiceLine = invoice.Lines.First(l => l.Id == line.InvoiceLineId);
            var (sourceType, sourceId, key) = invoiceLine.DeliveryLineId is { } deliveryLine
                ? (SalesDocumentTypes.Delivery, deliveryOf[deliveryLine], deliveryLine.ToString())
                : (invoice.TypeKey, invoice.Id, invoiceLine.Id.ToString());
            if (!entriesBySource.TryGetValue(sourceId, out var entries))
            {
                entries = (await stock.EntriesForSourceAsync(sourceType, sourceId, ct)).Where(e => e.Quantity < 0 && e.ReversalOfId == null).OrderBy(e => e.EntryNumber).ToList();
                entriesBySource[sourceId] = entries;
            }

            var candidates = entries.Where(e => e.SourceLineKey == key || (e.SourceLineKey?.StartsWith(key + "#", StringComparison.Ordinal) ?? false))
                .Where(e => line.BatchNumber is null || e.BatchNumber == line.BatchNumber)
                .Where(e => line.Serials.Count == 0 || (e.SerialNumber is not null && line.Serials.Contains(e.SerialNumber))).ToList();
            var left = line.BaseQuantity;
            var n = 0;
            foreach (var e in candidates)
            {
                var available = -e.Quantity - applied.GetValueOrDefault(e.Id);
                var take = Math.Min(left, available);
                if (take <= 0)
                {
                    continue;
                }

                applied[e.Id] = applied.GetValueOrDefault(e.Id) + take;
                left -= take;
                flowLines.Add(new FlowLineRequest
                {
                    SourceLineKey = $"{line.Id:N}.{++n}", ItemId = line.ItemId, Quantity = take, BatchNumber = e.BatchNumber, SerialNumbers = e.SerialNumber is null ? null : [e.SerialNumber],
                    AppliesToEntryId = e.Id, Kind = StockMovementKind.SaleReturn, CounterPurpose = PostingPurposes.CostOfGoodsSold, PartnerGroupId = doc.PartnerGroupId,
                    Description = line.Description,
                });
                if (left == 0)
                {
                    break;
                }
            }

            if (left > 0)
            {
                throw ApiException.Conflict(SalesErrorCodes.ReturnExceedsInvoiced, details: new { line = line.LineNo, batch = line.BatchNumber, missing = left });
            }
        }

        return new FlowRequest
        {
            WarehouseId = doc.WarehouseId, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.DisplayNumber, BranchId = doc.BranchId,
            PartnerId = doc.CustomerId == Guid.Empty ? null : doc.CustomerId, Steps = steps, CompleteOn = completeOn, ScheduledDate = doc.DocumentDate,
            Description = doc.Reason ?? $"مرتجع {doc.DisplayNumber} | Return {doc.DisplayNumber}", Lines = flowLines,
        };
    }

    /// <summary>What earlier returns of the invoice (posted, or with their flow started) already took from each outbound entry.</summary>
    private async Task<Dictionary<Guid, decimal>> AppliedAsync(SalesInvoice invoice, Guid excluding, CancellationToken ct)
    {
        var applied = new Dictionary<Guid, decimal>();
        var others = await db.Returns.AsNoTracking()
            .Where(r => r.InvoiceId == invoice.Id && r.Id != excluding && r.ReversalOfId == null && r.Status != DocumentStatus.Cancelled && r.FlowId != null)
            .Select(r => r.Id).ToListAsync(ct);
        foreach (var id in others)
        {
            foreach (var e in await stock.EntriesForSourceAsync(SalesDocumentTypes.Return, id, ct))
            {
                if (e.AppliesToEntryId is { } target && e.ReversalOfId == null && e.Quantity > 0)
                {
                    applied[target] = applied.GetValueOrDefault(target) + e.Quantity;
                }
            }

        }

        return applied;
    }

    private async Task ReverseAsync(SalesReturn reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Returns.AsNoTracking().FirstAsync(r => r.Id == originalId, ct);
        if (original.CreditNoteId is { } noteId)
        {
            var note = await db.CreditNotes.FirstOrDefaultAsync(n => n.Id == noteId, ct);
            if (note is { Status: DocumentStatus.Posted or DocumentStatus.PendingApproval or DocumentStatus.Approved })
            {
                throw ApiException.Conflict(CoreErrorCodes.DocumentPosted, "The return's credit note was posted: cancel it first.", new { creditNote = note.Number });
            }

            if (note is { Status: DocumentStatus.Draft })
            {
                db.CreditNotes.Remove(note);
            }
        }

        if (original.FlowId is { } flowId)
        {
            await flows.CancelAsync(flowId, $"إلغاء {original.Number} | Cancellation of {original.Number}", reversal.DocumentDate, reverseDone: true, ct);
        }

        reversal.TotalCostBase = original.TotalCostBase;
    }
}

public sealed record SaveCreditNoteLine(decimal Quantity, decimal UnitPrice, CreditNoteLineKind Kind = CreditNoteLineKind.PriceAdjustment, Guid? InvoiceLineId = null,
    Guid? ItemId = null, string? Description = null, Guid? TaxCategoryId = null, IReadOnlyList<Guid>? TaxCodeIds = null, Guid? Id = null);

/// <summary>A credit note draft: a return's lines (made by the return), or price adjustments on an invoice's lines or free amounts (prices before tax).</summary>
/// <param name="CustomerId">Null only for the credit note of a walk-in invoice (a POS or cash sale without a customer).</param>
/// <param name="Refunds">What is paid back from a cash box or bank: walk-in credit notes only, and then the whole amount.</param>
public sealed record SaveCreditNoteBody(DateOnly DocumentDate, Guid? CustomerId, Guid BranchId, IReadOnlyList<SaveCreditNoteLine> Lines, Guid? InvoiceId = null,
    string? CurrencyCode = null, decimal? ExchangeRate = null, string? Reason = null, string? Reference = null, string? Notes = null, string? RowVersion = null,
    IReadOnlyList<SavePaymentLine>? Refunds = null);

/// <summary>
/// Credit notes (إشعار دائن): Sales returns (returned goods) or Sales discounts (price adjustments) and Output VAT against the customer, applied
/// to the invoice's open items. Prices are before tax: a return's lines take the invoice line's net price per unit, so the credit matches what
/// was invoiced. A credit note never exceeds what remains of its invoice.
/// </summary>
public sealed class CreditNoteService(
    SalesDbContext db,
    SalesAccess access,
    SalesLookups lookups,
    SalesTaxes taxes)
{
    public async Task<CreditNote> FromReturnAsync(SalesReturn ret, SalesInvoice invoice, CancellationToken ct)
    {
        var note = new CreditNote
        {
            TypeKey = SalesDocumentTypes.CreditNote, CustomerId = ret.CustomerId == Guid.Empty ? null : ret.CustomerId, PartnerGroupId = ret.PartnerGroupId, SalesRepId = ret.SalesRepId, InvoiceId = invoice.Id,
            ReturnId = ret.Id, CompanyId = ret.CompanyId, BranchId = ret.BranchId, CurrencyCode = invoice.CurrencyCode, ExchangeRate = invoice.ExchangeRate,
            DocumentDate = ret.DocumentDate, Reason = ret.Reason ?? $"مرتجع {ret.Number} | Return {ret.Number}", Reference = invoice.Number, InvoiceKind = invoice.TaxKind,
        };
        foreach (var line in ret.Lines.OrderBy(l => l.LineNo))
        {
            var invoiceLine = invoice.Lines.First(l => l.Id == line.InvoiceLineId);
            note.Lines.Add(new CreditNoteLine
            {
                DocumentId = note.Id, LineNo = note.Lines.Count + 1, Kind = CreditNoteLineKind.Return, InvoiceLineId = invoiceLine.Id, ReturnLineId = line.Id, ItemId = line.ItemId,
                Description = line.Description, UnitId = line.UnitId, Quantity = line.Quantity, BaseQuantity = line.BaseQuantity,
                UnitPrice = invoiceLine.Quantity == 0 ? 0 : Math.Round(invoiceLine.NetAmount / invoiceLine.Quantity, 6, MidpointRounding.AwayFromZero),
                TaxCategoryId = invoiceLine.TaxCategoryId, TaxCodeIds = invoiceLine.TaxCodeIds, CostBase = line.CostBase,
            });
        }

        await CalculateAsync(note, checkOverride: false, ct);
        return note;
    }

    public async Task ApplyAsync(CreditNote doc, SaveCreditNoteBody r, CancellationToken ct)
    {
        await access.EnsureBranchAsync(r.BranchId, ct);
        var (company, branch) = await lookups.BranchAsync(r.BranchId, ct);
        SalesInvoice? invoice = null;
        if (r.InvoiceId is { } invoiceId)
        {
            invoice = await (await access.FilterAsync(db.Invoices.AsNoTracking().Include(i => i.Lines), i => i.CustomerId, ct)).FirstOrDefaultAsync(i => i.Id == invoiceId, ct)
                      ?? throw ApiException.Validation("invoiceId", SalesErrorCodes.LineNotFound);
            ReturnService.EnsureReleased(invoice);
        }

        // A customer's credit note, or a walk-in invoice's (no customer: it is refunded from a cash box or bank when it is posted).
        PartnerInfo? customer = null;
        if (r.CustomerId is { } customerId)
        {
            customer = await lookups.CustomerAsync(customerId, ct);
            await access.EnsureCustomerAsync(customer.Id, ct);
            if (invoice is not null && invoice.CustomerId != customer.Id)
            {
                throw ApiException.BadRequest(SalesErrorCodes.CustomerMismatch);
            }
        }
        else if (invoice is not { CustomerId: null })
        {
            throw ApiException.Validation("customerId", SalesErrorCodes.CustomerRequired);
        }

        if (r.Lines is not { Count: > 0 } || r.Lines.Count > SalesDocumentPricer.MaxLines)
        {
            throw ApiException.Validation("lines", SalesErrorCodes.LinesRequired);
        }

        var (currency, rate) = invoice is not null
            ? (invoice.CurrencyCode, await lookups.FindRateAsync(company.Id, invoice.CurrencyCode, r.DocumentDate, ct) ?? invoice.ExchangeRate)
            : await lookups.CurrencyAsync(company.Id, r.CurrencyCode ?? customer!.CurrencyCode, r.ExchangeRate, r.DocumentDate, ct);
        doc.CompanyId = company.Id;
        doc.BranchId = branch.Id;
        doc.CustomerId = customer?.Id;
        doc.PartnerGroupId = customer?.PartnerGroupId;
        SetRefunds(doc, r.Refunds);
        doc.SalesRepId ??= invoice?.SalesRepId;
        doc.InvoiceId = invoice?.Id;
        doc.InvoiceKind = invoice?.TaxKind ?? TaxDocumentKind.Invoice;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = currency;
        doc.ExchangeRate = currency == await lookups.BaseCurrencyAsync(company.Id, ct) ? 1m : rate;
        doc.Reason = SalesText.Trim(r.Reason, 500);
        doc.Reference = SalesText.Trim(r.Reference, 100) ?? invoice?.Number;
        doc.Notes = SalesText.Trim(r.Notes, 2000);

        var stored = doc.Lines.ToDictionary(l => l.Id);
        db.CreditNoteLines.RemoveRange(doc.Lines);
        doc.Lines = [];
        var items = await lookups.ItemsAsync(r.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            var previous = l.Id is { } keep && stored.TryGetValue(keep, out var old) ? old : null;
            if (l.Quantity <= 0 || l.UnitPrice < 0)
            {
                throw ApiException.Validation(Field(l.Quantity <= 0 ? "quantity" : "unitPrice"), "MUST_BE_POSITIVE");
            }

            if (previous is { Kind: CreditNoteLineKind.Return })
            {
                // A returned line keeps its price and its return; its quantity may only go down.
                if (l.Quantity > previous.Quantity)
                {
                    throw ApiException.Conflict(SalesErrorCodes.ExceedsRemaining, details: new { line = previous.LineNo, remaining = previous.Quantity });
                }

                var kept = new CreditNoteLine
                {
                    Id = previous.Id, DocumentId = doc.Id, LineNo = i + 1, Kind = previous.Kind, InvoiceLineId = previous.InvoiceLineId, ReturnLineId = previous.ReturnLineId,
                    ItemId = previous.ItemId, Description = previous.Description, UnitId = previous.UnitId, Quantity = l.Quantity,
                    BaseQuantity = previous.Quantity == 0 ? 0 : Math.Round(previous.BaseQuantity * l.Quantity / previous.Quantity, 6, MidpointRounding.AwayFromZero),
                    UnitPrice = previous.UnitPrice, TaxCategoryId = previous.TaxCategoryId, TaxCodeIds = previous.TaxCodeIds,
                    CostBase = previous.Quantity == 0 ? 0 : SalesText.Round(previous.CostBase * l.Quantity / previous.Quantity),
                };
                doc.Lines.Add(kept);
                db.CreditNoteLines.Add(kept);
                continue;
            }

            if (l.Kind == CreditNoteLineKind.Return)
            {
                throw ApiException.Validation(Field("kind"), "RETURN_LINES_COME_FROM_RETURNS");
            }

            var invoiceLine = l.InvoiceLineId is { } lineId
                ? invoice?.Lines.FirstOrDefault(x => x.Id == lineId) ?? throw ApiException.Validation(Field("invoiceLineId"), SalesErrorCodes.LineNotFound)
                : null;
            var item = l.ItemId is { } itemId ? items.GetValueOrDefault(itemId) ?? throw ApiException.Validation(Field("itemId"), SalesErrorCodes.ItemNotFound) : null;
            if (invoiceLine is null && item is null && string.IsNullOrWhiteSpace(l.Description))
            {
                throw ApiException.Validation(Field("description"), "REQUIRED");
            }

            var line = new CreditNoteLine
            {
                Id = previous?.Id ?? NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, Kind = CreditNoteLineKind.PriceAdjustment, InvoiceLineId = invoiceLine?.Id,
                ItemId = invoiceLine?.ItemId ?? item?.Id, Description = SalesText.Trim(l.Description, 300) ?? invoiceLine?.Description, Quantity = l.Quantity,
                BaseQuantity = l.Quantity, UnitPrice = l.UnitPrice, TaxCategoryId = l.TaxCategoryId ?? invoiceLine?.TaxCategoryId ?? item?.TaxCategoryId,
                TaxCodeIds = DocumentLines.Codes(l.TaxCodeIds) ?? invoiceLine?.TaxCodeIds,
            };
            doc.Lines.Add(line);
            db.CreditNoteLines.Add(line);
        }

        await CalculateAsync(doc, checkOverride: true, ct);
        await CheckInvoiceAsync(doc, ct);
    }

    /// <summary>The refunds of a walk-in credit note (a customer's credit is applied to its invoice, or paid back by a P7 voucher).</summary>
    public void SetRefunds(CreditNote doc, IReadOnlyList<SavePaymentLine>? refunds)
    {
        if (refunds is { Count: > 0 } && doc.CustomerId is not null && !doc.TillRefund)
        {
            throw ApiException.Validation("refunds", SalesErrorCodes.RefundWalkInOnly);
        }

        for (var i = 0; i < (refunds?.Count ?? 0); i++)
        {
            if (refunds![i].Amount <= 0 || refunds[i].TreasuryAccountId == Guid.Empty)
            {
                throw ApiException.Validation($"refunds[{i}].{(refunds[i].Amount <= 0 ? "amount" : "treasuryAccountId")}", "MUST_BE_POSITIVE");
            }
        }

        db.CreditNoteRefunds.RemoveRange(doc.Refunds);
        doc.Refunds = (refunds ?? []).Select((p, i) => new CreditNoteRefund
        {
            DocumentId = doc.Id, LineNo = i + 1, TreasuryAccountId = p.TreasuryAccountId, Amount = p.Amount, Method = p.Method, Reference = SalesText.Trim(p.Reference, 100),
        }).ToList();
        db.CreditNoteRefunds.AddRange(doc.Refunds);
    }

    /// <summary>Taxes (as an output document, prices before tax), the lines' values and the totals.</summary>
    public async Task<TaxDocumentResult> CalculateAsync(CreditNote doc, bool checkOverride, CancellationToken ct)
    {
        if (doc.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", SalesErrorCodes.LinesRequired);
        }

        var items = await lookups.ItemsAsync(doc.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var result = await taxes.CalculateAsync(doc.CompanyId, doc.BranchId, doc.DocumentDate, doc.CurrencyCode, doc.CustomerId, false,
            doc.Lines.Select(l => new SalesTaxLine(l.Id.ToString(), l.Quantity, l.UnitPrice, l.DiscountPercent, null, l.TaxCategoryId, DocumentLines.Codes(l.TaxCodeIds),
                l.ItemId is { } id && items.TryGetValue(id, out var it) ? it.GroupId : null, l.Kind != CreditNoteLineKind.Return)).ToList(), null, checkOverride, ct);
        var decimals = result.Rules.CurrencyDecimals;
        var byKey = result.Lines.ToDictionary(l => l.Key!);
        foreach (var l in doc.Lines)
        {
            var t = byKey[l.Id.ToString()];
            l.EtaSalesTotal = t.SalesTotal;
            l.EtaDiscount = t.Discount;
            l.EtaNetTotal = t.Net;
            l.EtaTotal = t.Total;
            l.NetAmount = t.PostingNet;
            l.TaxAmount = SalesText.Round(t.TaxTotal, decimals);
            l.WithholdingAmount = SalesText.Round(t.WithholdingTotal, decimals);
            l.LineTotal = l.NetAmount + l.TaxAmount;
        }

        doc.NetTotal = result.NetTotal;
        doc.TaxTotal = result.TaxTotal;
        doc.WithholdingTotal = result.WithholdingTotal;
        doc.Total = result.Total;
        doc.Payable = result.Payable;
        doc.CostTotalBase = doc.Lines.Sum(l => l.CostBase);
        var baseDecimals = await lookups.DecimalsAsync(await lookups.BaseCurrencyAsync(doc.CompanyId, ct), ct);
        doc.TotalBase = FxMath.ToBase(doc.Total, doc.ExchangeRate, baseDecimals);
        return result;
    }

    /// <summary>The invoice's credit notes (drafts too) never exceed its total.</summary>
    public async Task CheckInvoiceAsync(CreditNote doc, CancellationToken ct)
    {
        if (doc.InvoiceId is not { } invoiceId)
        {
            return;
        }

        var invoice = await db.Invoices.AsNoTracking().FirstAsync(i => i.Id == invoiceId, ct);
        var credited = await db.CreditNotes.AsNoTracking()
            .Where(n => n.InvoiceId == invoiceId && n.Id != doc.Id && n.Status != DocumentStatus.Cancelled && n.ReversalOfId == null).SumAsync(n => n.Total, ct);
        if (credited + doc.Total > invoice.Total)
        {
            throw ApiException.Conflict(SalesErrorCodes.CreditNoteExceedsInvoice, details: new { invoice = invoice.Total, credited, note = doc.Total });
        }
    }
}

/// <summary>
/// Posting and cancelling credit notes: Sales returns (or Sales discounts) by item group and customer group, Output VAT taken back (P8 register,
/// kind CreditNote), the customer's credit item applied to the invoice's open items, the e-invoice state and event. Cancelling mirrors it.
/// </summary>
public sealed class CreditNotePosting(
    SalesDbContext db,
    CreditNoteService notes,
    SalesLookups lookups,
    SalesReps reps,
    SalesEInvoicing einvoicing,
    IJournalPoster poster,
    IPartnerLedger partnerLedger,
    ITaxLedger taxLedger,
    ITreasuryPostings treasury,
    TimeProvider time)
{
    public async Task PostAsync(CreditNote doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            var original = await db.CreditNotes.AsNoTracking().FirstAsync(n => n.Id == originalId, ct);
            if (original.JournalDeferred || original.SummaryStep is not null)
            {
                throw ApiException.Conflict(SalesErrorCodes.PosSummarized, details: new { shift = original.PosShiftId, step = original.SummaryStep });
            }

            await einvoicing.CancelAsync(original.Id, ct);
            doc.Total = original.Total;
            doc.TotalBase = original.TotalBase;
            doc.RefundedAmount = original.RefundedAmount;
            var description = $"إلغاء {original.Number} | Reversal of {original.Number}";
            if (original.CustomerId is null)
            {
                // A walk-in credit note: its entry and the refund's movements.
                await poster.ReverseAsync(new JournalReversalRequest
                {
                    SourceType = original.TypeKey, SourceId = original.Id, Date = doc.DocumentDate, ReversalSourceType = doc.TypeKey, ReversalSourceId = doc.Id,
                    ReversalSourceNumber = doc.Number, Description = description,
                }, ct);
                if (original.RefundedAmount > 0)
                {
                    await treasury.ReverseAsync(original.TypeKey, original.Id, doc.DocumentDate, ct);
                }
            }
            else
            {
                await partnerLedger.ReverseAsync(new PartnerReversalRequest
                {
                    SourceType = original.TypeKey, SourceId = original.Id, Date = doc.DocumentDate, ReversalSourceType = doc.TypeKey, ReversalSourceId = doc.Id,
                    ReversalSourceNumber = doc.Number, Description = description, UnapplySettlements = true, ReverseJournal = true,
                }, ct);
                if (original.RefundedAmount > 0)
                {
                    await treasury.ReverseAsync(original.TypeKey, original.Id, doc.DocumentDate, ct);
                }
            }

            await taxLedger.ReverseAsync(new TaxReversalRequest
            {
                SourceType = original.TypeKey, SourceId = original.Id, Date = doc.DocumentDate, ReversalSourceType = doc.TypeKey, ReversalSourceId = doc.Id,
                ReversalSourceNumber = doc.Number,
            }, ct);
            return;
        }

        var result = await notes.CalculateAsync(doc, checkOverride: false, ct);
        await notes.CheckInvoiceAsync(doc, ct);
        var invoice = doc.InvoiceId is { } invoiceOf ? await db.Invoices.AsNoTracking().FirstOrDefaultAsync(i => i.Id == invoiceOf, ct) : null;
        doc.RefundedAmount = doc.Refunds.Sum(r => r.Amount);
        if (doc.CustomerId is null && doc.RefundedAmount != doc.Payable)
        {
            // A walk-in credit note has nobody to owe: it is refunded in full when it is posted.
            throw ApiException.Conflict(SalesErrorCodes.WalkInMustPay, "Refund the whole credit note.", new { payable = doc.Payable, refunded = doc.RefundedAmount });
        }

        doc.IssuedAt ??= time.GetUtcNow();
        doc.JournalDeferred = doc.JournalDeferred && doc.CustomerId is null;
        if (doc.JournalDeferred)
        {
            // Summarized per shift (P13): the entry, the tax rows and the refund wait for the shift summary; the e-receipt's note is issued now.
            await IssueAsync(doc, result, invoice, ct);
            return;
        }

        var baseCurrency = await lookups.BaseCurrencyAsync(doc.CompanyId, ct);
        var baseDecimals = await lookups.DecimalsAsync(baseCurrency, ct);
        var rate = doc.CurrencyCode == baseCurrency ? 1m : doc.ExchangeRate;
        var dimension = await reps.DimensionOfAsync(doc.SalesRepId, ct);
        var items = await lookups.ItemsAsync(doc.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var journal = new List<JournalLineRequest>();
        foreach (var group in doc.Lines.GroupBy(l => (Group: l.ItemId is { } id && items.TryGetValue(id, out var it) ? it.GroupId : null, l.Kind)))
        {
            var purpose = group.Key.Kind == CreditNoteLineKind.Return ? PostingPurposes.SalesReturns : PostingPurposes.SalesDiscounts;
            var account = await lookups.PurposeAsync(doc.CompanyId, purpose, group.Key.Group, doc.PartnerGroupId, ct);
            journal.Add(InvoicePosting.Line(doc, account, group.Sum(l => l.NetAmount), rate, baseDecimals,
                group.Key.Kind == CreditNoteLineKind.Return ? "مردودات المبيعات | Sales returns" : "خصم مسموح به | Sales discounts", null, dimension));
        }

        var tax = result.Taxes.Count == 0 ? null : await taxLedger.PrepareAsync(new TaxPostingRequest
        {
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, Direction = TaxDirection.Output, Kind = TaxDocumentKind.CreditNote, SourceType = doc.TypeKey, SourceId = doc.Id,
            SourceNumber = doc.Number, Date = doc.DocumentDate, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate, PartnerId = doc.CustomerId, PartnerGroupId = doc.PartnerGroupId,
            PartyName = doc.CustomerId is null ? invoice?.BuyerName : null, PartyTaxNumber = doc.CustomerId is null ? invoice?.BuyerTaxNumber : null,
            Reference = doc.Reference, Lines = TaxPostingLine.From(result, doc.Lines.Any(l => l.Kind == CreditNoteLineKind.Return) ? TaxSupplyKind.Goods : TaxSupplyKind.Services),
        }, ct);
        journal.AddRange(tax?.JournalLines ?? []);
        var difference = doc.Payable - journal.Sum(l => l.Debit - l.Credit);
        if (difference != 0)
        {
            var account = await lookups.PurposeAsync(doc.CompanyId, PostingPurposes.Rounding, null, null, ct);
            journal.Add(InvoicePosting.Line(doc, account, difference, rate, baseDecimals, "فروق تقريب | Rounding", null, null));
        }

        var entry = new JournalRequest
        {
            CompanyId = doc.CompanyId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Description = Title(doc),
            Reference = doc.Reference, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate, Origin = JournalOrigin.System, Lines = journal,
        };
        if (doc.CustomerId is { } customerId)
        {
            var otherBase = journal.Sum(l => InvoicePosting.BaseOf(l, rate, baseDecimals));
            var item = new PartnerItemRequest
            {
                CompanyId = doc.CompanyId, BranchId = doc.BranchId, PartnerId = customerId, Role = PartnerRole.Customer, Kind = PartnerEntryKind.CreditNote,
                SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Date = doc.DocumentDate, DueDate = doc.DocumentDate, CurrencyCode = doc.CurrencyCode,
                ExchangeRate = rate, Credit = doc.Payable, AmountBase = otherBase, SalesRepId = doc.SalesRepId, Description = Title(doc), Reference = doc.Reference,
            };
            var prepared = await partnerLedger.PrepareAsync(item, ct);
            journal.Add(prepared.Line);
            await poster.PostAsync(entry, ct);
            var recorded = await partnerLedger.RecordAsync([prepared.Item], ct);
            if (doc.TillRefund && doc.Refunds.Count > 0)
            {
                // P13: the till paid the customer back at once: the refund settles the credit before the rest goes to the invoice.
                if (doc.RefundedAmount > doc.Payable)
                {
                    throw ApiException.Conflict(SalesErrorCodes.PaymentsExceedTotal, details: new { payable = doc.Payable, refunded = doc.RefundedAmount });
                }

                await RefundCustomerAsync(doc, recorded, rate, ct);
                recorded = (await partnerLedger.ItemsForSourceAsync(doc.TypeKey, doc.Id, ct)).Where(i => i.Id == recorded[0].Id).ToList();
            }

            if (doc.InvoiceId is { } invoiceId)
            {
                await ApplyToInvoiceAsync(doc, invoiceId, recorded, ct);
            }
        }
        else
        {
            // A walk-in credit note: the refunds (Cash / Bank) balance the entry.
            var movements = new List<PreparedTreasuryMovement>();
            foreach (var r in doc.Refunds.OrderBy(r => r.LineNo))
            {
                var movement = await treasury.PrepareAsync(Refund(doc, r, rate, ""), ct);
                movements.Add(movement);
                journal.AddRange(movement.Lines);
            }

            await poster.PostAsync(entry, ct);
            await treasury.RecordAsync(movements, ct);
        }

        if (tax is not null)
        {
            await taxLedger.RecordAsync(tax, ct);
        }

        await IssueAsync(doc, result, invoice, ct);
    }

    /// <summary>The credit note's tax result kept as computed, its e-invoice state and the outbox event.</summary>
    private async Task IssueAsync(CreditNote doc, TaxDocumentResult result, SalesInvoice? invoice, CancellationToken ct)
    {
        var baseCurrency = await lookups.BaseCurrencyAsync(doc.CompanyId, ct);
        var rate = doc.CurrencyCode == baseCurrency ? 1m : doc.ExchangeRate;
        doc.TaxSnapshot = JsonSerializer.Serialize(result, OutboxExtensions.Json);
        var buyer = doc.CustomerId is null && invoice is not null ? InvoicePosting.Buyer(invoice, (await lookups.CompanyAsync(doc.CompanyId, ct))?.Country ?? "EG") : null;
        await einvoicing.IssueAsync(doc.TypeKey, doc.Id, doc.Number!, TaxDocumentKind.CreditNote, doc.CompanyId, doc.BranchId, doc.CustomerId, buyer, doc.CurrencyCode, rate,
            doc.Total, doc.TaxTotal, doc.TotalBase, doc.IssuedAt!.Value,
            doc.Lines.OrderBy(l => l.LineNo).Select(l => new PricedLineView(l.ItemId, l.Description, l.UnitId, l.Quantity, l.UnitPrice, DocumentLines.Codes(l.TaxCodeIds) ?? []))
                .ToList(), invoice?.Id, invoice?.Number, ct);
    }

    /// <summary>
    /// A refund's treasury movement (money out of a box or bank). The refund of a return made at the till (P13) goes out on the shift's authority:
    /// the user's box rights are not asked.
    /// </summary>
    internal static TreasuryMovementRequest Refund(CreditNote doc, CreditNoteRefund r, decimal rate, string step) => new()
    {
        AccountId = r.TreasuryAccountId, Direction = TreasuryDirection.Payment, Method = r.Method, CompanyId = doc.CompanyId, BranchId = doc.BranchId,
        Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = step, Reference = r.Reference,
        CurrencyCode = doc.CurrencyCode, ExchangeRate = rate, Amount = r.Amount, Description = Title(doc), SkipAccessCheck = doc.TillRefund,
        PartnerId = doc.CustomerId, PartnerRole = doc.CustomerId is null ? null : PartnerRole.Customer,
    };

    /// <summary>A customer's credit paid back at the till: Customer (a refund item) against Cash / Bank in step <c>refund</c>, settled with the credit.</summary>
    private async Task RefundCustomerAsync(CreditNote doc, IReadOnlyList<PartnerItemInfo> credit, decimal rate, CancellationToken ct)
    {
        const string step = "refund";
        var movements = new List<PreparedTreasuryMovement>();
        var lines = new List<JournalLineRequest>();
        foreach (var r in doc.Refunds.OrderBy(r => r.LineNo))
        {
            var movement = await treasury.PrepareAsync(Refund(doc, r, rate, step), ct);
            movements.Add(movement);
            lines.AddRange(movement.Lines);
        }

        var prepared = await partnerLedger.PrepareAsync(new PartnerItemRequest
        {
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, PartnerId = doc.CustomerId!.Value, Role = PartnerRole.Customer, Kind = PartnerEntryKind.Refund,
            SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = step, Date = doc.DocumentDate, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate,
            Debit = doc.RefundedAmount, AmountBase = movements.Sum(m => m.AmountBase), SalesRepId = doc.SalesRepId, Description = $"رد نقدية {doc.Number} | Refund of {doc.Number}",
        }, ct);
        lines.Add(prepared.Line);
        await poster.PostAsync(new JournalRequest
        {
            CompanyId = doc.CompanyId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = step, Description = Title(doc),
            Reference = doc.Reference, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate, Origin = JournalOrigin.System, Lines = lines,
        }, ct);
        var refund = await partnerLedger.RecordAsync([prepared.Item], ct);
        await treasury.RecordAsync(movements, ct);
        var amount = Math.Min(refund.Sum(i => i.Remaining), credit.Sum(c => -c.Remaining));
        await partnerLedger.SettleAsync(new SettlementRequest
        {
            Date = doc.DocumentDate, BranchId = doc.BranchId, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number,
            Allocations = [new SettlementAllocation(refund[0].Id, amount), new SettlementAllocation(credit[0].Id, amount)],
            Notes = "رد نقدية مع الإشعار | Refunded with the credit note",
        }, ct);
    }

    /// <summary>The credit settles the invoice's items still open (same currency), oldest due first.</summary>
    private async Task ApplyToInvoiceAsync(CreditNote doc, Guid invoiceId, IReadOnlyList<PartnerItemInfo> credit, CancellationToken ct)
    {
        var invoice = await db.Invoices.AsNoTracking().FirstAsync(i => i.Id == invoiceId, ct);
        var open = (await partnerLedger.ItemsForSourceAsync(invoice.TypeKey, invoice.Id, ct))
            .Where(i => i.IsOpen && i.Remaining > 0 && i.ReversalOfEntryId == null && i.CurrencyCode == doc.CurrencyCode).OrderBy(i => i.DueDate).ThenBy(i => i.Sequence).ToList();
        var amount = Math.Min(open.Sum(i => i.Remaining), credit.Sum(c => -c.Remaining));
        if (amount <= 0)
        {
            return;
        }

        var allocations = new List<SettlementAllocation>();
        foreach (var (list, sign) in new[] { (open, 1m), (credit.ToList(), -1m) })
        {
            var left = amount;
            foreach (var i in list)
            {
                var take = Math.Min(left, sign * i.Remaining);
                if (take > 0)
                {
                    allocations.Add(new SettlementAllocation(i.Id, take));
                    left -= take;
                }
            }
        }

        await partnerLedger.SettleAsync(new SettlementRequest
        {
            Date = doc.DocumentDate, Allocations = allocations, BranchId = doc.BranchId, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number,
            Notes = $"إشعار دائن على {invoice.Number} | Credit note on {invoice.Number}",
        }, ct);
    }

    public static string Title(CreditNote doc) => $"إشعار دائن {doc.DisplayNumber} | Credit note {doc.DisplayNumber}";
}
