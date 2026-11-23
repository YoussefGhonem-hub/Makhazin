using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

/// <summary>
/// A bill line: a receipt line (copied from a receipt), an order line (a service, or goods billed before they arrive), or an expense (an account,
/// or a service or consumable item). <see cref="UnitPrice"/> null keeps the copied price.
/// </summary>
public sealed record SaveBillLine(
    decimal Quantity,
    decimal? UnitPrice = null,
    Guid? ReceiptLineId = null,
    Guid? OrderLineId = null,
    Guid? ItemId = null,
    string? Description = null,
    Guid? AccountId = null,
    Guid? UnitId = null,
    decimal? DiscountPercent = null,
    Guid? TaxCategoryId = null,
    IReadOnlyList<Guid>? TaxCodeIds = null,
    Guid? WithholdingTaxCodeId = null,
    bool NoWithholding = false,
    Guid? CostCenterId = null,
    Guid? ProjectId = null,
    Guid? Id = null);

public sealed record SaveBillBody(
    DateOnly DocumentDate,
    Guid VendorId,
    Guid BranchId,
    string VendorInvoiceNumber,
    DateOnly VendorInvoiceDate,
    IReadOnlyList<SaveBillLine> Lines,
    string? CurrencyCode = null,
    decimal? ExchangeRate = null,
    Guid? PaymentTermId = null,
    DateOnly? DueDate = null,
    bool PricesIncludeTax = false,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

public sealed record BillFromReceiptsBody(DateOnly DocumentDate, IReadOnlyList<Guid> ReceiptIds, string VendorInvoiceNumber, DateOnly VendorInvoiceDate,
    decimal? ExchangeRate = null, DateOnly? DueDate = null);

/// <summary>Copy From an order: what was received and not billed (stock lines) and what remains of the other lines; or the given order lines.</summary>
public sealed record BillFromOrderBody(DateOnly DocumentDate, string VendorInvoiceNumber, DateOnly VendorInvoiceDate, IReadOnlyList<CopyLine>? Lines = null,
    decimal? ExchangeRate = null, DateOnly? DueDate = null);

/// <summary>
/// Vendor bills (SPEC §6 "فاتورة مورد بتتنسخ من الاستلام أو أمر الشراء"; services and expenses need no receipt): the vendor's invoice number (unique
/// per vendor) and date, the due date from the payment terms, lines copied from receipts or orders at the order's prices, taxes from the P8 engine
/// (input VAT, withholding per the vendor's profile, taxes that stay in the cost).
/// </summary>
public sealed class BillService(
    PurchasingDbContext db,
    PurchasingAccess access,
    PurchasingLookups lookups,
    PurchaseTaxes taxes,
    PurchasingProgress progress,
    IDocumentLinks links,
    IDocumentNumbering numbering)
{
    public async Task ApplyAsync(VendorBill doc, SaveBillBody r, CancellationToken ct)
    {
        await access.EnsureBranchAsync(r.BranchId, ct);
        var (company, branch) = await lookups.BranchAsync(r.BranchId, ct);
        var vendor = await lookups.VendorAsync(r.VendorId, ct);
        if (r.Lines is not { Count: > 0 } || r.Lines.Count > OrderService.MaxLines)
        {
            throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired);
        }

        if (string.IsNullOrWhiteSpace(r.VendorInvoiceNumber))
        {
            throw ApiException.Validation("vendorInvoiceNumber", "REQUIRED");
        }

        var receiptLineIds = r.Lines.Where(l => l.ReceiptLineId is not null).Select(l => l.ReceiptLineId!.Value).ToList();
        var receiptLines = await (from l in db.ReceiptLines.AsNoTracking()
                                  join g in db.Receipts.AsNoTracking() on l.DocumentId equals g.Id
                                  where receiptLineIds.Contains(l.Id)
                                  select new { Line = l, Receipt = g }).ToDictionaryAsync(x => x.Line.Id, ct);
        var orderLineIds = r.Lines.Where(l => l.OrderLineId is not null).Select(l => l.OrderLineId!.Value)
            .Concat(receiptLines.Values.Select(x => x.Line.OrderLineId)).Distinct().ToList();
        var orderLines = await (from l in db.OrderLines.AsNoTracking()
                                join o in db.Orders.AsNoTracking() on l.DocumentId equals o.Id
                                where orderLineIds.Contains(l.Id)
                                select new { Line = l, Order = o }).ToDictionaryAsync(x => x.Line.Id, ct);
        var currencies = receiptLines.Values.Select(x => x.Receipt.CurrencyCode).Concat(r.Lines.Where(l => l.OrderLineId is not null)
            .Select(l => orderLines.TryGetValue(l.OrderLineId!.Value, out var o) ? o.Order.CurrencyCode : null)).Where(c => c is not null).Distinct().ToList();
        if (currencies.Count > 1 || (currencies.Count == 1 && r.CurrencyCode is { } given && !string.Equals(given, currencies[0], StringComparison.OrdinalIgnoreCase)))
        {
            throw ApiException.BadRequest(PurchasingErrorCodes.CurrencyMismatch, details: new { currencies });
        }

        var (currency, rate) = await lookups.CurrencyAsync(company.Id, currencies.FirstOrDefault() ?? r.CurrencyCode ?? vendor.CurrencyCode, r.ExchangeRate, r.DocumentDate, ct);
        doc.CompanyId = company.Id;
        doc.BranchId = branch.Id;
        doc.VendorId = vendor.Id;
        doc.PartnerGroupId = vendor.PartnerGroupId;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = currency;
        doc.ExchangeRate = rate;
        doc.VendorInvoiceNumber = r.VendorInvoiceNumber.Trim().Length > 60 ? r.VendorInvoiceNumber.Trim()[..60] : r.VendorInvoiceNumber.Trim();
        doc.VendorInvoiceDate = r.VendorInvoiceDate;
        doc.PaymentTermId = r.PaymentTermId ?? vendor.VendorPaymentTermId;
        doc.DueDate = r.DueDate;
        doc.PricesIncludeTax = r.PricesIncludeTax;
        doc.Description = PurchasingText.Trim(r.Description, 500);
        doc.Reference = PurchasingText.Trim(r.Reference, 100);
        doc.Notes = PurchasingText.Trim(r.Notes, 2000);
        await EnsureUniqueInvoiceAsync(doc, ct);

        var items = await lookups.ItemsAsync(r.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value)
            .Concat(orderLines.Values.Where(x => x.Line.ItemId is not null).Select(x => x.Line.ItemId!.Value)), ct);
        var stored = doc.Lines.ToDictionary(l => l.Id);
        db.BillLines.RemoveRange(doc.Lines);
        doc.Lines = [];
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            if (l.DiscountPercent is < 0 or > 100)
            {
                throw ApiException.Validation(Field("discountPercent"), "OUT_OF_RANGE");
            }

            var previous = l.Id is { } keep && stored.TryGetValue(keep, out var old) ? old : null;
            var line = new VendorBillLine
            {
                Id = previous?.Id ?? NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, Quantity = l.Quantity, DiscountPercent = l.DiscountPercent, NoWithholding = l.NoWithholding,
                WithholdingTaxCodeId = l.WithholdingTaxCodeId, TaxCodeIds = DocumentLines.Codes(l.TaxCodeIds), CostCenterId = l.CostCenterId, ProjectId = l.ProjectId,
                Description = PurchasingText.Trim(l.Description, 300), AccountId = l.AccountId, TaxCategoryId = l.TaxCategoryId,
            };
            if (l.ReceiptLineId is { } receiptLineId)
            {
                if (!receiptLines.TryGetValue(receiptLineId, out var source) || source.Receipt.Status != DocumentStatus.Posted || source.Receipt.ReversalOfId is not null
                    || source.Receipt.VendorId != vendor.Id || source.Receipt.CompanyId != company.Id)
                {
                    throw ApiException.Validation(Field("receiptLineId"), PurchasingErrorCodes.LineNotFound);
                }

                var orderLine = orderLines[source.Line.OrderLineId].Line;
                line.Kind = BillLineKind.Receipt;
                line.ReceiptId = source.Receipt.Id;
                line.ReceiptLineId = source.Line.Id;
                line.OrderId = source.Receipt.OrderId;
                line.OrderLineId = orderLine.Id;
                line.OrderRootLineId = orderLine.RootLineId;
                line.ItemId = orderLine.ItemId;
                line.UnitId = orderLine.UnitId;
                line.IsStock = source.Line.IsStock;
                line.AccountId ??= orderLine.AccountId;
                line.Description ??= orderLine.Description;
                line.DiscountPercent ??= orderLine.DiscountPercent;
                line.TaxCategoryId ??= orderLine.TaxCategoryId;
                line.TaxCodeIds ??= orderLine.TaxCodeIds;
                line.CostCenterId ??= orderLine.CostCenterId;
                line.UnitPrice = await access.WritablePriceAsync(l.UnitPrice, previous?.UnitPrice, Field("unitPrice"), ct) ?? orderLine.UnitPrice;
            }
            else if (l.OrderLineId is { } orderLineId)
            {
                if (!orderLines.TryGetValue(orderLineId, out var source) || source.Order.Status != DocumentStatus.Posted || source.Order.ReversalOfId is not null
                    || source.Order.VendorId != vendor.Id || source.Order.CompanyId != company.Id)
                {
                    throw ApiException.Validation(Field("orderLineId"), PurchasingErrorCodes.LineNotFound);
                }

                var orderLine = source.Line;
                line.Kind = BillLineKind.Order;
                line.OrderId = source.Order.Id;
                line.OrderLineId = orderLine.Id;
                line.OrderRootLineId = orderLine.RootLineId;
                line.ItemId = orderLine.ItemId;
                line.UnitId = orderLine.UnitId;
                line.IsStock = orderLine.IsStock;
                line.AccountId ??= orderLine.AccountId;
                line.Description ??= orderLine.Description;
                line.DiscountPercent ??= orderLine.DiscountPercent;
                line.TaxCategoryId ??= orderLine.TaxCategoryId;
                line.TaxCodeIds ??= orderLine.TaxCodeIds;
                line.CostCenterId ??= orderLine.CostCenterId;
                line.UnitPrice = await access.WritablePriceAsync(l.UnitPrice, previous?.UnitPrice, Field("unitPrice"), ct) ?? orderLine.UnitPrice;
            }
            else
            {
                var item = l.ItemId is { } itemId ? PurchasingLookups.Purchasable(items, itemId, Field("itemId")) : null;
                if (item?.IsStockable == true)
                {
                    // Stock comes in through a receipt (GRNI): an expense line cannot buy it.
                    throw ApiException.Validation(Field("itemId"), PurchasingErrorCodes.LineNotFound);
                }

                if (item is null && line.Description is null)
                {
                    throw ApiException.Validation(Field("description"), "REQUIRED");
                }

                line.Kind = BillLineKind.Expense;
                line.ItemId = item?.Id;
                line.UnitId = PurchasingLookups.Unit(item, l.UnitId, l.Quantity, Field("unitId")).UnitId;
                line.TaxCategoryId ??= item?.TaxCategoryId;
                line.UnitPrice = await access.WritablePriceAsync(l.UnitPrice, previous?.UnitPrice, Field("unitPrice"), ct)
                                 ?? throw ApiException.Validation(Field("unitPrice"), "REQUIRED");
            }

            if (line.UnitPrice < 0)
            {
                throw ApiException.Validation(Field("unitPrice"), PurchasingErrorCodes.InvalidPrice);
            }

            if (line.AccountId is { } accountId)
            {
                await lookups.AccountAsync(accountId, company.Id, ct, Field("accountId"));
            }

            var unitItem = line.ItemId is { } id ? items.GetValueOrDefault(id) : null;
            line.BaseQuantity = unitItem is null ? l.Quantity : UnitConversion.ToBase(l.Quantity, unitItem.Unit(line.UnitId)?.Factor ?? 1m, unitItem.BaseUnit.Decimals);
            doc.Lines.Add(line);
            db.BillLines.Add(line);
        }

        doc.OrderId = doc.Lines.FirstOrDefault(l => l.OrderId is not null)?.OrderId;
        await CalculateAsync(doc, items, ct);
        await links.ClearLineLinksAsync(doc.Id, ct);
        // Receipt lines count what bills take of them (Core links); order lines billed directly are counted from the bills themselves, so an
        // order line's links stay its receipts'.
        foreach (var line in doc.Lines.Where(l => l.ReceiptLineId is not null))
        {
            links.LinkLine(PurchasingDocumentTypes.Receipt, line.ReceiptId!.Value, line.ReceiptLineId!.Value, doc.TypeKey, doc.Id, line.Id, line.BaseQuantity);
        }

        foreach (var receipt in doc.Lines.Where(l => l.ReceiptId is not null).Select(l => l.ReceiptId!.Value).Distinct())
        {
            links.Link(PurchasingDocumentTypes.Receipt, receipt, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
        }

        foreach (var order in doc.Lines.Where(l => l.ReceiptId is null && l.OrderId is not null).Select(l => l.OrderId!.Value).Distinct())
        {
            links.Link(PurchasingDocumentTypes.Order, order, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
        }
    }

    /// <summary>A vendor invoice is billed once: its number is unique per vendor among the bills that are not cancelled.</summary>
    public async Task EnsureUniqueInvoiceAsync(VendorBill doc, CancellationToken ct)
    {
        var number = doc.VendorInvoiceNumber;
        var duplicate = await db.Bills.AsNoTracking()
            .Where(b => b.VendorId == doc.VendorId && b.VendorInvoiceNumber == number && b.Id != doc.Id && b.Status != DocumentStatus.Cancelled && b.ReversalOfId == null)
            .Select(b => b.Number ?? b.DraftReference).FirstOrDefaultAsync(ct);
        if (duplicate is not null)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.DuplicateVendorInvoice, details: new { vendorInvoiceNumber = number, bill = duplicate });
        }
    }

    /// <summary>Taxes, line nets and totals in the bill currency (the payable after withholding), and the total in base currency.</summary>
    public async Task<TaxDocumentResult> CalculateAsync(VendorBill doc, IReadOnlyDictionary<Guid, ItemInfo> items, CancellationToken ct)
    {
        var (result, taxed) = await taxes.CalculateAsync(doc.CompanyId, doc.BranchId, doc.DocumentDate, doc.CurrencyCode, doc.VendorId, doc.PricesIncludeTax,
            doc.Lines.Select(l => new TaxableLine(l.Id.ToString(), l.Quantity, l.UnitPrice, l.DiscountPercent, l.TaxCategoryId, DocumentLines.Codes(l.TaxCodeIds),
                l.WithholdingTaxCodeId, l.NoWithholding, l.ItemId is { } id && items.TryGetValue(id, out var item) ? item.GroupId : null, !l.IsStock)).ToList(), true, ct);
        foreach (var l in doc.Lines)
        {
            var t = taxed[l.Id.ToString()];
            l.NetAmount = t.Net;
            l.TaxAmount = t.Tax;
            l.NonRecoverableTax = t.NonRecoverable;
            l.WithholdingAmount = t.Withholding;
        }

        doc.NetTotal = result.NetTotal;
        doc.TaxTotal = result.TaxTotal;
        doc.NonRecoverableTax = doc.Lines.Sum(l => l.NonRecoverableTax);
        doc.WithholdingTotal = result.WithholdingTotal;
        doc.Total = result.Total;
        doc.Payable = result.Payable;
        var decimals = await lookups.DecimalsAsync(await lookups.BaseCurrencyAsync(doc.CompanyId, ct), ct);
        doc.TotalBase = FxMath.ToBase(doc.Payable, doc.ExchangeRate, decimals);
        return result;
    }

    /// <summary>A bill draft from posted receipts of one vendor and currency: what of each line is not billed yet (nor returned before it was billed).</summary>
    public async Task<VendorBill> FromReceiptsAsync(BillFromReceiptsBody r, CancellationToken ct)
    {
        if (r.ReceiptIds is not { Count: > 0 })
        {
            throw ApiException.Validation("receiptIds", "REQUIRED");
        }

        var receipts = await (await access.FilterAsync(db.Receipts.AsNoTracking().Include(x => x.Lines), ct)).Where(x => r.ReceiptIds.Contains(x.Id)).ToListAsync(ct);
        if (receipts.Count != r.ReceiptIds.Distinct().Count())
        {
            throw ApiException.NotFound();
        }

        foreach (var receipt in receipts)
        {
            RequestService.EnsureReleased(receipt);
        }

        if (receipts.Select(x => (x.VendorId, x.CurrencyCode, x.CompanyId)).Distinct().Count() > 1)
        {
            throw ApiException.BadRequest(PurchasingErrorCodes.VendorMismatch);
        }

        var lines = receipts.SelectMany(x => x.Lines).OrderBy(l => receipts.FindIndex(x => x.Id == l.DocumentId)).ThenBy(l => l.LineNo).ToList();
        var billable = await BillableAsync(lines, null, ct);
        var body = lines.Where(l => billable[l.Id] > 0)
            .Select(l => new SaveBillLine(l.BaseQuantity == 0 ? 0 : Math.Round(billable[l.Id] * l.Quantity / l.BaseQuantity, UnitConversion.QuantityDecimals, MidpointRounding.AwayFromZero),
                ReceiptLineId: l.Id)).ToList();
        if (body.Count == 0)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.NothingRemaining);
        }

        var first = receipts[0];
        var doc = new VendorBill { TypeKey = PurchasingDocumentTypes.Bill };
        await ApplyAsync(doc, new SaveBillBody(r.DocumentDate, first.VendorId, first.BranchId, r.VendorInvoiceNumber, r.VendorInvoiceDate, body, first.CurrencyCode, r.ExchangeRate,
            DueDate: r.DueDate, Reference: string.Join(", ", receipts.Select(x => x.Number))), ct);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Bills.Add(doc);
        return doc;
    }

    /// <summary>What bills that are not cancelled (drafts included) took of order lines, by their first version's line.</summary>
    public async Task<IReadOnlyDictionary<Guid, decimal>> BilledAsync(IReadOnlyCollection<Guid> rootLineIds, Guid? excluding, CancellationToken ct)
    {
        var ids = rootLineIds.ToList();
        return await (from l in db.BillLines.AsNoTracking()
                      join b in db.Bills.AsNoTracking() on l.DocumentId equals b.Id
                      where l.OrderRootLineId != null && ids.Contains(l.OrderRootLineId.Value) && b.Status != DocumentStatus.Cancelled && b.ReversalOfId == null && b.Id != excluding
                      group l by l.OrderRootLineId!.Value into g
                      select new { g.Key, Quantity = g.Sum(x => x.BaseQuantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
    }

    /// <summary>What may still be billed of receipt lines (base units): received − billed (drafts included) − returned before billing.</summary>
    public async Task<IReadOnlyDictionary<Guid, decimal>> BillableAsync(IReadOnlyList<GoodsReceiptLine> lines, Guid? excluding, CancellationToken ct)
    {
        var taken = await links.TakenQuantitiesAsync(PurchasingDocumentTypes.Receipt, lines.Select(l => l.Id).ToList(), excluding, ct);
        var state = await progress.ReceiptLinesAsync(lines.Select(l => l.Id).ToList(), excluding, ct);
        return lines.ToDictionary(l => l.Id, l => ReturnRules.Billable(l.BaseQuantity, taken.GetValueOrDefault(l.Id), (state.GetValueOrDefault(l.Id) ?? ReceiptLineProgress.None).ReturnedUnbilled));
    }

    /// <summary>
    /// A bill draft from a released order: its posted receipts' unbilled lines (stock and received services) and what remains of the lines that are
    /// not stock; with <see cref="BillFromOrderBody.Lines"/>, those order lines as they are (goods billed before they arrive hold the bill until received).
    /// </summary>
    public async Task<VendorBill> FromOrderAsync(PurchaseOrder order, BillFromOrderBody r, CancellationToken ct)
    {
        RequestService.EnsureReleased(order);
        var body = new List<SaveBillLine>();
        if (r.Lines is null)
        {
            var receiptLines = await (from l in db.ReceiptLines.AsNoTracking()
                                      join g in db.Receipts.AsNoTracking() on l.DocumentId equals g.Id
                                      where g.RootOrderId == order.RootOrderId && g.Status == DocumentStatus.Posted && g.ReversalOfId == null
                                      orderby g.DocumentDate, l.LineNo
                                      select l).ToListAsync(ct);
            var billable = await BillableAsync(receiptLines, null, ct);
            body.AddRange(receiptLines.Where(l => billable[l.Id] > 0).Select(l => new SaveBillLine(
                l.BaseQuantity == 0 ? 0 : Math.Round(billable[l.Id] * l.Quantity / l.BaseQuantity, UnitConversion.QuantityDecimals, MidpointRounding.AwayFromZero), ReceiptLineId: l.Id)));
            var received = receiptLines.Select(l => l.OrderRootLineId).ToHashSet();
            var taken = await BilledAsync(order.Lines.Select(l => l.RootLineId).ToList(), null, ct);
            foreach (var l in order.Lines.Where(l => !l.IsStock && !received.Contains(l.RootLineId)).OrderBy(l => l.LineNo))
            {
                var left = QuantityChain.Remaining(l.BaseQuantity, taken.GetValueOrDefault(l.RootLineId));
                if (left > 0)
                {
                    body.Add(new SaveBillLine(l.BaseQuantity == 0 ? 0 : Math.Round(left * l.Quantity / l.BaseQuantity, UnitConversion.QuantityDecimals, MidpointRounding.AwayFromZero),
                        OrderLineId: l.Id));
                }
            }
        }
        else
        {
            foreach (var c in r.Lines)
            {
                var l = order.Lines.FirstOrDefault(x => x.Id == c.LineId) ?? throw ApiException.Validation("lines", PurchasingErrorCodes.LineNotFound);
                body.Add(new SaveBillLine(c.Quantity > 0 ? c.Quantity : l.Quantity, OrderLineId: l.Id));
            }
        }

        if (body.Count == 0)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.NothingRemaining);
        }

        var doc = new VendorBill { TypeKey = PurchasingDocumentTypes.Bill };
        await ApplyAsync(doc, new SaveBillBody(r.DocumentDate, order.VendorId, order.BranchId, r.VendorInvoiceNumber, r.VendorInvoiceDate, body, order.CurrencyCode, r.ExchangeRate,
            order.PaymentTermId, r.DueDate, order.PricesIncludeTax, order.Description, order.Number), ct);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Bills.Add(doc);
        return doc;
    }
}

/// <summary>
/// Posting and cancelling bills (ADR 0013, the P11 accounting table). One entry: GRNI for the receipt value of what was received (the rest of a
/// line billed before it arrived stays in GRNI at the bill's value), the price difference to the stock as a late cost (the stock ledger moves the
/// part already sold to COGS; the FX part to the realized FX accounts when the company says so), the expense lines, input VAT and withholding
/// (P8), against the vendor's payable item (P6, due from the vendor invoice date by the terms). Then the three-way match; a difference above the
/// tolerances puts the bill on payment hold.
/// </summary>
public sealed class BillPosting(
    PurchasingDbContext db,
    BillService bills,
    PurchasingLookups lookups,
    PurchasingProgress progress,
    PurchasingSettingsService settings,
    IJournalPoster poster,
    IPartnerLedger partnerLedger,
    IPaymentHolds holds,
    IStockLedger stock,
    ITaxLedger taxLedger,
    PurchasingAlerts alerts,
    TimeProvider time)
{
    public async Task PostAsync(VendorBill doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        if (doc.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired);
        }

        await bills.EnsureUniqueInvoiceAsync(doc, ct);
        var baseCurrency = await lookups.BaseCurrencyAsync(doc.CompanyId, ct);
        var decimals = await lookups.DecimalsAsync(baseCurrency, ct);
        var rate = doc.CurrencyCode == baseCurrency ? 1m : doc.ExchangeRate;
        var items = await lookups.ItemsAsync(doc.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var result = await bills.CalculateAsync(doc, items, ct);
        var companySettings = await settings.GetAsync(doc.CompanyId, ct);
        var fxToGainLoss = companySettings.BillFxDifference == BillFxTreatment.FxGainLoss;

        // What the receipts still hold in GRNI, line by line (lines of this bill take it in turn).
        var receiptLineIds = doc.Lines.Where(l => l.ReceiptLineId is not null).Select(l => l.ReceiptLineId!.Value).Distinct().ToList();
        var receiptRows = await (from l in db.ReceiptLines.AsNoTracking()
                                 join g in db.Receipts.AsNoTracking() on l.DocumentId equals g.Id
                                 where receiptLineIds.Contains(l.Id)
                                 select new { Line = l, Receipt = g }).ToDictionaryAsync(x => x.Line.Id, ct);
        var receiptState = await progress.ReceiptLinesAsync(receiptLineIds, doc.Id, ct);
        var open = receiptLineIds.ToDictionary(id => id, id =>
        {
            var row = receiptRows[id];
            var s = receiptState.GetValueOrDefault(id) ?? ReceiptLineProgress.None;
            return (Quantity: row.Line.BaseQuantity - s.Billed - s.ReturnedUnbilled, Value: row.Line.ValueBase - s.GrniCleared - s.ReturnedUnbilledCost);
        });
        if (receiptRows.Values.FirstOrDefault(x => x.Receipt.DocumentDate > doc.DocumentDate) is { } later)
        {
            throw ApiException.Validation("documentDate", "BEFORE_RECEIPT");
        }

        var journal = new List<JournalLineRequest>();
        var adjustments = new List<CostAdjustmentLine>();
        JournalLineRequest Line(Guid account, decimal amount, decimal amountBase, string? description, Guid? costCenter = null, Guid? project = null, string? reference = null) => new()
        {
            AccountId = account, BranchId = doc.BranchId, Debit = amount >= 0 ? amount : 0, Credit = amount < 0 ? -amount : 0, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate,
            DebitBase = amountBase >= 0 ? amountBase : null, CreditBase = amountBase < 0 ? -amountBase : null, Description = description ?? doc.Description ?? Title(doc),
            CostCenterId = costCenter, ProjectId = project, PartnerId = doc.VendorId, Reference = reference ?? doc.VendorInvoiceNumber,
        };

        // GRNI is cleared in base currency: the receipts credited it at their own rates.
        JournalLineRequest BaseLine(Guid account, decimal amountBase, string? description, string? reference = null) => new()
        {
            AccountId = account, BranchId = doc.BranchId, Debit = amountBase >= 0 ? amountBase : 0, Credit = amountBase < 0 ? -amountBase : 0, CurrencyCode = baseCurrency,
            ExchangeRate = 1m, Description = description ?? doc.Description ?? Title(doc), PartnerId = doc.VendorId, Reference = reference ?? doc.VendorInvoiceNumber,
        };

        foreach (var l in doc.Lines.OrderBy(x => x.LineNo))
        {
            var group = l.ItemId is { } itemId && items.TryGetValue(itemId, out var item) ? item.GroupId : null;
            var document = l.NetAmount + l.NonRecoverableTax;
            l.NetBase = FxMath.ToBase(document, rate, decimals);
            l.GrniBase = l.ExcessBase = l.PriceDifferenceBase = l.FxDifferenceBase = l.MatchedBaseQuantity = 0;
            var grniAccount = await lookups.PurposeAsync(doc.CompanyId, PostingPurposes.GoodsReceivedNotInvoiced, group, doc.PartnerGroupId, ct);
            if (l.Kind == BillLineKind.Receipt && l.IsStock)
            {
                var row = receiptRows[l.ReceiptLineId!.Value];
                var (quantity, value) = open[row.Line.Id];
                var split = BillMath.Split(l.NetBase, l.BaseQuantity, quantity, value, document, rate, row.Receipt.ExchangeRate, fxToGainLoss, decimals);
                open[row.Line.Id] = (quantity - split.MatchedQuantity, value - split.Grni);
                l.MatchedBaseQuantity = split.MatchedQuantity;
                l.GrniBase = split.Grni;
                l.ExcessBase = split.Excess;
                l.PriceDifferenceBase = split.Adjustment;
                l.FxDifferenceBase = split.Fx;
                // GRNI cleared at the receipt's value (and the bill's value of anything billed before it arrived), the difference to the stock.
                journal.Add(BaseLine(grniAccount, split.Grni + split.Excess, l.Description, row.Receipt.Number));
                if (split.Adjustment != 0)
                {
                    adjustments.Add(new CostAdjustmentLine
                    {
                        Key = l.Id.ToString(), ReceiptSourceType = PurchasingDocumentTypes.Receipt, ReceiptSourceId = row.Receipt.Id, ReceiptLineKey = row.Line.Id.ToString(),
                        Amount = split.Adjustment, Description = $"فرق سعر {doc.Number} | Price difference {doc.Number}",
                    });
                }

                if (fxToGainLoss && split.Fx != 0)
                {
                    var purpose = split.Fx > 0 ? PostingPurposes.FxRealizedLoss : PostingPurposes.FxRealizedGain;
                    var account = await lookups.PurposeAsync(doc.CompanyId, purpose, null, null, ct);
                    journal.Add(new JournalLineRequest
                    {
                        AccountId = account, BranchId = doc.BranchId, CurrencyCode = baseCurrency, ExchangeRate = 1m,
                        Debit = split.Fx > 0 ? split.Fx : 0, Credit = split.Fx < 0 ? -split.Fx : 0,
                        Description = $"فروق عملة فاتورة {doc.Number} | FX difference, bill {doc.Number}", PartnerId = doc.VendorId,
                    });
                }
            }
            else if (l.IsStock)
            {
                // Goods billed before they arrive: GRNI at the bill's value until the receipt credits it.
                l.ExcessBase = l.NetBase;
                journal.Add(BaseLine(grniAccount, l.NetBase, l.Description));
            }
            else
            {
                var account = await lookups.ExpenseAccountAsync(doc.CompanyId, l.AccountId, group, doc.PartnerGroupId, ct);
                journal.Add(Line(account, document, l.NetBase, l.Description, l.CostCenterId, l.ProjectId));
            }
        }

        // Input VAT and withholding (P8): the register's lines.
        var tax = result.Taxes.Count == 0 ? null : await taxLedger.PrepareAsync(new TaxPostingRequest
        {
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, Direction = TaxDirection.Input, Kind = TaxDocumentKind.Invoice, SourceType = doc.TypeKey, SourceId = doc.Id,
            SourceNumber = doc.Number, Date = doc.DocumentDate, DocumentDate = doc.VendorInvoiceDate, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate, PartnerId = doc.VendorId,
            PartnerGroupId = doc.PartnerGroupId, Reference = doc.VendorInvoiceNumber,
            Lines = TaxPostingLine.From(result, doc.Lines.Any(l => l.IsStock) ? TaxSupplyKind.Goods : TaxSupplyKind.Services),
        }, ct);
        journal.AddRange(tax?.JournalLines ?? []);

        PreparedStockPosting? late = null;
        if (adjustments.Count > 0)
        {
            late = await stock.PrepareCostAdjustmentAsync(new CostAdjustmentRequest
            {
                CompanyId = doc.CompanyId, BranchId = doc.BranchId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number,
                Description = Title(doc), Lines = adjustments,
            }, ct);
            journal.AddRange(late.JournalLines);
        }

        var (payable, payableBase) = await PostWithVendorAsync(doc.CompanyId, doc.BranchId, doc.TypeKey, doc.Id, doc.Number, doc.DocumentDate, doc.VendorInvoiceDate,
            doc.CurrencyCode, rate, doc.VendorId, PartnerEntryKind.Invoice, doc.DueDate, doc.PaymentTermId, doc.VendorInvoiceNumber, Title(doc), doc.Description, journal,
            baseCurrency, doc.Payable, ct);
        doc.Payable = payable;
        doc.Total = payable + doc.WithholdingTotal;
        doc.TotalBase = payableBase;
        if (late is not null)
        {
            await stock.RecordAsync(late, ct);
        }

        if (tax is not null)
        {
            await taxLedger.RecordAsync(tax, ct);
        }

        await MatchAsync(doc, items, rate, decimals, ct);
    }

    /// <summary>
    /// Posts the entry with the vendor's control line (P6 open item, debit-positive amounts) as the balancing line: its base amount is what the
    /// other lines leave; its document amount what the document-currency lines leave when the entry is all in one currency (so it balances in it
    /// too), else <paramref name="documentAmount"/> (the document's payable, debit-positive for the vendor: negative for a bill).
    /// </summary>
    public async Task<(decimal Amount, decimal AmountBase)> PostWithVendorAsync(Guid companyId, Guid branchId, string sourceType, Guid sourceId, string? number, DateOnly date,
        DateOnly documentDate, string currency, decimal rate, Guid vendorId, PartnerEntryKind kind, DateOnly? dueDate, Guid? paymentTermId, string? reference, string description,
        string? lineDescription, List<JournalLineRequest> journal, string baseCurrency, decimal documentAmount, CancellationToken ct)
    {
        decimal BaseOf(JournalLineRequest l) => (l.DebitBase ?? (l.CurrencyCode is null || l.CurrencyCode == baseCurrency || rate == 1m ? l.Debit : FxMath.ToBase(l.Debit, rate)))
                                               - (l.CreditBase ?? (l.CurrencyCode is null || l.CurrencyCode == baseCurrency || rate == 1m ? l.Credit : FxMath.ToBase(l.Credit, rate)));
        var netBase = journal.Sum(BaseOf);
        var allDocument = journal.All(l => (l.CurrencyCode ?? currency) == currency);
        var netDocument = currency == baseCurrency ? netBase
            : allDocument ? journal.Sum(l => l.Debit - l.Credit)
            : Math.Sign(netBase) * Math.Abs(documentAmount);
        var debit = netDocument < 0;
        var item = new PartnerItemRequest
        {
            CompanyId = companyId, BranchId = branchId, PartnerId = vendorId, Role = PartnerRole.Vendor, Kind = kind, SourceType = sourceType, SourceId = sourceId,
            SourceNumber = number, Date = date, DocumentDate = documentDate, DueDate = dueDate, PaymentTermId = paymentTermId, CurrencyCode = currency, ExchangeRate = rate,
            Debit = debit ? -netDocument : 0, Credit = debit ? 0 : netDocument, AmountBase = Math.Abs(netBase), Description = lineDescription ?? description, Reference = reference,
        };
        var prepared = await partnerLedger.PrepareAsync(item, ct);
        journal.Add(prepared.Line);
        await poster.PostAsync(new JournalRequest
        {
            CompanyId = companyId, Date = date, SourceType = sourceType, SourceId = sourceId, SourceNumber = number, Description = description, Reference = reference,
            CurrencyCode = currency, ExchangeRate = rate, Origin = JournalOrigin.System, Lines = journal,
        }, ct);
        await partnerLedger.RecordAsync([prepared.Item], ct);
        return (Math.Abs(netDocument), Math.Abs(netBase));
    }

    /// <summary>The three-way match per order line: billed against received (or ordered) and the bill's price against the order's; exceptions hold the bill.</summary>
    private async Task MatchAsync(VendorBill doc, IReadOnlyDictionary<Guid, ItemInfo> items, decimal rate, int decimals, CancellationToken ct)
    {
        var matched = doc.Lines.Where(l => l.OrderRootLineId is not null).ToList();
        if (matched.Count == 0)
        {
            doc.MatchStatus = MatchStatus.NotApplicable;
            return;
        }

        var rootIds = matched.Select(l => l.OrderRootLineId!.Value).Distinct().ToList();
        var state = await progress.OrderLinesAsync(rootIds, doc.Id, ct);
        var orderLines = await (from l in db.OrderLines.AsNoTracking()
                                join o in db.Orders.AsNoTracking() on l.DocumentId equals o.Id
                                where rootIds.Contains(l.RootLineId) && (o.Status == DocumentStatus.Posted || o.Status == DocumentStatus.Cancelled) && o.ReversalOfId == null
                                orderby o.Revision descending
                                select new { Line = l, o.Status }).ToListAsync(ct);
        var tolerances = await settings.TolerancesForAsync(doc.CompanyId, doc.VendorId, items.Keys.ToList(), ct);
        var exceptions = new List<BillMatchException>();
        foreach (var group in matched.GroupBy(l => l.OrderRootLineId!.Value))
        {
            var orderLine = (orderLines.FirstOrDefault(x => x.Line.RootLineId == group.Key && x.Status == DocumentStatus.Posted) ?? orderLines.First(x => x.Line.RootLineId == group.Key)).Line;
            var p = state.GetValueOrDefault(group.Key) ?? LineProgress.None;
            var billing = group.Sum(l => l.BaseQuantity);
            var billPrice = billing == 0 ? 0 : group.Sum(l => l.NetAmount) / billing;
            var orderPrice = orderLine.BaseQuantity == 0 ? 0 : orderLine.NetAmount / orderLine.BaseQuantity;
            foreach (var m in ThreeWayMatch.Check(new MatchInput(group.First().Id, orderLine.IsStock, orderLine.BaseQuantity - p.Closed, p.NetReceived, p.Billed, billing, orderPrice,
                         billPrice, rate, tolerances(orderLine.ItemId), decimals)))
            {
                exceptions.Add(new BillMatchException
                {
                    BillId = doc.Id, BillLineId = m.LineId, Kind = m.Kind, Expected = m.Expected, Actual = m.Actual, DifferencePercent = m.DifferencePercent,
                    DifferenceBase = m.DifferenceBase, TolerancePercent = m.TolerancePercent, ToleranceAmount = m.ToleranceAmount,
                });
            }
        }

        doc.MatchStatus = exceptions.Count == 0 ? MatchStatus.Matched : MatchStatus.Exceptions;
        if (exceptions.Count == 0)
        {
            return;
        }

        db.MatchExceptions.AddRange(exceptions);
        var reason = string.Join("; ", exceptions.Select(e => e.Kind == MatchExceptionKind.Quantity
            ? $"كمية فوق المستلم | billed above received ({e.Actual:0.######} > {e.Expected:0.######})"
            : $"سعر فوق أمر الشراء | price above the order ({e.DifferencePercent:0.##}%)"));
        db.Holds.Add(new BillHold
        {
            BillId = doc.Id, CompanyId = doc.CompanyId, BranchId = doc.BranchId, VendorId = doc.VendorId, Reason = reason.Length > 500 ? reason[..500] : reason, Status = HoldStatus.Active,
            PlacedAt = time.GetUtcNow(),
        });
        await holds.PlaceAsync(doc.TypeKey, doc.Id, reason.Length > 500 ? reason[..500] : reason, ct);
        await alerts.HoldPlacedAsync(doc, reason.Length > 500 ? reason[..500] : reason, ct);
    }

    /// <summary>Cancellation: the vendor item and the entry mirrored (a paid bill must be unpaid first), the late costs and the tax rows reversed, the hold ended.</summary>
    private async Task ReverseAsync(VendorBill reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Bills.AsNoTracking().FirstAsync(b => b.Id == originalId, ct);
        reversal.TotalBase = original.TotalBase;
        reversal.Payable = original.Payable;
        reversal.Total = original.Total;
        var description = $"إلغاء {original.Number} | Reversal of {original.Number}";
        await partnerLedger.ReverseAsync(new PartnerReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number, Description = description, ReverseJournal = true,
        }, ct);
        await stock.ReverseAsync(new StockReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number,
        }, ct);
        await taxLedger.ReverseAsync(new TaxReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number,
        }, ct);
        foreach (var hold in await db.Holds.Where(h => h.BillId == original.Id && h.Status == HoldStatus.Active).ToListAsync(ct))
        {
            hold.Status = HoldStatus.Released;
            hold.ReleasedAt = time.GetUtcNow();
            hold.ReleaseReason = description;
        }

        await holds.ReleaseAsync(original.TypeKey, original.Id, description, ct);
    }

    public static string Title(VendorBill doc) => $"فاتورة مورد {doc.DisplayNumber} ({doc.VendorInvoiceNumber}) | Vendor bill {doc.DisplayNumber} ({doc.VendorInvoiceNumber})";
}
