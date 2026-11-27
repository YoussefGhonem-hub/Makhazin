using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Application;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Api;

public sealed class SaveCountRequestValidator : AbstractValidator<SaveCountRequest>
{
    public SaveCountRequestValidator()
    {
        RuleFor(x => x.WarehouseId).NotEmpty();
        RuleFor(x => x.Scope).IsInEnum();
        RuleFor(x => x.Description).MaximumLength(500);
        RuleFor(x => x.Reference).MaximumLength(100);
        RuleFor(x => x.Notes).MaximumLength(2000);
    }
}

/// <summary>A count line as a counter sees it: what to count where, and what was counted. Never the book quantity.</summary>
public sealed record CountSheetLineDto(Guid Id, int LineNo, Guid LocationId, Guid ItemId, string? BatchNumber, DateOnly? ExpiryDate, int Round, bool InSnapshot,
    decimal? Counted, IReadOnlyList<string> CountedSerials);

/// <summary>A count line with its book quantity (a count that is not blind), and after closing its expected quantity and variance.</summary>
public sealed record CountLineDto(Guid Id, int LineNo, Guid LocationId, Guid ItemId, string? BatchNumber, DateOnly? ExpiryDate, int Round, bool InSnapshot, decimal BookQuantity,
    IReadOnlyList<string> BookSerials, decimal? Counted, IReadOnlyList<string> CountedSerials, decimal? ExpectedQuantity, decimal? VarianceQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? VarianceValue);

/// <summary>A count as its counters see it when it is blind: no book quantity, no expected quantity, no variance.</summary>
public sealed record BlindCountDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, CountStage Stage, DateOnly DocumentDate, Guid CompanyId, Guid BranchId,
    Guid WarehouseId, CountScope Scope, IReadOnlyList<Guid> ScopeIds, bool IsBlind, bool UncountedAsZero, DateTimeOffset? SnapshotAt, DateTimeOffset? ClosedAt, string? Description,
    int LineCount, int CountedLines, IReadOnlyList<CountSheetLineDto> Lines, string RowVersion);

public sealed record CountDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, CountStage Stage, DateOnly DocumentDate, Guid CompanyId, Guid BranchId,
    Guid WarehouseId, CountScope Scope, IReadOnlyList<Guid> ScopeIds, bool IsBlind, bool UncountedAsZero, DateTimeOffset? SnapshotAt, DateTimeOffset? ClosedAt, string? Description,
    int LineCount, int CountedLines, decimal ShortageQuantity, decimal SurplusQuantity, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? ShortageValue,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? SurplusValue, Guid? ReversalOfId, Guid? ReversedById, IReadOnlyList<CountLineDto> Lines,
    IReadOnlyList<EntryDto> StockEntries, IReadOnlyList<LedgerEntryInfo> LedgerEntries, string RowVersion);

public sealed record CountVarianceLineDto(Guid LineId, int LineNo, Guid LocationId, string LocationCode, Guid ItemId, string ItemCode, string ItemNameAr, string? BatchNumber,
    decimal BookQuantity, decimal MovementsSinceSnapshot, decimal ExpectedQuantity, decimal? CountedQuantity, decimal VarianceQuantity, IReadOnlyList<string> MissingSerials,
    IReadOnlyList<string> ExtraSerials, DateTimeOffset? CountedAt, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? UnitCost,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? VarianceValue);

/// <summary>The variance report of a closed count (SPEC §5.5 "تقرير فروقات"): quantities, and values at the current cost with <c>sensitive.viewCost</c>.</summary>
public sealed record CountVarianceDto(Guid CountId, string DisplayNumber, CountStage Stage, bool IsBlind, IReadOnlyList<CountVarianceLineDto> Lines, decimal ShortageQuantity,
    decimal SurplusQuantity, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? ShortageValue,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? SurplusValue);

public sealed record CountScanDto(CountSheetLineDto Line, ScanMatch Match, string ItemCode, decimal Quantity, string? BatchNumber, string? SerialNumber);

/// <summary>
/// Stock count sessions (P10, SPEC §5.5): plan, start (the snapshot), count (scans, typed counts, imports; several counters; recounts), close
/// (the variances), then <c>/api/documents/inv.count/{id}/submit|approve|post</c>. The counting endpoints of a blind count never return the
/// book quantity; its variance report needs <c>inv.counts.approve</c>.
/// </summary>
[ApiController]
[Route("api/inventory/counts")]
public sealed class CountsController(
    InventoryDbContext db,
    InventoryAccess access,
    CountService counts,
    IStockLedger stock,
    IGeneralLedger ledger,
    IPermissionChecker permissions,
    IDocumentNumbering numbering,
    ITableExporter exporter,
    TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(InventoryModule.Counts, PermissionAction.Create)]
    [ProducesResponseType<CountDto>(200)]
    public async Task<object> Create(SaveCountRequest request, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new StockCount { TypeKey = InventoryDocumentTypes.Count };
            await counts.ApplyAsync(d, request, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.Counts.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await ViewAsync(doc.Id, ct);
    }

    /// <summary>The count: a blind count shows its counters what to count, never the book quantity.</summary>
    [HttpGet("{id:guid}")]
    [HasPermission(InventoryModule.Counts, PermissionAction.View)]
    [ProducesResponseType<CountDto>(200)]
    public Task<object> Get(Guid id, CancellationToken ct) => ViewAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(InventoryModule.Counts, PermissionAction.Edit)]
    [ProducesResponseType<CountDto>(200)]
    public async Task<object> Update(Guid id, SaveCountRequest request, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await FindAsync(id, tracking: true, ct);
            doc.EnsureEditable();
            if (!string.IsNullOrEmpty(request.RowVersion))
            {
                db.Entry(doc).Property(d => d.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
            }

            await counts.ApplyAsync(doc, request, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await ViewAsync(id, ct);
    }

    /// <summary>Freezes the book quantity of the scope and opens counting.</summary>
    [HttpPost("{id:guid}/start")]
    [HasPermission(InventoryModule.Counts, PermissionAction.Edit)]
    [ProducesResponseType<CountDto>(200)]
    public async Task<object> Start(Guid id, CancellationToken ct)
    {
        await counts.StartAsync(id, ct);
        return await ViewAsync(id, ct);
    }

    /// <summary>A count typed by hand (Add to the line, or Set its quantity for the round), or a found item, batch or serial.</summary>
    [HttpPost("{id:guid}/entries")]
    [HasPermission(InventoryModule.Counts, PermissionAction.Edit)]
    public async Task<CountSheetLineDto> Entry(Guid id, CountEntryRequest request, CancellationToken ct) =>
        await SheetLineAsync(await counts.AddEntryAsync(id, request, "manual", null, ct), ct);

    /// <summary>A scan while counting: a barcode, scale label, GS1 string or the QR payload of a batch or serial, counted on its line.</summary>
    [HttpPost("{id:guid}/scan")]
    [HasPermission(InventoryModule.Counts, PermissionAction.Edit)]
    public async Task<CountScanDto> Scan(Guid id, CountScanRequest request, CancellationToken ct)
    {
        var (line, scan) = await counts.ScanAsync(id, request, ct);
        return new CountScanDto(await SheetLineAsync(line, ct), scan.Match, scan.Item.Code, request.Quantity ?? scan.BaseQuantity ?? 0, scan.BatchNumber, scan.SerialNumber);
    }

    [HttpPost("{id:guid}/lines/{lineId:guid}/recount")]
    [HasPermission(InventoryModule.Counts, PermissionAction.Edit)]
    public async Task<CountSheetLineDto> Recount(Guid id, Guid lineId, CancellationToken ct) => await SheetLineAsync(await counts.RecountAsync(id, lineId, ct), ct);

    /// <summary>Ends counting and computes the variances (counted − the snapshot and the movements posted before each line was counted).</summary>
    [HttpPost("{id:guid}/close")]
    [HasPermission(InventoryModule.Counts, PermissionAction.Edit)]
    [ProducesResponseType<CountDto>(200)]
    public async Task<object> Close(Guid id, CancellationToken ct)
    {
        await counts.CloseAsync(id, ct);
        return await ViewAsync(id, ct);
    }

    [HttpPost("{id:guid}/reopen")]
    [HasPermission(InventoryModule.Counts, PermissionAction.Edit)]
    [ProducesResponseType<CountDto>(200)]
    public async Task<object> Reopen(Guid id, CancellationToken ct)
    {
        await counts.ReopenAsync(id, ct);
        return await ViewAsync(id, ct);
    }

    /// <summary>The variance report. Of a blind count, only for users who approve counts (the counters never see the book quantity).</summary>
    [HttpGet("{id:guid}/variance")]
    [HasPermission(InventoryModule.Counts, PermissionAction.View)]
    public Task<CountVarianceDto> Variance(Guid id, CancellationToken ct) => VarianceAsync(id, ct);

    [HttpGet("{id:guid}/variance/export")]
    [HasPermission(InventoryModule.Counts, PermissionAction.Export)]
    public async Task<IActionResult> VarianceExport(Guid id, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        var report = await VarianceAsync(id, ct);
        var costs = await access.SeesCostAsync(ct);
        var table = new ExportTable("inv.countVariance", "تقرير فروقات الجرد", "Count variance report",
            [
                new("location", "الموقع", "Location"), new("item", "الصنف", "Item"), new("batch", "التشغيلة", "Batch"), new("book", "الدفتري", "Book", ListFieldType.Number),
                new("movements", "حركات بعد التجميد", "Moved since", ListFieldType.Number), new("expected", "المتوقع", "Expected", ListFieldType.Number),
                new("counted", "المعدود", "Counted", ListFieldType.Number), new("variance", "الفرق", "Variance", ListFieldType.Number),
                .. costs ? new ExportColumn[] { new("value", "قيمة الفرق", "Variance value", ListFieldType.Money) } : [],
            ],
            report.Lines.Select(l => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
            {
                ["location"] = l.LocationCode, ["item"] = $"{l.ItemCode} · {l.ItemNameAr}", ["batch"] = l.BatchNumber, ["book"] = l.BookQuantity, ["movements"] = l.MovementsSinceSnapshot,
                ["expected"] = l.ExpectedQuantity, ["counted"] = l.CountedQuantity, ["variance"] = l.VarianceQuantity, ["value"] = costs ? l.VarianceValue : null,
            }).ToList(), report.DisplayNumber, report.DisplayNumber);
        var file = await exporter.ExportAsync(table, format is "xlsx" or "pdf" ? format : throw ApiException.Validation("format", "UNSUPPORTED_FORMAT"), arabic ? "ar" : "en", ct);
        return File(file.Content, file.ContentType, file.FileName);
    }

    private async Task<CountVarianceDto> VarianceAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, tracking: false, ct);
        if (d.IsBlind && !await permissions.HasAsync(Permissions.Key(InventoryModule.Counts, PermissionAction.Approve), ct))
        {
            throw new ApiException(403, ErrorCodes.PermissionDenied, details: new { permission = Permissions.Key(InventoryModule.Counts, PermissionAction.Approve) });
        }

        if (d.Stage != CountStage.Counted)
        {
            throw ApiException.Conflict(InventoryErrorCodes.CountStage, details: new { stage = d.Stage.ToString() });
        }

        var locationIds = d.Lines.Select(l => l.LocationId).Distinct().ToList();
        var locations = await db.Locations.AsNoTracking().Where(l => locationIds.Contains(l.Id)).ToDictionaryAsync(l => l.Id, l => l.Code, ct);
        var itemIds = d.Lines.Select(l => l.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var lines = d.Lines.OrderBy(l => locations.GetValueOrDefault(l.LocationId)).ThenBy(l => l.LineNo).Select(l =>
        {
            var serial = items[l.ItemId].Tracking == ItemTracking.Serial;
            var (missing, extra) = serial ? CountMath.SerialVariance(StockCountLine.Split(l.ExpectedSerials), StockCountLine.Split(l.CountedSerials)) : ([], []);
            var book = serial ? StockCountLine.Split(l.BookSerials).Count : l.BookQuantity;
            return new CountVarianceLineDto(l.Id, l.LineNo, l.LocationId, locations.GetValueOrDefault(l.LocationId) ?? "", l.ItemId, items[l.ItemId].Code, items[l.ItemId].NameAr,
                l.BatchNumber, book, l.ExpectedQuantity - book, l.ExpectedQuantity, l.CountedQuantity, l.VarianceQuantity, missing, extra, l.CountedAt, l.UnitCost, l.VarianceValue);
        }).ToList();
        return new CountVarianceDto(d.Id, d.DisplayNumber, d.Stage, d.IsBlind, lines, d.ShortageQuantity, d.SurplusQuantity, d.ShortageValue, d.SurplusValue);
    }

    private async Task<StockCount> FindAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var query = tracking ? db.Counts : db.Counts.AsNoTracking();
        return await query.Include(c => c.Lines).FirstOrDefaultAsync(c => c.Id == id && visible.Contains(c.WarehouseId), ct) ?? throw ApiException.NotFound();
    }

    private async Task<Dictionary<Guid, (decimal? Counted, IReadOnlyList<string> Serials)>> CountedAsync(StockCount d, IReadOnlyCollection<StockCountLine> lines, CancellationToken ct)
    {
        var ids = lines.Select(l => l.Id).ToList();
        var entries = (await db.CountEntries.AsNoTracking().Where(e => e.CountId == d.Id && ids.Contains(e.LineId)).ToListAsync(ct)).ToLookup(e => e.LineId);
        return lines.ToDictionary(l => l.Id, l =>
        {
            var round = entries[l.Id].Where(e => e.Round == l.Round).ToList();
            var serials = round.Any(e => e.SerialNumber != null) ? CountMath.CountedSerials(round.Select(e => (e.Mode, e.SerialNumber, e.CountedAt))).ToList() : [];
            return (CountMath.Counted(round.Select(e => (e.Mode, e.BaseQuantity, e.CountedAt))) is { } c && serials.Count == 0 ? c : serials.Count > 0 ? serials.Count : (decimal?)null,
                (IReadOnlyList<string>)serials);
        });
    }

    private async Task<CountSheetLineDto> SheetLineAsync(StockCountLine l, CancellationToken ct)
    {
        var count = await db.Counts.AsNoTracking().FirstAsync(c => c.Id == l.DocumentId, ct);
        var counted = (await CountedAsync(count, [l], ct))[l.Id];
        return new CountSheetLineDto(l.Id, l.LineNo, l.LocationId, l.ItemId, l.BatchNumber, l.ExpiryDate, l.Round, l.InSnapshot, counted.Counted, counted.Serials);
    }

    private async Task<object> ViewAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, tracking: false, ct);
        var counted = await CountedAsync(d, d.Lines, ct);
        var lines = d.Lines.OrderBy(l => l.LineNo).ToList();

        // A blind count shows its counters (who do not approve counts) what to count, never the book quantity; the supervisor sees it all.
        if (d.IsBlind && !await permissions.HasAsync(Permissions.Key(InventoryModule.Counts, PermissionAction.Approve), ct))
        {
            return new BlindCountDto(d.Id, d.Number, d.DraftReference, d.Status, d.Stage, d.DocumentDate, d.CompanyId, d.BranchId, d.WarehouseId, d.Scope, d.ScopeIdList, d.IsBlind,
                d.UncountedAsZero, d.SnapshotAt, d.ClosedAt, d.Description, d.Lines.Count, counted.Count(c => c.Value.Counted is not null),
                lines.Select(l => new CountSheetLineDto(l.Id, l.LineNo, l.LocationId, l.ItemId, l.BatchNumber, l.ExpiryDate, l.Round, l.InSnapshot, counted[l.Id].Counted,
                    counted[l.Id].Serials)).ToList(), Convert.ToBase64String(d.RowVersion));
        }

        var posted = d.Status is DocumentStatus.Posted or DocumentStatus.Cancelled;
        var entries = posted ? await stock.EntriesForSourceAsync(d.TypeKey, d.Id, ct) : [];
        var journal = posted && await access.SeesCostAsync(ct) ? await ledger.EntriesForSourceAsync(d.TypeKey, d.Id, ct) : [];
        var closed = d.Stage == CountStage.Counted;
        return new CountDto(d.Id, d.Number, d.DraftReference, d.Status, d.Stage, d.DocumentDate, d.CompanyId, d.BranchId, d.WarehouseId, d.Scope, d.ScopeIdList, d.IsBlind,
            d.UncountedAsZero, d.SnapshotAt, d.ClosedAt, d.Description, d.Lines.Count, counted.Count(c => c.Value.Counted is not null), d.ShortageQuantity, d.SurplusQuantity,
            d.ShortageValue, d.SurplusValue, d.ReversalOfId, d.ReversedById,
            lines.Select(l => new CountLineDto(l.Id, l.LineNo, l.LocationId, l.ItemId, l.BatchNumber, l.ExpiryDate, l.Round, l.InSnapshot, l.BookQuantity,
                StockCountLine.Split(l.BookSerials), counted[l.Id].Counted, counted[l.Id].Serials, closed ? l.ExpectedQuantity : null, closed ? l.VarianceQuantity : null,
                closed ? l.VarianceValue : null)).ToList(),
            entries.Select(e => new EntryDto(e.Id, e.EntryNumber, e.Date, e.ItemId, e.WarehouseId, e.LocationId, e.BatchNumber, e.SerialNumber, e.Kind, e.Quantity, e.CostAmount,
                e.AppliesToEntryId)).ToList(),
            journal, Convert.ToBase64String(d.RowVersion));
    }
}
