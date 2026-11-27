using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Purchasing.Application;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Api;

public sealed class SaveBillBodyValidator : AbstractValidator<SaveBillBody>
{
    public SaveBillBodyValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.VendorId).NotEmpty();
        RuleFor(x => x.VendorInvoiceNumber).NotEmpty().MaximumLength(60);
        RuleFor(x => x.Lines).NotNull().Must(l => l is { Count: >= 1 and <= OrderService.MaxLines }).WithErrorCode("REQUIRED");
        RuleForEach(x => x.Lines).ChildRules(l => l.RuleFor(x => x.Quantity).GreaterThan(0));
    }
}

public sealed record ReceiptLotDto(Guid Id, Guid LineId, string? BatchNumber, DateOnly? ProductionDate, DateOnly? ExpiryDate, decimal Quantity, decimal BaseQuantity,
    IReadOnlyList<string> SerialNumbers);

public sealed record ReceiptLineDto(Guid Id, int LineNo, Guid OrderLineId, Guid OrderRootLineId, Guid? ItemId, string? Description, Guid? UnitId, bool IsStock, decimal Quantity,
    decimal BaseQuantity, decimal RejectedBaseQuantity, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? UnitPrice,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? UnitCostBase, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? ValueBase,
    Guid? LocationId, DateOnly? ExpectedDate, decimal Billed, decimal Returned, IReadOnlyList<ReceiptLotDto> Lots);

public sealed record ReceiptDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId, Guid VendorId,
    Guid OrderId, Guid RootOrderId, Guid WarehouseId, string CurrencyCode, decimal ExchangeRate, string? VendorDeliveryNote, string? Description, string? Reference, string? Notes,
    Guid? FlowId, int FlowSteps, decimal TotalQuantity, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TotalValueBase, Guid? ReversalOfId,
    Guid? ReversedById, IReadOnlyList<ReceiptLineDto> Lines, IReadOnlyList<LedgerEntryInfo> LedgerEntries, string RowVersion);

public sealed record BillLineDto(Guid Id, int LineNo, BillLineKind Kind, Guid? ItemId, string? Description, Guid? AccountId, Guid? ReceiptId, Guid? ReceiptLineId, Guid? OrderId,
    Guid? OrderLineId, Guid? UnitId, decimal Quantity, decimal BaseQuantity, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? UnitPrice,
    decimal? DiscountPercent, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? NetAmount,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TaxAmount, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? NonRecoverableTax,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? WithholdingAmount, Guid? TaxCategoryId, IReadOnlyList<Guid>? TaxCodeIds,
    Guid? WithholdingTaxCodeId, bool NoWithholding, bool IsStock, decimal MatchedBaseQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? GrniBase, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? PriceDifferenceBase,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? FxDifferenceBase, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? ExcessBase);

public sealed record BillDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId, Guid VendorId,
    string VendorInvoiceNumber, DateOnly VendorInvoiceDate, DateOnly? DueDate, Guid? PaymentTermId, string CurrencyCode, decimal ExchangeRate, bool PricesIncludeTax, Guid? OrderId,
    string? Description, string? Reference, string? Notes, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? NetTotal,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TaxTotal, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? WithholdingTotal,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? Total, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? Payable,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TotalBase, MatchStatus MatchStatus, HoldDto? Hold, IReadOnlyList<MatchExceptionDto> Exceptions,
    IReadOnlyList<PartnerItemInfo> OpenItems, Guid? ReversalOfId, Guid? ReversedById, IReadOnlyList<BillLineDto> Lines, IReadOnlyList<LedgerEntryInfo> LedgerEntries, string RowVersion);

public sealed record ReturnLineDto(Guid Id, int LineNo, Guid ReceiptLineId, Guid ItemId, Guid UnitId, decimal Quantity, decimal BaseQuantity, string? BatchNumber,
    IReadOnlyList<string> SerialNumbers, string? Description, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? UnitPrice,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostBase, decimal UnbilledBaseQuantity, decimal BilledBaseQuantity);

public sealed record ReturnDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId, Guid VendorId,
    Guid ReceiptId, Guid WarehouseId, string? Reason, string? Reference, string? Notes, Guid? DebitNoteId, decimal TotalQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? TotalCostBase, Guid? ReversalOfId, Guid? ReversedById, IReadOnlyList<ReturnLineDto> Lines,
    IReadOnlyList<LedgerEntryInfo> LedgerEntries, string RowVersion);

public sealed record DebitNoteLineDto(Guid Id, int LineNo, DebitNoteLineKind Kind, Guid? BillLineId, Guid? ReturnLineId, Guid? ItemId, Guid? AccountId, string? Description,
    decimal Quantity, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? UnitPrice,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? NetAmount, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TaxAmount,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostBase);

public sealed record DebitNoteDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId, Guid VendorId,
    Guid? BillId, Guid? ReturnId, string CurrencyCode, decimal ExchangeRate, string? VendorReference, string? Reason, string? Reference, string? Notes,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? NetTotal, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TaxTotal,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? Payable, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TotalBase,
    Guid? ReversalOfId, Guid? ReversedById, IReadOnlyList<DebitNoteLineDto> Lines, IReadOnlyList<LedgerEntryInfo> LedgerEntries, string RowVersion);

public sealed record LandedCostChargeDto(Guid Id, int LineNo, ChargeKind Kind, string Description, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? Amount,
    Guid? TaxCategoryId, IReadOnlyList<Guid>? TaxCodeIds, bool NoWithholding, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TaxAmount);

public sealed record LandedCostTargetDto(Guid Id, int LineNo, Guid ReceiptId, Guid ReceiptLineId, Guid ItemId, decimal BaseQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? ValueBase, decimal Weight, decimal Volume, decimal? ManualAmount,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? AllocatedBase);

public sealed record LandedCostDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId, Guid VendorId,
    string VendorInvoiceNumber, DateOnly VendorInvoiceDate, AllocationMethod Method, string CurrencyCode, decimal ExchangeRate, string? Description, string? Reference, string? Notes,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? NetTotal, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TaxTotal,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? Payable, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? AllocatedBase,
    Guid? ReversalOfId, Guid? ReversedById, IReadOnlyList<LandedCostChargeDto> Charges, IReadOnlyList<LandedCostTargetDto> Targets, IReadOnlyList<LedgerEntryInfo> LedgerEntries,
    string RowVersion);

public sealed record ReceiptScanBody(string Code);

public sealed record ReceiptScanDto(Guid LineId, int LineNo, Guid ItemId, string ItemCode, decimal Quantity, string? BatchNumber, DateOnly? ExpiryDate, string? SerialNumber);

/// <summary>
/// Goods receipts (SPEC §6 step 4): drafts copied from an order (<c>/api/purchasing/orders/{id}/receipt</c>), edited (quantities, batches, serials,
/// bins), posted through <c>/api/documents/pu.receipt/{id}/post</c> (one step) or sent to the warehouse's 2- or 3-step flow, which posts them.
/// </summary>
[ApiController]
[Route("api/purchasing/receipts")]
public sealed class ReceiptsController(
    PurchasingDbContext db,
    PurchasingAccess access,
    PurchasingProgress progress,
    ReceiptService receipts,
    ReturnService returns,
    IScanResolver scanner,
    IGeneralLedger ledger,
    IDocumentLinks links,
    TenantDatabase database) : ControllerBase
{
    [HttpGet("{id:guid}")]
    [HasPermission(PurchasingModule.Receipts, PermissionAction.View)]
    public Task<ReceiptDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(PurchasingModule.Receipts, PermissionAction.Edit)]
    public async Task<ReceiptDto> Update(Guid id, SaveReceiptBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await TrackedAsync(id, ct);
            doc.EnsureEditable();
            Concurrency.Check(db, doc, body.RowVersion);
            var order = await db.Orders.AsNoTracking().Include(o => o.Lines).FirstAsync(o => o.Id == doc.OrderId, ct);
            await receipts.ApplyAsync(doc, order, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>Sends a draft of a 2- or 3-step warehouse to the warehouse (its inbound flow); the flow's completion posts it.</summary>
    [HttpPost("{id:guid}/start-flow")]
    [HasPermission(PurchasingModule.Receipts, PermissionAction.Post)]
    public async Task<FlowInfo> StartFlow(Guid id, CancellationToken ct) =>
        await database.InTransactionAsync(async () => await receipts.StartFlowAsync(await TrackedAsync(id, ct), ct), ct: ct);

    /// <summary>A scan while receiving: the receipt line of the item (and the batch, expiry or serial the code carries).</summary>
    [HttpPost("{id:guid}/scan")]
    [HasPermission(PurchasingModule.Receipts, PermissionAction.View)]
    public async Task<ReceiptScanDto> Scan(Guid id, ReceiptScanBody body, CancellationToken ct)
    {
        var doc = await FindAsync(id, ct);
        var scan = await scanner.ResolveAsync(body.Code, new ScanContext(WarehouseId: doc.WarehouseId), ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ScanNotFound);
        var line = doc.Lines.Where(l => l.ItemId == scan.Item.Id).OrderBy(l => l.LineNo).FirstOrDefault()
                   ?? throw ApiException.Conflict(InventoryErrorCodes.ScanNotInTask, details: new { item = scan.Item.Code, receipt = doc.DisplayNumber });
        var factor = scan.Item.Unit(line.UnitId)?.Factor ?? 1m;
        return new ReceiptScanDto(line.Id, line.LineNo, scan.Item.Id, scan.Item.Code, scan.BaseQuantity is { } b ? UnitConversion.FromBase(b, factor) : 1, scan.BatchNumber,
            scan.ExpiryDate, scan.SerialNumber);
    }

    /// <summary>A purchase return draft from the posted receipt (Copy From): what of each stock line was not returned yet (or the given lines).</summary>
    [HttpPost("{id:guid}/return")]
    [HasPermission(PurchasingModule.Returns, PermissionAction.Create)]
    public async Task<object> Return(Guid id, ReturnFromReceiptBody body, CancellationToken ct)
    {
        var receipt = await FindAsync(id, ct);
        var doc = await database.InTransactionAsync(async () =>
        {
            var r = await returns.FromReceiptAsync(receipt, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return r;
        }, ct: ct);
        return new { id = doc.Id, draftReference = doc.DraftReference, lines = doc.Lines.Count };
    }

    private async Task<GoodsReceipt> TrackedAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Receipts.Include(d => d.Lines).Include(d => d.Lots), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    private async Task<GoodsReceipt> FindAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Receipts.AsNoTracking().Include(d => d.Lines).Include(d => d.Lots), ct)).FirstOrDefaultAsync(d => d.Id == id, ct)
        ?? throw ApiException.NotFound();

    private async Task<ReceiptDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        var state = await progress.ReceiptLinesAsync(d.Lines.Select(l => l.Id).ToList(), ct: ct);
        // The journal's totals are the receipt's value (purchase prices): only for users who may see them.
        var prices = await access.SeesPricesAsync(ct);
        var journal = prices && (d.Status is DocumentStatus.Posted or DocumentStatus.Cancelled || d.FlowId is not null)
            ? await ledger.EntriesForSourceAsync(d.TypeKey, d.Id, ct) : [];
        return new ReceiptDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.VendorId, d.OrderId, d.RootOrderId, d.WarehouseId, d.CurrencyCode,
            d.ExchangeRate, d.VendorDeliveryNote, d.Description, d.Reference, d.Notes, d.FlowId, d.FlowSteps, d.TotalQuantity, d.TotalValueBase, d.ReversalOfId, d.ReversedById,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new ReceiptLineDto(l.Id, l.LineNo, l.OrderLineId, l.OrderRootLineId, l.ItemId, l.Description, l.UnitId, l.IsStock, l.Quantity,
                l.BaseQuantity, l.RejectedBaseQuantity, l.UnitPrice, l.UnitCostBase, l.ValueBase, l.LocationId, l.ExpectedDate, state[l.Id].Billed, state[l.Id].Returned,
                d.Lots.Where(x => x.LineId == l.Id).Select(x => new ReceiptLotDto(x.Id, x.LineId, x.BatchNumber, x.ProductionDate, x.ExpiryDate, x.Quantity, x.BaseQuantity, x.Serials))
                    .ToList())).ToList(),
            journal, Convert.ToBase64String(d.RowVersion));
    }
}

/// <summary>
/// Vendor bills (SPEC §6 step 5, the three-way match and step 6, payment): drafts copied from receipts or an order, or expense bills; posted through
/// <c>/api/documents/pu.bill/{id}/post</c>; a bill on hold is released here (with <c>pu.bills.releaseHold</c>) or resolved by a debit note;
/// bills are paid through a P7 payment voucher, and advances applied to them.
/// </summary>
[ApiController]
[Route("api/purchasing/bills")]
public sealed class BillsController(
    PurchasingDbContext db,
    PurchasingAccess access,
    BillService bills,
    HoldService holds,
    PaymentService payments,
    IPartnerLedger partnerLedger,
    IGeneralLedger ledger,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(PurchasingModule.Bills, PermissionAction.Create)]
    public async Task<BillDto> Create(SaveBillBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new VendorBill { TypeKey = PurchasingDocumentTypes.Bill };
            await bills.ApplyAsync(d, body, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.Bills.Add(d);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    /// <summary>A bill draft from posted receipts of one vendor and currency (Copy From): what of each line is not billed yet.</summary>
    [HttpPost("from-receipts")]
    [HasPermission(PurchasingModule.Bills, PermissionAction.Create)]
    public async Task<BillDto> FromReceipts(BillFromReceiptsBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = await bills.FromReceiptsAsync(body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(PurchasingModule.Bills, PermissionAction.View)]
    public Task<BillDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(PurchasingModule.Bills, PermissionAction.Edit)]
    public async Task<BillDto> Update(Guid id, SaveBillBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await (await access.FilterAsync(db.Bills.Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();
            doc.EnsureEditable();
            Concurrency.Check(db, doc, body.RowVersion);
            await bills.ApplyAsync(doc, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>Releases the bill's payment hold with a reason (audited; on the bill's timeline). It can then be paid.</summary>
    [HttpPost("{id:guid}/release-hold")]
    [HasPermission(PurchasingPermissions.ReleaseHold)]
    public async Task<HoldDto> ReleaseHold(Guid id, ReleaseHoldBody body, CancellationToken ct)
    {
        var bill = await FindAsync(id, ct);
        return HoldService.ToDto(await database.InTransactionAsync(async () => await holds.ReleaseAsync(bill, body.Reason, ct), ct: ct));
    }

    /// <summary>Pays bills of one vendor with one P7 payment voucher allocated to their open items (held bills are refused).</summary>
    [HttpPost("pay")]
    [HasPermission(PurchasingModule.Bills, PermissionAction.View)]
    public Task<PaymentResult> Pay(PayBillsBody body, CancellationToken ct) => payments.PayAsync(body, ct);

    /// <summary>Applies the vendor's unapplied advances (same currency) to the bill.</summary>
    [HttpPost("{id:guid}/apply-advances")]
    [HasPermission(PurchasingModule.Bills, PermissionAction.Edit)]
    public async Task<SettlementInfo> ApplyAdvances(Guid id, ApplyAdvancesBody body, CancellationToken ct) => await payments.ApplyAdvancesAsync(await FindAsync(id, ct), body, ct);

    private async Task<VendorBill> FindAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Bills.AsNoTracking().Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    private async Task<BillDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        var posted = d.Status is DocumentStatus.Posted or DocumentStatus.Cancelled;
        var hold = await db.Holds.AsNoTracking().Where(h => h.BillId == d.Id).OrderByDescending(h => h.Status == HoldStatus.Active).ThenByDescending(h => h.PlacedAt)
            .FirstOrDefaultAsync(ct);
        var exceptions = await db.MatchExceptions.AsNoTracking().Where(e => e.BillId == d.Id).ToListAsync(ct);
        var items = posted ? await partnerLedger.ItemsForSourceAsync(d.TypeKey, d.Id, ct) : [];
        // The journal's totals are the bill's amounts (purchase prices): only for users who may see them.
        var journal = posted && await access.SeesPricesAsync(ct) ? await ledger.EntriesForSourceAsync(d.TypeKey, d.Id, ct) : [];
        return new BillDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.VendorId, d.VendorInvoiceNumber, d.VendorInvoiceDate, d.DueDate,
            d.PaymentTermId, d.CurrencyCode, d.ExchangeRate, d.PricesIncludeTax, d.OrderId, d.Description, d.Reference, d.Notes, d.NetTotal, d.TaxTotal, d.WithholdingTotal, d.Total,
            d.Payable, d.TotalBase, d.MatchStatus, hold is null ? null : HoldService.ToDto(hold), exceptions.Select(PurchasingReports.ToDto).ToList(), items, d.ReversalOfId,
            d.ReversedById,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new BillLineDto(l.Id, l.LineNo, l.Kind, l.ItemId, l.Description, l.AccountId, l.ReceiptId, l.ReceiptLineId, l.OrderId,
                l.OrderLineId, l.UnitId, l.Quantity, l.BaseQuantity, l.UnitPrice, l.DiscountPercent, l.NetAmount, l.TaxAmount, l.NonRecoverableTax, l.WithholdingAmount,
                l.TaxCategoryId, DocumentLines.Codes(l.TaxCodeIds), l.WithholdingTaxCodeId, l.NoWithholding, l.IsStock, l.MatchedBaseQuantity, l.GrniBase, l.PriceDifferenceBase,
                l.FxDifferenceBase, l.ExcessBase)).ToList(),
            journal, Convert.ToBase64String(d.RowVersion));
    }
}

/// <summary>Purchase returns (copied from a receipt: <c>/api/purchasing/receipts/{id}/return</c>), posted through <c>/api/documents/pu.return/{id}/post</c>.</summary>
[ApiController]
[Route("api/purchasing/returns")]
public sealed class ReturnsController(PurchasingDbContext db, PurchasingAccess access, ReturnService returns, IGeneralLedger ledger, TenantDatabase database) : ControllerBase
{
    [HttpGet("{id:guid}")]
    [HasPermission(PurchasingModule.Returns, PermissionAction.View)]
    public Task<ReturnDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(PurchasingModule.Returns, PermissionAction.Edit)]
    public async Task<ReturnDto> Update(Guid id, SaveReturnBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await (await access.FilterAsync(db.Returns.Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();
            doc.EnsureEditable();
            Concurrency.Check(db, doc, body.RowVersion);
            var receipt = await db.Receipts.AsNoTracking().Include(r => r.Lines).FirstAsync(r => r.Id == doc.ReceiptId, ct);
            await returns.ApplyAsync(doc, receipt, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    private async Task<ReturnDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Returns.AsNoTracking().Include(x => x.Lines), ct)).FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw ApiException.NotFound();
        var journal = d.Status is DocumentStatus.Posted or DocumentStatus.Cancelled && await access.HasAsync(Permissions.Sensitive.ViewCost, ct)
            ? await ledger.EntriesForSourceAsync(d.TypeKey, d.Id, ct) : [];
        return new ReturnDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.VendorId, d.ReceiptId, d.WarehouseId, d.Reason, d.Reference, d.Notes,
            d.DebitNoteId, d.TotalQuantity, d.TotalCostBase, d.ReversalOfId, d.ReversedById,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new ReturnLineDto(l.Id, l.LineNo, l.ReceiptLineId, l.ItemId, l.UnitId, l.Quantity, l.BaseQuantity, l.BatchNumber, l.Serials,
                l.Description, l.UnitPrice, l.CostBase, l.UnbilledBaseQuantity, l.BilledBaseQuantity)).ToList(), journal, Convert.ToBase64String(d.RowVersion));
    }
}

/// <summary>Vendor debit notes: stand-alone (a price difference on a bill, an account credit) or made by a return; posted through <c>/api/documents/pu.debitNote/{id}/post</c>.</summary>
[ApiController]
[Route("api/purchasing/debit-notes")]
public sealed class DebitNotesController(PurchasingDbContext db, PurchasingAccess access, DebitNoteService notes, IGeneralLedger ledger, IDocumentNumbering numbering,
    IDocumentLinks links, TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(PurchasingModule.DebitNotes, PermissionAction.Create)]
    public async Task<DebitNoteDto> Create(SaveDebitNoteBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new DebitNote { TypeKey = PurchasingDocumentTypes.DebitNote };
            await notes.ApplyAsync(d, body, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.DebitNotes.Add(d);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(PurchasingModule.DebitNotes, PermissionAction.View)]
    public Task<DebitNoteDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(PurchasingModule.DebitNotes, PermissionAction.Edit)]
    public async Task<DebitNoteDto> Update(Guid id, SaveDebitNoteBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await (await access.FilterAsync(db.DebitNotes.Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();
            doc.EnsureEditable();
            Concurrency.Check(db, doc, body.RowVersion);
            await notes.ApplyAsync(doc, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    private async Task<DebitNoteDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.DebitNotes.AsNoTracking().Include(x => x.Lines), ct)).FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw ApiException.NotFound();
        // The journal's totals are the vendor's amounts (purchase prices): only for users who may see them.
        var journal = d.Status is DocumentStatus.Posted or DocumentStatus.Cancelled && await access.SeesPricesAsync(ct)
            ? await ledger.EntriesForSourceAsync(d.TypeKey, d.Id, ct) : [];
        return new DebitNoteDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.VendorId, d.BillId, d.ReturnId, d.CurrencyCode, d.ExchangeRate,
            d.VendorReference, d.Reason, d.Reference, d.Notes, d.NetTotal, d.TaxTotal, d.Payable, d.TotalBase, d.ReversalOfId, d.ReversedById,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new DebitNoteLineDto(l.Id, l.LineNo, l.Kind, l.BillLineId, l.ReturnLineId, l.ItemId, l.AccountId, l.Description, l.Quantity,
                l.UnitPrice, l.NetAmount, l.TaxAmount, l.CostBase)).ToList(), journal, Convert.ToBase64String(d.RowVersion));
    }
}

/// <summary>Landed costs (freight, customs, insurance allocated to receipt lines); posted through <c>/api/documents/pu.landedCost/{id}/post</c>.</summary>
[ApiController]
[Route("api/purchasing/landed-costs")]
public sealed class LandedCostsController(PurchasingDbContext db, PurchasingAccess access, LandedCostService costs, IGeneralLedger ledger, IDocumentNumbering numbering,
    IDocumentLinks links, TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(PurchasingModule.LandedCosts, PermissionAction.Create)]
    public async Task<LandedCostDto> Create(SaveLandedCostBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new LandedCost { TypeKey = PurchasingDocumentTypes.LandedCost };
            await costs.ApplyAsync(d, body, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.LandedCosts.Add(d);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(PurchasingModule.LandedCosts, PermissionAction.View)]
    public Task<LandedCostDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(PurchasingModule.LandedCosts, PermissionAction.Edit)]
    public async Task<LandedCostDto> Update(Guid id, SaveLandedCostBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await (await access.FilterAsync(db.LandedCosts.Include(d => d.Charges).Include(d => d.Targets), ct)).FirstOrDefaultAsync(d => d.Id == id, ct)
                      ?? throw ApiException.NotFound();
            doc.EnsureEditable();
            Concurrency.Check(db, doc, body.RowVersion);
            await costs.ApplyAsync(doc, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>Unit cost before and after per receipt line, and the cost as a percent of each line's value (base currency; costs: view cost).</summary>
    [HttpGet("{id:guid}/preview")]
    [HasPermission(PurchasingModule.LandedCosts, PermissionAction.View)]
    public async Task<IReadOnlyList<LandedCostPreviewLine>> Preview(Guid id, CancellationToken ct)
    {
        await access.DemandAsync(Permissions.Sensitive.ViewCost, ct);
        return await costs.PreviewAsync(await FindAsync(id, ct), ct);
    }

    private async Task<LandedCost> FindAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.LandedCosts.AsNoTracking().Include(x => x.Charges).Include(x => x.Targets), ct)).FirstOrDefaultAsync(x => x.Id == id, ct)
        ?? throw ApiException.NotFound();

    private async Task<LandedCostDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        // The journal's totals are the vendor's amounts (purchase prices): only for users who may see them.
        var journal = d.Status is DocumentStatus.Posted or DocumentStatus.Cancelled && await access.SeesPricesAsync(ct)
            ? await ledger.EntriesForSourceAsync(d.TypeKey, d.Id, ct) : [];
        return new LandedCostDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.VendorId, d.VendorInvoiceNumber, d.VendorInvoiceDate, d.Method,
            d.CurrencyCode, d.ExchangeRate, d.Description, d.Reference, d.Notes, d.NetTotal, d.TaxTotal, d.Payable, d.AllocatedBase, d.ReversalOfId, d.ReversedById,
            d.Charges.OrderBy(c => c.LineNo).Select(c => new LandedCostChargeDto(c.Id, c.LineNo, c.Kind, c.Description, c.Amount, c.TaxCategoryId, DocumentLines.Codes(c.TaxCodeIds),
                c.NoWithholding, c.TaxAmount)).ToList(),
            d.Targets.OrderBy(t => t.LineNo).Select(t => new LandedCostTargetDto(t.Id, t.LineNo, t.ReceiptId, t.ReceiptLineId, t.ItemId, t.BaseQuantity, t.ValueBase, t.Weight, t.Volume,
                t.ManualAmount, t.AllocatedBase)).ToList(), journal, Convert.ToBase64String(d.RowVersion));
    }
}
