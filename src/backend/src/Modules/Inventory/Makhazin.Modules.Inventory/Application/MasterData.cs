using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

public sealed record ItemUnitRequest(Guid UnitId, decimal Factor);

public sealed record ItemBarcodeRequest(string Barcode, Guid? UnitId = null, bool IsPrimary = false);

/// <summary>A new or changed item. An empty code gets the next <c>ITM-00001</c>.</summary>
public sealed record SaveItemRequest(
    string NameAr,
    Guid BaseUnitId,
    string? Code = null,
    string? NameEn = null,
    ItemType Type = ItemType.Stockable,
    ItemTracking Tracking = ItemTracking.None,
    bool HasExpiry = false,
    int? ExpiryAlertDays = null,
    Guid? CategoryId = null,
    Guid? GroupId = null,
    Guid? BrandId = null,
    IReadOnlyList<ItemUnitRequest>? Units = null,
    Guid? PurchaseUnitId = null,
    Guid? SalesUnitId = null,
    IReadOnlyList<ItemBarcodeRequest>? Barcodes = null,
    Guid? TaxCategoryId = null,
    ItemCodeType? TaxCodeType = null,
    string? TaxItemCode = null,
    string? HsCode = null,
    string? CountryOfOrigin = null,
    decimal? Weight = null,
    decimal? Volume = null,
    bool IsWeighed = false,
    string? ScaleCode = null,
    bool IsActive = true,
    bool PurchaseBlocked = false,
    bool SalesBlocked = false,
    bool IsTemplate = false,
    string? Size = null,
    string? Color = null,
    string? PackSize = null,
    string? Description = null,
    string? Notes = null,
    string? RowVersion = null,
    IssuePolicy? IssuePolicy = null);

/// <summary>A variant of a template item: its own code, values and barcodes; the rest comes from the template.</summary>
public sealed record CreateVariantRequest(string? Code = null, string? Size = null, string? Color = null, string? PackSize = null, string? NameAr = null, string? NameEn = null,
    IReadOnlyList<ItemBarcodeRequest>? Barcodes = null);

/// <summary>
/// Items (SPEC §5.1): units with their factors, barcodes per unit, tax category and e-invoice code (P8 checks), weighed items with their
/// scale code, variants of a template. Once an item has stock entries its type, tracking, expiry, base unit, group and unit factors are
/// fixed: it can be blocked or deactivated, never changed underneath its ledger.
/// </summary>
public sealed class ItemService(InventoryDbContext db, ITaxCategories taxCategories, BarcodeService barcodes)
{
    public async Task<Item> CreateAsync(SaveItemRequest r, CancellationToken ct)
    {
        var item = new Item();
        await ApplyAsync(item, r, hasEntries: false, ct);
        item.Code = string.IsNullOrWhiteSpace(r.Code) ? await NextCodeAsync(ct) : r.Code.Trim();
        await EnsureCodeFreeAsync(item, ct);
        item.RefreshSearchText();
        await barcodes.AssignOnCreateAsync(item, ct);
        db.Items.Add(item);
        await db.SaveChangesAsync(ct);
        return item;
    }

    public async Task<Item> UpdateAsync(Item item, SaveItemRequest r, CancellationToken ct)
    {
        if (!string.IsNullOrEmpty(r.RowVersion))
        {
            db.Entry(item).Property(i => i.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
        }

        var hasEntries = await db.StockEntries.AnyAsync(e => e.ItemId == item.Id, ct);
        await ApplyAsync(item, r, hasEntries, ct);
        if (!string.IsNullOrWhiteSpace(r.Code))
        {
            item.Code = r.Code.Trim();
        }

        await EnsureCodeFreeAsync(item, ct);
        item.RefreshSearchText();

        // Units and barcodes live in their own tables: the item row is touched so its change time (the POS sync) moves too.
        db.Entry(item).State = EntityState.Modified;
        if (item.IsTemplate)
        {
            await PropagateAsync(item, ct);
        }

        await db.SaveChangesAsync(ct);
        return item;
    }

    public async Task<Item> CreateVariantAsync(Item template, CreateVariantRequest r, CancellationToken ct)
    {
        if (!template.IsTemplate)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.ItemIsTemplate, "Variants are made from a template item.");
        }

        var values = new[] { r.Size, r.Color, r.PackSize }.Where(v => !string.IsNullOrWhiteSpace(v)).Select(v => v!.Trim()).ToList();
        if (values.Count == 0)
        {
            throw ApiException.Validation("size", "REQUIRED");
        }

        if (await db.Items.AnyAsync(i => i.TemplateId == template.Id && i.Size == InventoryText.Trim(r.Size, 50) && i.Color == InventoryText.Trim(r.Color, 50)
                                         && i.PackSize == InventoryText.Trim(r.PackSize, 50), ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "variant" });
        }

        var variant = new Item
        {
            Code = string.IsNullOrWhiteSpace(r.Code) ? $"{template.Code}-{string.Join("-", values)}" : r.Code.Trim(),
            NameAr = InventoryText.Trim(r.NameAr, 250) ?? $"{template.NameAr} - {string.Join(" / ", values)}",
            NameEn = InventoryText.Trim(r.NameEn, 250) ?? $"{template.NameEn} - {string.Join(" / ", values)}",
            Type = template.Type, Tracking = template.Tracking, HasExpiry = template.HasExpiry, ExpiryAlertDays = template.ExpiryAlertDays,
            CategoryId = template.CategoryId, GroupId = template.GroupId, BrandId = template.BrandId, BaseUnitId = template.BaseUnitId,
            PurchaseUnitId = template.PurchaseUnitId, SalesUnitId = template.SalesUnitId, TaxCategoryId = template.TaxCategoryId, HsCode = template.HsCode,
            CountryOfOrigin = template.CountryOfOrigin, Weight = template.Weight, Volume = template.Volume, IsWeighed = template.IsWeighed, IsActive = template.IsActive,
            PurchaseBlocked = template.PurchaseBlocked, SalesBlocked = template.SalesBlocked, TemplateId = template.Id,
            Size = InventoryText.Trim(r.Size, 50), Color = InventoryText.Trim(r.Color, 50), PackSize = InventoryText.Trim(r.PackSize, 50),
            Description = template.Description,
        };
        if (variant.Code.Length > 50)
        {
            variant.Code = variant.Code[..50];
        }

        foreach (var u in template.Units)
        {
            variant.Units.Add(new ItemUnit { ItemId = variant.Id, UnitId = u.UnitId, Factor = u.Factor });
        }

        await SetBarcodesAsync(variant, r.Barcodes ?? [], ct);
        await EnsureCodeFreeAsync(variant, ct);
        variant.RefreshSearchText();
        await barcodes.AssignOnCreateAsync(variant, ct);
        db.Items.Add(variant);
        await db.SaveChangesAsync(ct);
        return variant;
    }

    /// <summary>An item without stock entries, document lines or variants goes to the recycle bin; otherwise it can only be blocked.</summary>
    public async Task DeleteAsync(Item item, CancellationToken ct)
    {
        if (await db.StockEntries.AnyAsync(e => e.ItemId == item.Id, ct) || await db.DocumentLines.AnyAsync(l => l.ItemId == item.Id, ct)
                                                                          || await db.Items.AnyAsync(i => i.TemplateId == item.Id, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.ItemInUse, "An item with movements, documents or variants cannot be deleted: block or deactivate it.");
        }

        db.Items.Remove(item);
        await db.SaveChangesAsync(ct);
    }

    private async Task ApplyAsync(Item item, SaveItemRequest r, bool hasEntries, CancellationToken ct)
    {
        var baseUnit = await db.Units.FirstOrDefaultAsync(u => u.Id == r.BaseUnitId && u.IsActive, ct) ?? throw ApiException.Validation("baseUnitId", InventoryErrorCodes.UnitNotFound);
        if (r.Type != ItemType.Stockable && (r.Tracking != ItemTracking.None || r.HasExpiry))
        {
            throw ApiException.Validation("tracking", InventoryErrorCodes.TrackingNotAllowed);
        }

        if (r.HasExpiry && r.Tracking != ItemTracking.Batch)
        {
            // Expiry dates belong to batches (SPEC §5.1 "تاريخ إنتاج وانتهاء لكل تشغيلة").
            throw ApiException.Validation("hasExpiry", InventoryErrorCodes.BatchRequired);
        }

        if (r.ExpiryAlertDays is < 0 or > 3650)
        {
            throw ApiException.Validation("expiryAlertDays", "OUT_OF_RANGE");
        }

        if (hasEntries && (item.Type != r.Type || item.Tracking != r.Tracking || item.BaseUnitId != r.BaseUnitId || item.GroupId != r.GroupId
                           || item.HasExpiry != r.HasExpiry || item.IsTemplate != r.IsTemplate))
        {
            throw ApiException.Conflict(InventoryErrorCodes.ItemInUse, "The item has stock movements: its type, tracking, expiry, base unit and group cannot change.");
        }

        if (r.IsTemplate && item.TemplateId is not null)
        {
            throw ApiException.Validation("isTemplate", "INVALID");
        }

        if (r.CategoryId is { } category && !await db.Categories.AnyAsync(c => c.Id == category, ct))
        {
            throw ApiException.Validation("categoryId", InventoryErrorCodes.CategoryNotFound);
        }

        if (r.GroupId is { } group && !await db.Groups.AnyAsync(g => g.Id == group, ct))
        {
            throw ApiException.Validation("groupId", InventoryErrorCodes.GroupNotFound);
        }

        if (r.BrandId is { } brand && !await db.Brands.AnyAsync(b => b.Id == brand, ct))
        {
            throw ApiException.Validation("brandId", InventoryErrorCodes.BrandNotFound);
        }

        if (r.TaxCategoryId is { } taxCategory && await taxCategories.FindAsync(taxCategory, ct) is not { IsActive: true })
        {
            throw ApiException.Validation("taxCategoryId", TaxErrorCodes.CategoryNotFound);
        }

        if (r.TaxCodeType is { } codeType)
        {
            if (!ItemCodes.IsValid(codeType, r.TaxItemCode?.Trim()))
            {
                throw ApiException.Validation("taxItemCode", InventoryErrorCodes.InvalidTaxItemCode);
            }
        }
        else if (!string.IsNullOrWhiteSpace(r.TaxItemCode))
        {
            throw ApiException.Validation("taxCodeType", "REQUIRED");
        }

        var scaleCode = InventoryText.Trim(r.ScaleCode, 10);
        if (r.IsWeighed)
        {
            if (!baseUnit.IsWeight)
            {
                throw ApiException.Validation("baseUnitId", InventoryErrorCodes.UnitNotAllowed);
            }

            if (scaleCode is not null && (!scaleCode.All(char.IsAsciiDigit) || scaleCode.Length > 8))
            {
                throw ApiException.Validation("scaleCode", "DIGITS_ONLY");
            }

            if (scaleCode is not null && await db.Items.AnyAsync(i => i.ScaleCode == scaleCode && i.Id != item.Id, ct))
            {
                throw ApiException.Conflict(InventoryErrorCodes.ScaleCodeTaken, details: new { scaleCode });
            }
        }
        else if (scaleCode is not null)
        {
            throw ApiException.Validation("scaleCode", "WEIGHED_ONLY");
        }

        item.NameAr = r.NameAr.Trim();
        item.NameEn = InventoryText.Trim(r.NameEn, 250) ?? item.NameAr;
        item.Type = r.Type;
        item.Tracking = r.Tracking;
        item.HasExpiry = r.HasExpiry;
        item.ExpiryAlertDays = r.ExpiryAlertDays;
        item.CategoryId = r.CategoryId;
        item.GroupId = r.GroupId;
        item.BrandId = r.BrandId;
        item.TaxCategoryId = r.TaxCategoryId;
        item.TaxCodeType = r.TaxCodeType;
        item.TaxItemCode = InventoryText.Trim(r.TaxItemCode, 120);
        item.HsCode = InventoryText.Trim(r.HsCode, 20);
        item.CountryOfOrigin = InventoryText.Trim(r.CountryOfOrigin, 2)?.ToUpperInvariant();
        item.Weight = r.Weight;
        item.Volume = r.Volume;
        item.IsWeighed = r.IsWeighed;
        item.ScaleCode = r.IsWeighed ? scaleCode : null;
        item.IsActive = r.IsActive;
        item.PurchaseBlocked = r.PurchaseBlocked;
        item.SalesBlocked = r.SalesBlocked;
        item.IsTemplate = r.IsTemplate;
        item.IssuePolicy = r.IssuePolicy;
        if (item.TemplateId is null)
        {
            item.Size = InventoryText.Trim(r.Size, 50);
            item.Color = InventoryText.Trim(r.Color, 50);
            item.PackSize = InventoryText.Trim(r.PackSize, 50);
        }

        item.Description = InventoryText.Trim(r.Description, 2000);
        item.Notes = InventoryText.Trim(r.Notes, 2000);
        await SetUnitsAsync(item, r, hasEntries, ct);
        await SetBarcodesAsync(item, r.Barcodes ?? [], ct);
    }

    /// <summary>The base unit (factor 1) and the other units; the purchase and sales units must be among them.</summary>
    private async Task SetUnitsAsync(Item item, SaveItemRequest r, bool hasEntries, CancellationToken ct)
    {
        var wanted = new Dictionary<Guid, decimal> { [r.BaseUnitId] = 1m };
        foreach (var u in r.Units ?? [])
        {
            if (u.UnitId == r.BaseUnitId)
            {
                if (u.Factor != 1m)
                {
                    throw ApiException.Validation("units", "BASE_FACTOR_IS_ONE");
                }

                continue;
            }

            if (u.Factor <= 0 || !wanted.TryAdd(u.UnitId, Math.Round(u.Factor, UnitConversion.QuantityDecimals, MidpointRounding.AwayFromZero)))
            {
                throw ApiException.Validation("units", "INVALID");
            }
        }

        var ids = wanted.Keys.ToList();
        if (await db.Units.CountAsync(u => ids.Contains(u.Id), ct) != ids.Count)
        {
            throw ApiException.Validation("units", InventoryErrorCodes.UnitNotFound);
        }

        if (r.PurchaseUnitId is { } purchase && !wanted.ContainsKey(purchase) || r.SalesUnitId is { } sales && !wanted.ContainsKey(sales))
        {
            throw ApiException.Validation("salesUnitId", InventoryErrorCodes.UnitNotAllowed);
        }

        var current = item.Units.ToList();
        foreach (var existing in current)
        {
            if (!wanted.TryGetValue(existing.UnitId, out var factor))
            {
                if (hasEntries && await db.StockEntries.AnyAsync(e => e.ItemId == item.Id && e.UnitId == existing.UnitId, ct))
                {
                    throw ApiException.Conflict(InventoryErrorCodes.ItemInUse, details: new { unitId = existing.UnitId });
                }

                item.Units.Remove(existing);
                db.ItemUnits.Remove(existing);
            }
            else if (existing.Factor != factor)
            {
                if (hasEntries)
                {
                    throw ApiException.Conflict(InventoryErrorCodes.ItemInUse, details: new { unitId = existing.UnitId });
                }

                existing.Factor = factor;
            }
        }

        foreach (var (unitId, factor) in wanted.Where(w => item.Units.All(u => u.UnitId != w.Key)))
        {
            var row = new ItemUnit { ItemId = item.Id, UnitId = unitId, Factor = factor };
            item.Units.Add(row);
        }

        item.BaseUnitId = r.BaseUnitId;
        item.PurchaseUnitId = r.PurchaseUnitId;
        item.SalesUnitId = r.SalesUnitId;
    }

    /// <summary>Barcodes are unique in the tenant (Arabic-Indic digits read as 0-9); each names one of the item's units or the base unit.</summary>
    private async Task SetBarcodesAsync(Item item, IReadOnlyList<ItemBarcodeRequest> barcodes, CancellationToken ct)
    {
        var wanted = new List<(string Code, Guid? UnitId, bool Primary)>();
        foreach (var b in barcodes)
        {
            var code = ArabicText.Normalize(b.Barcode).Replace(" ", "", StringComparison.Ordinal);
            if (code.Length is 0 or > 60)
            {
                throw ApiException.Validation("barcodes", "INVALID");
            }

            if (b.UnitId is { } unit && item.Units.All(u => u.UnitId != unit))
            {
                throw ApiException.Validation("barcodes", InventoryErrorCodes.UnitNotAllowed);
            }

            if (wanted.Any(w => w.Code == code))
            {
                throw ApiException.Conflict(InventoryErrorCodes.BarcodeTaken, details: new { barcode = code });
            }

            wanted.Add((code, b.UnitId == item.BaseUnitId ? null : b.UnitId, b.IsPrimary));
        }

        var codes = wanted.Select(w => w.Code).ToList();
        var taken = await db.Barcodes.Where(b => codes.Contains(b.Barcode) && b.ItemId != item.Id).Select(b => b.Barcode).FirstOrDefaultAsync(ct);
        if (taken is not null)
        {
            throw ApiException.Conflict(InventoryErrorCodes.BarcodeTaken, details: new { barcode = taken });
        }

        if (wanted.Count > 0 && !wanted.Any(w => w.Primary))
        {
            wanted[0] = wanted[0] with { Primary = true };
        }

        foreach (var existing in item.Barcodes.ToList().Where(e => wanted.All(w => w.Code != e.Barcode)))
        {
            item.Barcodes.Remove(existing);
            db.Barcodes.Remove(existing);
        }

        foreach (var w in wanted)
        {
            var row = item.Barcodes.FirstOrDefault(b => b.Barcode == w.Code);
            if (row is null)
            {
                item.Barcodes.Add(new ItemBarcode { ItemId = item.Id, Barcode = w.Code, UnitId = w.UnitId, IsPrimary = w.Primary });
            }
            else
            {
                row.UnitId = w.UnitId;
                row.IsPrimary = w.Primary;
            }
        }
    }

    /// <summary>A template's shared data follows to its variants (those without movements keep their group in step too).</summary>
    private async Task PropagateAsync(Item template, CancellationToken ct)
    {
        foreach (var v in await db.Items.Where(i => i.TemplateId == template.Id).ToListAsync(ct))
        {
            v.CategoryId = template.CategoryId;
            v.BrandId = template.BrandId;
            v.TaxCategoryId = template.TaxCategoryId;
            v.HsCode = template.HsCode;
            v.CountryOfOrigin = template.CountryOfOrigin;
            v.PurchaseBlocked = template.PurchaseBlocked;
            v.SalesBlocked = template.SalesBlocked;
            if (v.GroupId != template.GroupId && !await db.StockEntries.AnyAsync(e => e.ItemId == v.Id, ct))
            {
                v.GroupId = template.GroupId;
            }
        }
    }

    private async Task EnsureCodeFreeAsync(Item item, CancellationToken ct)
    {
        if (await db.Items.AnyAsync(i => i.Code == item.Code && i.Id != item.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "code" });
        }
    }

    private async Task<string> NextCodeAsync(CancellationToken ct)
    {
        for (var attempt = 0; attempt < 20; attempt++)
        {
            var next = (await db.Database.SqlQuery<long>($"SELECT NEXT VALUE FOR [inv].[ItemCodes] AS [Value]").ToListAsync(ct))[0];
            var code = $"ITM-{next:00000}";
            if (!await db.Items.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(i => i.Code == code, ct))
            {
                return code;
            }
        }

        throw ApiException.Conflict(ErrorCodes.DuplicateCode);
    }
}

public sealed record SaveWarehouseRequest(string NameAr, Guid BranchId, string? Code = null, string? NameEn = null, bool UsesBins = false, bool? AllowNegativeStock = null,
    bool IsActive = true, string? Address = null, string? Notes = null, string? RowVersion = null, int ReceiptSteps = 1, int DeliverySteps = 1, bool TransitTransfers = false,
    IssuePolicy? IssuePolicy = null);

public sealed record SaveLocationRequest(string Code, string NameAr, string? NameEn = null, LocationKind Kind = LocationKind.Bin, string? Aisle = null, string? Rack = null,
    string? Bin = null, bool IsActive = true);

/// <summary>Warehouses of branches and their locations (SPEC §5.2). A new warehouse gets its default and virtual locations.</summary>
public sealed class WarehouseService(InventoryDbContext db, IOrganizationDirectory organization)
{
    private static readonly Dictionary<LocationKind, (string Code, string Ar, string En)> Automatic = new()
    {
        [LocationKind.Default] = ("MAIN", "المخزن", "Stock"),
        [LocationKind.Receiving] = ("RECEIVING", "منطقة الاستلام", "Receiving"),
        [LocationKind.Quality] = ("QUALITY", "فحص الجودة / الحجر", "Quality / quarantine"),
        [LocationKind.Damaged] = ("DAMAGED", "التالف", "Damaged"),
        [LocationKind.InTransit] = ("TRANSIT", "بضاعة في الطريق", "In transit"),
        [LocationKind.Packing] = ("PACKING", "منطقة التغليف", "Packing zone"),
        [LocationKind.Output] = ("OUTPUT", "منطقة الشحن", "Output / shipping dock"),
    };

    /// <summary>The warehouse's locations, adding the automatic ones it lacks (warehouses created before P10 have no packing zone or output dock).</summary>
    public static async Task<List<StockLocation>> EnsureLocationsAsync(InventoryDbContext db, Guid warehouseId, CancellationToken ct)
    {
        var locations = await db.Locations.Where(l => l.WarehouseId == warehouseId).ToListAsync(ct);
        locations.AddRange(db.Locations.Local.Where(l => l.WarehouseId == warehouseId && locations.All(x => x.Id != l.Id)));
        foreach (var kind in LocationKinds.Automatic.Where(k => locations.All(l => l.Kind != k)))
        {
            var (code, ar, en) = Automatic[kind];
            var location = new StockLocation { WarehouseId = warehouseId, Code = locations.Any(l => l.Code == code) ? code + "-1" : code, NameAr = ar, NameEn = en, Kind = kind };
            db.Locations.Add(location);
            locations.Add(location);
        }

        return locations;
    }

    public async Task<Warehouse> CreateAsync(SaveWarehouseRequest r, CancellationToken ct)
    {
        var branch = await organization.FindBranchAsync(r.BranchId, ct) ?? throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
        var warehouse = new Warehouse { CompanyId = branch.CompanyId, BranchId = branch.Id };
        Apply(warehouse, r);
        warehouse.Code = string.IsNullOrWhiteSpace(r.Code) ? await NextCodeAsync(ct) : r.Code.Trim();
        await EnsureFreeAsync(warehouse, ct);
        db.Warehouses.Add(warehouse);
        AddAutomaticLocations(warehouse.Id);
        await db.SaveChangesAsync(ct);
        return warehouse;
    }

    public void AddAutomaticLocations(Guid warehouseId)
    {
        foreach (var kind in LocationKinds.Automatic)
        {
            var (code, ar, en) = Automatic[kind];
            db.Locations.Add(new StockLocation { WarehouseId = warehouseId, Code = code, NameAr = ar, NameEn = en, Kind = kind });
        }
    }

    public async Task<Warehouse> UpdateAsync(Warehouse warehouse, SaveWarehouseRequest r, CancellationToken ct)
    {
        if (!string.IsNullOrEmpty(r.RowVersion))
        {
            db.Entry(warehouse).Property(w => w.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
        }

        if (r.BranchId != warehouse.BranchId)
        {
            var branch = await organization.FindBranchAsync(r.BranchId, ct) ?? throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
            if (branch.CompanyId != warehouse.CompanyId || await db.StockEntries.AnyAsync(e => e.WarehouseId == warehouse.Id, ct))
            {
                throw ApiException.Conflict(InventoryErrorCodes.WarehouseInUse, "A warehouse with movements stays in its branch; a branch of another company is another warehouse.");
            }

            warehouse.BranchId = branch.Id;
        }

        Apply(warehouse, r);
        if (!string.IsNullOrWhiteSpace(r.Code))
        {
            warehouse.Code = r.Code.Trim();
        }

        await EnsureFreeAsync(warehouse, ct);
        await db.SaveChangesAsync(ct);
        return warehouse;
    }

    public async Task DeleteAsync(Warehouse warehouse, CancellationToken ct)
    {
        if (await db.StockEntries.AnyAsync(e => e.WarehouseId == warehouse.Id, ct) || await db.Documents.AnyAsync(d => d.WarehouseId == warehouse.Id, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.WarehouseInUse);
        }

        db.Warehouses.Remove(warehouse);
        await db.SaveChangesAsync(ct);
    }

    public async Task<StockLocation> AddLocationAsync(Warehouse warehouse, SaveLocationRequest r, CancellationToken ct)
    {
        if (r.Kind is not (LocationKind.Bin or LocationKind.SalesRepCustody))
        {
            throw ApiException.Validation("kind", "AUTOMATIC_KIND");
        }

        var location = new StockLocation { WarehouseId = warehouse.Id, Kind = r.Kind };
        ApplyLocation(location, r);
        await EnsureLocationFreeAsync(location, ct);
        db.Locations.Add(location);
        await db.SaveChangesAsync(ct);
        return location;
    }

    public async Task<StockLocation> UpdateLocationAsync(StockLocation location, SaveLocationRequest r, CancellationToken ct)
    {
        if (LocationKinds.Automatic.Contains(location.Kind) ? r.Kind != location.Kind || !r.IsActive : r.Kind is not (LocationKind.Bin or LocationKind.SalesRepCustody))
        {
            throw ApiException.Validation("kind", "AUTOMATIC_KIND");
        }

        location.Kind = r.Kind;
        ApplyLocation(location, r);
        await EnsureLocationFreeAsync(location, ct);
        await db.SaveChangesAsync(ct);
        return location;
    }

    public async Task DeleteLocationAsync(StockLocation location, CancellationToken ct)
    {
        if (LocationKinds.Automatic.Contains(location.Kind) || await db.StockEntries.AnyAsync(e => e.LocationId == location.Id, ct)
                                                            || await db.DocumentLines.AnyAsync(l => l.LocationId == location.Id, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.LocationInUse);
        }

        db.Locations.Remove(location);
        await db.SaveChangesAsync(ct);
    }

    private static void Apply(Warehouse w, SaveWarehouseRequest r)
    {
        w.NameAr = r.NameAr.Trim();
        w.NameEn = InventoryText.Trim(r.NameEn, 200) ?? w.NameAr;
        w.UsesBins = r.UsesBins;
        w.AllowNegativeStock = r.AllowNegativeStock;
        w.IsActive = r.IsActive;
        w.Address = InventoryText.Trim(r.Address, 500);
        w.Notes = InventoryText.Trim(r.Notes, 1000);
        w.ReceiptSteps = r.ReceiptSteps is >= 1 and <= 3 ? r.ReceiptSteps : throw ApiException.Validation("receiptSteps", "OUT_OF_RANGE");
        w.DeliverySteps = r.DeliverySteps is >= 1 and <= 3 ? r.DeliverySteps : throw ApiException.Validation("deliverySteps", "OUT_OF_RANGE");
        w.TransitTransfers = r.TransitTransfers;
        w.IssuePolicy = r.IssuePolicy;
    }

    private static void ApplyLocation(StockLocation l, SaveLocationRequest r)
    {
        l.Code = r.Code.Trim().ToUpperInvariant();
        l.NameAr = r.NameAr.Trim();
        l.NameEn = InventoryText.Trim(r.NameEn, 200) ?? l.NameAr;
        l.Aisle = InventoryText.Trim(r.Aisle, 20);
        l.Rack = InventoryText.Trim(r.Rack, 20);
        l.Bin = InventoryText.Trim(r.Bin, 20);
        l.IsActive = r.IsActive;
    }

    private async Task EnsureFreeAsync(Warehouse warehouse, CancellationToken ct)
    {
        if (await db.Warehouses.AnyAsync(w => w.Code == warehouse.Code && w.Id != warehouse.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "code" });
        }
    }

    private async Task EnsureLocationFreeAsync(StockLocation location, CancellationToken ct)
    {
        if (await db.Locations.AnyAsync(l => l.WarehouseId == location.WarehouseId && l.Code == location.Code && l.Id != location.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "code" });
        }
    }

    private async Task<string> NextCodeAsync(CancellationToken ct)
    {
        for (var attempt = 0; attempt < 20; attempt++)
        {
            var next = (await db.Database.SqlQuery<long>($"SELECT NEXT VALUE FOR [inv].[WarehouseCodes] AS [Value]").ToListAsync(ct))[0];
            var code = $"WH-{next:000}";
            if (!await db.Warehouses.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(w => w.Code == code, ct))
            {
                return code;
            }
        }

        throw ApiException.Conflict(ErrorCodes.DuplicateCode);
    }
}

/// <param name="TransitShortage">P10: what a transfer's closing receipt does with what never arrived; null keeps the stored choice.</param>
public sealed record SaveSettingsRequest(CostingMethod CostingMethod, bool AllowNegativeStock, int ExpiryAlertDays, bool ScrapRequiresApproval,
    TransitShortageMode? TransitShortage = null);

public sealed record ItemVendorRequest(Guid PartnerId, string? VendorItemCode = null, bool IsPreferred = false, int? LeadTimeDays = null, decimal? LastPurchasePrice = null,
    string? LastPurchaseCurrency = null);

/// <summary>Company settings, approved vendors of an item and the costing method locks.</summary>
public sealed class InventorySetupService(InventoryDbContext db, IPartnerDirectory partners, IOrganizationDirectory organization)
{
    public async Task<InventorySettings> SettingsAsync(Guid companyId, CancellationToken ct)
    {
        _ = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        return await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == companyId, ct) ?? new InventorySettings { CompanyId = companyId };
    }

    /// <summary>The costing method of a company is fixed once it has stock entries (D4: changing it would re-cost the past).</summary>
    public async Task<InventorySettings> SaveSettingsAsync(Guid companyId, SaveSettingsRequest r, CancellationToken ct)
    {
        _ = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        if (r.ExpiryAlertDays is < 0 or > 3650)
        {
            throw ApiException.Validation("expiryAlertDays", "OUT_OF_RANGE");
        }

        var settings = await db.Settings.FirstOrDefaultAsync(s => s.CompanyId == companyId, ct);
        if (settings is null)
        {
            settings = new InventorySettings { CompanyId = companyId };
            db.Settings.Add(settings);
        }

        if (settings.CostingMethod != r.CostingMethod && await db.StockEntries.AnyAsync(e => e.CompanyId == companyId, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.CostingMethodLocked);
        }

        settings.CostingMethod = r.CostingMethod;
        settings.AllowNegativeStock = r.AllowNegativeStock;
        settings.ExpiryAlertDays = r.ExpiryAlertDays;
        settings.ScrapRequiresApproval = r.ScrapRequiresApproval;
        settings.TransitShortage = r.TransitShortage ?? settings.TransitShortage;
        await db.SaveChangesAsync(ct);
        return settings;
    }

    /// <summary>A group's own costing method is fixed once one of its items has stock entries.</summary>
    public async Task EnsureGroupMethodChangeAsync(ItemGroup group, CostingMethod? method, CancellationToken ct)
    {
        if (group.CostingMethod != method && await db.StockEntries.AnyAsync(e => e.ItemGroupId == group.Id, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.CostingMethodLocked);
        }
    }

    /// <summary>
    /// Replaces the approved vendors of an item. The last purchase price is a cost (the write rule): users without <c>sensitive.viewCost</c>
    /// cannot set it, so each vendor keeps its stored price.
    /// </summary>
    public async Task SetVendorsAsync(Item item, IReadOnlyList<ItemVendorRequest> vendors, bool canSetCost, CancellationToken ct)
    {
        if (vendors.Select(v => v.PartnerId).Distinct().Count() != vendors.Count)
        {
            throw ApiException.Validation("vendors", "DUPLICATE");
        }

        var found = await partners.FindManyAsync(vendors.Select(v => v.PartnerId), ct);
        if (vendors.Any(v => !found.TryGetValue(v.PartnerId, out var p) || !p.IsVendor))
        {
            throw ApiException.Validation("vendors", InventoryErrorCodes.VendorNotFound);
        }

        var current = await db.ItemVendors.Where(v => v.ItemId == item.Id).ToListAsync(ct);
        db.ItemVendors.RemoveRange(current.Where(c => vendors.All(v => v.PartnerId != c.PartnerId)));
        foreach (var v in vendors)
        {
            var row = current.FirstOrDefault(c => c.PartnerId == v.PartnerId);
            if (row is null)
            {
                row = new ItemVendor { ItemId = item.Id, PartnerId = v.PartnerId };
                db.ItemVendors.Add(row);
            }

            row.VendorItemCode = InventoryText.Trim(v.VendorItemCode, 60);
            row.IsPreferred = v.IsPreferred;
            row.LeadTimeDays = v.LeadTimeDays;
            if (canSetCost && v.LastPurchasePrice is { } price)
            {
                row.LastPurchasePrice = price;
                row.LastPurchaseCurrency = InventoryText.Trim(v.LastPurchaseCurrency, 3)?.ToUpperInvariant();
            }
        }

        await db.SaveChangesAsync(ct);
    }
}
