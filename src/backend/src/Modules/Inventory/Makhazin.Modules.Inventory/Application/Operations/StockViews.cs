using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Inventory.Application;

// ------------------------------------------------------------------------------------------------
// What the stock screens list besides the balances: availability per item and warehouse, the open reservations and expected receipts, and
// the cost adjustments (value entries after the movement).
// ------------------------------------------------------------------------------------------------

public sealed class AvailabilityRow
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public Guid WarehouseId { get; set; }
    public string WarehouseCode { get; set; } = "";
    public Guid ItemId { get; set; }
    public string ItemCode { get; set; } = "";
    public string ItemName { get; set; } = "";
    public string ItemNameEn { get; set; } = "";
    public Guid? CategoryId { get; set; }
    public Guid? GroupId { get; set; }
    public string UnitCode { get; set; } = "";
    public decimal OnHand { get; set; }
    public decimal Reserved { get; set; }
    public decimal Incoming { get; set; }
    public decimal Available { get; set; }
    public decimal OtherLocations { get; set; }
    public bool IsNegative { get; set; }
}

/// <summary>
/// Availability per item and warehouse (SPEC §5.6): on hand (default and bin locations) − reserved + expected, with what is in the locations
/// that are not available (receiving, quality, damaged, in transit…) next to it. The same figures as <see cref="IStockCommitments.AvailabilityAsync"/>.
/// </summary>
internal sealed class AvailabilityList : ListSource<AvailabilityRow>
{
    public override string Key => "inv.availability";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.Export);
    public override string DefaultSort => "itemCode";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("companyId", "الشركة", "Company", ListFieldType.Id, Hidden: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Hidden: true),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("itemId", "الصنف", "Item", ListFieldType.Id, Hidden: true),
        new("itemCode", "كود الصنف", "Item code", ListFieldType.Text, Searchable: true, Groupable: true),
        new("itemName", "الصنف", "Item", ListFieldType.Text, Searchable: true),
        new("itemNameEn", "الصنف بالإنجليزي", "Item (English)", ListFieldType.Text, Searchable: true, Hidden: true),
        new("categoryId", "التصنيف", "Category", ListFieldType.Id, Hidden: true),
        new("groupId", "المجموعة", "Group", ListFieldType.Id, Hidden: true),
        new("onHand", "الرصيد", "On hand", ListFieldType.Number),
        new("reserved", "المحجوز", "Reserved", ListFieldType.Number),
        new("incoming", "الوارد المتوقع", "Expected", ListFieldType.Number),
        new("available", "المتاح", "Available", ListFieldType.Number),
        new("otherLocations", "في مواقع غير متاحة", "In other locations", ListFieldType.Number, Hidden: true),
        new("unitCode", "الوحدة", "Unit", ListFieldType.Text, Groupable: true),
        new("isNegative", "رصيد سالب", "Negative", ListFieldType.Boolean, Groupable: true, Hidden: true),
    ];

    public override async Task<IQueryable<AvailabilityRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        var units = db.Units.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]);
        var pairs = db.Balances.AsNoTracking().Where(b => visible.Contains(b.WarehouseId)).Select(b => new { b.CompanyId, b.WarehouseId, b.ItemId })
            .Union(db.Commitments.AsNoTracking().Where(c => c.Status == CommitmentStatus.Open && visible.Contains(c.WarehouseId)).Select(c => new { c.CompanyId, c.WarehouseId, c.ItemId }));
        return from p in pairs
               join w in db.Warehouses.AsNoTracking() on p.WarehouseId equals w.Id
               join i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on p.ItemId equals i.Id
               let shelf = db.Balances.Where(b => b.WarehouseId == p.WarehouseId && b.ItemId == p.ItemId
                       && db.Locations.Any(l => l.Id == b.LocationId && (l.Kind == LocationKind.Default || l.Kind == LocationKind.Bin))).Sum(b => (decimal?)b.Quantity) ?? 0
               let all = db.Balances.Where(b => b.WarehouseId == p.WarehouseId && b.ItemId == p.ItemId).Sum(b => (decimal?)b.Quantity) ?? 0
               let reserved = db.Commitments.Where(c => c.Status == CommitmentStatus.Open && c.Kind == CommitmentKind.Reservation && c.WarehouseId == p.WarehouseId && c.ItemId == p.ItemId)
                   .Sum(c => (decimal?)c.Quantity) ?? 0
               let incoming = db.Commitments.Where(c => c.Status == CommitmentStatus.Open && c.Kind == CommitmentKind.Incoming && c.WarehouseId == p.WarehouseId && c.ItemId == p.ItemId)
                   .Sum(c => (decimal?)c.Quantity) ?? 0
               select new AvailabilityRow
               {
                   // A balance (else a commitment) of the pair: unique per row, so the grid can tell the rows apart.
                   Id = db.Balances.Where(b => b.WarehouseId == p.WarehouseId && b.ItemId == p.ItemId).OrderBy(b => b.Id).Select(b => (Guid?)b.Id).FirstOrDefault()
                        ?? db.Commitments.Where(c => c.Status == CommitmentStatus.Open && c.WarehouseId == p.WarehouseId && c.ItemId == p.ItemId).OrderBy(c => c.Id)
                            .Select(c => (Guid?)c.Id).FirstOrDefault()
                        ?? p.ItemId,
                   CompanyId = p.CompanyId, WarehouseId = p.WarehouseId, WarehouseCode = w.Code, ItemId = p.ItemId, ItemCode = i.Code, ItemName = i.NameAr, ItemNameEn = i.NameEn,
                   CategoryId = i.CategoryId, GroupId = i.GroupId,
                   UnitCode = units.Where(u => u.Id == i.BaseUnitId).Select(u => u.Code).FirstOrDefault() ?? "",
                   OnHand = shelf, Reserved = reserved, Incoming = incoming, Available = shelf - reserved + incoming, OtherLocations = all - shelf,
                   IsNegative = db.Balances.Any(b => b.WarehouseId == p.WarehouseId && b.ItemId == p.ItemId && b.Quantity < 0),
               };
    }
}

public sealed class CommitmentRow
{
    public Guid Id { get; set; }
    public CommitmentKind Kind { get; set; }
    public CommitmentStatus Status { get; set; }
    public Guid CompanyId { get; set; }
    public Guid WarehouseId { get; set; }
    public string WarehouseCode { get; set; } = "";
    public Guid ItemId { get; set; }
    public string ItemCode { get; set; } = "";
    public string ItemName { get; set; } = "";
    public string ItemNameEn { get; set; } = "";
    public string? BatchNumber { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public decimal Requested { get; set; }
    public decimal Quantity { get; set; }
    public decimal Consumed { get; set; }
    public string UnitCode { get; set; } = "";
    public DateOnly? Date { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>The register of reservations and expected receipts (ADR 0011 §4) in the user's warehouses.</summary>
internal sealed class CommitmentsList : ListSource<CommitmentRow>
{
    public override string Key => "inv.commitments";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.Export);
    public override string DefaultSort => "date";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("kind", "النوع", "Kind", ListFieldType.Enum, Groupable: true, Options: [new("Reservation", "حجز", "Reservation"), new("Incoming", "وارد متوقع", "Expected receipt")]),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true,
            Options: [new("Open", "مفتوح", "Open"), new("Consumed", "تم", "Consumed"), new("Released", "أُلغي حجزه", "Released")]),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Hidden: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Hidden: true),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("itemId", "الصنف", "Item", ListFieldType.Id, Hidden: true),
        new("itemCode", "كود الصنف", "Item code", ListFieldType.Text, Searchable: true, Groupable: true),
        new("itemName", "الصنف", "Item", ListFieldType.Text, Searchable: true),
        new("itemNameEn", "الصنف بالإنجليزي", "Item (English)", ListFieldType.Text, Searchable: true, Hidden: true),
        new("batchNumber", "التشغيلة", "Batch", ListFieldType.Text, Hidden: true),
        new("quantity", "المفتوح", "Open quantity", ListFieldType.Number),
        new("requested", "المطلوب", "Requested", ListFieldType.Number),
        new("consumed", "تم", "Consumed", ListFieldType.Number),
        new("unitCode", "الوحدة", "Unit", ListFieldType.Text),
        new("sourceType", "نوع المستند", "Document type", ListFieldType.Text, Groupable: true, Hidden: true),
        new("sourceId", "المستند", "Document", ListFieldType.Id, Hidden: true),
        new("sourceNumber", "رقم المستند", "Document no.", ListFieldType.Text, Searchable: true),
        new("date", "التاريخ", "Date", ListFieldType.Date),
        new("createdAt", "أُنشئ في", "Created", ListFieldType.DateTime, Hidden: true),
    ];

    public override async Task<IQueryable<CommitmentRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        var units = db.Units.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]);
        return from c in db.Commitments.AsNoTracking()
               where visible.Contains(c.WarehouseId)
               join w in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on c.WarehouseId equals w.Id
               join i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on c.ItemId equals i.Id
               select new CommitmentRow
               {
                   Id = c.Id, Kind = c.Kind, Status = c.Status, CompanyId = c.CompanyId, WarehouseId = c.WarehouseId, WarehouseCode = w.Code, ItemId = c.ItemId, ItemCode = i.Code,
                   ItemName = i.NameAr, ItemNameEn = i.NameEn, BatchNumber = db.Batches.Where(b => b.Id == c.BatchId).Select(b => b.Number).FirstOrDefault(),
                   SourceType = c.SourceType, SourceId = c.SourceId, SourceNumber = c.SourceNumber, Requested = c.Requested, Quantity = c.Quantity, Consumed = c.Consumed,
                   UnitCode = units.Where(u => u.Id == i.BaseUnitId).Select(u => u.Code).FirstOrDefault() ?? "",
                   Date = c.Date, CreatedAt = c.CreatedAt,
               };
    }
}

public sealed class CostAdjustmentRow
{
    public Guid Id { get; set; }
    public DateOnly PostingDate { get; set; }
    public DateOnly EntryDate { get; set; }
    public ValueEntryType Type { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid WarehouseId { get; set; }
    public string WarehouseCode { get; set; } = "";
    public Guid ItemId { get; set; }
    public string ItemCode { get; set; } = "";
    public string ItemName { get; set; } = "";
    public string ItemNameEn { get; set; } = "";
    public StockMovementKind Kind { get; set; }
    public string MovementSourceType { get; set; } = "";
    public Guid MovementSourceId { get; set; }
    public string? MovementSourceNumber { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public decimal CostAmount { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>
/// The cost adjustments (ADR 0010 §4): every value entry that is not the movement's own cost — late costs (bills, freight), revaluations, the
/// adjustments of the cost replay and the rounding residuals — with the movement it corrects and the document that caused it. A cost list: it
/// needs <c>sensitive.viewCost</c> as well.
/// </summary>
internal sealed class CostAdjustmentsList : ListSource<CostAdjustmentRow>
{
    public override string Key => "inv.costAdjustments";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Reports, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Reports, PermissionAction.Export);
    public override string DefaultSort => "postingDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("postingDate", "تاريخ القيد", "Posting date", ListFieldType.Date, Groupable: true),
        new("entryDate", "تاريخ الحركة", "Movement date", ListFieldType.Date, Hidden: true),
        new("type", "نوع التسوية", "Type", ListFieldType.Enum, Groupable: true,
            Options:
            [
                new("LateCost", "تكلفة لاحقة", "Late cost"), new("Revaluation", "إعادة تقييم", "Revaluation"), new("Adjustment", "تسوية تكلفة", "Cost adjustment"),
                new("Rounding", "فرق تقريب", "Rounding"),
            ]),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Hidden: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Hidden: true),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("itemId", "الصنف", "Item", ListFieldType.Id, Hidden: true),
        new("itemCode", "كود الصنف", "Item code", ListFieldType.Text, Searchable: true, Groupable: true),
        new("itemName", "الصنف", "Item", ListFieldType.Text, Searchable: true),
        new("itemNameEn", "الصنف بالإنجليزي", "Item (English)", ListFieldType.Text, Searchable: true, Hidden: true),
        new("kind", "الحركة", "Movement", ListFieldType.Enum, Groupable: true, Options: InventoryListOptions.Kinds),
        new("movementSourceType", "نوع مستند الحركة", "Movement document type", ListFieldType.Text, Hidden: true),
        new("movementSourceId", "مستند الحركة", "Movement document", ListFieldType.Id, Hidden: true),
        new("movementSourceNumber", "مستند الحركة", "Movement document", ListFieldType.Text, Searchable: true),
        new("sourceType", "نوع مستند التسوية", "Source type", ListFieldType.Text, Groupable: true, Hidden: true),
        new("sourceId", "مستند التسوية", "Source", ListFieldType.Id, Hidden: true),
        new("sourceNumber", "سبب التسوية", "Caused by", ListFieldType.Text, Searchable: true),
        new("costAmount", "القيمة", "Amount", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewCost),
        new("createdAt", "سُجّل في", "Recorded", ListFieldType.DateTime, Hidden: true),
    ];

    public override async Task<IQueryable<CostAdjustmentRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var access = services.GetRequiredService<InventoryAccess>();
        if (!await access.SeesCostAsync(ct))
        {
            throw ApiException.Forbidden(ErrorCodes.PermissionDenied);
        }

        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await access.VisibleIdsAsync(ct);
        return from v in db.ValueEntries.AsNoTracking()
               where v.Type != ValueEntryType.Direct && visible.Contains(v.WarehouseId)
               join e in db.StockEntries.AsNoTracking() on v.StockEntryId equals e.Id
               join w in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on v.WarehouseId equals w.Id
               join i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on v.ItemId equals i.Id
               select new CostAdjustmentRow
               {
                   Id = v.Id, PostingDate = v.PostingDate, EntryDate = v.EntryDate, Type = v.Type, CompanyId = v.CompanyId, BranchId = v.BranchId, WarehouseId = v.WarehouseId,
                   WarehouseCode = w.Code, ItemId = v.ItemId, ItemCode = i.Code, ItemName = i.NameAr, ItemNameEn = i.NameEn, Kind = e.Kind, MovementSourceType = e.SourceType,
                   MovementSourceId = e.SourceId, MovementSourceNumber = e.SourceNumber, SourceType = v.SourceType, SourceId = v.SourceId, SourceNumber = v.SourceNumber,
                   CostAmount = v.CostAmount, CreatedAt = v.CreatedAt,
               };
    }
}
