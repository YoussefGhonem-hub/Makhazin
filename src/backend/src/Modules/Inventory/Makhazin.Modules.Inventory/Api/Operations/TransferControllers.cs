using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Application;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Api;

public sealed class SaveStockTransferRequestValidator : AbstractValidator<SaveStockTransferRequest>
{
    public SaveStockTransferRequestValidator()
    {
        RuleFor(x => x.FromWarehouseId).NotEmpty();
        RuleFor(x => x.ToWarehouseId).NotEmpty();
        RuleFor(x => x.Description).MaximumLength(500);
        RuleFor(x => x.Reference).MaximumLength(100);
        RuleFor(x => x.Notes).MaximumLength(2000);
        RuleFor(x => x.Lines).NotNull().Must(l => l is { Count: >= 1 and <= TransferService.MaxLines }).WithErrorCode("REQUIRED");
        RuleForEach(x => x.Lines).ChildRules(l =>
        {
            l.RuleFor(x => x.ItemId).NotEmpty();
            l.RuleFor(x => x.Quantity).GreaterThan(0);
            l.RuleFor(x => x.BatchNumber).MaximumLength(60);
            l.RuleFor(x => x.Description).MaximumLength(300);
        });
    }
}

public sealed class SaveTransferRequestBodyValidator : AbstractValidator<SaveTransferRequestBody>
{
    public SaveTransferRequestBodyValidator()
    {
        RuleFor(x => x.FromWarehouseId).NotEmpty();
        RuleFor(x => x.ToWarehouseId).NotEmpty();
        RuleFor(x => x.Reason).MaximumLength(500);
        RuleFor(x => x.Description).MaximumLength(500);
        RuleFor(x => x.Lines).NotNull().Must(l => l is { Count: >= 1 and <= TransferService.MaxLines }).WithErrorCode("REQUIRED");
        RuleForEach(x => x.Lines).ChildRules(l =>
        {
            l.RuleFor(x => x.ItemId).NotEmpty();
            l.RuleFor(x => x.Quantity).GreaterThan(0);
        });
    }
}

public sealed record TransferLineDto(Guid Id, int LineNo, Guid ItemId, Guid UnitId, decimal Quantity, decimal BaseQuantity, Guid? FromLocationId, Guid? ToLocationId,
    string? BatchNumber, IReadOnlyList<string> SerialNumbers, Guid? RequestLineId, string? Description, decimal Received, decimal Short, decimal InTransit);

public sealed record TransferReceiptLineDto(Guid TransferLineId, decimal BaseQuantity, decimal ShortBaseQuantity, IReadOnlyList<string> SerialNumbers, Guid? ToLocationId);

public sealed record TransferReceiptDto(Guid Id, int Sequence, DateOnly Date, bool ClosesTransfer, TransitShortageMode? ShortageMode, string? Notes,
    IReadOnlyList<TransferReceiptLineDto> Lines);

public sealed record TransferInTransitDto(Guid LineId, string? BatchNumber, string? SerialNumber, decimal Quantity);

public sealed record TransferDto(
    Guid Id,
    string? Number,
    string DraftReference,
    DocumentStatus Status,
    DateOnly DocumentDate,
    Guid CompanyId,
    Guid BranchId,
    Guid ToBranchId,
    Guid FromWarehouseId,
    Guid ToWarehouseId,
    bool UseInTransit,
    Guid? TransferRequestId,
    string? Description,
    string? Reference,
    string? Notes,
    decimal TotalQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? TotalCost,
    bool Closed,
    Guid? ReversalOfId,
    Guid? ReversedById,
    IReadOnlyList<TransferLineDto> Lines,
    IReadOnlyList<TransferReceiptDto> Receipts,
    IReadOnlyList<TransferInTransitDto> InTransit,
    IReadOnlyList<EntryDto> StockEntries,
    IReadOnlyList<LedgerEntryInfo> LedgerEntries,
    string RowVersion);

public sealed record TransferScanBody(string Code);

public sealed record TransferScanDto(Guid LineId, int LineNo, Guid ItemId, string ItemCode, Guid UnitId, decimal Quantity, string? BatchNumber, string? SerialNumber, decimal InTransit);

/// <summary>
/// Transfers between warehouses (P10, SPEC §5.3): drafts of the shipping warehouse, posted through <c>/api/documents/inv.transfer/{id}/post</c>
/// (the ship), received at the destination (one or more receipts, the last may close it short), cancelled while nothing was received.
/// </summary>
[ApiController]
[Route("api/inventory/transfers")]
public sealed class TransfersController(
    InventoryDbContext db,
    InventoryAccess access,
    TransferService transfers,
    TransferPosting posting,
    IStockLedger stock,
    IGeneralLedger ledger,
    IScanResolver scanner,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(InventoryModule.Transfers, PermissionAction.Create)]
    public async Task<TransferDto> Create(SaveStockTransferRequest request, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new StockTransfer { TypeKey = InventoryDocumentTypes.Transfer };
            await transfers.ApplyAsync(d, request, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.Transfers.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(InventoryModule.Transfers, PermissionAction.View)]
    public Task<TransferDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(InventoryModule.Transfers, PermissionAction.Edit)]
    public async Task<TransferDto> Update(Guid id, SaveStockTransferRequest request, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var visible = await access.VisibleIdsAsync(ct);
            var doc = await db.Transfers.Include(d => d.Lines).FirstOrDefaultAsync(d => d.Id == id && visible.Contains(d.FromWarehouseId), ct) ?? throw ApiException.NotFound();
            doc.EnsureEditable();
            if (!string.IsNullOrEmpty(request.RowVersion))
            {
                db.Entry(doc).Property(d => d.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
            }

            await transfers.ApplyAsync(doc, request, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>A receipt of an in-transit transfer at its destination (the user must see the destination warehouse).</summary>
    [HttpPost("{id:guid}/receive")]
    [HasPermission(InventoryModule.Transfers, PermissionAction.Post)]
    public async Task<TransferDto> Receive(Guid id, ReceiveTransferRequest request, CancellationToken ct)
    {
        await posting.ReceiveAsync(id, request, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>A scan on a transfer: its line (by item, batch or serial) and what of it is still in transit.</summary>
    [HttpPost("{id:guid}/scan")]
    [HasPermission(InventoryModule.Transfers, PermissionAction.View)]
    public async Task<TransferScanDto> Scan(Guid id, TransferScanBody body, CancellationToken ct)
    {
        var doc = await FindAsync(id, ct);
        var scan = await scanner.ResolveAsync(body.Code, new ScanContext(WarehouseId: doc.ToWarehouseId), ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ScanNotFound);
        var positions = doc.Status == DocumentStatus.Posted && doc.UseInTransit ? await posting.InTransitAsync(doc, ct) : [];
        var lines = doc.Lines.Where(l => l.ItemId == scan.Item.Id).OrderBy(l => l.LineNo).ToList();
        if (lines.Count == 0)
        {
            throw ApiException.Conflict(InventoryErrorCodes.ScanNotInTask, details: new { item = scan.Item.Code, transfer = doc.DisplayNumber });
        }

        decimal Waiting(StockTransferLine l) => positions.Where(p => p.LineId == l.Id && (scan.BatchNumber == null || p.BatchNumber == scan.BatchNumber)
                                                                    && (scan.SerialNumber == null || p.Serial == scan.SerialNumber)).Sum(p => p.Quantity);
        var line = lines.FirstOrDefault(l => Waiting(l) > 0) ?? lines.FirstOrDefault(l => scan.BatchNumber == null || l.BatchNumber == null || l.BatchNumber == scan.BatchNumber)
                   ?? throw ApiException.Conflict(InventoryErrorCodes.ScanNotInTask, details: new { item = scan.Item.Code, batch = scan.BatchNumber });
        var factor = scan.Item.Unit(line.UnitId)?.Factor ?? 1m;
        return new TransferScanDto(line.Id, line.LineNo, scan.Item.Id, scan.Item.Code, line.UnitId, scan.BaseQuantity is { } b ? UnitConversion.FromBase(b, factor) : 1, scan.BatchNumber,
            scan.SerialNumber, UnitConversion.FromBase(Waiting(line), factor));
    }

    private async Task<StockTransfer> FindAsync(Guid id, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return await db.Transfers.AsNoTracking().Include(d => d.Lines)
                   .FirstOrDefaultAsync(d => d.Id == id && (visible.Contains(d.FromWarehouseId) || visible.Contains(d.ToWarehouseId)), ct)
               ?? throw ApiException.NotFound();
    }

    private async Task<TransferDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        var posted = d.Status is DocumentStatus.Posted or DocumentStatus.Cancelled;
        var receipts = await db.TransferReceipts.AsNoTracking().Include(r => r.Lines).Where(r => r.TransferId == d.Id).OrderBy(r => r.Sequence).ToListAsync(ct);
        var positions = posted && d.UseInTransit ? await posting.InTransitAsync(d, ct) : [];
        var visible = (await (await access.VisibleIdsAsync(ct)).ToListAsync(ct)).ToHashSet();
        var entries = posted ? (await stock.EntriesForSourceAsync(d.TypeKey, d.Id, ct)).Where(e => visible.Contains(e.WarehouseId)).ToList() : [];
        var journal = posted && await access.SeesCostAsync(ct) ? await ledger.EntriesForSourceAsync(d.TypeKey, d.Id, ct) : [];
        var received = receipts.SelectMany(r => r.Lines).GroupBy(l => l.TransferLineId).ToDictionary(g => g.Key, g => (g.Sum(l => l.BaseQuantity), g.Sum(l => l.ShortBaseQuantity)));
        return new TransferDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.ToBranchId, d.FromWarehouseId, d.ToWarehouseId, d.UseInTransit,
            d.TransferRequestId, d.Description, d.Reference, d.Notes, d.TotalQuantity, d.TotalCost, d.Status == DocumentStatus.Posted && (!d.UseInTransit || receipts.Any(r => r.ClosesTransfer)),
            d.ReversalOfId, d.ReversedById,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new TransferLineDto(l.Id, l.LineNo, l.ItemId, l.UnitId, l.Quantity, l.BaseQuantity, l.FromLocationId, l.ToLocationId,
                l.BatchNumber, l.Serials, l.RequestLineId, l.Description, received.TryGetValue(l.Id, out var r) ? r.Item1 : d.UseInTransit || !posted ? 0 : l.BaseQuantity,
                received.TryGetValue(l.Id, out var s) ? s.Item2 : 0, positions.Where(p => p.LineId == l.Id).Sum(p => p.Quantity))).ToList(),
            receipts.Select(x => new TransferReceiptDto(x.Id, x.Sequence, x.Date, x.ClosesTransfer, x.ShortageMode, x.Notes,
                x.Lines.Select(l => new TransferReceiptLineDto(l.TransferLineId, l.BaseQuantity, l.ShortBaseQuantity, StockCountLine.Split(l.SerialNumbers), l.ToLocationId)).ToList())).ToList(),
            positions.Select(p => new TransferInTransitDto(p.LineId, p.BatchNumber, p.Serial, p.Quantity)).ToList(),
            entries.Select(e => new EntryDto(e.Id, e.EntryNumber, e.Date, e.ItemId, e.WarehouseId, e.LocationId, e.BatchNumber, e.SerialNumber, e.Kind, e.Quantity, e.CostAmount,
                e.AppliesToEntryId)).ToList(),
            journal, Convert.ToBase64String(d.RowVersion));
    }
}

/// <summary>The transfer draft made from a request.</summary>
public sealed record CreatedTransferDto(Guid Id, string DraftReference, int Lines);

public sealed record TransferRequestLineDto(Guid Id, int LineNo, Guid ItemId, Guid UnitId, decimal Quantity, decimal BaseQuantity, Guid? SuggestionId, string? Description,
    decimal Transferred, decimal Remaining);

public sealed record TransferRequestDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId,
    Guid FromWarehouseId, Guid ToWarehouseId, DateOnly? NeededBy, string? Reason, string? Description, string? Reference, string? Notes, TransferRequestOrigin Origin,
    decimal TotalQuantity, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? EstimatedCost, IReadOnlyList<TransferRequestLineDto> Lines, string RowVersion);

/// <summary>
/// Transfer requests (P10, SPEC §5.3): the requesting warehouse's drafts go through the P3 approval rules
/// (<c>/api/documents/inv.transferRequest/{id}/submit|approve|post</c>); a released (posted) request becomes transfers by Copy From.
/// </summary>
[ApiController]
[Route("api/inventory/transfer-requests")]
public sealed class TransferRequestsController(
    InventoryDbContext db,
    InventoryAccess access,
    TransferService transfers,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(InventoryModule.TransferRequests, PermissionAction.Create)]
    public async Task<TransferRequestDto> Create(SaveTransferRequestBody request, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new TransferRequest { TypeKey = InventoryDocumentTypes.TransferRequest };
            await transfers.ApplyRequestAsync(d, request, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.TransferRequests.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(InventoryModule.TransferRequests, PermissionAction.View)]
    public Task<TransferRequestDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(InventoryModule.TransferRequests, PermissionAction.Edit)]
    public async Task<TransferRequestDto> Update(Guid id, SaveTransferRequestBody request, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var visible = await access.VisibleIdsAsync(ct);
            var doc = await db.TransferRequests.Include(d => d.Lines).FirstOrDefaultAsync(d => d.Id == id && visible.Contains(d.ToWarehouseId), ct) ?? throw ApiException.NotFound();
            doc.EnsureEditable();
            if (!string.IsNullOrEmpty(request.RowVersion))
            {
                db.Entry(doc).Property(d => d.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
            }

            await transfers.ApplyRequestAsync(doc, request, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    [HttpGet("{id:guid}/remaining")]
    [HasPermission(InventoryModule.TransferRequests, PermissionAction.View)]
    public async Task<IReadOnlyList<RemainingRequestLine>> Remaining(Guid id, CancellationToken ct) => await transfers.RemainingAsync(await FindAsync(id, ct), ct);

    /// <summary>A transfer draft of the supplying warehouse from a released request (Copy From), up to what remains of each line.</summary>
    [HttpPost("{id:guid}/transfer")]
    [HasPermission(InventoryModule.Transfers, PermissionAction.Create)]
    public async Task<CreatedTransferDto> Transfer(Guid id, CreateTransferFromRequest request, CancellationToken ct)
    {
        var source = await FindAsync(id, ct);
        var transfer = await database.InTransactionAsync(async () =>
        {
            var t = await transfers.FromRequestAsync(source, request, numbering, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return t;
        }, ct: ct);
        return new CreatedTransferDto(transfer.Id, transfer.DraftReference, transfer.Lines.Count);
    }

    private async Task<TransferRequest> FindAsync(Guid id, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return await db.TransferRequests.AsNoTracking().Include(d => d.Lines)
                   .FirstOrDefaultAsync(d => d.Id == id && (visible.Contains(d.FromWarehouseId) || visible.Contains(d.ToWarehouseId)), ct)
               ?? throw ApiException.NotFound();
    }

    private async Task<TransferRequestDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        var remaining = (await transfers.RemainingAsync(d, ct)).ToDictionary(r => r.RequestLineId);
        return new TransferRequestDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.FromWarehouseId, d.ToWarehouseId, d.NeededBy, d.Reason,
            d.Description, d.Reference, d.Notes, d.Origin, d.TotalQuantity, d.EstimatedCost,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new TransferRequestLineDto(l.Id, l.LineNo, l.ItemId, l.UnitId, l.Quantity, l.BaseQuantity, l.SuggestionId, l.Description,
                remaining[l.Id].Transferred, remaining[l.Id].Remaining)).ToList(), Convert.ToBase64String(d.RowVersion));
    }
}
