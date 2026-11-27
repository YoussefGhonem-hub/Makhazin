using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Inventory.Application;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Api;

public sealed record SaveBatchRequest(DateOnly? ProductionDate, DateOnly? ExpiryDate, string? VendorBatchNumber = null, string? Notes = null);

public sealed record BatchDto(Guid Id, Guid ItemId, string Number, DateOnly? ProductionDate, DateOnly? ExpiryDate, string? VendorBatchNumber, string? Notes, decimal OnHand,
    IReadOnlyList<StockBalanceInfo> Stock);

/// <summary>Stock now or as of a date, batches, serials, and the stock entries of a document (SPEC §5.7), in the user's warehouses.</summary>
[ApiController]
[Route("api/inventory")]
public sealed class StockController(InventoryDbContext db, InventoryAccess access, IStockQueries stock, IStockLedger ledger) : ControllerBase
{
    [HttpGet("stock")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<IReadOnlyList<StockBalanceInfo>> Stock([FromQuery] StockQuery query, CancellationToken ct)
    {
        if (query.WarehouseId is { } w)
        {
            await access.RequireVisibleAsync(w, ct);
        }

        var visible = (await (await access.VisibleIdsAsync(ct)).ToListAsync(ct)).ToHashSet();
        return (await stock.OnHandAsync(query, ct)).Where(b => visible.Contains(b.WarehouseId)).ToList();
    }

    [HttpGet("batches/{id:guid}")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<BatchDto> Batch(Guid id, CancellationToken ct) => await BatchDtoAsync(await BatchAsync(id, tracking: false, ct), ct);

    /// <summary>Corrects a batch's dates (they are not part of the ledger; the change is audited and kept in the temporal history).</summary>
    [HttpPut("batches/{id:guid}")]
    [HasPermission(InventoryModule.Items, PermissionAction.Edit)]
    public async Task<BatchDto> UpdateBatch(Guid id, SaveBatchRequest request, CancellationToken ct)
    {
        var batch = await BatchAsync(id, tracking: true, ct);
        if (request.ExpiryDate is { } e && request.ProductionDate is { } p && e < p)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.BatchDates);
        }

        batch.ProductionDate = request.ProductionDate;
        batch.ExpiryDate = request.ExpiryDate;
        batch.VendorBatchNumber = InventoryText.Trim(request.VendorBatchNumber, 60);
        batch.Notes = InventoryText.Trim(request.Notes, 500);
        if (batch.ExpiryDate is null)
        {
            batch.AlertLevel = ExpiryAlertLevel.None;
        }

        await db.SaveChangesAsync(ct);
        return await BatchDtoAsync(batch, ct);
    }

    [HttpGet("serials")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<IReadOnlyList<SerialInfo>> Serials([FromQuery] Guid? itemId, [FromQuery] string? number, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var query = db.Serials.AsNoTracking().Where(s => s.WarehouseId != null && visible.Contains(s.WarehouseId.Value));
        if (itemId is { } item)
        {
            query = query.Where(s => s.ItemId == item);
        }

        if (TrackingNumbers.Normalize(number) is { } n)
        {
            query = query.Where(s => s.Number == n);
        }

        return (await query.OrderBy(s => s.Number).Take(500).ToListAsync(ct)).Select(s => s.ToInfo()).ToList();
    }

    [HttpGet("serials/{id:guid}")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<SerialInfo> Serial(Guid id, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var serial = await db.Serials.AsNoTracking().FirstOrDefaultAsync(s => s.Id == id && s.WarehouseId != null && visible.Contains(s.WarehouseId.Value), ct);
        return serial?.ToInfo() ?? throw ApiException.NotFound(InventoryErrorCodes.SerialNotInStock);
    }

    /// <summary>The stock entries a document wrote (its "stock movements" smart button). Costs need <c>sensitive.viewCost</c>.</summary>
    [HttpGet("entries")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<IReadOnlyList<EntryDto>> Entries([FromQuery] string sourceType, [FromQuery] Guid sourceId, CancellationToken ct)
    {
        var visible = (await (await access.VisibleIdsAsync(ct)).ToListAsync(ct)).ToHashSet();
        return (await ledger.EntriesForSourceAsync(sourceType, sourceId, ct)).Where(e => visible.Contains(e.WarehouseId))
            .Select(e => new EntryDto(e.Id, e.EntryNumber, e.Date, e.ItemId, e.WarehouseId, e.LocationId, e.BatchNumber, e.SerialNumber, e.Kind, e.Quantity, e.CostAmount,
                e.AppliesToEntryId)).ToList();
    }

    private async Task<Batch> BatchAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var query = tracking ? db.Batches : db.Batches.AsNoTracking();
        return await query.FirstOrDefaultAsync(b => b.Id == id && db.StockEntries.Any(e => e.BatchId == b.Id && visible.Contains(e.WarehouseId)), ct)
               ?? throw ApiException.NotFound(InventoryErrorCodes.BatchNotFound);
    }

    private async Task<BatchDto> BatchDtoAsync(Batch b, CancellationToken ct)
    {
        var visible = (await (await access.VisibleIdsAsync(ct)).ToListAsync(ct)).ToHashSet();
        var balances = (await stock.OnHandAsync(new StockQuery { ItemId = b.ItemId, BatchId = b.Id }, ct)).Where(x => visible.Contains(x.WarehouseId)).ToList();
        return new BatchDto(b.Id, b.ItemId, b.Number, b.ProductionDate, b.ExpiryDate, b.VendorBatchNumber, b.Notes, balances.Sum(x => x.Quantity), balances);
    }
}

/// <summary>The inventory reports (SPEC §5.7) as JSON, Excel or PDF.</summary>
[ApiController]
[Route("api/inventory/reports")]
public sealed class InventoryReportsController(InventoryReports reports, InventoryAccess access, ITableExporter exporter) : ControllerBase
{
    /// <summary>Stock by warehouse, location and batch: now, or as of a past date with <c>asOf</c>. Values need <c>sensitive.viewCost</c>.</summary>
    [HttpGet("stock")]
    [HasPermission(InventoryModule.Reports, PermissionAction.View)]
    public Task<StockReport> Stock([FromQuery] StockReportQuery query, CancellationToken ct) => reports.StockAsync(query, ct);

    [HttpGet("stock/export")]
    [HasPermission(InventoryModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> StockExport([FromQuery] StockReportQuery query, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        var table = InventoryReportTables.Stock(await reports.StockAsync(query, ct), arabic, await access.SeesCostAsync(ct));
        return File(await exporter.ExportAsync(table, Format(format), arabic ? "ar" : "en", ct));
    }

    /// <summary>The item card: the item's movements in a period with the running quantity and value.</summary>
    [HttpGet("item-card")]
    [HasPermission(InventoryModule.Reports, PermissionAction.View)]
    public Task<ItemCard> ItemCard([FromQuery] Guid itemId, [FromQuery] Guid companyId, [FromQuery] Guid? warehouseId, [FromQuery] DateOnly? from, [FromQuery] DateOnly? to,
        CancellationToken ct) => reports.ItemCardAsync(itemId, companyId, warehouseId, from, to, ct);

    [HttpGet("item-card/export")]
    [HasPermission(InventoryModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> ItemCardExport([FromQuery] Guid itemId, [FromQuery] Guid companyId, [FromQuery] Guid? warehouseId, [FromQuery] DateOnly? from,
        [FromQuery] DateOnly? to, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        var table = InventoryReportTables.Card(await reports.ItemCardAsync(itemId, companyId, warehouseId, from, to, ct), arabic, await access.SeesCostAsync(ct));
        return File(await exporter.ExportAsync(table, Format(format), arabic ? "ar" : "en", ct));
    }

    /// <summary>The inventory valuation as of a date, with its reconciliation to the inventory accounts. A cost report: needs <c>sensitive.viewCost</c>.</summary>
    [HttpGet("valuation")]
    [HasPermission(InventoryModule.Reports, PermissionAction.View)]
    [HasPermission(Permissions.Sensitive.ViewCost)]
    public Task<ValuationReport> Valuation([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] ValuationGrouping? groupBy, [FromQuery] Guid? warehouseId,
        CancellationToken ct) => reports.ValuationAsync(companyId, asOf, groupBy ?? ValuationGrouping.Item, warehouseId, ct);

    [HttpGet("valuation/export")]
    [HasPermission(InventoryModule.Reports, PermissionAction.Export)]
    [HasPermission(Permissions.Sensitive.ViewCost)]
    public async Task<IActionResult> ValuationExport([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] ValuationGrouping? groupBy, [FromQuery] Guid? warehouseId,
        [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        var table = InventoryReportTables.Valuation(await reports.ValuationAsync(companyId, asOf, groupBy ?? ValuationGrouping.Item, warehouseId, ct), arabic);
        return File(await exporter.ExportAsync(table, Format(format), arabic ? "ar" : "en", ct));
    }

    /// <summary>Batches with stock that expire within <c>days</c> (default: each item's alert days), and the expired ones.</summary>
    [HttpGet("expiring")]
    [HasPermission(InventoryModule.Reports, PermissionAction.View)]
    public Task<ExpiringBatchesReport> Expiring([FromQuery] Guid companyId, [FromQuery] int? days, [FromQuery] DateOnly? asOf, CancellationToken ct) =>
        reports.ExpiringAsync(companyId, days, asOf, ct);

    [HttpGet("expiring/export")]
    [HasPermission(InventoryModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> ExpiringExport([FromQuery] Guid companyId, [FromQuery] int? days, [FromQuery] DateOnly? asOf, [FromQuery] string format,
        [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return File(await exporter.ExportAsync(InventoryReportTables.Expiring(await reports.ExpiringAsync(companyId, days, asOf, ct), arabic), Format(format),
            arabic ? "ar" : "en", ct));
    }

    private FileContentResult File(ExportedFile file) => base.File(file.Content, file.ContentType, file.FileName);

    private static string Format(string format) => format is "xlsx" or "pdf" ? format : throw ApiException.Validation("format", "UNSUPPORTED_FORMAT");
}

/// <summary>How many items a rebuild recomputed, and what the check still finds after it.</summary>
public sealed record RebuildDto(int Items, IReadOnlyList<IntegrityIssue> Issues);

/// <summary>The derived tables against the ledger: the integrity check and the rebuild (ADR 0010 §2).</summary>
[ApiController]
[Route("api/inventory/maintenance")]
public sealed class InventoryMaintenanceController(StockIntegrity integrity, TenantDatabase database) : ControllerBase
{
    [HttpGet("check")]
    [HasPermission(InventoryModule.Setup, PermissionAction.View)]
    public Task<IReadOnlyList<IntegrityIssue>> Check(CancellationToken ct) => integrity.CheckAsync(ct);

    [HttpPost("rebuild")]
    [HasPermission(InventoryModule.Setup, PermissionAction.Edit)]
    public async Task<RebuildDto> Rebuild(CancellationToken ct)
    {
        var items = await database.InTransactionAsync(() => integrity.RebuildAsync(ct), ct: ct);
        return new RebuildDto(items, await integrity.CheckAsync(ct));
    }
}
