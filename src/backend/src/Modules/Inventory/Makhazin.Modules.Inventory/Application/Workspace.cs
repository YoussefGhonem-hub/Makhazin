using System.Globalization;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Inventory.Application;

internal static class InventoryListOptions
{
    public static readonly IReadOnlyList<ListOption> ItemTypes =
        [new("Stockable", "مخزني", "Stockable"), new("Service", "خدمي", "Service"), new("Consumable", "مستهلك", "Consumable")];

    public static readonly IReadOnlyList<ListOption> Tracking = [new("None", "بدون", "None"), new("Batch", "تشغيلة", "Batch / lot"), new("Serial", "رقم مسلسل", "Serial number")];

    public static readonly IReadOnlyList<ListOption> Statuses =
    [
        new("Draft", "مسودة", "Draft"), new("PendingApproval", "بانتظار الاعتماد", "Pending approval"), new("Approved", "معتمد", "Approved"),
        new("Posted", "مرحّل", "Posted"), new("Cancelled", "ملغي", "Cancelled"),
    ];

    public static readonly IReadOnlyList<ListOption> Kinds =
    [
        new("Opening", "رصيد أول المدة", "Opening"), new("Purchase", "استلام مشتريات", "Purchase"), new("PurchaseReturn", "مرتجع مشتريات", "Purchase return"),
        new("Sale", "تسليم مبيعات", "Sale"), new("SaleReturn", "مرتجع مبيعات", "Sale return"), new("Transfer", "تحويل", "Transfer"),
        new("CountAdjustment", "تسوية جرد", "Count adjustment"), new("Scrap", "إهلاك وتالف", "Scrap"), new("InternalIssue", "صرف داخلي", "Internal issue"),
        new("Adjustment", "تسوية", "Adjustment"), new("Production", "إنتاج", "Production"), new("Consumption", "صرف خامات", "Consumption"), new("Pos", "نقطة بيع", "POS"),
    ];

    public static readonly IReadOnlyList<ListOption> LocationKinds =
    [
        new("Default", "المخزن", "Stock"), new("Bin", "خانة", "Bin"), new("Receiving", "استلام", "Receiving"), new("Quality", "فحص جودة", "Quality"),
        new("Damaged", "تالف", "Damaged"), new("InTransit", "في الطريق", "In transit"), new("SalesRepCustody", "عهدة مندوب", "Sales rep custody"),
        new("Packing", "تغليف", "Packing"), new("Output", "منطقة الشحن", "Output"),
    ];
}

// ------------------------------------------------------------------------------------------------
// Lists
// ------------------------------------------------------------------------------------------------

public sealed class ItemRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public ItemType Type { get; set; }
    public ItemTracking Tracking { get; set; }
    public bool HasExpiry { get; set; }
    public Guid? CategoryId { get; set; }
    public string? CategoryName { get; set; }
    public string? CategoryNameEn { get; set; }
    public Guid? GroupId { get; set; }
    public string? GroupName { get; set; }
    public string? GroupNameEn { get; set; }
    public Guid? BrandId { get; set; }
    public string? BrandName { get; set; }
    public string? BrandNameEn { get; set; }
    public string UnitCode { get; set; } = "";
    public string? Barcode { get; set; }
    public Guid? TaxCategoryId { get; set; }
    public bool IsWeighed { get; set; }
    public bool IsTemplate { get; set; }
    public Guid? TemplateId { get; set; }
    public decimal OnHand { get; set; }
    public bool IsActive { get; set; }
    public bool PurchaseBlocked { get; set; }
    public bool SalesBlocked { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

internal sealed class ItemsList : ListSource<ItemRow>
{
    public override string Key => "inv.items";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Items, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Items, PermissionAction.Export);
    public override string? CustomFieldEntityType => Item.EntityType;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم بالعربي", "Arabic name", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزي", "English name", ListFieldType.Text, Searchable: true),
        new("type", "النوع", "Type", ListFieldType.Enum, Groupable: true, Options: InventoryListOptions.ItemTypes),
        new("tracking", "التتبع", "Tracking", ListFieldType.Enum, Groupable: true, Options: InventoryListOptions.Tracking),
        new("hasExpiry", "له صلاحية", "Has expiry", ListFieldType.Boolean, Groupable: true, Hidden: true),
        new("categoryId", "التصنيف", "Category", ListFieldType.Id, Groupable: true, Hidden: true),
        new("categoryName", "التصنيف", "Category", ListFieldType.Text, Groupable: true),
        new("categoryNameEn", "التصنيف بالإنجليزي", "Category (English)", ListFieldType.Text, Groupable: true, Hidden: true),
        new("groupId", "المجموعة", "Group", ListFieldType.Id, Groupable: true, Hidden: true),
        new("groupName", "المجموعة", "Group", ListFieldType.Text, Groupable: true),
        new("groupNameEn", "المجموعة بالإنجليزي", "Group (English)", ListFieldType.Text, Groupable: true, Hidden: true),
        new("brandName", "الماركة", "Brand", ListFieldType.Text, Groupable: true, Hidden: true),
        new("brandNameEn", "الماركة بالإنجليزي", "Brand (English)", ListFieldType.Text, Groupable: true, Hidden: true),
        new("unitCode", "الوحدة", "Unit", ListFieldType.Text, Groupable: true),
        new("barcode", "الباركود", "Barcode", ListFieldType.Text, Searchable: true),
        new("isWeighed", "صنف موزون", "Weighed", ListFieldType.Boolean, Hidden: true),
        new("isTemplate", "أصل متغيرات", "Variant template", ListFieldType.Boolean, Hidden: true),
        new("templateId", "الأصل", "Template", ListFieldType.Id, Hidden: true),
        new("onHand", "الرصيد", "On hand", ListFieldType.Number, Filterable: false),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
        new("purchaseBlocked", "موقوف للشراء", "Blocked for purchase", ListFieldType.Boolean, Hidden: true),
        new("salesBlocked", "موقوف للبيع", "Blocked for sale", ListFieldType.Boolean, Hidden: true),
        new("createdAt", "تاريخ الإضافة", "Added", ListFieldType.DateTime, Hidden: true),
    ];

    public override async Task<IQueryable<ItemRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        return db.Items.AsNoTracking().Select(i => new ItemRow
        {
            Id = i.Id, Code = i.Code, NameAr = i.NameAr, NameEn = i.NameEn, Type = i.Type, Tracking = i.Tracking, HasExpiry = i.HasExpiry, CategoryId = i.CategoryId,
            CategoryName = db.Categories.Where(c => c.Id == i.CategoryId).Select(c => c.NameAr).FirstOrDefault(),
            CategoryNameEn = db.Categories.Where(c => c.Id == i.CategoryId).Select(c => c.NameEn).FirstOrDefault(),
            GroupId = i.GroupId, GroupName = db.Groups.Where(g => g.Id == i.GroupId).Select(g => g.NameAr).FirstOrDefault(),
            GroupNameEn = db.Groups.Where(g => g.Id == i.GroupId).Select(g => g.NameEn).FirstOrDefault(),
            BrandId = i.BrandId, BrandName = db.Brands.Where(b => b.Id == i.BrandId).Select(b => b.NameAr).FirstOrDefault(),
            BrandNameEn = db.Brands.Where(b => b.Id == i.BrandId).Select(b => b.NameEn).FirstOrDefault(),
            UnitCode = db.Units.Where(u => u.Id == i.BaseUnitId).Select(u => u.Code).FirstOrDefault() ?? "",
            Barcode = i.Barcodes.OrderByDescending(b => b.IsPrimary).Select(b => b.Barcode).FirstOrDefault(),
            TaxCategoryId = i.TaxCategoryId, IsWeighed = i.IsWeighed, IsTemplate = i.IsTemplate, TemplateId = i.TemplateId,
            OnHand = db.Balances.Where(b => b.ItemId == i.Id && visible.Contains(b.WarehouseId)).Sum(b => (decimal?)b.Quantity) ?? 0,
            IsActive = i.IsActive, PurchaseBlocked = i.PurchaseBlocked, SalesBlocked = i.SalesBlocked, CreatedAt = i.CreatedAt,
        });
    }
}

public sealed class WarehouseRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public bool UsesBins { get; set; }
    public bool? AllowNegativeStock { get; set; }
    public bool IsActive { get; set; }
}

internal sealed class WarehousesList : ListSource<WarehouseRow>
{
    public override string Key => "inv.warehouses";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Warehouses, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Warehouses, PermissionAction.Export);
    public override string? CustomFieldEntityType => Warehouse.EntityType;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم بالعربي", "Arabic name", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزي", "English name", ListFieldType.Text, Searchable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true),
        new("usesBins", "مواقع تخزين", "Uses bins", ListFieldType.Boolean),
        new("allowNegativeStock", "يسمح بالسالب", "Allows negative stock", ListFieldType.Boolean, Hidden: true),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
    ];

    public override async Task<IQueryable<WarehouseRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var warehouses = await services.GetRequiredService<InventoryAccess>().WarehousesAsync(db.Warehouses.AsNoTracking(), ct);
        return warehouses.Select(w => new WarehouseRow
        {
            Id = w.Id, Code = w.Code, NameAr = w.NameAr, NameEn = w.NameEn, CompanyId = w.CompanyId, BranchId = w.BranchId, UsesBins = w.UsesBins,
            AllowNegativeStock = w.AllowNegativeStock, IsActive = w.IsActive,
        });
    }
}

public sealed class StockRow
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public Guid WarehouseId { get; set; }
    public string WarehouseCode { get; set; } = "";
    public Guid LocationId { get; set; }
    public string LocationCode { get; set; } = "";
    public LocationKind LocationKind { get; set; }
    public Guid ItemId { get; set; }
    public string ItemCode { get; set; } = "";
    public string ItemName { get; set; } = "";
    public string ItemNameEn { get; set; } = "";
    public Guid? BatchId { get; set; }
    public string? BatchNumber { get; set; }
    public DateOnly? ExpiryDate { get; set; }
    public decimal Quantity { get; set; }
    public string UnitCode { get; set; } = "";
    public bool IsNegative { get; set; }
    public DateOnly LastDate { get; set; }
}

/// <summary>Stock on hand per location, item and batch (the derived balances), in the user's warehouses.</summary>
internal sealed class StockList : ListSource<StockRow>
{
    public override string Key => "inv.stock";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.Export);
    public override string DefaultSort => "itemCode";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Groupable: true, Hidden: true),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("locationCode", "الموقع", "Location", ListFieldType.Text, Groupable: true),
        new("locationKind", "نوع الموقع", "Location kind", ListFieldType.Enum, Groupable: true, Options: InventoryListOptions.LocationKinds),
        new("itemId", "الصنف", "Item", ListFieldType.Id, Hidden: true),
        new("itemCode", "كود الصنف", "Item code", ListFieldType.Text, Searchable: true),
        new("itemName", "الصنف", "Item", ListFieldType.Text, Searchable: true),
        new("itemNameEn", "الصنف بالإنجليزي", "Item (English)", ListFieldType.Text, Searchable: true, Hidden: true),
        new("batchNumber", "التشغيلة", "Batch", ListFieldType.Text, Searchable: true),
        new("expiryDate", "الصلاحية", "Expiry", ListFieldType.Date),
        new("quantity", "الكمية", "Quantity", ListFieldType.Number),
        new("unitCode", "الوحدة", "Unit", ListFieldType.Text, Groupable: true),
        new("isNegative", "رصيد سالب", "Negative", ListFieldType.Boolean, Groupable: true, Hidden: true),
        new("lastDate", "آخر حركة", "Last movement", ListFieldType.Date, Hidden: true),
    ];

    public override async Task<IQueryable<StockRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        var units = db.Units.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]);
        return from b in db.Balances.AsNoTracking()
               where visible.Contains(b.WarehouseId) && b.Quantity != 0
               join w in db.Warehouses.AsNoTracking() on b.WarehouseId equals w.Id
               join l in db.Locations.AsNoTracking() on b.LocationId equals l.Id
               join i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on b.ItemId equals i.Id
               select new StockRow
               {
                   Id = b.Id, CompanyId = b.CompanyId, WarehouseId = b.WarehouseId, WarehouseCode = w.Code, LocationId = b.LocationId, LocationCode = l.Code, LocationKind = l.Kind,
                   ItemId = b.ItemId, ItemCode = i.Code, ItemName = i.NameAr, ItemNameEn = i.NameEn, BatchId = b.BatchId,
                   BatchNumber = db.Batches.Where(x => x.Id == b.BatchId).Select(x => x.Number).FirstOrDefault(),
                   ExpiryDate = db.Batches.Where(x => x.Id == b.BatchId).Select(x => x.ExpiryDate).FirstOrDefault(),
                   Quantity = b.Quantity, UnitCode = units.Where(u => u.Id == i.BaseUnitId).Select(u => u.Code).FirstOrDefault() ?? "",
                   IsNegative = b.Quantity < 0, LastDate = b.LastDate,
               };
    }
}

public sealed class MovementRow
{
    public Guid Id { get; set; }
    public long EntryNumber { get; set; }
    public DateOnly PostingDate { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid WarehouseId { get; set; }
    public string WarehouseCode { get; set; } = "";
    public Guid ItemId { get; set; }
    public string ItemCode { get; set; } = "";
    public string ItemName { get; set; } = "";
    public string ItemNameEn { get; set; } = "";
    public StockMovementKind Kind { get; set; }
    public decimal Quantity { get; set; }
    public string? BatchNumber { get; set; }
    public string? SerialNumber { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public decimal CostAmount { get; set; }
    public bool IsReversal { get; set; }
}

/// <summary>The stock ledger (movements), in the user's warehouses; the cost column needs <c>sensitive.viewCost</c>.</summary>
internal sealed class MovementsList : ListSource<MovementRow>
{
    public override string Key => "inv.movements";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.Export);
    public override string DefaultSort => "entryNumber";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("entryNumber", "رقم الحركة", "Entry", ListFieldType.Number),
        new("postingDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Hidden: true),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("itemId", "الصنف", "Item", ListFieldType.Id, Hidden: true),
        new("itemCode", "كود الصنف", "Item code", ListFieldType.Text, Searchable: true),
        new("itemName", "الصنف", "Item", ListFieldType.Text, Searchable: true),
        new("itemNameEn", "الصنف بالإنجليزي", "Item (English)", ListFieldType.Text, Searchable: true, Hidden: true),
        new("kind", "الحركة", "Movement", ListFieldType.Enum, Groupable: true, Options: InventoryListOptions.Kinds),
        new("quantity", "الكمية", "Quantity", ListFieldType.Number),
        new("batchNumber", "التشغيلة", "Batch", ListFieldType.Text, Searchable: true),
        new("serialNumber", "المسلسل", "Serial", ListFieldType.Text, Searchable: true),
        new("sourceType", "نوع المستند", "Document type", ListFieldType.Text, Groupable: true, Hidden: true),
        new("sourceId", "المستند", "Document", ListFieldType.Id, Hidden: true),
        new("sourceNumber", "رقم المستند", "Document no.", ListFieldType.Text, Searchable: true),
        new("costAmount", "التكلفة", "Cost", ListFieldType.Money, Filterable: false, SensitivePermission: Permissions.Sensitive.ViewCost),
        new("isReversal", "إلغاء", "Reversal", ListFieldType.Boolean, Hidden: true),
    ];

    public override async Task<IQueryable<MovementRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        return from e in db.StockEntries.AsNoTracking()
               where visible.Contains(e.WarehouseId)
               join w in db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on e.WarehouseId equals w.Id
               join i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on e.ItemId equals i.Id
               select new MovementRow
               {
                   Id = e.Id, EntryNumber = e.EntryNumber, PostingDate = e.PostingDate, CompanyId = e.CompanyId, BranchId = e.BranchId, WarehouseId = e.WarehouseId,
                   WarehouseCode = w.Code, ItemId = e.ItemId, ItemCode = i.Code, ItemName = i.NameAr, ItemNameEn = i.NameEn, Kind = e.Kind, Quantity = e.Quantity,
                   BatchNumber = db.Batches.Where(b => b.Id == e.BatchId).Select(b => b.Number).FirstOrDefault(),
                   SerialNumber = db.Serials.Where(s => s.Id == e.SerialId).Select(s => s.Number).FirstOrDefault(),
                   SourceType = e.SourceType, SourceId = e.SourceId, SourceNumber = e.SourceNumber,
                   CostAmount = db.ValueEntries.Where(v => v.StockEntryId == e.Id).Sum(v => (decimal?)v.CostAmount) ?? 0, IsReversal = e.ReversalOfId != null,
               };
    }
}

public sealed class BatchRow
{
    public Guid Id { get; set; }
    public Guid ItemId { get; set; }
    public string ItemCode { get; set; } = "";
    public string ItemName { get; set; } = "";
    public string ItemNameEn { get; set; } = "";
    public string Number { get; set; } = "";
    public DateOnly? ProductionDate { get; set; }
    public DateOnly? ExpiryDate { get; set; }
    public decimal OnHand { get; set; }
}

internal sealed class BatchesList : ListSource<BatchRow>
{
    public override string Key => "inv.batches";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.Export);
    public override string DefaultSort => "expiryDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("itemId", "الصنف", "Item", ListFieldType.Id, Hidden: true),
        new("itemCode", "كود الصنف", "Item code", ListFieldType.Text, Searchable: true, Groupable: true),
        new("itemName", "الصنف", "Item", ListFieldType.Text, Searchable: true),
        new("itemNameEn", "الصنف بالإنجليزي", "Item (English)", ListFieldType.Text, Searchable: true, Hidden: true),
        new("number", "التشغيلة", "Batch", ListFieldType.Text, Searchable: true),
        new("productionDate", "تاريخ الإنتاج", "Production date", ListFieldType.Date, Hidden: true),
        new("expiryDate", "تاريخ الانتهاء", "Expiry date", ListFieldType.Date),
        new("onHand", "الرصيد", "On hand", ListFieldType.Number, Filterable: false),
    ];

    public override async Task<IQueryable<BatchRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        return from b in db.Batches.AsNoTracking()
               join i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on b.ItemId equals i.Id
               where db.StockEntries.Any(e => e.BatchId == b.Id && visible.Contains(e.WarehouseId))
               select new BatchRow
               {
                   Id = b.Id, ItemId = b.ItemId, ItemCode = i.Code, ItemName = i.NameAr, ItemNameEn = i.NameEn, Number = b.Number, ProductionDate = b.ProductionDate, ExpiryDate = b.ExpiryDate,
                   OnHand = db.Balances.Where(x => x.BatchId == b.Id && visible.Contains(x.WarehouseId)).Sum(x => (decimal?)x.Quantity) ?? 0,
               };
    }
}

public sealed class SerialRow
{
    public Guid Id { get; set; }
    public Guid ItemId { get; set; }
    public string ItemCode { get; set; } = "";
    public string ItemName { get; set; } = "";
    public string ItemNameEn { get; set; } = "";
    public string Number { get; set; } = "";
    public SerialStatus Status { get; set; }
    public Guid? WarehouseId { get; set; }
    public string? WarehouseCode { get; set; }
    public DateOnly? ReceivedOn { get; set; }
    public DateOnly? IssuedOn { get; set; }
}

internal sealed class SerialsList : ListSource<SerialRow>
{
    public override string Key => "inv.serials";
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Stock, PermissionAction.Export);
    public override string DefaultSort => "number";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("itemId", "الصنف", "Item", ListFieldType.Id, Hidden: true),
        new("itemCode", "كود الصنف", "Item code", ListFieldType.Text, Searchable: true, Groupable: true),
        new("itemName", "الصنف", "Item", ListFieldType.Text, Searchable: true),
        new("itemNameEn", "الصنف بالإنجليزي", "Item (English)", ListFieldType.Text, Searchable: true, Hidden: true),
        new("number", "الرقم المسلسل", "Serial number", ListFieldType.Text, Searchable: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: [new("InStock", "في المخزن", "In stock"), new("Issued", "منصرف", "Issued")]),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("receivedOn", "تاريخ الاستلام", "Received", ListFieldType.Date, Hidden: true),
        new("issuedOn", "تاريخ الصرف", "Issued", ListFieldType.Date, Hidden: true),
    ];

    public override async Task<IQueryable<SerialRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        return from s in db.Serials.AsNoTracking()
               where s.WarehouseId != null && visible.Contains(s.WarehouseId.Value)
               join i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on s.ItemId equals i.Id
               select new SerialRow
               {
                   Id = s.Id, ItemId = s.ItemId, ItemCode = i.Code, ItemName = i.NameAr, ItemNameEn = i.NameEn, Number = s.Number, Status = s.Status, WarehouseId = s.WarehouseId,
                   WarehouseCode = db.Warehouses.Where(w => w.Id == s.WarehouseId).Select(w => w.Code).FirstOrDefault(),
                   ReceivedOn = s.ReceivedOn, IssuedOn = s.IssuedOn,
               };
    }
}

public sealed class InventoryDocumentRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public DateOnly DocumentDate { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid WarehouseId { get; set; }
    public string WarehouseCode { get; set; } = "";
    public string? Description { get; set; }
    public string? Reason { get; set; }
    public int LineCount { get; set; }
    public decimal TotalQuantity { get; set; }
    public decimal TotalCost { get; set; }
    public bool IsReversal { get; set; }
}

/// <summary>One list per document type (each with its own permission), in the user's warehouses.</summary>
internal abstract class InventoryDocumentsList : ListSource<InventoryDocumentRow>
{
    protected abstract string TypeKey { get; }

    public override string Key => TypeKey switch
    {
        InventoryDocumentTypes.Opening => "inv.openings",
        InventoryDocumentTypes.Scrap => "inv.scraps",
        _ => "inv.internalIssues",
    };

    public override string ModuleKey => ModuleKeys.Inventory;
    public override string ViewPermission => Permissions.Key(InventoryModule.ResourceOf(TypeKey), PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.ResourceOf(TypeKey), PermissionAction.Export);
    public override string? CustomFieldEntityType => TypeKey;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("draftReference", "المرجع المؤقت", "Draft reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: InventoryListOptions.Statuses),
        new("documentDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Hidden: true),
        new("warehouseCode", "المخزن", "Warehouse", ListFieldType.Text, Groupable: true),
        new("description", "البيان", "Description", ListFieldType.Text, Searchable: true),
        new("reason", "السبب", "Reason", ListFieldType.Text, Searchable: true, Hidden: true),
        new("lineCount", "عدد الأسطر", "Lines", ListFieldType.Number, Hidden: true),
        new("totalQuantity", "الكمية", "Quantity", ListFieldType.Number),
        new("totalCost", "التكلفة", "Cost", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewCost),
        new("isReversal", "إلغاء", "Reversal", ListFieldType.Boolean, Hidden: true),
    ];

    public override async Task<IQueryable<InventoryDocumentRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var visible = await services.GetRequiredService<InventoryAccess>().VisibleIdsAsync(ct);
        var type = TypeKey;
        return from d in db.Documents.AsNoTracking()
               where d.TypeKey == type && visible.Contains(d.WarehouseId)
               join w in db.Warehouses.AsNoTracking() on d.WarehouseId equals w.Id
               select new InventoryDocumentRow
               {
                   Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId,
                   BranchId = d.BranchId, WarehouseId = d.WarehouseId, WarehouseCode = w.Code, Description = d.Description, Reason = d.Reason, LineCount = d.Lines.Count,
                   TotalQuantity = d.TotalQuantity, TotalCost = d.TotalCost, IsReversal = d.ReversalOfId != null,
               };
    }
}

internal sealed class OpeningsList : InventoryDocumentsList
{
    protected override string TypeKey => InventoryDocumentTypes.Opening;
}

internal sealed class ScrapsList : InventoryDocumentsList
{
    protected override string TypeKey => InventoryDocumentTypes.Scrap;
}

internal sealed class InternalIssuesList : InventoryDocumentsList
{
    protected override string TypeKey => InventoryDocumentTypes.InternalIssue;
}

// ------------------------------------------------------------------------------------------------
// Search: items by code, name (Arabic forms folded) and barcode; batches, serials, document numbers
// ------------------------------------------------------------------------------------------------

internal sealed class ItemSearch(InventoryDbContext db) : ISearchProvider
{
    public string Key => "inv.items";
    public string ModuleKey => ModuleKeys.Inventory;
    public string GroupAr => "الأصناف";
    public string GroupEn => "Items";
    public string Permission => Permissions.Key(InventoryModule.Items, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var barcode = normalized.Replace(" ", "", StringComparison.Ordinal);
        return await db.Items.AsNoTracking()
            .Where(i => i.SearchText.Contains(normalized) || i.Code.StartsWith(term) || i.Barcodes.Any(b => b.Barcode == barcode))
            .OrderBy(i => i.Code).Take(take)
            .Select(i => new SearchHit(i.Id, i.Code + " · " + i.NameAr, i.NameEn, "/inventory/items/" + i.Id))
            .ToListAsync(ct);
    }
}

internal sealed class BatchSearch(InventoryDbContext db, InventoryAccess access) : ISearchProvider
{
    public string Key => "inv.batches";
    public string ModuleKey => ModuleKeys.Inventory;
    public string GroupAr => "التشغيلات";
    public string GroupEn => "Batches";
    public string Permission => Permissions.Key(InventoryModule.Stock, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var number = TrackingNumbers.Normalize(term) ?? "";
        var visible = await access.VisibleIdsAsync(ct);
        return await (from b in db.Batches.AsNoTracking()
                      join i in db.Items.AsNoTracking() on b.ItemId equals i.Id
                      where b.Number.StartsWith(number) && db.StockEntries.Any(e => e.BatchId == b.Id && visible.Contains(e.WarehouseId))
                      orderby b.ExpiryDate
                      select new SearchHit(b.Id, b.Number + " · " + i.NameAr, i.Code + (b.ExpiryDate == null ? "" : " · " + b.ExpiryDate.ToString()), "/inventory/batches/" + b.Id))
            .Take(take).ToListAsync(ct);
    }
}

internal sealed class SerialSearch(InventoryDbContext db, InventoryAccess access) : ISearchProvider
{
    public string Key => "inv.serials";
    public string ModuleKey => ModuleKeys.Inventory;
    public string GroupAr => "الأرقام المسلسلة";
    public string GroupEn => "Serial numbers";
    public string Permission => Permissions.Key(InventoryModule.Stock, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var number = TrackingNumbers.Normalize(term) ?? "";
        var visible = await access.VisibleIdsAsync(ct);
        return await (from s in db.Serials.AsNoTracking()
                      join i in db.Items.AsNoTracking() on s.ItemId equals i.Id
                      where s.Number.StartsWith(number) && s.WarehouseId != null && visible.Contains(s.WarehouseId.Value)
                      orderby s.Number
                      select new SearchHit(s.Id, s.Number + " · " + i.NameAr, i.Code, "/inventory/serials/" + s.Id))
            .Take(take).ToListAsync(ct);
    }
}

internal abstract class InventoryDocumentSearch(InventoryDbContext db, InventoryAccess access) : ISearchProvider
{
    protected abstract string TypeKey { get; }
    protected abstract string Route { get; }
    public abstract string Key { get; }
    public string ModuleKey => ModuleKeys.Inventory;
    public abstract string GroupAr { get; }
    public abstract string GroupEn { get; }
    public string Permission => Permissions.Key(InventoryModule.ResourceOf(TypeKey), PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var type = TypeKey;
        var route = Route;
        var visible = await access.VisibleIdsAsync(ct);
        return await db.Documents.AsNoTracking()
            .Where(d => d.TypeKey == type && visible.Contains(d.WarehouseId) && ((d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)))
            .OrderByDescending(d => d.DocumentDate).Take(take)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Description, route + d.Id))
            .ToListAsync(ct);
    }
}

internal sealed class OpeningSearch(InventoryDbContext db, InventoryAccess access) : InventoryDocumentSearch(db, access)
{
    protected override string TypeKey => InventoryDocumentTypes.Opening;
    protected override string Route => "/inventory/openings/";
    public override string Key => "inv.openings";
    public override string GroupAr => "أرصدة أول المدة";
    public override string GroupEn => "Opening stock";
}

internal sealed class ScrapSearch(InventoryDbContext db, InventoryAccess access) : InventoryDocumentSearch(db, access)
{
    protected override string TypeKey => InventoryDocumentTypes.Scrap;
    protected override string Route => "/inventory/scraps/";
    public override string Key => "inv.scraps";
    public override string GroupAr => "الإهلاك والتالف";
    public override string GroupEn => "Scrap";
}

internal sealed class InternalIssueSearch(InventoryDbContext db, InventoryAccess access) : InventoryDocumentSearch(db, access)
{
    protected override string TypeKey => InventoryDocumentTypes.InternalIssue;
    protected override string Route => "/inventory/internal-issues/";
    public override string Key => "inv.internalIssues";
    public override string GroupAr => "الصرف الداخلي والعينات";
    public override string GroupEn => "Internal issues";
}

// ------------------------------------------------------------------------------------------------
// Printing: the three manual documents
// ------------------------------------------------------------------------------------------------

internal abstract class InventoryDocumentPrint(InventoryDbContext db, InventoryAccess access) : IPrintModelProvider
{
    public abstract string DocumentTypeKey { get; }
    protected abstract (string Ar, string En) Title { get; }

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var type = DocumentTypeKey;
        var d = await db.Documents.AsNoTracking().Include(x => x.Lines).FirstOrDefaultAsync(x => x.Id == documentId && x.TypeKey == type, ct) ?? throw ApiException.NotFound();
        if (!await (await access.VisibleIdsAsync(ct)).ContainsAsync(d.WarehouseId, ct))
        {
            throw ApiException.NotFound();
        }

        var warehouse = await db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(w => w.Id == d.WarehouseId, ct);
        var itemIds = d.Lines.Select(l => l.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var units = await db.Units.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).ToDictionaryAsync(u => u.Id, u => u.Code, ct);
        var costs = await access.SeesCostAsync(ct);
        var lineCosts = costs ? await DocumentCosts.ByLineAsync(db, d, ct) : new Dictionary<Guid, decimal>();
        string Money(decimal amount) => amount.ToString("#,##0.00", CultureInfo.InvariantCulture);
        string Quantity(decimal q) => q.ToString("#,##0.######", CultureInfo.InvariantCulture);
        var rows = d.Lines.OrderBy(l => l.LineNo).Select(l => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
        {
            ["line"] = l.LineNo.ToString(CultureInfo.InvariantCulture),
            ["item"] = items.TryGetValue(l.ItemId, out var item) ? $"{item.Code} · {item.NameAr}" : "",
            ["unit"] = units.GetValueOrDefault(l.UnitId) ?? "",
            ["quantity"] = Quantity(l.Quantity),
            ["tracking"] = string.Join(", ", new[] { l.BatchNumber, l.ExpiryDate?.ToString("yyyy-MM-dd"), string.Join(" ", l.Serials) }.Where(s => !string.IsNullOrWhiteSpace(s))),
            ["cost"] = costs ? Money(lineCosts.TryGetValue(l.Id, out var posted) && posted != 0 ? posted : l.UnitCost * l.Quantity) : "",
        }).ToList();
        var columns = new List<PrintColumn>
        {
            new("line", "#", "#", Numeric: true), new("item", "الصنف", "Item"), new("unit", "الوحدة", "Unit"), new("quantity", "الكمية", "Quantity", Numeric: true),
            new("tracking", "التشغيلة / المسلسل", "Batch / serial"),
        };
        if (costs)
        {
            columns.Add(new PrintColumn("cost", "التكلفة", "Cost", Numeric: true));
        }

        var header = new List<PrintField>
        {
            new("warehouse", "المخزن", "Warehouse", $"{warehouse.Code} · {warehouse.NameAr} | {warehouse.NameEn}"),
            new("description", "البيان", "Description", d.Description),
            new("reference", "المرجع", "Reference", d.Reference),
        };
        if (d.Reason is not null)
        {
            header.Add(new PrintField("reason", "السبب", "Reason", d.Reason));
        }

        if (d.ScrapMode is { } mode)
        {
            header.Add(new PrintField("mode", "الإجراء", "Action", mode == ScrapMode.WriteOff ? "إعدام | Write-off" : "نقل للتالف | Move to damaged"));
        }

        if (d.RecipientName is not null)
        {
            header.Add(new PrintField("recipient", "المستلم", "Recipient", d.RecipientName));
        }

        var totals = new List<PrintField> { new("quantity", "إجمالي الكمية", "Total quantity", Quantity(d.TotalQuantity)) };
        if (costs)
        {
            totals.Add(new PrintField("cost", "إجمالي التكلفة", "Total cost", $"{Money(d.TotalCost)} {d.CurrencyCode}"));
        }

        return new PrintModel(Title.Ar, Title.En, d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode, header, columns, rows, totals,
            null, d.Notes, d.Status.ToString());
    }
}

internal sealed class OpeningPrint(InventoryDbContext db, InventoryAccess access) : InventoryDocumentPrint(db, access)
{
    public override string DocumentTypeKey => InventoryDocumentTypes.Opening;
    protected override (string Ar, string En) Title => ("رصيد أول المدة", "Opening stock");
}

internal sealed class ScrapPrint(InventoryDbContext db, InventoryAccess access) : InventoryDocumentPrint(db, access)
{
    public override string DocumentTypeKey => InventoryDocumentTypes.Scrap;
    protected override (string Ar, string En) Title => ("إذن إهلاك / تالف", "Scrap note");
}

internal sealed class InternalIssuePrint(InventoryDbContext db, InventoryAccess access) : InventoryDocumentPrint(db, access)
{
    public override string DocumentTypeKey => InventoryDocumentTypes.InternalIssue;
    protected override (string Ar, string En) Title => ("إذن صرف داخلي", "Internal issue note");
}

// ------------------------------------------------------------------------------------------------
// Recycle bin: drafts and unused master data
// ------------------------------------------------------------------------------------------------

internal abstract class InventoryDocumentRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, InventoryDocument>(db)
{
    public override string ModuleKey => ModuleKeys.Inventory;
    protected abstract string TypeKey { get; }
    public override string EntityType => TypeKey;
    public override string Permission => Permissions.Key(InventoryModule.ResourceOf(TypeKey), PermissionAction.Edit);

    protected override IQueryable<InventoryDocument> Deleted(IQueryable<InventoryDocument> query)
    {
        var type = TypeKey;
        return query.Where(d => d.TypeKey == type && d.Status == DocumentStatus.Draft);
    }

    protected override string TitleOf(InventoryDocument entity) => $"{entity.DraftReference} · {entity.Description}";
}

internal sealed class OpeningRecyclable(InventoryDbContext db) : InventoryDocumentRecyclable(db)
{
    protected override string TypeKey => InventoryDocumentTypes.Opening;
    public override string NameAr => "رصيد أول المدة";
    public override string NameEn => "Opening stock";
}

internal sealed class ScrapRecyclable(InventoryDbContext db) : InventoryDocumentRecyclable(db)
{
    protected override string TypeKey => InventoryDocumentTypes.Scrap;
    public override string NameAr => "إهلاك وتالف";
    public override string NameEn => "Scrap";
}

internal sealed class InternalIssueRecyclable(InventoryDbContext db) : InventoryDocumentRecyclable(db)
{
    protected override string TypeKey => InventoryDocumentTypes.InternalIssue;
    public override string NameAr => "صرف داخلي";
    public override string NameEn => "Internal issue";
}

internal sealed class ItemRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, Item>(db)
{
    public override string EntityType => Item.EntityType;
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string NameAr => "صنف";
    public override string NameEn => "Item";
    public override string Permission => Permissions.Key(InventoryModule.Items, PermissionAction.Edit);

    protected override string TitleOf(Item entity) => $"{entity.Code} · {entity.NameAr}";
}

internal sealed class WarehouseRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, Warehouse>(db)
{
    public override string EntityType => Warehouse.EntityType;
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string NameAr => "مخزن";
    public override string NameEn => "Warehouse";
    public override string Permission => Permissions.Key(InventoryModule.Warehouses, PermissionAction.Edit);

    protected override string TitleOf(Warehouse entity) => $"{entity.Code} · {entity.NameAr}";
}

internal sealed class UnitRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, UnitOfMeasure>(db)
{
    public override string EntityType => UnitOfMeasure.EntityType;
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string NameAr => "وحدة قياس";
    public override string NameEn => "Unit of measure";
    public override string Permission => Permissions.Key(InventoryModule.Units, PermissionAction.Edit);

    protected override string TitleOf(UnitOfMeasure entity) => $"{entity.Code} · {entity.NameAr}";
}

internal sealed class CategoryRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, ItemCategory>(db)
{
    public override string EntityType => ItemCategory.EntityType;
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string NameAr => "تصنيف أصناف";
    public override string NameEn => "Item category";
    public override string Permission => Permissions.Key(InventoryModule.Categories, PermissionAction.Edit);

    protected override string TitleOf(ItemCategory entity) => $"{entity.Code} · {entity.NameAr}";
}

internal sealed class GroupRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, ItemGroup>(db)
{
    public override string EntityType => ItemGroup.EntityType;
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string NameAr => "مجموعة أصناف";
    public override string NameEn => "Item group";
    public override string Permission => Permissions.Key(InventoryModule.Categories, PermissionAction.Edit);

    protected override string TitleOf(ItemGroup entity) => $"{entity.Code} · {entity.NameAr}";
}

internal sealed class BrandRecyclable(InventoryDbContext db) : SoftDeleteRecyclable<InventoryDbContext, Brand>(db)
{
    public override string EntityType => Brand.EntityType;
    public override string ModuleKey => ModuleKeys.Inventory;
    public override string NameAr => "ماركة";
    public override string NameEn => "Brand";
    public override string Permission => Permissions.Key(InventoryModule.Categories, PermissionAction.Edit);

    protected override string TitleOf(Brand entity) => $"{entity.Code} · {entity.NameAr}";
}

// ------------------------------------------------------------------------------------------------
// Imports: items with their units, barcodes and category; opening stock (draft documents per warehouse)
// ------------------------------------------------------------------------------------------------

/// <summary>Items from Excel or CSV: one row per item, with its base unit, a purchase and a sales unit with factors, a barcode and its category.</summary>
internal sealed class ItemsImport : IImportDefinition
{
    public string Key => "inv.items";
    public string ModuleKey => ModuleKeys.Inventory;
    public string NameAr => "الأصناف";
    public string NameEn => "Items";
    public string Permission => Permissions.Key(InventoryModule.Items, PermissionAction.Create);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("code", "الكود", "Code", ImportColumnType.Text, true, "ITM-1001", MaxLength: 50),
        new("nameAr", "الاسم بالعربي", "Arabic name", ImportColumnType.Text, true, "أرز مصري", MaxLength: 250),
        new("nameEn", "الاسم بالإنجليزي", "English name", ImportColumnType.Text, false, "Egyptian rice", MaxLength: 250),
        new("type", "النوع", "Type", ImportColumnType.Text, false, "Stockable", MaxLength: 20),
        new("tracking", "التتبع", "Tracking", ImportColumnType.Text, false, "None", MaxLength: 20),
        new("hasExpiry", "له صلاحية", "Has expiry", ImportColumnType.Boolean, false, "no"),
        new("expiryAlertDays", "أيام التنبيه قبل الانتهاء", "Expiry alert days", ImportColumnType.Number, false, ""),
        new("categoryCode", "كود التصنيف", "Category code", ImportColumnType.Text, false, "FOOD", MaxLength: 30),
        new("groupCode", "كود المجموعة", "Group code", ImportColumnType.Text, false, "GEN", MaxLength: 30),
        new("brandCode", "كود الماركة", "Brand code", ImportColumnType.Text, false, "", MaxLength: 30),
        new("baseUnit", "الوحدة الأساسية", "Base unit", ImportColumnType.Text, true, "KG", MaxLength: 20),
        new("purchaseUnit", "وحدة الشراء", "Purchase unit", ImportColumnType.Text, false, "BAG", MaxLength: 20),
        new("purchaseFactor", "معامل وحدة الشراء", "Purchase unit factor", ImportColumnType.Number, false, "25"),
        new("salesUnit", "وحدة البيع", "Sales unit", ImportColumnType.Text, false, "KG", MaxLength: 20),
        new("salesFactor", "معامل وحدة البيع", "Sales unit factor", ImportColumnType.Number, false, "1"),
        new("barcode", "الباركود", "Barcode", ImportColumnType.Text, false, "6221234567890", MaxLength: 60),
        new("taxCategoryCode", "فئة الضريبة", "Tax category", ImportColumnType.Text, false, "STANDARD", MaxLength: 30),
        new("hsCode", "الكود الجمركي", "HS code", ImportColumnType.Text, false, "100630", MaxLength: 20),
        new("countryOfOrigin", "بلد المنشأ", "Country of origin", ImportColumnType.Text, false, "EG", MaxLength: 2),
        new("isWeighed", "صنف موزون", "Weighed", ImportColumnType.Boolean, false, "no"),
        new("scaleCode", "كود الميزان", "Scale code", ImportColumnType.Text, false, "", MaxLength: 8),
    ];

    private sealed record Parsed(ImportRow Row, SaveItemRequest Request);

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct) =>
        (await ReadAsync(rows, services, ct)).Errors;

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (parsed, _) = await ReadAsync(rows, services, ct);
        var service = services.GetRequiredService<ItemService>();
        foreach (var p in parsed)
        {
            await service.CreateAsync(p.Request, ct);
        }

        return parsed.Count;
    }

    private static async Task<(List<Parsed> Parsed, List<ImportRowError> Errors)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var taxCategories = services.GetRequiredService<ITaxCategories>();
        var units = await db.Units.AsNoTracking().ToDictionaryAsync(u => u.Code, StringComparer.OrdinalIgnoreCase, ct);
        var categories = await db.Categories.AsNoTracking().ToDictionaryAsync(c => c.Code, c => c.Id, StringComparer.OrdinalIgnoreCase, ct);
        var groups = await db.Groups.AsNoTracking().ToDictionaryAsync(c => c.Code, c => c.Id, StringComparer.OrdinalIgnoreCase, ct);
        var brands = await db.Brands.AsNoTracking().ToDictionaryAsync(c => c.Code, c => c.Id, StringComparer.OrdinalIgnoreCase, ct);
        var codes = (await db.Items.AsNoTracking().Select(i => i.Code).ToListAsync(ct)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var barcodes = (await db.Barcodes.AsNoTracking().Select(b => b.Barcode).ToListAsync(ct)).ToHashSet(StringComparer.Ordinal);
        var tax = (await taxCategories.ListAsync(activeOnly: true, ct)).ToDictionary(c => c.Code, c => c.Id, StringComparer.OrdinalIgnoreCase);
        var errors = new List<ImportRowError>();
        var parsed = new List<Parsed>();
        foreach (var row in rows)
        {
            var before = errors.Count;
            void Error(string column, string code) => errors.Add(new ImportRowError(row.RowNumber, column, code));
            var code = row.Text("code")!;
            if (!codes.Add(code))
            {
                Error("code", ErrorCodes.DuplicateCode);
            }

            var type = ItemType.Stockable;
            if (row.Text("type") is { } t && !Enum.TryParse(t, true, out type))
            {
                Error("type", "INVALID");
            }

            var tracking = ItemTracking.None;
            if (row.Text("tracking") is { } tr && !Enum.TryParse(tr, true, out tracking))
            {
                Error("tracking", "INVALID");
            }

            Guid? Lookup(string column, IReadOnlyDictionary<string, Guid> map, string missing)
            {
                if (row.Text(column) is not { } value)
                {
                    return null;
                }

                if (map.TryGetValue(value, out var id))
                {
                    return id;
                }

                Error(column, missing);
                return null;
            }

            UnitOfMeasure? Unit(string column)
            {
                if (row.Text(column) is not { } value)
                {
                    return null;
                }

                if (units.TryGetValue(value, out var unit))
                {
                    return unit;
                }

                Error(column, InventoryErrorCodes.UnitNotFound);
                return null;
            }

            var baseUnit = Unit("baseUnit");
            var purchaseUnit = Unit("purchaseUnit");
            var salesUnit = Unit("salesUnit");
            var itemUnits = new List<ItemUnitRequest>();
            foreach (var (unit, factorColumn) in new[] { (purchaseUnit, "purchaseFactor"), (salesUnit, "salesFactor") })
            {
                if (unit is null || unit.Id == baseUnit?.Id || itemUnits.Any(u => u.UnitId == unit.Id))
                {
                    continue;
                }

                if (row.Number(factorColumn) is not > 0)
                {
                    Error(factorColumn, "MUST_BE_POSITIVE");
                    continue;
                }

                itemUnits.Add(new ItemUnitRequest(unit.Id, row.Number(factorColumn)!.Value));
            }

            var barcode = row.Text("barcode") is { } b ? ArabicText.Normalize(b).Replace(" ", "", StringComparison.Ordinal) : null;
            if (barcode is not null && !barcodes.Add(barcode))
            {
                Error("barcode", InventoryErrorCodes.BarcodeTaken);
            }

            var category = Lookup("categoryCode", categories, InventoryErrorCodes.CategoryNotFound);
            var group = Lookup("groupCode", groups, InventoryErrorCodes.GroupNotFound);
            var brand = Lookup("brandCode", brands, InventoryErrorCodes.BrandNotFound);
            var taxCategory = Lookup("taxCategoryCode", tax, TaxErrorCodes.CategoryNotFound);
            var hasExpiry = row.Boolean("hasExpiry") ?? false;
            if (hasExpiry && tracking != ItemTracking.Batch)
            {
                Error("hasExpiry", InventoryErrorCodes.BatchRequired);
            }

            var weighed = row.Boolean("isWeighed") ?? false;
            if (weighed && baseUnit is { IsWeight: false })
            {
                Error("isWeighed", InventoryErrorCodes.UnitNotAllowed);
            }

            if (errors.Count > before || baseUnit is null)
            {
                continue;
            }

            parsed.Add(new Parsed(row, new SaveItemRequest(row.Text("nameAr")!, baseUnit.Id, code, row.Text("nameEn"), type, tracking, hasExpiry,
                row.Number("expiryAlertDays") is { } days ? (int)days : null, category, group, brand, itemUnits,
                purchaseUnit?.Id, salesUnit?.Id, barcode is null ? null : [new ItemBarcodeRequest(barcode)], taxCategory, HsCode: row.Text("hsCode"),
                CountryOfOrigin: row.Text("countryOfOrigin"), IsWeighed: weighed, ScaleCode: weighed ? row.Text("scaleCode") : null)));
        }

        return (parsed, errors);
    }
}

/// <summary>
/// Opening stock from Excel or CSV (SPEC §5.3 "رصيد أول المدة ← استيراد Excel"): one draft opening document per warehouse, dated the
/// <c>openingDate</c> given with the file, with batches, expiry dates and serials; posting them puts Inventory against Opening balances.
/// The unit cost is a sensitive field: a user without <c>sensitive.viewCost</c> may not import it. With <c>post</c> the documents are posted
/// (or submitted, when an approval rule applies).
/// </summary>
internal sealed class OpeningStockImport : IImportDefinition
{
    public string Key => "inv.openingStock";
    public string ModuleKey => ModuleKeys.Inventory;
    public string NameAr => "أرصدة المخزون الافتتاحية";
    public string NameEn => "Opening stock";
    public string Permission => Permissions.Key(InventoryModule.Opening, PermissionAction.Create);

    public IReadOnlyList<ImportParameter> Parameters { get; } =
    [
        new("openingDate", "تاريخ الرصيد الافتتاحي", "Opening date", ImportColumnType.Date, true),
        new("post", "ترحيل المستندات", "Post the documents", ImportColumnType.Boolean, false),
    ];

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("warehouseCode", "كود المخزن", "Warehouse code", ImportColumnType.Text, true, "WH-001", MaxLength: 30),
        new("itemCode", "كود الصنف", "Item code", ImportColumnType.Text, true, "ITM-1001", MaxLength: 50),
        new("quantity", "الكمية", "Quantity", ImportColumnType.Number, true, "100"),
        new("unitCode", "الوحدة", "Unit", ImportColumnType.Text, false, "", MaxLength: 20),
        new("unitCost", "تكلفة الوحدة", "Unit cost", ImportColumnType.Number, false, "12.50"),
        new("locationCode", "الموقع", "Location", ImportColumnType.Text, false, "", MaxLength: 30),
        new("batchNumber", "التشغيلة", "Batch", ImportColumnType.Text, false, "", MaxLength: 60),
        new("productionDate", "تاريخ الإنتاج", "Production date", ImportColumnType.Date, false, ""),
        new("expiryDate", "تاريخ الانتهاء", "Expiry date", ImportColumnType.Date, false, ""),
        new("serialNumbers", "الأرقام المسلسلة", "Serial numbers", ImportColumnType.Text, false, "SN1;SN2", MaxLength: 4000),
    ];

    private sealed record Parsed(ImportRow Row, Warehouse Warehouse, SaveDocumentLine Line);

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct) =>
        (await ReadAsync(rows, services, ct)).Errors;

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (parsed, _) = await ReadAsync(rows, services, ct);
        var context = services.GetRequiredService<IImportContext>();
        var date = DateOnly.Parse(context.Parameter("openingDate")!, CultureInfo.InvariantCulture);
        var post = context.Parameter("post") is { } p && (p == "1" || p.Equals("true", StringComparison.OrdinalIgnoreCase) || p.Equals("yes", StringComparison.OrdinalIgnoreCase));
        var db = services.GetRequiredService<InventoryDbContext>();
        var documents = services.GetRequiredService<InventoryDocumentService>();
        var numbering = services.GetRequiredService<IDocumentNumbering>();
        var created = new List<InventoryDocument>();
        foreach (var batch in parsed.GroupBy(x => x.Warehouse.Id))
        {
            foreach (var chunk in batch.Chunk(InventoryDocumentService.MaxLines))
            {
                var doc = new InventoryDocument { TypeKey = InventoryDocumentTypes.Opening };
                await documents.ApplyAsync(doc, new SaveDocumentRequest(date, batch.Key, chunk.Select(x => x.Line).ToList(),
                    Description: "رصيد أول المدة (استيراد) | Opening stock (import)"), ct);
                doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
                db.Documents.Add(doc);
                created.Add(doc);
            }
        }

        await db.SaveChangesAsync(ct);
        if (post)
        {
            var lifecycle = services.GetRequiredService<IDocumentLifecycle>();
            foreach (var doc in created)
            {
                try
                {
                    await lifecycle.PostAsync(doc.TypeKey, doc.Id, null, ct);
                }
                catch (ApiException e) when (e.Code == CoreErrorCodes.ApprovalRequired)
                {
                    await lifecycle.SubmitAsync(doc.TypeKey, doc.Id, ct);
                }
            }
        }

        return parsed.Count;
    }

    private static async Task<(List<Parsed> Parsed, List<ImportRowError> Errors)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var access = services.GetRequiredService<InventoryAccess>();
        var context = services.GetRequiredService<IImportContext>();
        var errors = new List<ImportRowError>();
        if (context.Parameter("openingDate") is not { } date || !DateOnly.TryParse(date, CultureInfo.InvariantCulture, out _))
        {
            errors.Add(new ImportRowError(0, "openingDate", "REQUIRED"));
            return ([], errors);
        }

        var seesCost = await access.SeesCostAsync(ct);
        var warehouses = await (await access.WarehousesAsync(db.Warehouses.AsNoTracking(), ct)).ToDictionaryAsync(w => w.Code, StringComparer.OrdinalIgnoreCase, ct);
        var codes = rows.Select(r => r.Text("itemCode")).Where(c => c is not null).Distinct().ToList();
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Where(i => codes.Contains(i.Code)).ToDictionaryAsync(i => i.Code, StringComparer.OrdinalIgnoreCase, ct);
        var units = await db.Units.AsNoTracking().ToDictionaryAsync(u => u.Code, StringComparer.OrdinalIgnoreCase, ct);
        var locations = await db.Locations.AsNoTracking().ToListAsync(ct);
        var parsed = new List<Parsed>();
        var serials = new HashSet<(Guid, string)>();
        foreach (var row in rows)
        {
            var before = errors.Count;
            void Error(string column, string code) => errors.Add(new ImportRowError(row.RowNumber, column, code));
            if (!warehouses.TryGetValue(row.Text("warehouseCode")!, out var warehouse))
            {
                Error("warehouseCode", InventoryErrorCodes.WarehouseNotFound);
                continue;
            }

            if (!items.TryGetValue(row.Text("itemCode")!, out var item))
            {
                Error("itemCode", InventoryErrorCodes.ItemNotFound);
                continue;
            }

            if (item.Type != ItemType.Stockable || item.IsTemplate)
            {
                Error("itemCode", InventoryErrorCodes.ItemNotStockable);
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

            if (row.Number("quantity") is not > 0)
            {
                Error("quantity", "MUST_BE_POSITIVE");
            }

            var cost = row.Number("unitCost");
            if (cost is not null && !seesCost)
            {
                Error("unitCost", ErrorCodes.PermissionDenied);
            }
            else if (cost is < 0)
            {
                Error("unitCost", "MUST_BE_POSITIVE");
            }

            Guid? locationId = null;
            if (row.Text("locationCode") is { } locationCode)
            {
                var location = locations.FirstOrDefault(l => l.WarehouseId == warehouse.Id && string.Equals(l.Code, locationCode, StringComparison.OrdinalIgnoreCase));
                if (location is null)
                {
                    Error("locationCode", InventoryErrorCodes.LocationNotFound);
                }
                else
                {
                    locationId = location.Id;
                }
            }

            var numbers = (row.Text("serialNumbers") ?? "").Split([';', ',', '\n'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(TrackingNumbers.Normalize).Where(s => s is not null).Select(s => s!).ToList();
            if (item.Tracking == ItemTracking.Serial)
            {
                if (numbers.Count != row.Number("quantity"))
                {
                    Error("serialNumbers", InventoryErrorCodes.SerialCount);
                }

                foreach (var n in numbers.Where(n => !serials.Add((item.Id, n))))
                {
                    Error("serialNumbers", InventoryErrorCodes.SerialDuplicate);
                }
            }
            else if (numbers.Count > 0)
            {
                Error("serialNumbers", InventoryErrorCodes.TrackingNotAllowed);
            }

            if (item.Tracking == ItemTracking.Batch && row.Text("batchNumber") is null)
            {
                Error("batchNumber", InventoryErrorCodes.BatchRequired);
            }

            if (item.HasExpiry && row.Date("expiryDate") is null)
            {
                Error("expiryDate", InventoryErrorCodes.ExpiryRequired);
            }

            if (errors.Count > before)
            {
                continue;
            }

            parsed.Add(new Parsed(row, warehouse, new SaveDocumentLine(item.Id, row.Number("quantity")!.Value, unitId, locationId, row.Text("batchNumber"),
                row.Date("productionDate"), row.Date("expiryDate"), numbers.Count == 0 ? null : numbers, cost)));
        }

        return (parsed, errors);
    }
}

// ------------------------------------------------------------------------------------------------
// The general ledger's item groups, and the tax categories items use
// ------------------------------------------------------------------------------------------------

internal sealed class ItemGroupSource(InventoryDbContext db) : IPostingGroupSource
{
    public PostingGroupKind Kind => PostingGroupKind.Item;

    public async Task<IReadOnlyList<PostingGroupInfo>> ListAsync(CancellationToken ct = default) =>
        await db.Groups.AsNoTracking().OrderBy(g => g.Code).Select(g => new PostingGroupInfo(g.Id, g.Code, g.NameAr, g.NameEn, g.IsActive)).ToListAsync(ct);
}

/// <summary>A tax category on an item (in the recycle bin too: it may be restored) cannot be deleted (P8).</summary>
internal sealed class InventoryTaxReferences(InventoryDbContext db) : ITaxReferenceChecker
{
    public Task<bool> UsesTaxCodeAsync(Guid taxCodeId, CancellationToken ct = default) => Task.FromResult(false);

    public Task<bool> UsesTaxCategoryAsync(Guid taxCategoryId, CancellationToken ct = default) =>
        db.Items.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(i => i.TaxCategoryId == taxCategoryId, ct);
}
