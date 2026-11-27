using System.Globalization;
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

public sealed record FlowStepBody(FlowStep Step, DateOnly Date, IReadOnlyList<FlowStepLine>? Lines = null, bool Close = false, string? Notes = null);

public sealed class FlowStepBodyValidator : AbstractValidator<FlowStepBody>
{
    public FlowStepBodyValidator()
    {
        RuleFor(x => x.Step).IsInEnum();
        RuleFor(x => x.Notes).MaximumLength(500);
        RuleFor(x => x.Lines).Must(l => l is null || l.Count <= WarehouseFlowService.MaxLines).WithErrorCode("TOO_MANY");
    }
}

public sealed record CancelFlowBody(string Reason, DateOnly Date, bool Reverse = false);

public sealed record FlowScanBody(string Code, FlowStep Step);

/// <summary>A moved line as the screens see it: its cost is sensitive.</summary>
public sealed record FlowMovedLineDto(Guid LineId, string SourceLineKey, Guid ItemId, Guid UnitId, decimal BaseQuantity, decimal Quantity, decimal RejectedBaseQuantity,
    string? BatchNumber, DateOnly? ExpiryDate, IReadOnlyList<string> SerialNumbers, Guid? FromLocationId, Guid? ToLocationId,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostAmount);

public sealed record FlowStepDto(Guid FlowId, string FlowNumber, FlowStep Step, int Sequence, DateOnly Date, bool IsExternal, string StockSourceType, Guid StockSourceId,
    string StockStep, IReadOnlyList<FlowMovedLineDto> Lines, bool FlowCompleted, FlowInfo Flow);

/// <summary>A scan on a flow: the line it belongs to and what it stands for (in the line's unit), or a clear error.</summary>
public sealed record FlowScanDto(Guid LineId, string SourceLineKey, Guid ItemId, string ItemCode, Guid UnitId, decimal Quantity, decimal? BaseQuantity, string? BatchNumber,
    DateOnly? ExpiryDate, string? SerialNumber, decimal Remaining, ScanMatch Match);

/// <summary>
/// The warehouse flows (P10, SPEC §5.2): the receipts and deliveries source documents start through <see cref="IWarehouseFlows"/>, run step
/// by step by the storekeepers of the warehouse (data scope), with scanning.
/// </summary>
[ApiController]
[Route("api/inventory/flows")]
public sealed class FlowsController(
    InventoryDbContext db,
    InventoryAccess access,
    IWarehouseFlows flows,
    IScanResolver scanner,
    IIssueRules rules,
    IPrintRenderer renderer,
    TimeProvider time) : ControllerBase
{
    [HttpGet("{id:guid}")]
    [HasPermission(InventoryModule.Flows, PermissionAction.View)]
    public async Task<FlowInfo> Get(Guid id, CancellationToken ct)
    {
        await VisibleAsync(id, ct);
        return (await flows.FindAsync(id, ct))!;
    }

    [HttpGet]
    [HasPermission(InventoryModule.Flows, PermissionAction.View)]
    public async Task<IReadOnlyList<FlowInfo>> ForSource([FromQuery] string sourceType, [FromQuery] Guid sourceId, CancellationToken ct)
    {
        var visible = (await (await access.VisibleIdsAsync(ct)).ToListAsync(ct)).ToHashSet();
        return (await flows.ForSourceAsync(sourceType, sourceId, ct)).Where(f => visible.Contains(f.WarehouseId)).ToList();
    }

    /// <summary>Runs a step (receive, inspect, put away, pick, pack, ship) for some lines or (no lines) everything waiting for it.</summary>
    [HttpPost("{id:guid}/steps")]
    [HasPermission(InventoryModule.Flows, PermissionAction.Edit)]
    public async Task<FlowStepDto> Step(Guid id, FlowStepBody body, CancellationToken ct)
    {
        await VisibleAsync(id, ct);
        var step = await flows.ExecuteAsync(new FlowStepRequest { FlowId = id, Step = body.Step, Date = body.Date, Lines = body.Lines, Close = body.Close, Notes = body.Notes }, ct);
        return new FlowStepDto(step.FlowId, step.FlowNumber, step.Step, step.Sequence, step.Date, step.IsExternal, step.StockSourceType, step.StockSourceId, step.StockStep,
            step.Lines.Select(l => new FlowMovedLineDto(l.LineId, l.SourceLineKey, l.ItemId, l.UnitId, l.BaseQuantity, l.Quantity, l.RejectedBaseQuantity, l.BatchNumber, l.ExpiryDate,
                l.SerialNumbers, l.FromLocationId, l.ToLocationId, l.CostAmount)).ToList(), step.FlowCompleted, (await flows.FindAsync(id, ct))!);
    }

    [HttpPost("{id:guid}/cancel")]
    [HasPermission(InventoryModule.Flows, PermissionAction.Cancel)]
    public async Task<FlowInfo> Cancel(Guid id, CancelFlowBody body, CancellationToken ct)
    {
        await VisibleAsync(id, ct);
        return await flows.CancelAsync(id, body.Reason, body.Date, body.Reverse, ct);
    }

    /// <summary>A scanned code on a flow: the line it belongs to (by item, then by batch or serial) and what is left of it for the step.</summary>
    [HttpPost("{id:guid}/scan")]
    [HasPermission(InventoryModule.Flows, PermissionAction.Edit)]
    public async Task<FlowScanDto> Scan(Guid id, FlowScanBody body, CancellationToken ct)
    {
        var flow = await VisibleAsync(id, ct);
        var info = (await flows.FindAsync(id, ct))!;
        if (!info.StepList.Contains(body.Step))
        {
            throw ApiException.Conflict(InventoryErrorCodes.FlowStepNotAllowed, details: new { step = body.Step.ToString() });
        }

        var scan = await scanner.ResolveAsync(body.Code, new ScanContext(WarehouseId: flow.WarehouseId), ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ScanNotFound);
        var candidates = info.Lines.Where(l => l.ItemId == scan.Item.Id).ToList();
        if (candidates.Count == 0)
        {
            throw ApiException.Conflict(InventoryErrorCodes.ScanNotInTask, details: new { item = scan.Item.Code, flow = info.Number });
        }

        decimal Remaining(FlowLineInfo l) => body.Step switch
        {
            FlowStep.Receive => l.IsClosed ? 0 : l.BaseQuantity - l.Received,
            FlowStep.Inspect => l.Positions.Where(p => p.LocationKind == LocationKind.Receiving).Sum(p => p.BaseQuantity),
            FlowStep.PutAway => l.Positions.Where(p => p.LocationKind is LocationKind.Receiving or LocationKind.Quality).Sum(p => p.BaseQuantity),
            FlowStep.Pick => l.IsClosed ? 0 : l.BaseQuantity - l.Picked,
            FlowStep.Pack => l.Positions.Where(p => p.LocationKind == LocationKind.Packing).Sum(p => p.BaseQuantity),
            _ => info.Steps == 1 ? (l.IsClosed ? 0 : l.BaseQuantity - l.Shipped) : l.Positions.Where(p => p.LocationKind == LocationKind.Output).Sum(p => p.BaseQuantity),
        };

        var line = candidates.FirstOrDefault(l => scan.BatchNumber is not null && l.BatchNumber == scan.BatchNumber && Remaining(l) > 0)
                   ?? candidates.FirstOrDefault(l => scan.SerialNumber is not null && l.SerialNumbers.Contains(scan.SerialNumber) && Remaining(l) > 0)
                   ?? candidates.FirstOrDefault(l => Remaining(l) > 0)
                   ?? throw ApiException.Conflict(InventoryErrorCodes.FlowOverQuantity, details: new { item = scan.Item.Code, step = body.Step.ToString() });
        var factor = scan.Item.Unit(line.UnitId)?.Factor ?? 1m;
        var quantity = scan.BaseQuantity is { } b ? UnitConversion.FromBase(b, factor) : 1;
        return new FlowScanDto(line.Id, line.SourceLineKey, scan.Item.Id, scan.Item.Code, line.UnitId, quantity, scan.BaseQuantity, scan.BatchNumber, scan.ExpiryDate,
            scan.SerialNumber, UnitConversion.FromBase(Remaining(line), factor), scan.Match);
    }

    /// <summary>The pick list of a delivery (printed): each line's quantity left to pick with the locations and batches the issue rules suggest.</summary>
    [HttpGet("{id:guid}/pick-list")]
    [HasPermission(InventoryModule.Flows, PermissionAction.Print)]
    public async Task<IActionResult> PickList(Guid id, [FromQuery] Guid? templateId, [FromQuery] DateOnly? date, CancellationToken ct)
    {
        var flow = await VisibleAsync(id, ct);
        if (flow.Direction != FlowDirection.Outbound)
        {
            throw ApiException.Conflict(InventoryErrorCodes.FlowStepNotAllowed, details: new { direction = flow.Direction.ToString() });
        }

        var info = (await flows.FindAsync(id, ct))!;
        var day = date ?? DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime);
        var (items, units, locations, warehouses) = await OperationsPrint.LookupsAsync(db, info.Lines.Select(l => l.ItemId), [flow.WarehouseId], ct);
        var rows = new List<IReadOnlyDictionary<string, string>>();
        foreach (var l in info.Lines)
        {
            var left = l.IsClosed ? 0 : l.BaseQuantity - (info.Steps == 1 ? l.Shipped : l.Picked);
            if (left <= 0)
            {
                continue;
            }

            var plan = await rules.AllocateAsync(l.ItemId, flow.WarehouseId, left, day, ct: ct);
            var item = items.GetValueOrDefault(l.ItemId);
            foreach (var slice in plan.Slices.DefaultIfEmpty(new IssueSlice(Guid.Empty, null, null, null, left)))
            {
                rows.Add(new Dictionary<string, string>
                {
                    ["line"] = l.LineNo.ToString(CultureInfo.InvariantCulture), ["item"] = item is null ? "" : $"{item.Code} · {item.NameAr}",
                    ["location"] = locations.TryGetValue(slice.LocationId, out var loc) ? loc.Code : "", ["batch"] = slice.BatchNumber ?? "",
                    ["expiry"] = slice.ExpiryDate?.ToString("yyyy-MM-dd") ?? "", ["quantity"] = OperationsPrint.Quantity(slice.Quantity),
                    ["unit"] = item is null ? "" : units.GetValueOrDefault(item.BaseUnitId) ?? "", ["picked"] = "",
                });
            }
        }

        var warehouse = warehouses[flow.WarehouseId];
        var model = new PrintModel("قائمة التجهيز", "Pick list", info.Number, day, flow.CompanyId, flow.BranchId, "",
            [
                new("warehouse", "المخزن", "Warehouse", $"{warehouse.Code} · {warehouse.NameAr}"), new("source", "المستند", "Document", info.SourceNumber),
                new("steps", "الخطوات", "Steps", string.Join(" → ", info.StepList)),
            ],
            [
                new("line", "#", "#", Numeric: true), new("item", "الصنف", "Item"), new("location", "الموقع", "Location"), new("batch", "التشغيلة", "Batch"),
                new("expiry", "الصلاحية", "Expiry"), new("quantity", "الكمية", "Quantity", Numeric: true), new("unit", "الوحدة", "Unit"), new("picked", "تم", "Picked"),
            ],
            rows, [], null, info.Description, info.Status.ToString());
        var file = await renderer.RenderAsync(InventoryModule.PickListPrintable, model, templateId, ct);
        return File(file.Content, file.ContentType, file.FileName);
    }

    private async Task<WarehouseFlow> VisibleAsync(Guid id, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return await db.Flows.AsNoTracking().FirstOrDefaultAsync(f => f.Id == id && visible.Contains(f.WarehouseId), ct) ?? throw ApiException.NotFound(InventoryErrorCodes.FlowNotFound);
    }
}

public sealed record ScanBody(string Code, Guid? ItemId = null, Guid? WarehouseId = null);

public sealed record ScanDto(Guid ItemId, string ItemCode, string ItemNameAr, string ItemNameEn, ItemTracking Tracking, Guid UnitId, string UnitCode, string Code, ScanMatch Match,
    decimal Quantity, decimal? BaseQuantity, decimal? Price, string? BatchNumber, DateOnly? ExpiryDate, DateOnly? ProductionDate, string? SerialNumber, Gs1Reading? Gs1);

/// <summary>The text of an item's QR code and the version of its format.</summary>
public sealed record QrPayloadDto(string Payload, string Version);

public sealed record BarcodeSettingsDto(string InStorePrefix, bool AutoGenerate);

public sealed record GenerateBarcodesBody(IReadOnlyList<Guid>? ItemIds = null, bool IncludeUnits = false);

public sealed record LabelTemplateDto(Guid Id, string Code, string NameAr, string NameEn, LabelMedia Media, decimal WidthMm, decimal HeightMm, decimal PageWidthMm,
    decimal PageHeightMm, int Columns, int Rows, decimal MarginTopMm, decimal MarginLeftMm, decimal GapXMm, decimal GapYMm, LabelNameMode NameMode, LabelCode CodeKind,
    bool ShowCodeText, bool ShowItemCode, bool ShowPrice, bool ShowBatch, bool ShowExpiry, bool ShowSerial, bool ShowVariant, bool ShowUnit, bool ShowBranch, decimal FontSize,
    bool IsDefault, bool IsActive, int PerPage, string RowVersion);

/// <summary>Scanning anything (SPEC §5.9), the in-store barcodes, the QR payloads and the label designer.</summary>
[ApiController]
[Route("api/inventory")]
public sealed class BarcodesController(
    InventoryDbContext db,
    IScanResolver scanner,
    ItemCatalog catalog,
    BarcodeService barcodes,
    LabelService labels,
    TenantDatabase database) : ControllerBase
{
    /// <summary>
    /// One scan: an EAN/UPC or in-store barcode, a scale label, a GS1 element string or a Makhazin QR payload, an item code or a serial number,
    /// resolved to item, unit, quantity, batch, expiry and serial.
    /// </summary>
    [HttpPost("scan")]
    [HasPermission(InventoryModule.Items, PermissionAction.View)]
    public async Task<ScanDto> Scan(ScanBody body, CancellationToken ct)
    {
        var r = await scanner.ResolveAsync(body.Code, new ScanContext(body.ItemId, body.WarehouseId), ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ScanNotFound);
        return new ScanDto(r.Item.Id, r.Item.Code, r.Item.NameAr, r.Item.NameEn, r.Item.Tracking, r.Unit.UnitId, r.Unit.Code, r.Code, r.Match, r.Quantity, r.BaseQuantity, r.Price,
            r.BatchNumber, r.ExpiryDate, r.ProductionDate, r.SerialNumber, r.Gs1);
    }

    /// <summary>The QR payload of an item, an item's batch (with its expiry) or an item's serial (SPEC §5.9), for a label or a screen.</summary>
    [HttpGet("qr-payload")]
    [HasPermission(InventoryModule.Items, PermissionAction.View)]
    public async Task<QrPayloadDto> QrPayload([FromQuery] Guid itemId, [FromQuery] Guid? unitId, [FromQuery] string? batchNumber, [FromQuery] string? serialNumber, CancellationToken ct)
    {
        var item = await catalog.FindAsync(itemId, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ItemNotFound);
        var unit = item.Unit(unitId) ?? throw ApiException.Validation("unitId", InventoryErrorCodes.UnitNotAllowed);
        DateOnly? expiry = null;
        if (TrackingNumbers.Normalize(batchNumber) is { } number)
        {
            expiry = (await db.Batches.AsNoTracking().FirstOrDefaultAsync(b => b.ItemId == item.Id && b.Number == number, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.BatchNotFound))
                .ExpiryDate;
        }

        var gtin = item.Barcodes.FirstOrDefault(b => (b.UnitId ?? item.BaseUnitId) == unit.UnitId && Gtin.IsValid(b.Barcode))?.Barcode;
        var kind = serialNumber is not null ? QrPayloadKind.ItemSerial : batchNumber is not null ? QrPayloadKind.ItemBatch : QrPayloadKind.Item;
        return new QrPayloadDto(QrPayloads.Build(kind, item.Code, gtin, unit.IsBase ? null : unit.Code, batchNumber, expiry, serialNumber), QrPayloads.Version);
    }

    [HttpGet("barcode-settings")]
    [HasPermission(InventoryModule.Setup, PermissionAction.View)]
    public async Task<BarcodeSettingsDto> Settings(CancellationToken ct)
    {
        var s = await barcodes.SettingsAsync(ct);
        return new BarcodeSettingsDto(s.InStorePrefix, s.AutoGenerate);
    }

    [HttpPut("barcode-settings")]
    [HasPermission(InventoryModule.Setup, PermissionAction.Edit)]
    public async Task<BarcodeSettingsDto> SaveSettings(BarcodeSettingsDto body, CancellationToken ct)
    {
        var s = await barcodes.SaveSettingsAsync(body.InStorePrefix, body.AutoGenerate, ct);
        return new BarcodeSettingsDto(s.InStorePrefix, s.AutoGenerate);
    }

    /// <summary>In-store EAN-13 barcodes for the items without one (or the given items), and their other units with <c>includeUnits</c>.</summary>
    [HttpPost("barcodes/generate")]
    [HasPermission(InventoryModule.Items, PermissionAction.Edit)]
    public Task<IReadOnlyList<BarcodeService.Generated>> Generate(GenerateBarcodesBody body, CancellationToken ct) =>
        database.InTransactionAsync(() => barcodes.GenerateAsync(body.ItemIds, body.IncludeUnits, ct), ct: ct);

    [HttpGet("label-templates")]
    [HasPermission(InventoryModule.Labels, PermissionAction.View)]
    public async Task<IReadOnlyList<LabelTemplateDto>> Templates(CancellationToken ct) =>
        (await db.LabelTemplates.AsNoTracking().OrderByDescending(t => t.IsDefault).ThenBy(t => t.Code).ToListAsync(ct)).Select(ToDto).ToList();

    [HttpGet("label-templates/{id:guid}")]
    [HasPermission(InventoryModule.Labels, PermissionAction.View)]
    public async Task<LabelTemplateDto> Template(Guid id, CancellationToken ct) => ToDto(await labels.TemplateAsync(id, ct));

    [HttpPost("label-templates")]
    [HasPermission(InventoryModule.Labels, PermissionAction.Create)]
    public async Task<LabelTemplateDto> CreateTemplate(SaveLabelTemplateRequest body, CancellationToken ct) => ToDto(await labels.SaveTemplateAsync(null, body, ct));

    [HttpPut("label-templates/{id:guid}")]
    [HasPermission(InventoryModule.Labels, PermissionAction.Edit)]
    public async Task<LabelTemplateDto> UpdateTemplate(Guid id, SaveLabelTemplateRequest body, CancellationToken ct)
    {
        var template = await db.LabelTemplates.FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.InvalidLabelTemplate);
        return ToDto(await labels.SaveTemplateAsync(template, body, ct));
    }

    [HttpDelete("label-templates/{id:guid}")]
    [HasPermission(InventoryModule.Labels, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteTemplate(Guid id, CancellationToken ct)
    {
        var template = await db.LabelTemplates.FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.InvalidLabelTemplate);
        db.LabelTemplates.Remove(template);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>Labels for a list of items (bulk: a price change, a shelf), as many copies of each as asked, as a PDF.</summary>
    [HttpPost("labels")]
    [HasPermission(InventoryModule.Labels, PermissionAction.Print)]
    public async Task<IActionResult> Print(LabelPrintRequest body, CancellationToken ct) => Pdf(await labels.PrintAsync(body, ct));

    /// <summary>As many labels as a receipt, a transfer or a flow brought in (SPEC §5.9 "بعدد الكمية مباشرة من إذن الاستلام أو التحويل").</summary>
    [HttpPost("labels/by-source")]
    [HasPermission(InventoryModule.Labels, PermissionAction.Print)]
    public async Task<IActionResult> BySource(LabelSourceRequest body, CancellationToken ct) => Pdf(await labels.BySourceAsync(body, ct));

    private FileContentResult Pdf(ExportedLabels file)
    {
        Response.Headers["X-Label-Count"] = file.Labels.ToString(CultureInfo.InvariantCulture);
        Response.Headers["X-Page-Count"] = file.Pages.ToString(CultureInfo.InvariantCulture);
        return File(file.Pdf, "application/pdf", "labels.pdf");
    }

    private static LabelTemplateDto ToDto(LabelTemplate t) => new(t.Id, t.Code, t.NameAr, t.NameEn, t.Media, t.WidthMm, t.HeightMm, t.PageWidthMm, t.PageHeightMm, t.Columns,
        t.Rows, t.MarginTopMm, t.MarginLeftMm, t.GapXMm, t.GapYMm, t.NameMode, t.CodeKind, t.ShowCodeText, t.ShowItemCode, t.ShowPrice, t.ShowBatch, t.ShowExpiry, t.ShowSerial,
        t.ShowVariant, t.ShowUnit, t.ShowBranch, t.FontSize, t.IsDefault, t.IsActive, LabelLayout.PerPage(t), Convert.ToBase64String(t.RowVersion));
}
