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

public sealed class SaveDocumentRequestValidator : AbstractValidator<SaveDocumentRequest>
{
    public SaveDocumentRequestValidator()
    {
        RuleFor(x => x.WarehouseId).NotEmpty();
        RuleFor(x => x.Description).MaximumLength(500);
        RuleFor(x => x.Reference).MaximumLength(100);
        RuleFor(x => x.Notes).MaximumLength(2000);
        RuleFor(x => x.Reason).MaximumLength(500);
        RuleFor(x => x.RecipientName).MaximumLength(200);
        RuleFor(x => x.ScrapMode).IsInEnum().When(x => x.ScrapMode is not null);
        RuleFor(x => x.IssueKind).IsInEnum().When(x => x.IssueKind is not null);
        RuleFor(x => x.Lines).NotNull().Must(l => l is { Count: >= 1 and <= InventoryDocumentService.MaxLines }).WithErrorCode("REQUIRED");
        RuleForEach(x => x.Lines).ChildRules(l =>
        {
            l.RuleFor(x => x.ItemId).NotEmpty();
            l.RuleFor(x => x.Quantity).GreaterThan(0);
            l.RuleFor(x => x.UnitCost).GreaterThanOrEqualTo(0).When(x => x.UnitCost is not null);
            l.RuleFor(x => x.BatchNumber).MaximumLength(60);
            l.RuleFor(x => x.Description).MaximumLength(300);
        });
    }
}

public sealed record DocumentLineDto(
    Guid Id,
    int LineNo,
    Guid ItemId,
    Guid? LocationId,
    Guid UnitId,
    decimal Quantity,
    decimal BaseQuantity,
    string? BatchNumber,
    DateOnly? ProductionDate,
    DateOnly? ExpiryDate,
    IReadOnlyList<string> SerialNumbers,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? UnitCost,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostAmount,
    Guid? CostCenterId,
    Guid? ExpenseAccountId,
    string? Description);

/// <summary>A stock entry of the document. Its cost is sensitive.</summary>
public sealed record EntryDto(Guid Id, long EntryNumber, DateOnly Date, Guid ItemId, Guid WarehouseId, Guid LocationId, string? BatchNumber, string? SerialNumber,
    StockMovementKind Kind, decimal Quantity, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostAmount, Guid? AppliesToEntryId);

public sealed record DocumentDto(
    Guid Id,
    string TypeKey,
    string? Number,
    string DraftReference,
    DocumentStatus Status,
    DateOnly DocumentDate,
    Guid CompanyId,
    Guid BranchId,
    Guid WarehouseId,
    string CurrencyCode,
    string? Description,
    string? Reference,
    string? Notes,
    ScrapMode? ScrapMode,
    string? Reason,
    InternalIssueKind? IssueKind,
    Guid? CostCenterId,
    Guid? ExpenseAccountId,
    Guid? ProjectId,
    string? RecipientName,
    decimal TotalQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? TotalCost,
    Guid? ReversalOfId,
    Guid? ReversedById,
    string? CancellationReason,
    IReadOnlyList<DocumentLineDto> Lines,
    IReadOnlyList<EntryDto> StockEntries,
    IReadOnlyList<LedgerEntryInfo> LedgerEntries,
    string RowVersion);

/// <summary>
/// The manual inventory documents (SPEC §5.3): opening stock, scrap / damage (with approval) and internal issue / samples (with a cost
/// center). The lifecycle runs on <c>/api/documents/{inv.opening|inv.scrap|inv.internalIssue}/{id}/submit|approve|reject|post|cancel</c>;
/// printing on <c>/api/print/{type}/{id}</c>.
/// </summary>
[ApiController]
[Route("api/inventory")]
public sealed class InventoryDocumentsController(
    InventoryDbContext db,
    InventoryDocumentService documents,
    InventoryAccess access,
    IStockLedger stock,
    IDocumentNumbering numbering,
    IGeneralLedger ledger,
    TenantDatabase database) : ControllerBase
{
    [HttpPost("openings")]
    [HasPermission(InventoryModule.Opening, PermissionAction.Create)]
    public Task<DocumentDto> CreateOpening(SaveDocumentRequest request, CancellationToken ct) => CreateAsync(InventoryDocumentTypes.Opening, request, ct);

    [HttpGet("openings/{id:guid}")]
    [HasPermission(InventoryModule.Opening, PermissionAction.View)]
    public Task<DocumentDto> GetOpening(Guid id, CancellationToken ct) => GetAsync(InventoryDocumentTypes.Opening, id, ct);

    [HttpPut("openings/{id:guid}")]
    [HasPermission(InventoryModule.Opening, PermissionAction.Edit)]
    public Task<DocumentDto> UpdateOpening(Guid id, SaveDocumentRequest request, CancellationToken ct) => UpdateAsync(InventoryDocumentTypes.Opening, id, request, ct);

    [HttpPost("scraps")]
    [HasPermission(InventoryModule.Scrap, PermissionAction.Create)]
    public Task<DocumentDto> CreateScrap(SaveDocumentRequest request, CancellationToken ct) => CreateAsync(InventoryDocumentTypes.Scrap, request, ct);

    [HttpGet("scraps/{id:guid}")]
    [HasPermission(InventoryModule.Scrap, PermissionAction.View)]
    public Task<DocumentDto> GetScrap(Guid id, CancellationToken ct) => GetAsync(InventoryDocumentTypes.Scrap, id, ct);

    [HttpPut("scraps/{id:guid}")]
    [HasPermission(InventoryModule.Scrap, PermissionAction.Edit)]
    public Task<DocumentDto> UpdateScrap(Guid id, SaveDocumentRequest request, CancellationToken ct) => UpdateAsync(InventoryDocumentTypes.Scrap, id, request, ct);

    [HttpPost("internal-issues")]
    [HasPermission(InventoryModule.InternalIssue, PermissionAction.Create)]
    public Task<DocumentDto> CreateInternalIssue(SaveDocumentRequest request, CancellationToken ct) => CreateAsync(InventoryDocumentTypes.InternalIssue, request, ct);

    [HttpGet("internal-issues/{id:guid}")]
    [HasPermission(InventoryModule.InternalIssue, PermissionAction.View)]
    public Task<DocumentDto> GetInternalIssue(Guid id, CancellationToken ct) => GetAsync(InventoryDocumentTypes.InternalIssue, id, ct);

    [HttpPut("internal-issues/{id:guid}")]
    [HasPermission(InventoryModule.InternalIssue, PermissionAction.Edit)]
    public Task<DocumentDto> UpdateInternalIssue(Guid id, SaveDocumentRequest request, CancellationToken ct) => UpdateAsync(InventoryDocumentTypes.InternalIssue, id, request, ct);

    private async Task<DocumentDto> CreateAsync(string type, SaveDocumentRequest request, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new InventoryDocument { TypeKey = type };
            await documents.ApplyAsync(d, request, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(type, ct);
            db.Documents.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(type, doc.Id, ct);
    }

    private async Task<DocumentDto> UpdateAsync(string type, Guid id, SaveDocumentRequest request, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await FindAsync(type, id, tracking: true, ct);
            doc.EnsureEditable();
            if (!string.IsNullOrEmpty(request.RowVersion))
            {
                db.Entry(doc).Property(d => d.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
            }

            await documents.ApplyAsync(doc, request, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(type, id, ct);
    }

    private async Task<InventoryDocument> FindAsync(string type, Guid id, bool tracking, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var query = tracking ? db.Documents : db.Documents.AsNoTracking();
        return await query.Include(d => d.Lines).FirstOrDefaultAsync(d => d.Id == id && d.TypeKey == type && visible.Contains(d.WarehouseId), ct)
               ?? throw ApiException.NotFound();
    }

    private async Task<DocumentDto> GetAsync(string type, Guid id, CancellationToken ct)
    {
        var d = await FindAsync(type, id, tracking: false, ct);
        var posted = d.Status is DocumentStatus.Posted or DocumentStatus.Cancelled;
        var entries = posted ? await stock.EntriesForSourceAsync(d.TypeKey, d.Id, ct) : [];
        // A journal entry's total is the document's cost: only for users who may see costs.
        var journal = posted && await access.SeesCostAsync(ct) ? await ledger.EntriesForSourceAsync(d.TypeKey, d.Id, ct) : [];
        var lineCosts = await DocumentCosts.ByLineAsync(db, d, ct);
        return new DocumentDto(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.WarehouseId, d.CurrencyCode, d.Description,
            d.Reference, d.Notes, d.ScrapMode, d.Reason, d.IssueKind, d.CostCenterId, d.ExpenseAccountId, d.ProjectId, d.RecipientName, d.TotalQuantity, d.TotalCost,
            d.ReversalOfId, d.ReversedById, d.CancellationReason,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new DocumentLineDto(l.Id, l.LineNo, l.ItemId, l.LocationId, l.UnitId, l.Quantity, l.BaseQuantity, l.BatchNumber,
                l.ProductionDate, l.ExpiryDate, l.Serials, l.UnitCost, posted ? lineCosts.GetValueOrDefault(l.Id) : null, l.CostCenterId, l.ExpenseAccountId, l.Description)).ToList(),
            entries.Select(e => new EntryDto(e.Id, e.EntryNumber, e.Date, e.ItemId, e.WarehouseId, e.LocationId, e.BatchNumber, e.SerialNumber, e.Kind, e.Quantity, e.CostAmount,
                e.AppliesToEntryId)).ToList(),
            journal, Convert.ToBase64String(d.RowVersion));
    }
}
