using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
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

public sealed record SaveLandedCostCharge(string Description, decimal Amount, ChargeKind Kind = ChargeKind.Freight, Guid? TaxCategoryId = null, IReadOnlyList<Guid>? TaxCodeIds = null,
    bool NoWithholding = false, Guid? Id = null);

/// <summary>A receipt line the cost goes to; <see cref="ManualAmount"/> (document currency) with the manual method.</summary>
public sealed record SaveLandedCostTarget(Guid ReceiptLineId, decimal? ManualAmount = null);

public sealed record SaveLandedCostBody(
    DateOnly DocumentDate,
    Guid VendorId,
    Guid BranchId,
    string VendorInvoiceNumber,
    DateOnly VendorInvoiceDate,
    AllocationMethod Method,
    IReadOnlyList<SaveLandedCostCharge> Charges,
    IReadOnlyList<SaveLandedCostTarget> Targets,
    string? CurrencyCode = null,
    decimal? ExchangeRate = null,
    Guid? PaymentTermId = null,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

/// <summary>
/// Basic landed cost (SPEC §5.4, §6; P24 extends it): a freight, customs or insurance bill of any vendor with its own taxes, allocated to receipt
/// lines by value, quantity, weight, volume (P9 item weight and volume) or by hand. The allocation adds up to the charges exactly.
/// </summary>
public sealed class LandedCostService(PurchasingDbContext db, PurchasingAccess access, PurchasingLookups lookups, PurchaseTaxes taxes, IDocumentLinks links)
{
    public async Task ApplyAsync(LandedCost doc, SaveLandedCostBody r, CancellationToken ct)
    {
        await access.EnsureBranchAsync(r.BranchId, ct);
        var (company, branch) = await lookups.BranchAsync(r.BranchId, ct);
        var vendor = await lookups.VendorAsync(r.VendorId, ct);
        if (r.Charges is not { Count: > 0 } || r.Charges.Count > OrderService.MaxLines)
        {
            throw ApiException.Validation("charges", PurchasingErrorCodes.LinesRequired);
        }

        if (r.Targets is not { Count: > 0 } || r.Targets.Count > OrderService.MaxLines)
        {
            throw ApiException.Validation("targets", PurchasingErrorCodes.TargetsRequired);
        }

        if (string.IsNullOrWhiteSpace(r.VendorInvoiceNumber))
        {
            throw ApiException.Validation("vendorInvoiceNumber", "REQUIRED");
        }

        var (currency, rate) = await lookups.CurrencyAsync(company.Id, r.CurrencyCode ?? vendor.CurrencyCode, r.ExchangeRate, r.DocumentDate, ct);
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
        doc.Method = r.Method;
        doc.Description = PurchasingText.Trim(r.Description, 500);
        doc.Reference = PurchasingText.Trim(r.Reference, 100);
        doc.Notes = PurchasingText.Trim(r.Notes, 2000);
        var number = doc.VendorInvoiceNumber;
        if (await db.LandedCosts.AnyAsync(x => x.VendorId == doc.VendorId && x.VendorInvoiceNumber == number && x.Id != doc.Id && x.Status != DocumentStatus.Cancelled
                                               && x.ReversalOfId == null, ct))
        {
            throw ApiException.Conflict(PurchasingErrorCodes.DuplicateVendorInvoice, details: new { vendorInvoiceNumber = number });
        }

        db.LandedCostCharges.RemoveRange(doc.Charges);
        db.LandedCostTargets.RemoveRange(doc.Targets);
        doc.Charges = [];
        doc.Targets = [];
        for (var i = 0; i < r.Charges.Count; i++)
        {
            var c = r.Charges[i];
            if (c.Amount <= 0 || string.IsNullOrWhiteSpace(c.Description))
            {
                throw ApiException.Validation($"charges[{i}].amount", "MUST_BE_POSITIVE");
            }

            var charge = new LandedCostCharge
            {
                DocumentId = doc.Id, LineNo = i + 1, Kind = c.Kind, Description = c.Description.Trim().Length > 300 ? c.Description.Trim()[..300] : c.Description.Trim(),
                Amount = c.Amount, TaxCategoryId = c.TaxCategoryId, TaxCodeIds = DocumentLines.Codes(c.TaxCodeIds), NoWithholding = c.NoWithholding,
            };
            doc.Charges.Add(charge);
            db.LandedCostCharges.Add(charge);
        }

        var receiptLineIds = r.Targets.Select(t => t.ReceiptLineId).Distinct().ToList();
        if (receiptLineIds.Count != r.Targets.Count)
        {
            throw ApiException.Validation("targets", "DUPLICATE_LINE");
        }

        var rows = await (from l in db.ReceiptLines.AsNoTracking()
                          join g in db.Receipts.AsNoTracking() on l.DocumentId equals g.Id
                          where receiptLineIds.Contains(l.Id)
                          select new { Line = l, Receipt = g }).ToDictionaryAsync(x => x.Line.Id, ct);
        var items = await lookups.ItemsAsync(rows.Values.Where(x => x.Line.ItemId is not null).Select(x => x.Line.ItemId!.Value), ct);
        for (var i = 0; i < r.Targets.Count; i++)
        {
            var t = r.Targets[i];
            if (!rows.TryGetValue(t.ReceiptLineId, out var row) || row.Receipt.Status != DocumentStatus.Posted || row.Receipt.ReversalOfId is not null || !row.Line.IsStock
                || row.Receipt.CompanyId != company.Id)
            {
                throw ApiException.Validation($"targets[{i}].receiptLineId", PurchasingErrorCodes.LineNotFound);
            }

            var item = items[row.Line.ItemId!.Value];
            var target = new LandedCostTarget
            {
                DocumentId = doc.Id, LineNo = i + 1, ReceiptId = row.Receipt.Id, ReceiptLineId = row.Line.Id, ItemId = item.Id, BaseQuantity = row.Line.BaseQuantity,
                ValueBase = row.Line.ValueBase, Weight = row.Line.BaseQuantity * (item.Weight ?? 0), Volume = row.Line.BaseQuantity * (item.Volume ?? 0), ManualAmount = t.ManualAmount,
            };
            doc.Targets.Add(target);
            db.LandedCostTargets.Add(target);
        }

        await CalculateAsync(doc, ct);
        await links.ClearLineLinksAsync(doc.Id, ct);
        foreach (var receipt in doc.Targets.Select(t => t.ReceiptId).Distinct())
        {
            links.Link(PurchasingDocumentTypes.Receipt, receipt, doc.TypeKey, doc.Id, DocumentLinkKind.Related);
        }
    }

    /// <summary>Taxes and totals (document currency), then the allocation in base currency: the charges' net with their non-recoverable taxes.</summary>
    public async Task<TaxDocumentResult> CalculateAsync(LandedCost doc, CancellationToken ct)
    {
        var (result, taxed) = await taxes.CalculateAsync(doc.CompanyId, doc.BranchId, doc.DocumentDate, doc.CurrencyCode, doc.VendorId, false,
            doc.Charges.Select(c => new TaxableLine(c.Id.ToString(), 1m, c.Amount, null, c.TaxCategoryId, DocumentLines.Codes(c.TaxCodeIds), null, c.NoWithholding, null, true))
                .ToList(), true, ct);
        foreach (var c in doc.Charges)
        {
            var t = taxed[c.Id.ToString()];
            c.TaxAmount = t.Tax;
            c.NonRecoverableTax = t.NonRecoverable;
            c.WithholdingAmount = t.Withholding;
        }

        doc.NetTotal = result.NetTotal;
        doc.TaxTotal = result.TaxTotal;
        doc.NonRecoverableTax = doc.Charges.Sum(c => c.NonRecoverableTax);
        doc.WithholdingTotal = result.WithholdingTotal;
        doc.Total = result.Total;
        doc.Payable = result.Payable;
        var decimals = await lookups.DecimalsAsync(await lookups.BaseCurrencyAsync(doc.CompanyId, ct), ct);
        doc.TotalBase = FxMath.ToBase(doc.Payable, doc.ExchangeRate, decimals);
        doc.AllocatedBase = doc.Charges.Sum(c => FxMath.ToBase(result.Lines.First(l => l.Key == c.Id.ToString()).PostingNet + c.NonRecoverableTax, doc.ExchangeRate, decimals));
        var targets = doc.Targets.OrderBy(t => t.LineNo).ToList();
        IReadOnlyList<decimal> shares;
        if (doc.Method == AllocationMethod.Manual)
        {
            // Manual amounts are in the document currency and add up to the charges; the base amount is spread in their proportion.
            var document = doc.NetTotal + doc.NonRecoverableTax;
            if (targets.Any(t => t.ManualAmount is null or < 0) || targets.Sum(t => t.ManualAmount!.Value) != document)
            {
                throw ApiException.BadRequest(PurchasingErrorCodes.AllocationInvalid, details: new { total = document, given = targets.Sum(t => t.ManualAmount ?? 0) });
            }

            shares = LandedCostAllocation.Spread(doc.AllocatedBase, targets.Select(t => t.ManualAmount!.Value).ToList(), decimals);
        }
        else
        {
            shares = LandedCostAllocation.Allocate(doc.AllocatedBase, targets.Select(t => new AllocationTarget(t.Id.ToString(), t.ValueBase, t.BaseQuantity, t.Weight, t.Volume)).ToList(),
                doc.Method, decimals);
        }

        for (var i = 0; i < targets.Count; i++)
        {
            targets[i].AllocatedBase = shares[i];
        }

        return result;
    }

    public async Task<IReadOnlyList<LandedCostPreviewLine>> PreviewAsync(LandedCost doc, CancellationToken ct)
    {
        var lines = await db.ReceiptLines.AsNoTracking().Where(l => doc.Targets.Select(t => t.ReceiptLineId).Contains(l.Id)).ToDictionaryAsync(l => l.Id, ct);
        return doc.Targets.OrderBy(t => t.LineNo).Select(t =>
        {
            var before = t.BaseQuantity == 0 ? 0 : Math.Round(t.ValueBase / t.BaseQuantity, 6, MidpointRounding.AwayFromZero);
            var after = t.BaseQuantity == 0 ? 0 : Math.Round((t.ValueBase + t.AllocatedBase) / t.BaseQuantity, 6, MidpointRounding.AwayFromZero);
            return new LandedCostPreviewLine(t.ReceiptLineId, t.ItemId, t.BaseQuantity, t.ValueBase, t.AllocatedBase, before, after,
                t.ValueBase == 0 ? 0 : Math.Round(t.AllocatedBase / t.ValueBase * 100m, 2, MidpointRounding.AwayFromZero));
        }).ToList();
    }
}

/// <summary>
/// Posting and cancelling landed costs (the P11 table "Landed cost: Inventory (+ COGS for the sold part) / Freight vendor or customs"): each share
/// is a late cost on its receipt line's entries (the stock ledger moves the part already sold to COGS in its cost-adjustment entry), input VAT and
/// withholding from P8, against the vendor's payable item.
/// </summary>
public sealed class LandedCostPosting(
    PurchasingDbContext db,
    LandedCostService costs,
    BillPosting bills,
    PurchasingLookups lookups,
    IPartnerLedger partnerLedger,
    IStockLedger stock,
    ITaxLedger taxLedger)
{
    public async Task PostAsync(LandedCost doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        var baseCurrency = await lookups.BaseCurrencyAsync(doc.CompanyId, ct);
        var rate = doc.CurrencyCode == baseCurrency ? 1m : doc.ExchangeRate;
        var result = await costs.CalculateAsync(doc, ct);
        var receiptDates = await db.Receipts.AsNoTracking().Where(r => doc.Targets.Select(t => t.ReceiptId).Contains(r.Id)).Select(r => r.DocumentDate).ToListAsync(ct);
        if (receiptDates.Any(d => d > doc.DocumentDate))
        {
            throw ApiException.Validation("documentDate", "BEFORE_RECEIPT");
        }

        var journal = new List<JournalLineRequest>();
        var late = await stock.PrepareCostAdjustmentAsync(new CostAdjustmentRequest
        {
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number,
            Description = Title(doc),
            Lines = doc.Targets.Where(t => t.AllocatedBase != 0).OrderBy(t => t.LineNo).Select(t => new CostAdjustmentLine
            {
                Key = t.Id.ToString(), ReceiptSourceType = PurchasingDocumentTypes.Receipt, ReceiptSourceId = t.ReceiptId, ReceiptLineKey = t.ReceiptLineId.ToString(),
                Amount = t.AllocatedBase, Description = Title(doc),
            }).ToList(),
        }, ct);
        journal.AddRange(late.JournalLines);
        var tax = result.Taxes.Count == 0 ? null : await taxLedger.PrepareAsync(new TaxPostingRequest
        {
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, Direction = TaxDirection.Input, Kind = TaxDocumentKind.Invoice, SourceType = doc.TypeKey, SourceId = doc.Id,
            SourceNumber = doc.Number, Date = doc.DocumentDate, DocumentDate = doc.VendorInvoiceDate, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate, PartnerId = doc.VendorId,
            PartnerGroupId = doc.PartnerGroupId, Reference = doc.VendorInvoiceNumber, Lines = TaxPostingLine.From(result, TaxSupplyKind.Services),
        }, ct);
        journal.AddRange(tax?.JournalLines ?? []);
        var (amount, amountBase) = await bills.PostWithVendorAsync(doc.CompanyId, doc.BranchId, doc.TypeKey, doc.Id, doc.Number, doc.DocumentDate, doc.VendorInvoiceDate,
            doc.CurrencyCode, rate, doc.VendorId, PartnerEntryKind.Invoice, null, doc.PaymentTermId, doc.VendorInvoiceNumber, Title(doc), doc.Description, journal, baseCurrency,
            doc.Payable, ct);
        doc.Payable = amount;
        doc.TotalBase = amountBase;
        await stock.RecordAsync(late, ct);
        if (tax is not null)
        {
            await taxLedger.RecordAsync(tax, ct);
        }
    }

    private async Task ReverseAsync(LandedCost reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.LandedCosts.AsNoTracking().FirstAsync(x => x.Id == originalId, ct);
        reversal.TotalBase = original.TotalBase;
        reversal.AllocatedBase = original.AllocatedBase;
        await partnerLedger.ReverseAsync(new PartnerReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number, Description = $"إلغاء {original.Number} | Reversal of {original.Number}", ReverseJournal = true,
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
    }

    public static string Title(LandedCost doc) => $"تكاليف شحن {doc.DisplayNumber} ({doc.VendorInvoiceNumber}) | Landed cost {doc.DisplayNumber} ({doc.VendorInvoiceNumber})";
}

/// <summary>P24's contract (<see cref="ILandedCosts"/>): receipt lines of a shipment's orders, landed cost drafts and their allocation.</summary>
internal sealed class LandedCostsContract(
    PurchasingDbContext db,
    LandedCostService costs,
    PurchasingAccess access,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    IFeatureChecker features,
    TenantDatabase database) : ILandedCosts
{
    public async Task<IReadOnlyList<ReceiptLineInfo>> ReceiptLinesAsync(IReadOnlyCollection<Guid> orderIds, CancellationToken ct = default)
    {
        var roots = await db.Orders.AsNoTracking().Where(o => orderIds.Contains(o.Id)).Select(o => o.RootOrderId).Distinct().ToListAsync(ct);
        var rows = await (from l in db.ReceiptLines.AsNoTracking()
                          join r in db.Receipts.AsNoTracking() on l.DocumentId equals r.Id
                          where roots.Contains(r.RootOrderId) && r.Status == DocumentStatus.Posted && r.ReversalOfId == null && l.IsStock
                          orderby r.DocumentDate, l.LineNo
                          select new { Line = l, Receipt = r }).ToListAsync(ct);
        return rows.Select(x => new ReceiptLineInfo(x.Receipt.Id, x.Receipt.Number ?? x.Receipt.DraftReference, x.Line.Id, x.Receipt.OrderId, x.Line.ItemId!.Value,
            x.Line.BaseQuantity, x.Line.ValueBase, 0, 0, x.Receipt.DocumentDate)).ToList();
    }

    public async Task<PurchaseDocumentRef> CreateDraftAsync(LandedCostDraftRequest request, CancellationToken ct = default)
    {
        if (!await features.IsEnabledAsync(PurchasingModule.Key, ct))
        {
            throw ApiException.Forbidden(ErrorCodes.ModuleDisabled);
        }

        await access.DemandAsync(Permissions.Key(PurchasingModule.LandedCosts, PermissionAction.Create), ct);
        return await database.InTransactionAsync(async () =>
        {
            var branch = request.BranchId ?? await db.Receipts.AsNoTracking().Where(r => db.ReceiptLines.Any(l => l.DocumentId == r.Id && l.Id == request.Targets[0].ReceiptLineId))
                .Select(r => r.BranchId).FirstAsync(ct);
            var doc = new LandedCost { TypeKey = PurchasingDocumentTypes.LandedCost, SourceType = request.SourceType, SourceId = request.SourceId };
            await costs.ApplyAsync(doc, new SaveLandedCostBody(request.Date, request.VendorId, branch, request.VendorInvoiceNumber, request.VendorInvoiceDate, request.Method,
                request.Charges.Select(c => new SaveLandedCostCharge(c.Description, c.Amount, Enum.TryParse<ChargeKind>(c.Kind, true, out var kind) ? kind : ChargeKind.Other,
                    c.TaxCategoryId, c.TaxCodeIds)).ToList(),
                request.Targets.Select(t => new SaveLandedCostTarget(t.ReceiptLineId, t.ManualAmount)).ToList(), request.CurrencyCode, request.ExchangeRate,
                Description: request.Description, Reference: request.SourceNumber), ct);
            doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
            db.LandedCosts.Add(doc);
            await db.SaveChangesAsync(ct);
            if (request.SourceType is { } type && request.SourceId is { } id)
            {
                links.Link(type, id, doc.TypeKey, doc.Id, DocumentLinkKind.Related);
            }

            await links.SaveChangesAsync(ct);
            return new PurchaseDocumentRef(doc.TypeKey, doc.Id, doc.DisplayNumber, doc.Status);
        }, ct: ct);
    }

    public async Task<IReadOnlyList<LandedCostPreviewLine>> PreviewAsync(Guid landedCostId, CancellationToken ct = default)
    {
        var doc = await db.LandedCosts.AsNoTracking().Include(x => x.Targets).FirstOrDefaultAsync(x => x.Id == landedCostId, ct) ?? throw ApiException.NotFound();
        return await costs.PreviewAsync(doc, ct);
    }
}
