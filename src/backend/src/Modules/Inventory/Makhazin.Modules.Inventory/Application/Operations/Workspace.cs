using System.Globalization;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Inventory.Application;

internal static class OperationsListOptions
{
    public static readonly IReadOnlyList<ListOption> FlowStatuses =
        [new("Open", "مفتوح", "Open"), new("InProgress", "جاري", "In progress"), new("Done", "منتهي", "Done"), new("Cancelled", "ملغي", "Cancelled")];

    public static readonly IReadOnlyList<ListOption> Directions = [new("Inbound", "استلام", "Receipt"), new("Outbound", "تسليم", "Delivery")];

    public static readonly IReadOnlyList<ListOption> Stages = [new("Planned", "مخطط", "Planned"), new("Counting", "جاري العد", "Counting"), new("Counted", "تم العد", "Counted")];

    public static readonly IReadOnlyList<ListOption> Scopes =
    [
        new("Full", "جرد شامل", "Full"), new("ItemGroup", "مجموعات أصناف", "Item groups"), new("Category", "تصنيفات", "Categories"), new("Location", "مواقع", "Locations"),
        new("Items", "أصناف", "Items"),
    ];

    public static readonly IReadOnlyList<ListOption> Methods = [new("Transfer", "تحويل", "Transfer"), new("Purchase", "شراء", "Purchase")];

    public static readonly IReadOnlyList<ListOption> SuggestionStatuses =
        [new("Open", "مفتوح", "Open"), new("Converted", "تم التحويل", "Converted"), new("Dismissed", "مستبعد", "Dismissed")];
}

// ------------------------------------------------------------------------------------------------
// Lists
// ------------------------------------------------------------------------------------------------

public sealed class TransferRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public DateOnly DocumentDate { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid FromWarehouseId { get; set; }
    public string FromWarehouseCode { get; set; } = "";
    public Guid ToWarehouseId { get; set; }
    public string ToWarehouseCode { get; set; } = "";
    public bool UseInTransit { get; set; }
    public bool Closed { get; set; }
    public int LineCount { get; set; }
    public decimal TotalQuantity { get; set; }
    public decimal TotalCost { get; set; }
    public string? Description { get; set; }
    public bool IsReversal { get; set; }
}

/// <summary>Transfers of the user's warehouses (shipping or receiving).</summary>
internal sealed class TransfersList : ListSource<TransferRow>
{
    public override string Key => "inv.transfers";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Transfers, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Transfers, PermissionAction.Export);
    public override string? CustomFieldEntityType => InventoryDocumentTypes.Transfer;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("draftReference", "المرجع المؤقت", "Draft reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: InventoryListOptions.Statuses),
        new("documentDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("fromWarehouseId", "من مخزن", "From warehouse", ListFieldType.Id, Hidden: true),
        new("fromWarehouseCode", "من مخزن", "From", ListFieldType.Text, Groupable: true),
        new("toWarehouseId", "إلى مخزن", "To warehouse", ListFieldType.Id, Hidden: true),
        new("toWarehouseCode", "إلى مخزن", "To", ListFieldType.Text, Groupable: true),
        new("useInTransit", "عبر بضاعة في الطريق", "Through in transit", ListFieldType.Boolean, Groupable: true),
        new("closed", "اكتمل الاستلام", "Received", ListFieldType.Boolean, Groupable: true),
        new("lineCount", "عدد الأسطر", "Lines", ListFieldType.Number, Hidden: true),
        new("totalQuantity", "الكمية", "Quantity", ListFieldType.Number),
        new("totalCost", "التكلفة", "Cost", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewCost),
        new("description", "البيان", "Description", ListFieldType.Text, Searchable: true),
        new("isReversal", "إلغاء", "Reversal", ListFieldType.Boolean, Hidden: true),
    ];

    public override async Task<IQueryable<TransferRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        return from t in db.Transfers.AsNoTracking()
               where visible.Contains(t.FromWarehouseId) || visible.Contains(t.ToWarehouseId)
               join f in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on t.FromWarehouseId equals f.Id
               join w in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on t.ToWarehouseId equals w.Id
               select new TransferRow
               {
                   Id = t.Id, Number = t.Number, DraftReference = t.DraftReference, Status = t.Status, DocumentDate = t.DocumentDate, CompanyId = t.CompanyId, BranchId = t.BranchId,
                   FromWarehouseId = t.FromWarehouseId, FromWarehouseCode = f.Code, ToWarehouseId = t.ToWarehouseId, ToWarehouseCode = w.Code, UseInTransit = t.UseInTransit,
                   Closed = t.Status == DocumentStatus.Posted && (!t.UseInTransit || db.TransferReceipts.Any(r => r.TransferId == t.Id && r.ClosesTransfer)),
                   LineCount = t.Lines.Count, TotalQuantity = t.TotalQuantity, TotalCost = t.TotalCost, Description = t.Description, IsReversal = t.ReversalOfId != null,
               };
    }
}

public sealed class TransferRequestRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public DateOnly DocumentDate { get; set; }
    public DateOnly? NeededBy { get; set; }
    public Guid BranchId { get; set; }
    public Guid FromWarehouseId { get; set; }
    public string FromWarehouseCode { get; set; } = "";
    public Guid ToWarehouseId { get; set; }
    public string ToWarehouseCode { get; set; } = "";
    public TransferRequestOrigin Origin { get; set; }
    public int LineCount { get; set; }
    public decimal TotalQuantity { get; set; }
    public string? Reason { get; set; }
}

/// <summary>Transfer requests of the user's warehouses (requesting or supplying).</summary>
internal sealed class TransferRequestsList : ListSource<TransferRequestRow>
{
    public override string Key => "inv.transferRequests";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.TransferRequests, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.TransferRequests, PermissionAction.Export);
    public override string? CustomFieldEntityType => InventoryDocumentTypes.TransferRequest;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("draftReference", "المرجع المؤقت", "Draft reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: InventoryListOptions.Statuses),
        new("documentDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("neededBy", "مطلوب في", "Needed by", ListFieldType.Date),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("fromWarehouseCode", "من مخزن", "From", ListFieldType.Text, Groupable: true),
        new("toWarehouseCode", "إلى مخزن", "To", ListFieldType.Text, Groupable: true),
        new("origin", "المصدر", "Origin", ListFieldType.Enum, Groupable: true,
            Options: [new("Manual", "يدوي", "Manual"), new("Replenishment", "إعادة طلب", "Replenishment")]),
        new("lineCount", "عدد الأسطر", "Lines", ListFieldType.Number, Hidden: true),
        new("totalQuantity", "الكمية", "Quantity", ListFieldType.Number),
        new("reason", "السبب", "Reason", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<TransferRequestRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        return from t in db.TransferRequests.AsNoTracking()
               where visible.Contains(t.FromWarehouseId) || visible.Contains(t.ToWarehouseId)
               join f in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on t.FromWarehouseId equals f.Id
               join w in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on t.ToWarehouseId equals w.Id
               select new TransferRequestRow
               {
                   Id = t.Id, Number = t.Number, DraftReference = t.DraftReference, Status = t.Status, DocumentDate = t.DocumentDate, NeededBy = t.NeededBy, BranchId = t.BranchId,
                   FromWarehouseId = t.FromWarehouseId, FromWarehouseCode = f.Code, ToWarehouseId = t.ToWarehouseId, ToWarehouseCode = w.Code, Origin = t.Origin,
                   LineCount = t.Lines.Count, TotalQuantity = t.TotalQuantity, Reason = t.Reason,
               };
    }
}

public sealed class CountRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public CountStage Stage { get; set; }
    public DateOnly DocumentDate { get; set; }
    public Guid BranchId { get; set; }
    public Guid WarehouseId { get; set; }
    public string WarehouseCode { get; set; } = "";
    public CountScope Scope { get; set; }
    public bool IsBlind { get; set; }
    public int LineCount { get; set; }
    public int CountedLines { get; set; }
    public string? Description { get; set; }
}

/// <summary>Count sessions of the user's warehouses. No book quantity or variance in the list (blind counts).</summary>
internal sealed class CountsList : ListSource<CountRow>
{
    public override string Key => "inv.counts";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Counts, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Counts, PermissionAction.Export);
    public override string? CustomFieldEntityType => InventoryDocumentTypes.Count;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("draftReference", "المرجع المؤقت", "Draft reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: InventoryListOptions.Statuses),
        new("stage", "المرحلة", "Stage", ListFieldType.Enum, Groupable: true, Options: OperationsListOptions.Stages),
        new("documentDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Hidden: true),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("scope", "النطاق", "Scope", ListFieldType.Enum, Groupable: true, Options: OperationsListOptions.Scopes),
        new("isBlind", "جرد أعمى", "Blind", ListFieldType.Boolean, Groupable: true),
        new("lineCount", "عدد الأسطر", "Lines", ListFieldType.Number),
        new("countedLines", "أسطر تم عدها", "Counted lines", ListFieldType.Number),
        new("description", "البيان", "Description", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<CountRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        return from c in db.Counts.AsNoTracking()
               where visible.Contains(c.WarehouseId)
               join w in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on c.WarehouseId equals w.Id
               select new CountRow
               {
                   Id = c.Id, Number = c.Number, DraftReference = c.DraftReference, Status = c.Status, Stage = c.Stage, DocumentDate = c.DocumentDate, BranchId = c.BranchId,
                   WarehouseId = c.WarehouseId, WarehouseCode = w.Code, Scope = c.Scope, IsBlind = c.IsBlind, LineCount = c.LineCount, CountedLines = c.CountedLines,
                   Description = c.Description,
               };
    }
}

public sealed class FlowRow
{
    public Guid Id { get; set; }
    public string Number { get; set; } = "";
    public FlowDirection Direction { get; set; }
    public FlowStatus Status { get; set; }
    public Guid WarehouseId { get; set; }
    public string WarehouseCode { get; set; } = "";
    public int Steps { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public Guid? PartnerId { get; set; }
    public DateOnly? ScheduledDate { get; set; }
    public int LineCount { get; set; }
    public decimal Quantity { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? CompletedAt { get; set; }
}

/// <summary>The warehouse's receipts and deliveries waiting for (or done by) the storekeepers.</summary>
internal sealed class FlowsList : ListSource<FlowRow>
{
    public override string Key => "inv.flows";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Flows, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Flows, PermissionAction.Export);
    public override string DefaultSort => "createdAt";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("direction", "النوع", "Kind", ListFieldType.Enum, Groupable: true, Options: OperationsListOptions.Directions),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: OperationsListOptions.FlowStatuses),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Hidden: true),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("steps", "الخطوات", "Steps", ListFieldType.Number, Groupable: true),
        new("sourceType", "نوع المستند", "Document type", ListFieldType.Text, Groupable: true),
        new("sourceId", "المستند", "Document", ListFieldType.Id, Hidden: true),
        new("sourceNumber", "رقم المستند", "Document no.", ListFieldType.Text, Searchable: true),
        new("partnerId", "العميل / المورد", "Partner", ListFieldType.Id, Hidden: true),
        new("scheduledDate", "الموعد", "Scheduled", ListFieldType.Date),
        new("lineCount", "عدد الأسطر", "Lines", ListFieldType.Number),
        new("quantity", "الكمية", "Quantity", ListFieldType.Number, Hidden: true),
        new("createdAt", "أنشئ في", "Created", ListFieldType.DateTime),
        new("completedAt", "انتهى في", "Done", ListFieldType.DateTime, Hidden: true),
    ];

    public override async Task<IQueryable<FlowRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        return from f in db.Flows.AsNoTracking()
               where visible.Contains(f.WarehouseId)
               join w in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on f.WarehouseId equals w.Id
               select new FlowRow
               {
                   Id = f.Id, Number = f.Number, Direction = f.Direction, Status = f.Status, WarehouseId = f.WarehouseId, WarehouseCode = w.Code, Steps = f.Steps,
                   SourceType = f.SourceType, SourceId = f.SourceId, SourceNumber = f.SourceNumber, PartnerId = f.PartnerId, ScheduledDate = f.ScheduledDate,
                   LineCount = f.Lines.Count, Quantity = f.Lines.Sum(l => l.BaseQuantity), CreatedAt = f.CreatedAt, CompletedAt = f.CompletedAt,
               };
    }
}

public sealed class ReorderRuleRow
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public Guid WarehouseId { get; set; }
    public string WarehouseCode { get; set; } = "";
    public Guid ItemId { get; set; }
    public string ItemCode { get; set; } = "";
    public string ItemName { get; set; } = "";
    public string ItemNameEn { get; set; } = "";
    public decimal MinQuantity { get; set; }
    public decimal? MaxQuantity { get; set; }
    public decimal? ReorderPoint { get; set; }
    public decimal? OrderMultiple { get; set; }
    public Guid? SourceWarehouseId { get; set; }
    public string? SourceWarehouseCode { get; set; }
    public bool IsActive { get; set; }
    public bool IsBelow { get; set; }
}

internal sealed class ReorderRulesList : ListSource<ReorderRuleRow>
{
    public override string Key => "inv.reorderRules";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Replenishment, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Replenishment, PermissionAction.Export);
    public override string DefaultSort => "itemCode";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Hidden: true),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("itemId", "الصنف", "Item", ListFieldType.Id, Hidden: true),
        new("itemCode", "كود الصنف", "Item code", ListFieldType.Text, Searchable: true),
        new("itemName", "الصنف", "Item", ListFieldType.Text, Searchable: true),
        new("itemNameEn", "الصنف بالإنجليزي", "Item (English)", ListFieldType.Text, Searchable: true, Hidden: true),
        new("minQuantity", "الحد الأدنى", "Minimum", ListFieldType.Number),
        new("maxQuantity", "الحد الأقصى", "Maximum", ListFieldType.Number),
        new("reorderPoint", "حد إعادة الطلب", "Reorder point", ListFieldType.Number),
        new("orderMultiple", "مضاعفات الطلب", "Order multiple", ListFieldType.Number, Hidden: true),
        new("sourceWarehouseCode", "يحول من", "Transfer from", ListFieldType.Text, Groupable: true),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
        new("isBelow", "تحت حد الطلب", "Below reorder point", ListFieldType.Boolean, Groupable: true),
    ];

    public override async Task<IQueryable<ReorderRuleRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        return from r in db.ReorderRules.AsNoTracking()
               where visible.Contains(r.WarehouseId)
               join w in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on r.WarehouseId equals w.Id
               join i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on r.ItemId equals i.Id
               select new ReorderRuleRow
               {
                   Id = r.Id, CompanyId = r.CompanyId, WarehouseId = r.WarehouseId, WarehouseCode = w.Code, ItemId = r.ItemId, ItemCode = i.Code, ItemName = i.NameAr, ItemNameEn = i.NameEn,
                   MinQuantity = r.MinQuantity, MaxQuantity = r.MaxQuantity, ReorderPoint = r.ReorderPoint, OrderMultiple = r.OrderMultiple, SourceWarehouseId = r.SourceWarehouseId,
                   SourceWarehouseCode = db.Warehouses.Where(x => x.Id == r.SourceWarehouseId).Select(x => x.Code).FirstOrDefault(), IsActive = r.IsActive, IsBelow = r.IsBelow,
               };
    }
}

public sealed class SuggestionRow
{
    public Guid Id { get; set; }
    public Guid RuleId { get; set; }
    public Guid WarehouseId { get; set; }
    public string WarehouseCode { get; set; } = "";
    public Guid ItemId { get; set; }
    public string ItemCode { get; set; } = "";
    public string ItemName { get; set; } = "";
    public string ItemNameEn { get; set; } = "";
    public ReplenishmentMethod Method { get; set; }
    public string? SourceWarehouseCode { get; set; }
    public decimal OnHand { get; set; }
    public decimal Reserved { get; set; }
    public decimal Incoming { get; set; }
    public decimal Available { get; set; }
    public decimal ReorderPoint { get; set; }
    public decimal Target { get; set; }
    public decimal SuggestedQuantity { get; set; }
    public SuggestionStatus Status { get; set; }
    public string? TargetNumber { get; set; }
    public DateTimeOffset CalculatedAt { get; set; }
}

internal sealed class SuggestionsList : ListSource<SuggestionRow>
{
    public override string Key => "inv.replenishment";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Replenishment, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Replenishment, PermissionAction.Export);
    public override string DefaultSort => "itemCode";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Hidden: true),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("itemId", "الصنف", "Item", ListFieldType.Id, Hidden: true),
        new("itemCode", "كود الصنف", "Item code", ListFieldType.Text, Searchable: true),
        new("itemName", "الصنف", "Item", ListFieldType.Text, Searchable: true),
        new("itemNameEn", "الصنف بالإنجليزي", "Item (English)", ListFieldType.Text, Searchable: true, Hidden: true),
        new("method", "الطريقة", "Method", ListFieldType.Enum, Groupable: true, Options: OperationsListOptions.Methods),
        new("sourceWarehouseCode", "يحول من", "Transfer from", ListFieldType.Text, Groupable: true),
        new("onHand", "الرصيد", "On hand", ListFieldType.Number),
        new("reserved", "المحجوز", "Reserved", ListFieldType.Number),
        new("incoming", "الوارد المتوقع", "Incoming", ListFieldType.Number),
        new("available", "المتاح", "Available", ListFieldType.Number),
        new("reorderPoint", "حد الطلب", "Reorder point", ListFieldType.Number),
        new("target", "الحد الأقصى", "Target", ListFieldType.Number, Hidden: true),
        new("suggestedQuantity", "المقترح", "Suggested", ListFieldType.Number),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: OperationsListOptions.SuggestionStatuses),
        new("targetNumber", "المستند", "Document", ListFieldType.Text, Searchable: true),
        new("calculatedAt", "حُسب في", "Calculated", ListFieldType.DateTime, Hidden: true),
    ];

    public override async Task<IQueryable<SuggestionRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        return from s in db.Suggestions.AsNoTracking()
               where visible.Contains(s.WarehouseId)
               join w in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on s.WarehouseId equals w.Id
               join i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on s.ItemId equals i.Id
               select new SuggestionRow
               {
                   Id = s.Id, RuleId = s.RuleId, WarehouseId = s.WarehouseId, WarehouseCode = w.Code, ItemId = s.ItemId, ItemCode = i.Code, ItemName = i.NameAr, ItemNameEn = i.NameEn, Method = s.Method,
                   SourceWarehouseCode = db.Warehouses.Where(x => x.Id == s.SourceWarehouseId).Select(x => x.Code).FirstOrDefault(), OnHand = s.OnHand, Reserved = s.Reserved,
                   Incoming = s.Incoming, Available = s.Available, ReorderPoint = s.ReorderPoint, Target = s.Target, SuggestedQuantity = s.SuggestedQuantity, Status = s.Status,
                   TargetNumber = s.TargetNumber, CalculatedAt = s.CalculatedAt,
               };
    }
}

// ------------------------------------------------------------------------------------------------
// Search: document and flow numbers
// ------------------------------------------------------------------------------------------------

internal sealed class TransferSearch(InventoryDbContext db, InventoryAccess access) : ISearchProvider
{
    public string Key => "inv.transfers";
    public string ModuleKey => ModuleKeys.Inventory;
    public string GroupAr => "التحويلات";
    public string GroupEn => "Transfers";
    public string Permission => Permissions.Key(InventoryModule.Transfers, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return await db.Transfers.AsNoTracking()
            .Where(d => (visible.Contains(d.FromWarehouseId) || visible.Contains(d.ToWarehouseId)) && ((d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)))
            .OrderByDescending(d => d.DocumentDate).Take(take)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Description, "/inventory/transfers/" + d.Id)).ToListAsync(ct);
    }
}

internal sealed class TransferRequestSearch(InventoryDbContext db, InventoryAccess access) : ISearchProvider
{
    public string Key => "inv.transferRequests";
    public string ModuleKey => ModuleKeys.Inventory;
    public string GroupAr => "طلبات التحويل";
    public string GroupEn => "Transfer requests";
    public string Permission => Permissions.Key(InventoryModule.TransferRequests, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return await db.TransferRequests.AsNoTracking()
            .Where(d => (visible.Contains(d.FromWarehouseId) || visible.Contains(d.ToWarehouseId)) && ((d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)))
            .OrderByDescending(d => d.DocumentDate).Take(take)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Reason, "/inventory/transfer-requests/" + d.Id)).ToListAsync(ct);
    }
}

internal sealed class CountSearch(InventoryDbContext db, InventoryAccess access) : ISearchProvider
{
    public string Key => "inv.counts";
    public string ModuleKey => ModuleKeys.Inventory;
    public string GroupAr => "جلسات الجرد";
    public string GroupEn => "Stock counts";
    public string Permission => Permissions.Key(InventoryModule.Counts, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return await db.Counts.AsNoTracking()
            .Where(d => visible.Contains(d.WarehouseId) && ((d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)))
            .OrderByDescending(d => d.DocumentDate).Take(take)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Description, "/inventory/counts/" + d.Id)).ToListAsync(ct);
    }
}

internal sealed class FlowSearch(InventoryDbContext db, InventoryAccess access) : ISearchProvider
{
    public string Key => "inv.flows";
    public string ModuleKey => ModuleKeys.Inventory;
    public string GroupAr => "الاستلام والتسليم بالمخازن";
    public string GroupEn => "Warehouse receipts and deliveries";
    public string Permission => Permissions.Key(InventoryModule.Flows, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return await db.Flows.AsNoTracking()
            .Where(f => visible.Contains(f.WarehouseId) && (f.Number.Contains(term) || (f.SourceNumber != null && f.SourceNumber.Contains(term))))
            .OrderByDescending(f => f.CreatedAt).Take(take)
            .Select(f => new SearchHit(f.Id, f.Number, f.SourceNumber, "/inventory/flows/" + f.Id)).ToListAsync(ct);
    }
}

// ------------------------------------------------------------------------------------------------
// Imports: min / max per item and warehouse; count lines
// ------------------------------------------------------------------------------------------------

/// <summary>Minimum and maximum per item and warehouse from Excel or CSV (an existing rule is updated).</summary>
internal sealed class ReorderRulesImport : IImportDefinition
{
    public string Key => "inv.reorderRules";
    public string ModuleKey => ModuleKeys.Inventory;
    public string NameAr => "حدود إعادة الطلب";
    public string NameEn => "Reorder rules (min / max)";
    public string Permission => Permissions.Key(InventoryModule.Replenishment, PermissionAction.Edit);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("warehouseCode", "كود المخزن", "Warehouse code", ImportColumnType.Text, true, "WH-001", MaxLength: 30),
        new("itemCode", "كود الصنف", "Item code", ImportColumnType.Text, true, "ITM-1001", MaxLength: 50),
        new("minQuantity", "الحد الأدنى", "Minimum", ImportColumnType.Number, true, "10"),
        new("maxQuantity", "الحد الأقصى", "Maximum", ImportColumnType.Number, false, "50"),
        new("reorderPoint", "حد إعادة الطلب", "Reorder point", ImportColumnType.Number, false, ""),
        new("orderMultiple", "مضاعفات الطلب", "Order multiple", ImportColumnType.Number, false, ""),
        new("sourceWarehouseCode", "يحول من مخزن", "Transfer from warehouse", ImportColumnType.Text, false, "", MaxLength: 30),
    ];

    private sealed record Parsed(ImportRow Row, SaveReorderRuleRequest Request);

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct) =>
        (await ReadAsync(rows, services, ct)).Errors;

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (parsed, _) = await ReadAsync(rows, services, ct);
        var db = services.GetRequiredService<InventoryDbContext>();
        var service = services.GetRequiredService<ReplenishmentService>();
        foreach (var p in parsed)
        {
            var existing = await db.ReorderRules.FirstOrDefaultAsync(r => r.WarehouseId == p.Request.WarehouseId && r.ItemId == p.Request.ItemId, ct);
            await service.SaveRuleAsync(existing, p.Request, ct);
        }

        return parsed.Count;
    }

    private static async Task<(List<Parsed> Parsed, List<ImportRowError> Errors)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var access = services.GetRequiredService<InventoryAccess>();
        var warehouses = await (await access.WarehousesAsync(db.Warehouses.AsNoTracking(), ct)).ToDictionaryAsync(w => w.Code, StringComparer.OrdinalIgnoreCase, ct);
        var all = await db.Warehouses.AsNoTracking().ToDictionaryAsync(w => w.Code, StringComparer.OrdinalIgnoreCase, ct);
        var codes = rows.Select(r => r.Text("itemCode")).Where(c => c is not null).Distinct().ToList();
        var items = await db.Items.AsNoTracking().Where(i => codes.Contains(i.Code)).ToDictionaryAsync(i => i.Code, StringComparer.OrdinalIgnoreCase, ct);
        var errors = new List<ImportRowError>();
        var parsed = new List<Parsed>();
        var seen = new HashSet<(Guid, Guid)>();
        foreach (var row in rows)
        {
            var before = errors.Count;
            void Error(string column, string code) => errors.Add(new ImportRowError(row.RowNumber, column, code));
            if (!warehouses.TryGetValue(row.Text("warehouseCode")!, out var warehouse))
            {
                Error("warehouseCode", InventoryErrorCodes.WarehouseNotFound);
                continue;
            }

            if (!items.TryGetValue(row.Text("itemCode")!, out var item) || !item.IsStockable)
            {
                Error("itemCode", item is null ? InventoryErrorCodes.ItemNotFound : InventoryErrorCodes.ItemNotStockable);
                continue;
            }

            if (!seen.Add((warehouse.Id, item.Id)))
            {
                Error("itemCode", ErrorCodes.DuplicateCode);
            }

            var min = row.Number("minQuantity") ?? -1;
            var max = row.Number("maxQuantity");
            var point = row.Number("reorderPoint");
            var multiple = row.Number("orderMultiple");
            if (min < 0 || max is { } m && m < min || point is < 0 || point is { } p && max is { } top && p > top || multiple is <= 0)
            {
                Error("minQuantity", InventoryErrorCodes.InvalidReorderRule);
            }

            Guid? source = null;
            if (row.Text("sourceWarehouseCode") is { } sourceCode)
            {
                if (!all.TryGetValue(sourceCode, out var s) || s.Id == warehouse.Id || s.CompanyId != warehouse.CompanyId)
                {
                    Error("sourceWarehouseCode", InventoryErrorCodes.WarehouseNotFound);
                }
                else
                {
                    source = s.Id;
                }
            }

            if (errors.Count == before)
            {
                parsed.Add(new Parsed(row, new SaveReorderRuleRequest(warehouse.Id, item.Id, min, max, point, multiple, source)));
            }
        }

        return (parsed, errors);
    }
}

/// <summary>
/// Count lines from Excel or CSV (a counter's sheet typed or exported from a scanner): the count (parameter <c>countId</c>, while counting), per
/// row the location, item, batch or serial and the quantity counted, which sets the line's count of its round.
/// </summary>
internal sealed class CountLinesImport : IImportDefinition
{
    public string Key => "inv.countLines";
    public string ModuleKey => ModuleKeys.Inventory;
    public string NameAr => "أسطر الجرد";
    public string NameEn => "Count lines";
    public string Permission => Permissions.Key(InventoryModule.Counts, PermissionAction.Edit);

    public IReadOnlyList<ImportParameter> Parameters { get; } = [new("countId", "جلسة الجرد", "Count session", ImportColumnType.Text, true, 40)];

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("locationCode", "الموقع", "Location", ImportColumnType.Text, false, "MAIN", MaxLength: 30),
        new("itemCode", "كود الصنف", "Item code", ImportColumnType.Text, true, "ITM-1001", MaxLength: 50),
        new("batchNumber", "التشغيلة", "Batch", ImportColumnType.Text, false, "", MaxLength: 60),
        new("expiryDate", "تاريخ الانتهاء", "Expiry date", ImportColumnType.Date, false, ""),
        new("serialNumber", "الرقم المسلسل", "Serial number", ImportColumnType.Text, false, "", MaxLength: 100),
        new("quantity", "الكمية", "Quantity", ImportColumnType.Number, true, "12"),
        new("unitCode", "الوحدة", "Unit", ImportColumnType.Text, false, "", MaxLength: 20),
    ];

    private sealed record Parsed(ImportRow Row, CountEntryRequest Request);

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct) =>
        (await ReadAsync(rows, services, ct)).Errors;

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (parsed, _, countId) = await ReadAsync(rows, services, ct);
        var counts = services.GetRequiredService<CountService>();
        foreach (var p in parsed)
        {
            await counts.AddEntryAsync(countId!.Value, p.Request, "import", null, ct);
        }

        return parsed.Count;
    }

    private static async Task<(List<Parsed> Parsed, List<ImportRowError> Errors, Guid? CountId)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var access = services.GetRequiredService<InventoryAccess>();
        var context = services.GetRequiredService<IImportContext>();
        var errors = new List<ImportRowError>();
        var visible = await access.VisibleIdsAsync(ct);
        if (!Guid.TryParse(context.Parameter("countId"), out var countId)
            || await db.Counts.AsNoTracking().FirstOrDefaultAsync(c => c.Id == countId && visible.Contains(c.WarehouseId), ct) is not { } count)
        {
            errors.Add(new ImportRowError(0, "countId", "NOT_FOUND"));
            return ([], errors, null);
        }

        if (count.Status != DocumentStatus.Draft || count.Stage != CountStage.Counting)
        {
            errors.Add(new ImportRowError(0, "countId", InventoryErrorCodes.CountStage));
            return ([], errors, null);
        }

        var locations = await db.Locations.AsNoTracking().Where(l => l.WarehouseId == count.WarehouseId).ToDictionaryAsync(l => l.Code, StringComparer.OrdinalIgnoreCase, ct);
        var codes = rows.Select(r => r.Text("itemCode")).Where(c => c is not null).Distinct().ToList();
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Where(i => codes.Contains(i.Code)).ToDictionaryAsync(i => i.Code, StringComparer.OrdinalIgnoreCase, ct);
        var units = await db.Units.AsNoTracking().ToDictionaryAsync(u => u.Code, StringComparer.OrdinalIgnoreCase, ct);
        var parsed = new List<Parsed>();
        foreach (var row in rows)
        {
            var before = errors.Count;
            void Error(string column, string code) => errors.Add(new ImportRowError(row.RowNumber, column, code));
            if (!items.TryGetValue(row.Text("itemCode")!, out var item))
            {
                Error("itemCode", InventoryErrorCodes.ItemNotFound);
                continue;
            }

            Guid? locationId = null;
            if (row.Text("locationCode") is { } code)
            {
                if (!locations.TryGetValue(code, out var location) || !CountService.Countable.Contains(location.Kind))
                {
                    Error("locationCode", InventoryErrorCodes.LocationNotFound);
                }
                else
                {
                    locationId = location.Id;
                }
            }

            Guid? unitId = null;
            if (row.Text("unitCode") is { } unitCode)
            {
                if (!units.TryGetValue(unitCode, out var unit) || item.Units.All(u => u.UnitId != unit.Id))
                {
                    Error("unitCode", InventoryErrorCodes.UnitNotAllowed);
                }
                else
                {
                    unitId = unit.Id;
                }
            }

            var quantity = row.Number("quantity");
            if (quantity is null or < 0)
            {
                Error("quantity", "MUST_BE_POSITIVE");
            }

            if (item.Tracking == ItemTracking.Batch && row.Text("batchNumber") is null)
            {
                Error("batchNumber", InventoryErrorCodes.BatchRequired);
            }

            if (item.Tracking == ItemTracking.Serial && row.Text("serialNumber") is null)
            {
                Error("serialNumber", InventoryErrorCodes.SerialRequired);
            }

            if (errors.Count == before)
            {
                var serial = item.Tracking == ItemTracking.Serial;
                parsed.Add(new Parsed(row, new CountEntryRequest(ItemId: item.Id, LocationId: locationId, BatchNumber: row.Text("batchNumber"), ExpiryDate: row.Date("expiryDate"),
                    Quantity: serial ? 1 : quantity!.Value, UnitId: unitId, Mode: serial ? CountEntryMode.Add : CountEntryMode.Set, SerialNumber: row.Text("serialNumber"))));
            }
        }

        return (parsed, errors, countId);
    }
}

// ------------------------------------------------------------------------------------------------
// Printing: the transfer, the transfer request, the count sheet (blind without the book quantity) and the pick list
// ------------------------------------------------------------------------------------------------

internal static class OperationsPrint
{
    public static string Quantity(decimal q) => q.ToString("#,##0.######", CultureInfo.InvariantCulture);

    public static string Money(decimal a) => a.ToString("#,##0.00", CultureInfo.InvariantCulture);

    public static async Task<(Dictionary<Guid, Item> Items, Dictionary<Guid, string> Units, Dictionary<Guid, StockLocation> Locations, Dictionary<Guid, Warehouse> Warehouses)>
        LookupsAsync(InventoryDbContext db, IEnumerable<Guid> itemIds, IEnumerable<Guid> warehouseIds, CancellationToken ct)
    {
        var items = itemIds.Distinct().ToList();
        var houses = warehouseIds.Distinct().ToList();
        return (await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => items.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct),
            await db.Units.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).ToDictionaryAsync(u => u.Id, u => u.Code, ct),
            await db.Locations.AsNoTracking().Where(l => houses.Contains(l.WarehouseId)).ToDictionaryAsync(l => l.Id, ct),
            await db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(w => houses.Contains(w.Id)).ToDictionaryAsync(w => w.Id, ct));
    }
}

internal sealed class TransferPrint(InventoryDbContext db, InventoryAccess access) : IPrintModelProvider
{
    public string DocumentTypeKey => InventoryDocumentTypes.Transfer;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var d = await db.Transfers.AsNoTracking().Include(x => x.Lines).FirstOrDefaultAsync(x => x.Id == documentId && (visible.Contains(x.FromWarehouseId) || visible.Contains(x.ToWarehouseId)), ct)
                ?? throw ApiException.NotFound();
        var (items, units, locations, warehouses) = await OperationsPrint.LookupsAsync(db, d.Lines.Select(l => l.ItemId), [d.FromWarehouseId, d.ToWarehouseId], ct);
        var costs = await access.SeesCostAsync(ct);
        var rows = d.Lines.OrderBy(l => l.LineNo).Select(l => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
        {
            ["line"] = l.LineNo.ToString(CultureInfo.InvariantCulture),
            ["item"] = items.TryGetValue(l.ItemId, out var i) ? $"{i.Code} · {i.NameAr}" : "",
            ["unit"] = units.GetValueOrDefault(l.UnitId) ?? "",
            ["quantity"] = OperationsPrint.Quantity(l.Quantity),
            ["tracking"] = string.Join(", ", new[] { l.BatchNumber, string.Join(" ", l.Serials) }.Where(s => !string.IsNullOrWhiteSpace(s))),
            ["from"] = l.FromLocationId is { } f && locations.TryGetValue(f, out var fl) ? fl.Code : "",
            ["to"] = l.ToLocationId is { } t && locations.TryGetValue(t, out var tl) ? tl.Code : "",
        }).ToList();
        var from = warehouses[d.FromWarehouseId];
        var to = warehouses[d.ToWarehouseId];
        var totals = new List<PrintField> { new("quantity", "إجمالي الكمية", "Total quantity", OperationsPrint.Quantity(d.TotalQuantity)) };
        if (costs && d.Status is DocumentStatus.Posted or DocumentStatus.Cancelled)
        {
            totals.Add(new PrintField("cost", "التكلفة", "Cost", $"{OperationsPrint.Money(d.TotalCost)} {d.CurrencyCode}"));
        }

        return new PrintModel("إذن تحويل مخزني", "Stock transfer", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [
                new("from", "من مخزن", "From", $"{from.Code} · {from.NameAr} | {from.NameEn}"), new("to", "إلى مخزن", "To", $"{to.Code} · {to.NameAr} | {to.NameEn}"),
                new("transit", "الطريقة", "Route", d.UseInTransit ? "عبر بضاعة في الطريق | Through in transit" : "مباشر | Direct"),
                new("description", "البيان", "Description", d.Description), new("reference", "المرجع", "Reference", d.Reference),
            ],
            [
                new("line", "#", "#", Numeric: true), new("item", "الصنف", "Item"), new("unit", "الوحدة", "Unit"), new("quantity", "الكمية", "Quantity", Numeric: true),
                new("tracking", "التشغيلة / المسلسل", "Batch / serial"), new("from", "من موقع", "From bin"), new("to", "إلى موقع", "To bin"),
            ],
            rows, totals, null, d.Notes, d.Status.ToString());
    }
}

internal sealed class TransferRequestPrint(InventoryDbContext db, InventoryAccess access) : IPrintModelProvider
{
    public string DocumentTypeKey => InventoryDocumentTypes.TransferRequest;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var d = await db.TransferRequests.AsNoTracking().Include(x => x.Lines)
                    .FirstOrDefaultAsync(x => x.Id == documentId && (visible.Contains(x.FromWarehouseId) || visible.Contains(x.ToWarehouseId)), ct) ?? throw ApiException.NotFound();
        var (items, units, _, warehouses) = await OperationsPrint.LookupsAsync(db, d.Lines.Select(l => l.ItemId), [d.FromWarehouseId, d.ToWarehouseId], ct);
        var rows = d.Lines.OrderBy(l => l.LineNo).Select(l => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
        {
            ["line"] = l.LineNo.ToString(CultureInfo.InvariantCulture), ["item"] = items.TryGetValue(l.ItemId, out var i) ? $"{i.Code} · {i.NameAr}" : "",
            ["unit"] = units.GetValueOrDefault(l.UnitId) ?? "", ["quantity"] = OperationsPrint.Quantity(l.Quantity),
        }).ToList();
        return new PrintModel("طلب تحويل", "Transfer request", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [
                new("from", "المخزن المورد", "Supplying warehouse", warehouses[d.FromWarehouseId].Code), new("to", "المخزن الطالب", "Requesting warehouse", warehouses[d.ToWarehouseId].Code),
                new("neededBy", "مطلوب في", "Needed by", d.NeededBy?.ToString("yyyy-MM-dd")), new("reason", "السبب", "Reason", d.Reason),
            ],
            [new("line", "#", "#", Numeric: true), new("item", "الصنف", "Item"), new("unit", "الوحدة", "Unit"), new("quantity", "الكمية", "Quantity", Numeric: true)],
            rows, [new("quantity", "إجمالي الكمية", "Total quantity", OperationsPrint.Quantity(d.TotalQuantity))], null, d.Notes, d.Status.ToString());
    }
}

/// <summary>The count sheet: what to count where. A blind count never prints the book quantity; once closed, the sheet shows the counts.</summary>
internal sealed class CountPrint(InventoryDbContext db, InventoryAccess access, IPermissionChecker permissions) : IPrintModelProvider
{
    public string DocumentTypeKey => InventoryDocumentTypes.Count;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var d = await db.Counts.AsNoTracking().Include(x => x.Lines).FirstOrDefaultAsync(x => x.Id == documentId && visible.Contains(x.WarehouseId), ct) ?? throw ApiException.NotFound();
        var (items, units, locations, warehouses) = await OperationsPrint.LookupsAsync(db, d.Lines.Select(l => l.ItemId), [d.WarehouseId], ct);
        var showBook = !d.IsBlind || await permissions.HasAsync(Permissions.Key(InventoryModule.Counts, PermissionAction.Approve), ct) && d.Stage == CountStage.Counted;
        var rows = d.Lines.OrderBy(l => locations.TryGetValue(l.LocationId, out var loc) ? loc.Code : "").ThenBy(l => l.LineNo).Select(l =>
        {
            var item = items.GetValueOrDefault(l.ItemId);
            var row = new Dictionary<string, string>
            {
                ["line"] = l.LineNo.ToString(CultureInfo.InvariantCulture), ["location"] = locations.TryGetValue(l.LocationId, out var loc) ? loc.Code : "",
                ["item"] = item is null ? "" : $"{item.Code} · {item.NameAr}", ["unit"] = item is null ? "" : units.GetValueOrDefault(item.BaseUnitId) ?? "",
                ["batch"] = l.BatchNumber ?? "", ["counted"] = l.CountedQuantity is { } c ? OperationsPrint.Quantity(c) : "",
            };
            if (showBook)
            {
                row["book"] = OperationsPrint.Quantity(l.BookQuantity);
            }

            return (IReadOnlyDictionary<string, string>)row;
        }).ToList();
        var columns = new List<PrintColumn>
        {
            new("line", "#", "#", Numeric: true), new("location", "الموقع", "Location"), new("item", "الصنف", "Item"), new("batch", "التشغيلة", "Batch"), new("unit", "الوحدة", "Unit"),
        };
        if (showBook)
        {
            columns.Add(new PrintColumn("book", "الرصيد الدفتري", "Book", Numeric: true));
        }

        columns.Add(new PrintColumn("counted", "المعدود", "Counted", Numeric: true));
        var warehouse = warehouses[d.WarehouseId];
        return new PrintModel(d.IsBlind ? "ورقة جرد أعمى" : "ورقة جرد", d.IsBlind ? "Blind count sheet" : "Count sheet", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId,
            d.CurrencyCode,
            [
                new("warehouse", "المخزن", "Warehouse", $"{warehouse.Code} · {warehouse.NameAr} | {warehouse.NameEn}"), new("scope", "النطاق", "Scope", d.Scope.ToString()),
                new("stage", "المرحلة", "Stage", d.Stage.ToString()), new("snapshot", "تجميد الرصيد", "Snapshot", d.SnapshotAt?.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture)),
            ],
            columns, rows, [new("lines", "عدد الأسطر", "Lines", d.Lines.Count.ToString(CultureInfo.InvariantCulture))], null, d.Notes, d.Status.ToString());
    }
}

// ------------------------------------------------------------------------------------------------
// Recycle bin: drafts
// ------------------------------------------------------------------------------------------------

internal sealed class TransferRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, StockTransfer>(db)
{
    public override string EntityType => InventoryDocumentTypes.Transfer;
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string NameAr => "تحويل مخزني";
    public override string NameEn => "Stock transfer";
    public override string Permission => Permissions.Key(InventoryModule.Transfers, PermissionAction.Edit);

    protected override IQueryable<StockTransfer> Deleted(IQueryable<StockTransfer> query) => query.Where(d => d.Status == DocumentStatus.Draft);

    protected override string TitleOf(StockTransfer entity) => $"{entity.DraftReference} · {entity.Description}";
}

internal sealed class TransferRequestRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, TransferRequest>(db)
{
    public override string EntityType => InventoryDocumentTypes.TransferRequest;
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string NameAr => "طلب تحويل";
    public override string NameEn => "Transfer request";
    public override string Permission => Permissions.Key(InventoryModule.TransferRequests, PermissionAction.Edit);

    protected override IQueryable<TransferRequest> Deleted(IQueryable<TransferRequest> query) => query.Where(d => d.Status == DocumentStatus.Draft);

    protected override string TitleOf(TransferRequest entity) => $"{entity.DraftReference} · {entity.Reason}";
}

internal sealed class CountRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, StockCount>(db)
{
    public override string EntityType => InventoryDocumentTypes.Count;
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string NameAr => "جلسة جرد";
    public override string NameEn => "Stock count";
    public override string Permission => Permissions.Key(InventoryModule.Counts, PermissionAction.Edit);

    protected override IQueryable<StockCount> Deleted(IQueryable<StockCount> query) => query.Where(d => d.Status == DocumentStatus.Draft);

    protected override string TitleOf(StockCount entity) => $"{entity.DraftReference} · {entity.Description}";
}

internal sealed class LabelTemplateRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, LabelTemplate>(db)
{
    public override string EntityType => LabelTemplate.EntityType;
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string NameAr => "قالب ملصق";
    public override string NameEn => "Label template";
    public override string Permission => Permissions.Key(InventoryModule.Labels, PermissionAction.Edit);

    protected override string TitleOf(LabelTemplate entity) => $"{entity.Code} · {entity.NameAr}";
}
