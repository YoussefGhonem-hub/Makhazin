using FluentValidation;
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

public sealed class SaveReorderRuleRequestValidator : AbstractValidator<SaveReorderRuleRequest>
{
    public SaveReorderRuleRequestValidator()
    {
        RuleFor(x => x.WarehouseId).NotEmpty();
        RuleFor(x => x.ItemId).NotEmpty();
        RuleFor(x => x.MinQuantity).GreaterThanOrEqualTo(0);
    }
}

public sealed record ReorderRuleDto(Guid Id, Guid CompanyId, Guid WarehouseId, Guid ItemId, decimal MinQuantity, decimal? MaxQuantity, decimal? ReorderPoint, decimal? OrderMultiple,
    Guid? SourceWarehouseId, Guid? PreferredVendorId, bool IsActive, bool IsBelow, DateTimeOffset? AlertedAt, string RowVersion);

public sealed record RunReplenishmentBody(Guid? CompanyId = null, Guid? WarehouseId = null, bool Notify = true);

/// <summary>Replenishment (P10, SPEC §5.6): min / max rules per item and warehouse, the suggestion run, and turning suggestions into requests.</summary>
[ApiController]
[Route("api/inventory/replenishment")]
public sealed class ReplenishmentController(InventoryDbContext db, InventoryAccess access, ReplenishmentService service) : ControllerBase
{
    [HttpGet("rules")]
    [HasPermission(InventoryModule.Replenishment, PermissionAction.View)]
    public async Task<IReadOnlyList<ReorderRuleDto>> Rules([FromQuery] Guid? warehouseId, [FromQuery] Guid? itemId, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return (await db.ReorderRules.AsNoTracking().Where(r => visible.Contains(r.WarehouseId) && (warehouseId == null || r.WarehouseId == warehouseId) && (itemId == null || r.ItemId == itemId))
                .OrderBy(r => r.WarehouseId).Take(2000).ToListAsync(ct))
            .Select(ToDto).ToList();
    }

    [HttpPost("rules")]
    [HasPermission(InventoryModule.Replenishment, PermissionAction.Edit)]
    public async Task<ReorderRuleDto> Create(SaveReorderRuleRequest body, CancellationToken ct) => ToDto(await service.SaveRuleAsync(null, body, ct));

    [HttpPut("rules/{id:guid}")]
    [HasPermission(InventoryModule.Replenishment, PermissionAction.Edit)]
    public async Task<ReorderRuleDto> Update(Guid id, SaveReorderRuleRequest body, CancellationToken ct) => ToDto(await service.SaveRuleAsync(await RuleAsync(id, ct), body, ct));

    [HttpDelete("rules/{id:guid}")]
    [HasPermission(InventoryModule.Replenishment, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var rule = await RuleAsync(id, ct);
        db.Suggestions.RemoveRange(await db.Suggestions.Where(s => s.RuleId == rule.Id && s.Status == SuggestionStatus.Open).ToListAsync(ct));
        db.ReorderRules.Remove(rule);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>Computes the suggestions of the user's warehouses now (the daily job does it for every tenant), sending the below-reorder alerts.</summary>
    [HttpPost("run")]
    [HasPermission(InventoryModule.Replenishment, PermissionAction.Create)]
    public Task<ReplenishmentRunResult> Run(RunReplenishmentBody body, CancellationToken ct) => service.RunAsync(body.CompanyId, body.WarehouseId, body.Notify, ct);

    /// <summary>Open suggestions become transfer requests (rules with a source warehouse) or purchase requests (P11); without P11 the purchase ones stay recorded.</summary>
    [HttpPost("suggestions/convert")]
    [HasPermission(InventoryModule.Replenishment, PermissionAction.Create)]
    public Task<ConvertSuggestionsResult> Convert(ConvertSuggestionsRequest body, CancellationToken ct) => service.ConvertAsync(body, ct);

    [HttpPost("suggestions/{id:guid}/dismiss")]
    [HasPermission(InventoryModule.Replenishment, PermissionAction.Edit)]
    public async Task<IActionResult> Dismiss(Guid id, CancellationToken ct)
    {
        await service.DismissAsync(id, ct);
        return NoContent();
    }

    private async Task<ReorderRule> RuleAsync(Guid id, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return await db.ReorderRules.FirstOrDefaultAsync(r => r.Id == id && visible.Contains(r.WarehouseId), ct) ?? throw ApiException.NotFound();
    }

    private static ReorderRuleDto ToDto(ReorderRule r) => new(r.Id, r.CompanyId, r.WarehouseId, r.ItemId, r.MinQuantity, r.MaxQuantity, r.ReorderPoint, r.OrderMultiple,
        r.SourceWarehouseId, r.PreferredVendorId, r.IsActive, r.IsBelow, r.AlertedAt, System.Convert.ToBase64String(r.RowVersion));
}

/// <summary>Availability (on hand − reserved + expected) and the commitments of a document (P10, SPEC §5.6).</summary>
[ApiController]
[Route("api/inventory")]
public sealed class AvailabilityController(InventoryAccess access, IStockCommitments commitments) : ControllerBase
{
    [HttpGet("availability")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<StockAvailability> Availability([FromQuery] Guid itemId, [FromQuery] Guid warehouseId, CancellationToken ct)
    {
        await access.RequireVisibleAsync(warehouseId, ct);
        return await commitments.AvailabilityAsync(itemId, warehouseId, ct);
    }

    [HttpGet("commitments")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<IReadOnlyList<CommitmentInfo>> Commitments([FromQuery] string sourceType, [FromQuery] Guid sourceId, CancellationToken ct)
    {
        var visible = (await (await access.VisibleIdsAsync(ct)).ToListAsync(ct)).ToHashSet();
        return (await commitments.ForSourceAsync(sourceType, sourceId, ct)).Where(c => visible.Contains(c.WarehouseId)).ToList();
    }
}

/// <summary>The P10 reports (SPEC §5.7) as JSON, Excel or PDF: slow-moving items, stock aging, transfers in transit and batch traceability.</summary>
[ApiController]
[Route("api/inventory/reports")]
public sealed class OperationsReportsController(OperationsReports reports, InventoryAccess access, ITableExporter exporter) : ControllerBase
{
    [HttpGet("slow-moving")]
    [HasPermission(InventoryModule.Reports, PermissionAction.View)]
    public Task<SlowMovingReport> SlowMoving([FromQuery] Guid companyId, [FromQuery] int? days, [FromQuery] DateOnly? asOf, [FromQuery] Guid? warehouseId, CancellationToken ct) =>
        reports.SlowMovingAsync(companyId, days, asOf, warehouseId, ct);

    [HttpGet("slow-moving/export")]
    [HasPermission(InventoryModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> SlowMovingExport([FromQuery] Guid companyId, [FromQuery] int? days, [FromQuery] DateOnly? asOf, [FromQuery] Guid? warehouseId,
        [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return await ExportAsync(OperationsReportTables.SlowMoving(await reports.SlowMovingAsync(companyId, days, asOf, warehouseId, ct), arabic, await access.SeesCostAsync(ct)), format,
            arabic, ct);
    }

    /// <summary>Stock aging buckets (default 30, 60, 90, 180, 365 days; <c>buckets=15,30,60</c> to change them).</summary>
    [HttpGet("stock-aging")]
    [HasPermission(InventoryModule.Reports, PermissionAction.View)]
    public Task<StockAgingReport> Aging([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] Guid? warehouseId, [FromQuery] string? buckets, CancellationToken ct) =>
        reports.AgingAsync(companyId, asOf, warehouseId, Buckets(buckets), ct);

    [HttpGet("stock-aging/export")]
    [HasPermission(InventoryModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> AgingExport([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] Guid? warehouseId, [FromQuery] string? buckets,
        [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return await ExportAsync(OperationsReportTables.Aging(await reports.AgingAsync(companyId, asOf, warehouseId, Buckets(buckets), ct), arabic, await access.SeesCostAsync(ct)),
            format, arabic, ct);
    }

    [HttpGet("in-transit")]
    [HasPermission(InventoryModule.Reports, PermissionAction.View)]
    public Task<InTransitReport> InTransit([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, CancellationToken ct) => reports.InTransitAsync(companyId, asOf, ct);

    [HttpGet("in-transit/export")]
    [HasPermission(InventoryModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> InTransitExport([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return await ExportAsync(OperationsReportTables.InTransit(await reports.InTransitAsync(companyId, asOf, ct), arabic, await access.SeesCostAsync(ct)), format, arabic, ct);
    }

    /// <summary>A batch's or serial's way from its vendors to its customers, and where it is now (recalls).</summary>
    [HttpGet("traceability")]
    [HasPermission(InventoryModule.Reports, PermissionAction.View)]
    public Task<TraceabilityReport> Trace([FromQuery] Guid itemId, [FromQuery] string? batchNumber, [FromQuery] string? serialNumber, CancellationToken ct) =>
        reports.TraceAsync(itemId, batchNumber, serialNumber, ct);

    [HttpGet("traceability/export")]
    [HasPermission(InventoryModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> TraceExport([FromQuery] Guid itemId, [FromQuery] string? batchNumber, [FromQuery] string? serialNumber, [FromQuery] string format,
        [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return await ExportAsync(OperationsReportTables.Trace(await reports.TraceAsync(itemId, batchNumber, serialNumber, ct), arabic), format, arabic, ct);
    }

    private static IReadOnlyList<int>? Buckets(string? text) =>
        string.IsNullOrWhiteSpace(text) ? null : text.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(s => int.TryParse(s, out var n) ? n : throw ApiException.Validation("buckets", "INVALID")).ToList();

    private async Task<IActionResult> ExportAsync(ExportTable table, string format, bool arabic, CancellationToken ct)
    {
        var file = await exporter.ExportAsync(table, format is "xlsx" or "pdf" ? format : throw ApiException.Validation("format", "UNSUPPORTED_FORMAT"), arabic ? "ar" : "en", ct);
        return File(file.Content, file.ContentType, file.FileName);
    }
}
