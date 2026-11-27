using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Inventory.Application;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Api;

public sealed class SaveItemRequestValidator : AbstractValidator<SaveItemRequest>
{
    public SaveItemRequestValidator()
    {
        RuleFor(x => x.Code).MaximumLength(50);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(250);
        RuleFor(x => x.NameEn).MaximumLength(250);
        RuleFor(x => x.BaseUnitId).NotEmpty();
        RuleFor(x => x.Type).IsInEnum();
        RuleFor(x => x.Tracking).IsInEnum();
        RuleFor(x => x.HsCode).MaximumLength(20);
        RuleFor(x => x.CountryOfOrigin).Length(2).When(x => x.CountryOfOrigin is not null);
        RuleFor(x => x.Weight).GreaterThanOrEqualTo(0).When(x => x.Weight is not null);
        RuleFor(x => x.Volume).GreaterThanOrEqualTo(0).When(x => x.Volume is not null);
        RuleFor(x => x.Units).Must(u => u is null || u.Count <= 20).WithErrorCode("TOO_MANY");
        RuleFor(x => x.Barcodes).Must(b => b is null || b.Count <= 50).WithErrorCode("TOO_MANY");
    }
}

public sealed record UnitDto(Guid Id, string Code, string NameAr, string NameEn, int Decimals, bool IsWeight, decimal? PerKilogram, bool IsActive, string? AuthorityCode,
    string RowVersion);

public sealed record SaveUnitRequest(string Code, string NameAr, string? NameEn = null, int Decimals = 0, bool IsWeight = false, decimal? PerKilogram = null, bool IsActive = true,
    string? RowVersion = null);

public sealed record MasterDto(Guid Id, string Code, string NameAr, string NameEn, bool IsActive, Guid? ParentId, int? Level, CostingMethod? CostingMethod, string RowVersion);

public sealed record SaveMasterRequest(string Code, string NameAr, string? NameEn = null, bool IsActive = true, Guid? ParentId = null, CostingMethod? CostingMethod = null,
    string? RowVersion = null);

public sealed class SaveMasterRequestValidator : AbstractValidator<SaveMasterRequest>
{
    public SaveMasterRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).MaximumLength(200);
    }
}

public sealed class SaveUnitRequestValidator : AbstractValidator<SaveUnitRequest>
{
    public SaveUnitRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(20);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(100);
        RuleFor(x => x.NameEn).MaximumLength(100);
        RuleFor(x => x.Decimals).InclusiveBetween(0, 6);
        RuleFor(x => x.PerKilogram).GreaterThan(0).When(x => x.PerKilogram is not null);
    }
}

public sealed record ItemUnitDto(Guid UnitId, string Code, string NameAr, string NameEn, decimal Factor, bool IsBase);

public sealed record ItemBarcodeDto(string Barcode, Guid? UnitId, bool IsPrimary);

/// <summary>An item's cost in a company. Sensitive: users without <c>sensitive.viewCost</c> do not receive it.</summary>
public sealed record ItemCostDto(Guid CompanyId, CostingMethod Method, decimal Quantity, decimal Value, decimal UnitCost);

public sealed record ItemDto(
    Guid Id,
    string Code,
    string NameAr,
    string NameEn,
    ItemType Type,
    ItemTracking Tracking,
    bool HasExpiry,
    int? ExpiryAlertDays,
    Guid? CategoryId,
    Guid? GroupId,
    Guid? BrandId,
    Guid BaseUnitId,
    Guid? PurchaseUnitId,
    Guid? SalesUnitId,
    IReadOnlyList<ItemUnitDto> Units,
    IReadOnlyList<ItemBarcodeDto> Barcodes,
    Guid? TaxCategoryId,
    ItemCodeType? TaxCodeType,
    string? TaxItemCode,
    string? HsCode,
    string? CountryOfOrigin,
    decimal? Weight,
    decimal? Volume,
    bool IsWeighed,
    string? ScaleCode,
    bool IsActive,
    bool PurchaseBlocked,
    bool SalesBlocked,
    bool IsTemplate,
    Guid? TemplateId,
    string? Size,
    string? Color,
    string? PackSize,
    bool HasImage,
    string? Description,
    string? Notes,
    IssuePolicy? IssuePolicy,
    decimal OnHand,
    bool HasMovements,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] IReadOnlyList<ItemCostDto>? Costs,
    string RowVersion);

public sealed record ItemVendorDto(Guid PartnerId, string? VendorItemCode, bool IsPreferred, int? LeadTimeDays,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? LastPurchasePrice,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] string? LastPurchaseCurrency,
    DateOnly? LastPurchaseDate, string? LastPurchaseSourceNumber);

public sealed record SetItemVendorsRequest(IReadOnlyList<ItemVendorRequest> Vendors);

/// <summary>The items to read at once.</summary>
public sealed record ItemIdsRequest(IReadOnlyList<Guid> Ids)
{
    public const int Max = 1000;
}

/// <summary>The batches FEFO would issue a quantity from, and what they leave short.</summary>
public sealed record FefoDto(IReadOnlyList<BatchAllocation> Allocations, decimal Short);

public sealed record ItemLookupDto(ItemDto Item, ItemUnitInfo Unit, string Code, ScaleBarcodeReading? Scale, decimal? BaseQuantity);

/// <summary>Items (SPEC §5.1): units, barcodes, variants, tax data, weighed items, image and approved vendors.</summary>
[ApiController]
[Route("api/inventory/items")]
public sealed class ItemsController(
    InventoryDbContext db,
    ItemService items,
    ItemCatalog catalog,
    InventorySetupService setup,
    InventoryAccess access,
    IStockQueries stock,
    IFileStorage files,
    ITenantContext tenant,
    TenantDatabase database) : ControllerBase
{
    private const long MaxImageBytes = 2 * 1024 * 1024;
    private static readonly Dictionary<string, string> ImageTypes = new() { ["image/png"] = ".png", ["image/jpeg"] = ".jpg", ["image/webp"] = ".webp" };

    [HttpGet]
    [HasPermission(InventoryModule.Items, PermissionAction.View)]
    public async Task<IReadOnlyList<ItemDto>> List([FromQuery] string? search, [FromQuery] Guid? categoryId, [FromQuery] Guid? groupId, [FromQuery] bool includeInactive,
        [FromQuery] int? take, CancellationToken ct)
    {
        var query = db.Items.AsNoTracking().Include(i => i.Units).Include(i => i.Barcodes).AsQueryable();
        if (!string.IsNullOrWhiteSpace(search))
        {
            var normalized = ArabicText.Normalize(search);
            query = query.Where(i => i.SearchText.Contains(normalized) || i.Barcodes.Any(b => b.Barcode == normalized));
        }

        if (categoryId is { } c)
        {
            query = query.Where(i => i.CategoryId == c);
        }

        if (groupId is { } g)
        {
            query = query.Where(i => i.GroupId == g);
        }

        if (!includeInactive)
        {
            query = query.Where(i => i.IsActive);
        }

        var list = await query.OrderBy(i => i.Code).Take(Math.Clamp(take ?? 100, 1, 500)).ToListAsync(ct);
        var result = new List<ItemDto>(list.Count);
        foreach (var item in list)
        {
            result.Add(await ToDtoAsync(item, ct, details: false));
        }

        return result;
    }

    [HttpGet("{id:guid}")]
    [HasPermission(InventoryModule.Items, PermissionAction.View)]
    public async Task<ItemDto> Get(Guid id, CancellationToken ct) => await ToDtoAsync(await LoadAsync(id, tracking: false, ct), ct);

    [HttpPost]
    [HasPermission(InventoryModule.Items, PermissionAction.Create)]
    public async Task<ItemDto> Create(SaveItemRequest request, CancellationToken ct)
    {
        var item = await database.InTransactionAsync(() => items.CreateAsync(request, ct), ct: ct);
        return await ToDtoAsync(await LoadAsync(item.Id, tracking: false, ct), ct);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(InventoryModule.Items, PermissionAction.Edit)]
    public async Task<ItemDto> Update(Guid id, SaveItemRequest request, CancellationToken ct)
    {
        var item = await LoadAsync(id, tracking: true, ct);
        await database.InTransactionAsync(() => items.UpdateAsync(item, request, ct), ct: ct);
        return await ToDtoAsync(await LoadAsync(id, tracking: false, ct), ct);
    }

    /// <summary>Moves an item without movements, documents or variants to the recycle bin (<c>INV_ITEM_IN_USE</c> otherwise: block it instead).</summary>
    [HttpDelete("{id:guid}")]
    [HasPermission(InventoryModule.Items, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await items.DeleteAsync(await LoadAsync(id, tracking: true, ct), ct);
        return NoContent();
    }

    [HttpGet("{id:guid}/variants")]
    [HasPermission(InventoryModule.Items, PermissionAction.View)]
    public async Task<IReadOnlyList<ItemDto>> Variants(Guid id, CancellationToken ct)
    {
        await LoadAsync(id, tracking: false, ct);
        var list = await db.Items.AsNoTracking().Include(i => i.Units).Include(i => i.Barcodes).Where(i => i.TemplateId == id).OrderBy(i => i.Code).ToListAsync(ct);
        var result = new List<ItemDto>();
        foreach (var v in list)
        {
            result.Add(await ToDtoAsync(v, ct, details: false));
        }

        return result;
    }

    /// <summary>A variant (size, color, pack size) of a template item: an item of its own, with its own code, barcodes and stock.</summary>
    [HttpPost("{id:guid}/variants")]
    [HasPermission(InventoryModule.Items, PermissionAction.Create)]
    public async Task<ItemDto> CreateVariant(Guid id, CreateVariantRequest request, CancellationToken ct)
    {
        var template = await LoadAsync(id, tracking: false, ct);
        var variant = await database.InTransactionAsync(() => items.CreateVariantAsync(template, request, ct), ct: ct);
        return await ToDtoAsync(await LoadAsync(variant.Id, tracking: false, ct), ct);
    }

    [HttpPut("{id:guid}/image")]
    [HasPermission(InventoryModule.Items, PermissionAction.Edit)]
    [RequestSizeLimit(MaxImageBytes + 64 * 1024)]
    public async Task<IActionResult> UploadImage(Guid id, IFormFile file, CancellationToken ct)
    {
        var item = await LoadAsync(id, tracking: true, ct);
        if (file.Length is 0 or > MaxImageBytes || !ImageTypes.TryGetValue(file.ContentType, out var extension))
        {
            throw ApiException.BadRequest(Makhazin.Modules.Organization.Contracts.OrganizationErrorCodes.InvalidImage);
        }

        await using var stream = file.OpenReadStream();
        var key = await files.SaveAsync(tenant.TenantId, "items", $"item{extension}", stream, ct);
        var old = item.ImageKey;
        item.ImageKey = key;
        await db.SaveChangesAsync(ct);
        if (old is not null)
        {
            await files.DeleteAsync(old, ct);
        }

        return NoContent();
    }

    [HttpGet("{id:guid}/image")]
    [HasPermission(InventoryModule.Items, PermissionAction.View)]
    public async Task<IActionResult> Image(Guid id, CancellationToken ct)
    {
        var item = await LoadAsync(id, tracking: false, ct);
        if (item.ImageKey is null)
        {
            throw ApiException.NotFound();
        }

        var type = ImageTypes.FirstOrDefault(t => item.ImageKey.EndsWith(t.Value, StringComparison.OrdinalIgnoreCase)).Key ?? "application/octet-stream";
        return File(await files.OpenReadAsync(item.ImageKey, ct), type);
    }

    /// <summary>A scanned code: a barcode (of the item or one of its units), a scale label, or an item code.</summary>
    [HttpGet("lookup")]
    [HasPermission(InventoryModule.Items, PermissionAction.View)]
    public async Task<ItemLookupDto> Lookup([FromQuery] string code, CancellationToken ct)
    {
        var found = await catalog.FindByBarcodeAsync(code, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ItemNotFound);
        return new ItemLookupDto(await ToDtoAsync(await LoadAsync(found.Item.Id, tracking: false, ct), ct, details: false), found.Unit, found.Code, found.Scale, found.BaseQuantity);
    }

    /// <summary>Many items at once (the lines of a count, a flow or a transfer): codes, names, tracking and units, without stock or costs. At most 1000.</summary>
    [HttpPost("by-ids")]
    [HasPermission(InventoryModule.Items, PermissionAction.View)]
    public async Task<IReadOnlyList<ItemInfo>> ByIds(ItemIdsRequest request, CancellationToken ct)
    {
        var ids = (request.Ids ?? []).Distinct().ToList();
        if (ids.Count > ItemIdsRequest.Max)
        {
            throw ApiException.Validation("ids", "TOO_MANY");
        }

        return (await catalog.FindManyAsync(ids, ct)).Values.OrderBy(i => i.Code, StringComparer.OrdinalIgnoreCase).ToList();
    }

    [HttpGet("{id:guid}/vendors")]
    [HasPermission(InventoryModule.Items, PermissionAction.View)]
    public async Task<IReadOnlyList<ItemVendorDto>> Vendors(Guid id, CancellationToken ct)
    {
        await LoadAsync(id, tracking: false, ct);
        return (await db.ItemVendors.AsNoTracking().Where(v => v.ItemId == id).OrderByDescending(v => v.IsPreferred).ThenBy(v => v.CreatedAt).ToListAsync(ct))
            .Select(v => new ItemVendorDto(v.PartnerId, v.VendorItemCode, v.IsPreferred, v.LeadTimeDays, v.LastPurchasePrice, v.LastPurchaseCurrency, v.LastPurchaseDate,
                v.LastPurchaseSourceNumber)).ToList();
    }

    /// <summary>Replaces the approved vendors. The last purchase price is set only by users who may see purchase prices (the others keep the stored one).</summary>
    [HttpPut("{id:guid}/vendors")]
    [HasPermission(InventoryModule.Items, PermissionAction.Edit)]
    public async Task<IReadOnlyList<ItemVendorDto>> SetVendors(Guid id, SetItemVendorsRequest request, CancellationToken ct)
    {
        var item = await LoadAsync(id, tracking: false, ct);
        await setup.SetVendorsAsync(item, request.Vendors ?? [], await access.SeesPurchasePriceAsync(ct), ct);
        return await Vendors(id, ct);
    }

    /// <summary>The item's stock per warehouse, location and batch in the user's warehouses, now or as of a date.</summary>
    [HttpGet("{id:guid}/stock")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<IReadOnlyList<StockBalanceInfo>> Stock(Guid id, [FromQuery] Guid? warehouseId, [FromQuery] DateOnly? asOf, CancellationToken ct)
    {
        await LoadAsync(id, tracking: false, ct);
        var visible = (await (await access.VisibleIdsAsync(ct)).ToListAsync(ct)).ToHashSet();
        return (await stock.OnHandAsync(new StockQuery { ItemId = id, WarehouseId = warehouseId, AsOf = asOf }, ct)).Where(b => visible.Contains(b.WarehouseId)).ToList();
    }

    [HttpGet("{id:guid}/batches")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<IReadOnlyList<BatchInfo>> Batches(Guid id, [FromQuery] Guid? warehouseId, [FromQuery] bool inStockOnly, CancellationToken ct)
    {
        if (warehouseId is { } w)
        {
            await access.RequireVisibleAsync(w, ct);
        }

        await LoadAsync(id, tracking: false, ct);
        return await stock.BatchesAsync(id, warehouseId, inStockOnly, ct);
    }

    [HttpGet("{id:guid}/serials")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<IReadOnlyList<SerialInfo>> Serials(Guid id, [FromQuery] Guid? warehouseId, [FromQuery] bool? inStockOnly, CancellationToken ct)
    {
        await LoadAsync(id, tracking: false, ct);
        var visible = (await (await access.VisibleIdsAsync(ct)).ToListAsync(ct)).ToHashSet();
        return (await stock.SerialsAsync(id, warehouseId, inStockOnly ?? true, ct)).Where(s => s.WarehouseId is { } w && visible.Contains(w)).ToList();
    }

    /// <summary>FEFO: the batches to issue a base quantity from (nearest expiry first, expired ones skipped).</summary>
    [HttpGet("{id:guid}/fefo")]
    [HasPermission(InventoryModule.Stock, PermissionAction.View)]
    public async Task<FefoDto> Fefo(Guid id, [FromQuery] Guid warehouseId, [FromQuery] decimal quantity, [FromQuery] DateOnly? date, CancellationToken ct)
    {
        var warehouse = await access.RequireVisibleAsync(warehouseId, ct);
        await LoadAsync(id, tracking: false, ct);
        var (allocations, shortQuantity) = await stock.SuggestBatchesAsync(id, warehouse.Id, quantity, date ?? DateOnly.FromDateTime(DateTime.UtcNow), ct: ct);
        return new FefoDto(allocations, shortQuantity);
    }

    private async Task<Item> LoadAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var query = (tracking ? db.Items : db.Items.AsNoTracking()).Include(i => i.Units).Include(i => i.Barcodes);
        return await query.FirstOrDefaultAsync(i => i.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ItemNotFound);
    }

    private async Task<ItemDto> ToDtoAsync(Item i, CancellationToken ct, bool details = true)
    {
        var units = await catalog.UnitsAsync(ct);
        var visible = await access.VisibleIdsAsync(ct);
        var onHand = await db.Balances.AsNoTracking().Where(b => b.ItemId == i.Id && visible.Contains(b.WarehouseId)).SumAsync(b => (decimal?)b.Quantity, ct) ?? 0;
        var hasMovements = details && await db.StockEntries.AnyAsync(e => e.ItemId == i.Id, ct);
        IReadOnlyList<ItemCostDto>? costs = null;
        if (details && await access.SeesCostAsync(ct))
        {
            // The ledger's figures per company (rule R1): the quantity of the stock entries and the value of the value entries.
            var rows = await db.ItemCosts.AsNoTracking().Where(c => c.ItemId == i.Id).ToListAsync(ct);
            var quantities = await db.StockEntries.AsNoTracking().Where(e => e.ItemId == i.Id).GroupBy(e => e.CompanyId)
                .Select(g => new { g.Key, Quantity = g.Sum(e => e.Quantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
            var values = await db.ValueEntries.AsNoTracking().Where(v => v.ItemId == i.Id).GroupBy(v => v.CompanyId)
                .Select(g => new { g.Key, Value = g.Sum(v => v.CostAmount) }).ToDictionaryAsync(x => x.Key, x => x.Value, ct);
            costs = rows.Select(c =>
            {
                var quantity = quantities.GetValueOrDefault(c.CompanyId);
                var value = values.GetValueOrDefault(c.CompanyId);
                return new ItemCostDto(c.CompanyId, c.Method, quantity, value,
                    quantity > 0 ? Math.Round(value / quantity, CostEngine.UnitCostDecimals, MidpointRounding.AwayFromZero) : c.LastUnitCost);
            }).ToList();
        }

        return new ItemDto(i.Id, i.Code, i.NameAr, i.NameEn, i.Type, i.Tracking, i.HasExpiry, i.ExpiryAlertDays, i.CategoryId, i.GroupId, i.BrandId, i.BaseUnitId, i.PurchaseUnitId,
            i.SalesUnitId,
            i.Units.OrderBy(u => u.UnitId == i.BaseUnitId ? 0 : 1).ThenBy(u => u.Factor).Select(u => new ItemUnitDto(u.UnitId, units.GetValueOrDefault(u.UnitId)?.Code ?? "",
                units.GetValueOrDefault(u.UnitId)?.NameAr ?? "", units.GetValueOrDefault(u.UnitId)?.NameEn ?? "", u.Factor, u.UnitId == i.BaseUnitId)).ToList(),
            i.Barcodes.OrderByDescending(b => b.IsPrimary).ThenBy(b => b.Barcode).Select(b => new ItemBarcodeDto(b.Barcode, b.UnitId, b.IsPrimary)).ToList(),
            i.TaxCategoryId, i.TaxCodeType, i.TaxItemCode, i.HsCode, i.CountryOfOrigin, i.Weight, i.Volume, i.IsWeighed, i.ScaleCode, i.IsActive, i.PurchaseBlocked,
            i.SalesBlocked, i.IsTemplate, i.TemplateId, i.Size, i.Color, i.PackSize, i.ImageKey is not null, i.Description, i.Notes, i.IssuePolicy, onHand, hasMovements, costs,
            Convert.ToBase64String(i.RowVersion));
    }
}

/// <summary>Units of measure, categories (a tree), item groups (the posting groups, with an optional costing method) and brands.</summary>
[ApiController]
[Route("api/inventory")]
public sealed class InventoryMastersController(InventoryDbContext db, InventorySetupService setup, IUnitCodeMappings unitCodes) : ControllerBase
{
    [HttpGet("units")]
    [HasPermission(InventoryModule.Units, PermissionAction.View)]
    public async Task<IReadOnlyList<UnitDto>> Units([FromQuery] string? country, CancellationToken ct)
    {
        var codes = country is null ? new Dictionary<string, string>() : await unitCodes.ForCountryAsync(country.Trim().ToUpperInvariant(), ct);
        return (await db.Units.AsNoTracking().OrderBy(u => u.Code).ToListAsync(ct))
            .Select(u => new UnitDto(u.Id, u.Code, u.NameAr, u.NameEn, u.Decimals, u.IsWeight, u.PerKilogram, u.IsActive, codes.GetValueOrDefault(u.Code), Convert.ToBase64String(u.RowVersion)))
            .ToList();
    }

    [HttpPost("units")]
    [HasPermission(InventoryModule.Units, PermissionAction.Create)]
    public async Task<UnitDto> CreateUnit(SaveUnitRequest r, CancellationToken ct)
    {
        var unit = new UnitOfMeasure();
        await ApplyUnitAsync(unit, r, ct);
        db.Units.Add(unit);
        await SaveAsync(ct);
        return ToDto(unit);
    }

    [HttpPut("units/{id:guid}")]
    [HasPermission(InventoryModule.Units, PermissionAction.Edit)]
    public async Task<UnitDto> UpdateUnit(Guid id, SaveUnitRequest r, CancellationToken ct)
    {
        var unit = await db.Units.FirstOrDefaultAsync(u => u.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.UnitNotFound);
        Expect(unit, r.RowVersion);
        await ApplyUnitAsync(unit, r, ct);
        await SaveAsync(ct);
        return ToDto(unit);
    }

    [HttpDelete("units/{id:guid}")]
    [HasPermission(InventoryModule.Units, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteUnit(Guid id, CancellationToken ct)
    {
        var unit = await db.Units.FirstOrDefaultAsync(u => u.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.UnitNotFound);
        if (await db.ItemUnits.AnyAsync(u => u.UnitId == id, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.UnitInUse);
        }

        db.Units.Remove(unit);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpGet("categories")]
    [HasPermission(InventoryModule.Categories, PermissionAction.View)]
    public async Task<IReadOnlyList<MasterDto>> Categories(CancellationToken ct) =>
        (await db.Categories.AsNoTracking().OrderBy(c => c.Level).ThenBy(c => c.Code).ToListAsync(ct))
        .Select(c => new MasterDto(c.Id, c.Code, c.NameAr, c.NameEn, c.IsActive, c.ParentId, c.Level, null, Convert.ToBase64String(c.RowVersion))).ToList();

    [HttpPost("categories")]
    [HasPermission(InventoryModule.Categories, PermissionAction.Create)]
    public async Task<MasterDto> CreateCategory(SaveMasterRequest r, CancellationToken ct)
    {
        var category = new ItemCategory();
        await ApplyCategoryAsync(category, r, ct);
        db.Categories.Add(category);
        await SaveAsync(ct);
        return new MasterDto(category.Id, category.Code, category.NameAr, category.NameEn, category.IsActive, category.ParentId, category.Level, null,
            Convert.ToBase64String(category.RowVersion));
    }

    [HttpPut("categories/{id:guid}")]
    [HasPermission(InventoryModule.Categories, PermissionAction.Edit)]
    public async Task<MasterDto> UpdateCategory(Guid id, SaveMasterRequest r, CancellationToken ct)
    {
        var category = await db.Categories.FirstOrDefaultAsync(c => c.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.CategoryNotFound);
        Expect(category, r.RowVersion);
        await ApplyCategoryAsync(category, r, ct);
        await SaveAsync(ct);
        return new MasterDto(category.Id, category.Code, category.NameAr, category.NameEn, category.IsActive, category.ParentId, category.Level, null,
            Convert.ToBase64String(category.RowVersion));
    }

    [HttpDelete("categories/{id:guid}")]
    [HasPermission(InventoryModule.Categories, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteCategory(Guid id, CancellationToken ct)
    {
        var category = await db.Categories.FirstOrDefaultAsync(c => c.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.CategoryNotFound);
        if (await db.Categories.AnyAsync(c => c.ParentId == id, ct) || await db.Items.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(i => i.CategoryId == id, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.CategoryInUse);
        }

        db.Categories.Remove(category);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpGet("groups")]
    [HasPermission(InventoryModule.Categories, PermissionAction.View)]
    public async Task<IReadOnlyList<MasterDto>> Groups(CancellationToken ct) =>
        (await db.Groups.AsNoTracking().OrderBy(g => g.Code).ToListAsync(ct))
        .Select(g => new MasterDto(g.Id, g.Code, g.NameAr, g.NameEn, g.IsActive, null, null, g.CostingMethod, Convert.ToBase64String(g.RowVersion))).ToList();

    [HttpPost("groups")]
    [HasPermission(InventoryModule.Categories, PermissionAction.Create)]
    public async Task<MasterDto> CreateGroup(SaveMasterRequest r, CancellationToken ct)
    {
        var group = new ItemGroup { Code = r.Code.Trim(), NameAr = r.NameAr.Trim(), NameEn = r.NameEn?.Trim() ?? r.NameAr.Trim(), IsActive = r.IsActive, CostingMethod = r.CostingMethod };
        await EnsureFreeAsync(db.Groups, group.Code, null, ct);
        db.Groups.Add(group);
        await SaveAsync(ct);
        return new MasterDto(group.Id, group.Code, group.NameAr, group.NameEn, group.IsActive, null, null, group.CostingMethod, Convert.ToBase64String(group.RowVersion));
    }

    [HttpPut("groups/{id:guid}")]
    [HasPermission(InventoryModule.Categories, PermissionAction.Edit)]
    public async Task<MasterDto> UpdateGroup(Guid id, SaveMasterRequest r, CancellationToken ct)
    {
        var group = await db.Groups.FirstOrDefaultAsync(g => g.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.GroupNotFound);
        Expect(group, r.RowVersion);
        await setup.EnsureGroupMethodChangeAsync(group, r.CostingMethod, ct);
        group.Code = r.Code.Trim();
        group.NameAr = r.NameAr.Trim();
        group.NameEn = r.NameEn?.Trim() ?? group.NameAr;
        group.IsActive = r.IsActive;
        group.CostingMethod = r.CostingMethod;
        await EnsureFreeAsync(db.Groups, group.Code, group.Id, ct);
        await SaveAsync(ct);
        return new MasterDto(group.Id, group.Code, group.NameAr, group.NameEn, group.IsActive, null, null, group.CostingMethod, Convert.ToBase64String(group.RowVersion));
    }

    [HttpDelete("groups/{id:guid}")]
    [HasPermission(InventoryModule.Categories, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteGroup(Guid id, CancellationToken ct)
    {
        var group = await db.Groups.FirstOrDefaultAsync(g => g.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.GroupNotFound);
        if (await db.Items.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(i => i.GroupId == id, ct) || await db.StockEntries.AnyAsync(e => e.ItemGroupId == id, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.GroupInUse);
        }

        db.Groups.Remove(group);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpGet("brands")]
    [HasPermission(InventoryModule.Categories, PermissionAction.View)]
    public async Task<IReadOnlyList<MasterDto>> Brands(CancellationToken ct) =>
        (await db.Brands.AsNoTracking().OrderBy(b => b.Code).ToListAsync(ct))
        .Select(b => new MasterDto(b.Id, b.Code, b.NameAr, b.NameEn, b.IsActive, null, null, null, Convert.ToBase64String(b.RowVersion))).ToList();

    [HttpPost("brands")]
    [HasPermission(InventoryModule.Categories, PermissionAction.Create)]
    public async Task<MasterDto> CreateBrand(SaveMasterRequest r, CancellationToken ct)
    {
        var brand = new Brand { Code = r.Code.Trim(), NameAr = r.NameAr.Trim(), NameEn = r.NameEn?.Trim() ?? r.NameAr.Trim(), IsActive = r.IsActive };
        await EnsureFreeAsync(db.Brands, brand.Code, null, ct);
        db.Brands.Add(brand);
        await SaveAsync(ct);
        return new MasterDto(brand.Id, brand.Code, brand.NameAr, brand.NameEn, brand.IsActive, null, null, null, Convert.ToBase64String(brand.RowVersion));
    }

    [HttpPut("brands/{id:guid}")]
    [HasPermission(InventoryModule.Categories, PermissionAction.Edit)]
    public async Task<MasterDto> UpdateBrand(Guid id, SaveMasterRequest r, CancellationToken ct)
    {
        var brand = await db.Brands.FirstOrDefaultAsync(b => b.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.BrandNotFound);
        Expect(brand, r.RowVersion);
        brand.Code = r.Code.Trim();
        brand.NameAr = r.NameAr.Trim();
        brand.NameEn = r.NameEn?.Trim() ?? brand.NameAr;
        brand.IsActive = r.IsActive;
        await EnsureFreeAsync(db.Brands, brand.Code, brand.Id, ct);
        await SaveAsync(ct);
        return new MasterDto(brand.Id, brand.Code, brand.NameAr, brand.NameEn, brand.IsActive, null, null, null, Convert.ToBase64String(brand.RowVersion));
    }

    [HttpDelete("brands/{id:guid}")]
    [HasPermission(InventoryModule.Categories, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteBrand(Guid id, CancellationToken ct)
    {
        var brand = await db.Brands.FirstOrDefaultAsync(b => b.Id == id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.BrandNotFound);
        if (await db.Items.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(i => i.BrandId == id, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.BrandInUse);
        }

        db.Brands.Remove(brand);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    private async Task ApplyUnitAsync(UnitOfMeasure unit, SaveUnitRequest r, CancellationToken ct)
    {
        var code = r.Code.Trim().ToUpperInvariant();
        if (unit.Code != code && unit.Code.Length > 0 && await db.ItemUnits.AnyAsync(u => u.UnitId == unit.Id, ct))
        {
            // The code is what the Tax module maps to the authorities' unit codes: a unit in use keeps it.
            throw ApiException.Conflict(InventoryErrorCodes.UnitInUse);
        }

        if (await db.Units.AnyAsync(u => u.Code == code && u.Id != unit.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "code" });
        }

        unit.Code = code;
        unit.NameAr = r.NameAr.Trim();
        unit.NameEn = r.NameEn?.Trim() ?? unit.NameAr;
        unit.Decimals = r.Decimals;
        unit.IsWeight = r.IsWeight;
        unit.PerKilogram = r.IsWeight ? r.PerKilogram ?? 1m : null;
        unit.IsActive = r.IsActive;
    }

    private async Task ApplyCategoryAsync(ItemCategory category, SaveMasterRequest r, CancellationToken ct)
    {
        var level = 1;
        if (r.ParentId is { } parentId)
        {
            var parent = await db.Categories.AsNoTracking().FirstOrDefaultAsync(c => c.Id == parentId, ct) ?? throw ApiException.Validation("parentId", InventoryErrorCodes.CategoryNotFound);
            var cursor = parent;
            for (var depth = 0; cursor is not null && depth < 20; depth++)
            {
                if (cursor.Id == category.Id)
                {
                    throw ApiException.Validation("parentId", InventoryErrorCodes.CategoryCycle);
                }

                cursor = cursor.ParentId is { } p ? await db.Categories.AsNoTracking().FirstOrDefaultAsync(c => c.Id == p, ct) : null;
            }

            level = parent.Level + 1;
        }

        category.Code = r.Code.Trim();
        category.NameAr = r.NameAr.Trim();
        category.NameEn = r.NameEn?.Trim() ?? category.NameAr;
        category.IsActive = r.IsActive;
        category.ParentId = r.ParentId;
        category.Level = level;
        await EnsureFreeAsync(db.Categories, category.Code, category.Id == Guid.Empty ? null : category.Id, ct);
    }

    private static async Task EnsureFreeAsync<T>(DbSet<T> set, string code, Guid? id, CancellationToken ct) where T : InventoryMaster
    {
        var codes = await set.AsNoTracking().Where(x => x.Id != id).Select(x => EF.Property<string>(x, "Code")).Where(c => c == code).AnyAsync(ct);
        if (codes)
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "code" });
        }
    }

    private void Expect(object entity, string? rowVersion)
    {
        if (!string.IsNullOrEmpty(rowVersion))
        {
            db.Entry(entity).Property(nameof(IHasRowVersion.RowVersion)).OriginalValue = Convert.FromBase64String(rowVersion);
        }
    }

    private async Task SaveAsync(CancellationToken ct)
    {
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException e) when (e.InnerException is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 })
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }
    }

    private static UnitDto ToDto(UnitOfMeasure u) => new(u.Id, u.Code, u.NameAr, u.NameEn, u.Decimals, u.IsWeight, u.PerKilogram, u.IsActive, null, Convert.ToBase64String(u.RowVersion));
}

public sealed record SaveScaleFormatRequest(string Code, string NameAr, string Prefix, int ItemCodeLength, ScaleValueKind ValueKind, int ValueLength, int ValueDecimals,
    bool HasCheckDigit = true, int TotalLength = 13, string WeightUnitCode = "KG", string? NameEn = null, bool IsActive = true);

/// <summary>P10: a scale brand's label format (SPEC §5.8): the lengths must add up (<see cref="ScaleBarcodes.IsValid"/>, checked with the conflicts in the controller).</summary>
public sealed class SaveScaleFormatRequestValidator : AbstractValidator<SaveScaleFormatRequest>
{
    public SaveScaleFormatRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).MaximumLength(200);
        RuleFor(x => x.Prefix).NotEmpty().Length(1, 3).Matches("^[0-9]+$");
        RuleFor(x => x.ItemCodeLength).InclusiveBetween(1, 8);
        RuleFor(x => x.ValueKind).IsInEnum();
        RuleFor(x => x.ValueLength).InclusiveBetween(3, 7);
        RuleFor(x => x.ValueDecimals).InclusiveBetween(0, 6);
        RuleFor(x => x.TotalLength).InclusiveBetween(8, 14);
        RuleFor(x => x.WeightUnitCode).NotEmpty().MaximumLength(20);
    }
}

public sealed record ParseScaleBarcodeRequest(string Barcode);

/// <summary>What a scale label reads as, and the item it belongs to (null when no item has its code).</summary>
public sealed record ScaleParseDto(ScaleBarcodeReading Reading, Guid? ItemId, decimal? BaseQuantity);

public sealed record SettingsDto(Guid CompanyId, CostingMethod CostingMethod, bool AllowNegativeStock, int ExpiryAlertDays, bool ScrapRequiresApproval,
    TransitShortageMode TransitShortage);

/// <summary>Inventory settings per company and the scale-barcode formats (§5.8).</summary>
[ApiController]
[Route("api/inventory")]
public sealed class InventorySetupController(InventoryDbContext db, InventorySetupService setup, ItemCatalog catalog) : ControllerBase
{
    [HttpGet("settings")]
    [HasPermission(InventoryModule.Setup, PermissionAction.View)]
    public async Task<SettingsDto> Settings([FromQuery] Guid companyId, CancellationToken ct) => ToDto(await setup.SettingsAsync(companyId, ct));

    [HttpPut("settings")]
    [HasPermission(InventoryModule.Setup, PermissionAction.Edit)]
    public async Task<SettingsDto> SaveSettings([FromQuery] Guid companyId, SaveSettingsRequest request, CancellationToken ct) =>
        ToDto(await setup.SaveSettingsAsync(companyId, request, ct));

    [HttpGet("scale-formats")]
    [HasPermission(InventoryModule.Setup, PermissionAction.View)]
    public async Task<IReadOnlyList<ScaleBarcodeFormatInfo>> ScaleFormats(CancellationToken ct) =>
        (await db.ScaleFormats.AsNoTracking().OrderBy(f => f.Code).ToListAsync(ct)).Select(f => f.ToInfo()).ToList();

    [HttpGet("scale-formats/{id:guid}")]
    [HasPermission(InventoryModule.Setup, PermissionAction.View)]
    public async Task<ScaleBarcodeFormatInfo> ScaleFormat(Guid id, CancellationToken ct) =>
        (await db.ScaleFormats.AsNoTracking().FirstOrDefaultAsync(f => f.Id == id, ct) ?? throw ApiException.NotFound()).ToInfo();

    [HttpPost("scale-formats")]
    [HasPermission(InventoryModule.Setup, PermissionAction.Create)]
    public async Task<ScaleBarcodeFormatInfo> CreateScaleFormat(SaveScaleFormatRequest r, CancellationToken ct)
    {
        var format = new ScaleBarcodeFormat();
        await ApplyAsync(format, r, ct);
        db.ScaleFormats.Add(format);
        await db.SaveChangesAsync(ct);
        return format.ToInfo();
    }

    [HttpPut("scale-formats/{id:guid}")]
    [HasPermission(InventoryModule.Setup, PermissionAction.Edit)]
    public async Task<ScaleBarcodeFormatInfo> UpdateScaleFormat(Guid id, SaveScaleFormatRequest r, CancellationToken ct)
    {
        var format = await db.ScaleFormats.FirstOrDefaultAsync(f => f.Id == id, ct) ?? throw ApiException.NotFound();
        await ApplyAsync(format, r, ct);
        await db.SaveChangesAsync(ct);
        return format.ToInfo();
    }

    [HttpDelete("scale-formats/{id:guid}")]
    [HasPermission(InventoryModule.Setup, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteScaleFormat(Guid id, CancellationToken ct)
    {
        var format = await db.ScaleFormats.FirstOrDefaultAsync(f => f.Id == id, ct) ?? throw ApiException.NotFound();
        db.ScaleFormats.Remove(format);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>Reads a scale label with the tenant's formats and finds its item (what the POS does offline with <see cref="ScaleBarcodes"/>).</summary>
    [HttpPost("scale-formats/parse")]
    [HasPermission(InventoryModule.Items, PermissionAction.View)]
    public async Task<ScaleParseDto> Parse(ParseScaleBarcodeRequest r, CancellationToken ct)
    {
        var found = await catalog.FindByBarcodeAsync(r.Barcode, ct);
        if (found?.Scale is null)
        {
            var formats = (await db.ScaleFormats.AsNoTracking().ToListAsync(ct)).Select(f => f.ToInfo());
            if (!ScaleBarcodes.TryParse(r.Barcode, formats, out var reading))
            {
                throw ApiException.BadRequest(InventoryErrorCodes.InvalidScaleFormat);
            }

            return new ScaleParseDto(reading!, null, null);
        }

        return new ScaleParseDto(found.Scale, found.Item.Id, found.BaseQuantity);
    }

    private async Task ApplyAsync(ScaleBarcodeFormat f, SaveScaleFormatRequest r, CancellationToken ct)
    {
        var info = new ScaleBarcodeFormatInfo(f.Id, r.Code.Trim(), r.NameAr.Trim(), r.NameEn?.Trim() ?? r.NameAr.Trim(), r.Prefix.Trim(), r.ItemCodeLength, r.ValueKind,
            r.ValueLength, r.ValueDecimals, r.HasCheckDigit, r.TotalLength, r.WeightUnitCode.Trim().ToUpperInvariant(), r.IsActive);
        if (!ScaleBarcodes.IsValid(info))
        {
            throw ApiException.BadRequest(InventoryErrorCodes.InvalidScaleFormat);
        }

        if (await db.ScaleFormats.AnyAsync(x => x.Code == info.Code && x.Id != f.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "code" });
        }

        // P10: a weight is read in a weight unit of the tenant; two active formats may not read the same labels; labels never look like in-store barcodes.
        if (info.ValueKind == ScaleValueKind.Weight && !await db.Units.AnyAsync(u => u.Code == info.WeightUnitCode && u.IsWeight, ct))
        {
            throw ApiException.Validation("weightUnitCode", InventoryErrorCodes.UnitNotFound);
        }

        if (info.IsActive)
        {
            var others = await db.ScaleFormats.AsNoTracking().Where(x => x.Id != f.Id && x.IsActive && x.TotalLength == info.TotalLength).ToListAsync(ct);
            if (others.FirstOrDefault(x => x.Prefix == info.Prefix) is { } same)
            {
                throw ApiException.Conflict(InventoryErrorCodes.ScaleFormatConflict, details: new { format = same.Code, same.Prefix });
            }

            var barcodes = await db.BarcodeSettings.AsNoTracking().FirstOrDefaultAsync(ct) ?? new BarcodeSettings();
            if (Gtin.Overlaps(barcodes.InStorePrefix, info.Prefix))
            {
                throw ApiException.Conflict(InventoryErrorCodes.BarcodePrefixConflict, details: new { inStorePrefix = barcodes.InStorePrefix, scalePrefix = info.Prefix });
            }
        }

        f.Code = info.Code;
        f.NameAr = info.NameAr;
        f.NameEn = info.NameEn;
        f.Prefix = info.Prefix;
        f.ItemCodeLength = info.ItemCodeLength;
        f.ValueKind = info.ValueKind;
        f.ValueLength = info.ValueLength;
        f.ValueDecimals = info.ValueDecimals;
        f.HasCheckDigit = info.HasCheckDigit;
        f.TotalLength = info.TotalLength;
        f.WeightUnitCode = info.WeightUnitCode;
        f.IsActive = info.IsActive;
    }

    private static SettingsDto ToDto(InventorySettings s) => new(s.CompanyId, s.CostingMethod, s.AllowNegativeStock, s.ExpiryAlertDays, s.ScrapRequiresApproval,
        s.TransitShortage);
}
