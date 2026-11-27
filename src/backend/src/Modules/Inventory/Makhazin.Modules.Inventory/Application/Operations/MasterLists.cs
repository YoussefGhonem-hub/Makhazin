using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Inventory.Application;

/// <summary>A unit, a category, an item group or a brand as its list shows it (each list declares the fields it has).</summary>
public sealed class MasterRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public bool IsActive { get; set; }
    public Guid? ParentId { get; set; }
    public string? ParentName { get; set; }
    public string? ParentNameEn { get; set; }
    public int Level { get; set; }
    public CostingMethod? CostingMethod { get; set; }
    public int Decimals { get; set; }
    public bool IsWeight { get; set; }
    public int ItemCount { get; set; }
}

/// <summary>The inventory's small catalogues as server lists, so they filter, group and export like every other list.</summary>
internal abstract class MasterList : ListSource<MasterRow>
{
    protected static readonly ListField[] Common =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم بالعربي", "Arabic name", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزي", "English name", ListFieldType.Text, Searchable: true),
    ];

    protected static readonly ListField[] Tail =
    [
        new("itemCount", "عدد الأصناف", "Items", ListFieldType.Number, Filterable: false),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
    ];

    public override string ModuleKey => ModuleKeys.Inventory;
    public override string DefaultSort => "code";
}

internal sealed class UnitsList : MasterList
{
    public override string Key => "inv.units";
    public override string ViewPermission => Permissions.Key(InventoryModule.Units, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Units, PermissionAction.Export);

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. Common,
        new("decimals", "الكسور العشرية", "Decimals", ListFieldType.Number),
        new("isWeight", "وحدة وزن", "Weight unit", ListFieldType.Boolean, Groupable: true),
        .. Tail,
    ];

    public override Task<IQueryable<MasterRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        return Task.FromResult(db.Units.AsNoTracking().Select(u => new MasterRow
        {
            Id = u.Id, Code = u.Code, NameAr = u.NameAr, NameEn = u.NameEn, IsActive = u.IsActive, Decimals = u.Decimals, IsWeight = u.IsWeight,
            ItemCount = db.ItemUnits.Where(x => x.UnitId == u.Id).Select(x => x.ItemId).Distinct().Count(),
        }));
    }
}

internal sealed class CategoriesList : MasterList
{
    public override string Key => "inv.categories";
    public override string ViewPermission => Permissions.Key(InventoryModule.Categories, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Categories, PermissionAction.Export);
    public override string DefaultSort => "level";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. Common,
        new("parentId", "التصنيف الأعلى", "Parent", ListFieldType.Id, Hidden: true),
        new("parentName", "التصنيف الأعلى", "Parent", ListFieldType.Text, Groupable: true),
        new("parentNameEn", "التصنيف الأعلى بالإنجليزي", "Parent (English)", ListFieldType.Text, Groupable: true, Hidden: true),
        new("level", "المستوى", "Level", ListFieldType.Number, Groupable: true),
        .. Tail,
    ];

    public override Task<IQueryable<MasterRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        return Task.FromResult(db.Categories.AsNoTracking().Select(c => new MasterRow
        {
            Id = c.Id, Code = c.Code, NameAr = c.NameAr, NameEn = c.NameEn, IsActive = c.IsActive, ParentId = c.ParentId, Level = c.Level,
            ParentName = db.Categories.Where(p => p.Id == c.ParentId).Select(p => p.NameAr).FirstOrDefault(),
            ParentNameEn = db.Categories.Where(p => p.Id == c.ParentId).Select(p => p.NameEn).FirstOrDefault(),
            ItemCount = db.Items.Count(i => i.CategoryId == c.Id),
        }));
    }
}

internal sealed class GroupsList : MasterList
{
    public override string Key => "inv.groups";
    public override string ViewPermission => Permissions.Key(InventoryModule.Categories, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Categories, PermissionAction.Export);

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. Common,
        new("costingMethod", "طريقة التكلفة", "Costing method", ListFieldType.Enum, Groupable: true,
            Options: [new("Average", "المتوسط المرجح", "Weighted average"), new("Fifo", "الوارد أولًا يصرف أولًا", "FIFO")]),
        .. Tail,
    ];

    public override Task<IQueryable<MasterRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        return Task.FromResult(db.Groups.AsNoTracking().Select(g => new MasterRow
        {
            Id = g.Id, Code = g.Code, NameAr = g.NameAr, NameEn = g.NameEn, IsActive = g.IsActive, CostingMethod = g.CostingMethod,
            ItemCount = db.Items.Count(i => i.GroupId == g.Id),
        }));
    }
}

internal sealed class BrandsList : MasterList
{
    public override string Key => "inv.brands";
    public override string ViewPermission => Permissions.Key(InventoryModule.Categories, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(InventoryModule.Categories, PermissionAction.Export);

    public override IReadOnlyList<ListField> Fields { get; } = [.. Common, .. Tail];

    public override Task<IQueryable<MasterRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        return Task.FromResult(db.Brands.AsNoTracking().Select(b => new MasterRow
        {
            Id = b.Id, Code = b.Code, NameAr = b.NameAr, NameEn = b.NameEn, IsActive = b.IsActive, ItemCount = db.Items.Count(i => i.BrandId == b.Id),
        }));
    }
}
