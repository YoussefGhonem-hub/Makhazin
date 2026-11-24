using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

/// <summary>Items for other modules (P10–P13): by id, code, barcode or scale label, with units and variants.</summary>
public sealed class ItemCatalog(InventoryDbContext db) : IItemCatalog
{
    private Dictionary<Guid, UnitOfMeasure>? _units;

    public async Task<ItemInfo?> FindAsync(Guid itemId, CancellationToken ct = default) => (await FindManyAsync([itemId], ct)).GetValueOrDefault(itemId);

    public async Task<IReadOnlyDictionary<Guid, ItemInfo>> FindManyAsync(IEnumerable<Guid> itemIds, CancellationToken ct = default)
    {
        var ids = itemIds.Distinct().ToList();
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Include(i => i.Barcodes).Where(i => ids.Contains(i.Id)).ToListAsync(ct);
        var units = await UnitsAsync(ct);
        return items.ToDictionary(i => i.Id, i => ToInfo(i, units));
    }

    public async Task<ItemInfo?> FindByCodeAsync(string code, CancellationToken ct = default)
    {
        var c = code.Trim();
        var item = await db.Items.AsNoTracking().Include(i => i.Units).Include(i => i.Barcodes).FirstOrDefaultAsync(i => i.Code == c, ct);
        return item is null ? null : ToInfo(item, await UnitsAsync(ct));
    }

    public async Task<ItemLookup?> FindByBarcodeAsync(string barcode, CancellationToken ct = default)
    {
        var code = ArabicText.Normalize(barcode).Replace(" ", "", StringComparison.Ordinal);
        if (code.Length == 0)
        {
            return null;
        }

        var units = await UnitsAsync(ct);
        var match = await db.Barcodes.AsNoTracking().FirstOrDefaultAsync(b => b.Barcode == code, ct);
        if (match is not null)
        {
            var item = await db.Items.AsNoTracking().Include(i => i.Units).Include(i => i.Barcodes).FirstOrDefaultAsync(i => i.Id == match.ItemId, ct);
            if (item is not null)
            {
                var info = ToInfo(item, units);
                var unit = info.Unit(match.UnitId) ?? info.BaseUnit;
                return new ItemLookup(info, unit, code, null) { BaseQuantity = unit.Factor };
            }
        }

        var formats = await db.ScaleFormats.AsNoTracking().Where(f => f.IsActive).ToListAsync(ct);
        if (ScaleBarcodes.TryParse(code, formats.Select(f => f.ToInfo()), out var reading) && reading is not null)
        {
            var plu = reading.ItemCode.TrimStart('0');
            var candidates = await db.Items.AsNoTracking().Include(i => i.Units).Include(i => i.Barcodes)
                .Where(i => i.IsWeighed && i.ScaleCode != null).Where(i => i.ScaleCode == reading.ItemCode || i.ScaleCode == plu).ToListAsync(ct);
            var item = candidates.FirstOrDefault();
            if (item is not null)
            {
                var info = ToInfo(item, units);
                decimal? quantity = null;
                if (reading.ValueKind == ScaleValueKind.Weight && units.TryGetValue(item.BaseUnitId, out var baseUnit) && baseUnit.PerKilogram is { } perKg)
                {
                    var labelPerKg = units.Values.FirstOrDefault(u => u.Code == reading.WeightUnitCode)?.PerKilogram ?? 1m;
                    quantity = Math.Round(reading.Value / labelPerKg * perKg, UnitConversion.QuantityDecimals, MidpointRounding.AwayFromZero);
                }

                return new ItemLookup(info, info.BaseUnit, code, reading) { BaseQuantity = quantity };
            }
        }

        var byCode = await db.Items.AsNoTracking().Include(i => i.Units).Include(i => i.Barcodes).FirstOrDefaultAsync(i => i.Code == code, ct);
        return byCode is null ? null : new ItemLookup(ToInfo(byCode, units), ToInfo(byCode, units).BaseUnit, code, null) { BaseQuantity = 1m };
    }

    public async Task<IReadOnlyList<ItemInfo>> VariantsAsync(Guid templateId, CancellationToken ct = default)
    {
        var units = await UnitsAsync(ct);
        return (await db.Items.AsNoTracking().Include(i => i.Units).Include(i => i.Barcodes).Where(i => i.TemplateId == templateId).OrderBy(i => i.Code).ToListAsync(ct))
            .Select(i => ToInfo(i, units)).ToList();
    }

    public async Task<decimal> ToBaseAsync(Guid itemId, decimal quantity, Guid? unitId, CancellationToken ct = default)
    {
        var item = await FindAsync(itemId, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ItemNotFound);
        var unit = item.Unit(unitId) ?? throw ApiException.BadRequest(InventoryErrorCodes.UnitNotAllowed);
        return UnitConversion.ToBase(quantity, unit.Factor, item.BaseUnit.Decimals);
    }

    public async Task<decimal> ConvertAsync(Guid itemId, decimal quantity, Guid fromUnitId, Guid? toUnitId, CancellationToken ct = default)
    {
        var item = await FindAsync(itemId, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ItemNotFound);
        var from = item.Unit(fromUnitId) ?? throw ApiException.BadRequest(InventoryErrorCodes.UnitNotAllowed);
        var to = item.Unit(toUnitId) ?? throw ApiException.BadRequest(InventoryErrorCodes.UnitNotAllowed);
        return UnitConversion.Convert(quantity, from.Factor, to.Factor);
    }

    public async Task<Dictionary<Guid, UnitOfMeasure>> UnitsAsync(CancellationToken ct) =>
        _units ??= await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().ToDictionaryAsync(u => u.Id, ct);

    public static ItemInfo ToInfo(Item i, IReadOnlyDictionary<Guid, UnitOfMeasure> units)
    {
        var itemUnits = i.Units.OrderBy(u => u.UnitId == i.BaseUnitId ? 0 : 1).ThenBy(u => u.Factor).Select(u =>
        {
            var unit = units.GetValueOrDefault(u.UnitId);
            return new ItemUnitInfo(u.UnitId, unit?.Code ?? "", unit?.NameAr ?? "", unit?.NameEn ?? "", u.Factor, unit?.Decimals ?? 0, u.UnitId == i.BaseUnitId,
                unit?.IsWeight ?? false);
        }).ToList();
        return new ItemInfo(i.Id, i.Code, i.NameAr, i.NameEn, i.Type, i.Tracking, i.HasExpiry, i.ExpiryAlertDays, i.CategoryId, i.GroupId, i.BrandId, i.BaseUnitId,
            i.PurchaseUnitId, i.SalesUnitId, i.TaxCategoryId, i.TaxCode, i.HsCode, i.CountryOfOrigin, i.Weight, i.Volume, i.IsWeighed, i.ScaleCode, i.IsActive && i.DeletedAt is null,
            i.PurchaseBlocked, i.SalesBlocked, i.IsTemplate, i.TemplateId, i.Size, i.Color, i.PackSize, itemUnits,
            i.Barcodes.OrderByDescending(b => b.IsPrimary).ThenBy(b => b.Barcode).Select(b => new ItemBarcodeInfo(b.Barcode, b.UnitId, b.IsPrimary)).ToList(),
            i.UpdatedAt ?? i.CreatedAt, i.IssuePolicy);
    }
}

/// <summary>Approved vendors and last purchase prices (P11 updates them on each goods receipt).</summary>
internal sealed class ItemVendors(InventoryDbContext db, IPartnerDirectory partners) : IItemVendors
{
    public async Task<IReadOnlyList<ApprovedVendorInfo>> ForItemAsync(Guid itemId, CancellationToken ct = default) =>
        (await db.ItemVendors.AsNoTracking().Where(v => v.ItemId == itemId).OrderByDescending(v => v.IsPreferred).ThenBy(v => v.CreatedAt).ToListAsync(ct)).Select(ToInfo).ToList();

    public async Task<IReadOnlyList<ApprovedVendorInfo>> ForVendorAsync(Guid partnerId, CancellationToken ct = default) =>
        (await db.ItemVendors.AsNoTracking().Where(v => v.PartnerId == partnerId).OrderBy(v => v.CreatedAt).ToListAsync(ct)).Select(ToInfo).ToList();

    public Task UpdateLastPurchasePriceAsync(LastPurchasePriceRequest r, CancellationToken ct = default) => UpdateLastPurchasePricesAsync([r], ct);

    public async Task UpdateLastPurchasePricesAsync(IReadOnlyCollection<LastPurchasePriceRequest> requests, CancellationToken ct = default)
    {
        if (requests.Count == 0)
        {
            return;
        }

        if (requests.Any(r => r.UnitPrice < 0))
        {
            throw ApiException.Validation("unitPrice", "MUST_BE_POSITIVE");
        }

        var itemIds = requests.Select(r => r.ItemId).Distinct().ToList();
        if (await db.Items.CountAsync(i => itemIds.Contains(i.Id), ct) != itemIds.Count)
        {
            throw ApiException.NotFound(InventoryErrorCodes.ItemNotFound);
        }

        var partnerIds = requests.Select(r => r.PartnerId).Distinct().ToList();
        var rows = (await db.ItemVendors.Where(v => itemIds.Contains(v.ItemId) && partnerIds.Contains(v.PartnerId)).ToListAsync(ct))
            .ToDictionary(v => (v.ItemId, v.PartnerId));
        var vendors = new Dictionary<Guid, bool>();
        foreach (var r in requests.OrderBy(r => r.Date))
        {
            if (!rows.TryGetValue((r.ItemId, r.PartnerId), out var row))
            {
                if (!r.AddVendorIfMissing)
                {
                    continue;
                }

                if (!vendors.TryGetValue(r.PartnerId, out var isVendor))
                {
                    vendors[r.PartnerId] = isVendor = await partners.FindAsync(r.PartnerId, ct) is { IsVendor: true };
                }

                if (!isVendor)
                {
                    throw ApiException.BadRequest(InventoryErrorCodes.VendorNotFound);
                }

                row = new ItemVendor { ItemId = r.ItemId, PartnerId = r.PartnerId };
                db.ItemVendors.Add(row);
                rows[(r.ItemId, r.PartnerId)] = row;
            }
            else if (row.LastPurchaseDate is { } last && last > r.Date)
            {
                continue;
            }

            row.LastPurchasePrice = Math.Round(r.UnitPrice, 6, MidpointRounding.AwayFromZero);
            row.LastPurchaseCurrency = r.CurrencyCode.Trim().ToUpperInvariant();
            row.LastPurchaseUnitId = r.UnitId;
            row.LastPurchaseDate = r.Date;
            row.LastPurchaseSourceType = InventoryText.Trim(r.SourceType, 60);
            row.LastPurchaseSourceId = r.SourceId;
            row.LastPurchaseSourceNumber = InventoryText.Trim(r.SourceNumber, 60);
        }

        await db.SaveChangesAsync(ct);
    }

    public static ApprovedVendorInfo ToInfo(ItemVendor v) => new(v.ItemId, v.PartnerId, v.VendorItemCode, v.IsPreferred, v.LeadTimeDays, v.LastPurchasePrice,
        v.LastPurchaseCurrency, v.LastPurchaseUnitId, v.LastPurchaseDate, v.LastPurchaseSourceNumber);
}

/// <summary>Warehouses and locations for other modules.</summary>
internal sealed class WarehouseDirectory(InventoryDbContext db, InventoryAccess access) : IWarehouseDirectory
{
    public async Task<WarehouseInfo?> FindAsync(Guid warehouseId, CancellationToken ct = default)
    {
        var w = await db.Warehouses.AsNoTracking().FirstOrDefaultAsync(x => x.Id == warehouseId, ct);
        return w is null ? null : w.ToInfo(await DefaultLocationAsync(w.Id, ct));
    }

    public async Task<IReadOnlyList<WarehouseInfo>> ListAsync(Guid? companyId = null, Guid? branchId = null, bool usableOnly = true, CancellationToken ct = default)
    {
        var query = db.Warehouses.AsNoTracking();
        if (usableOnly)
        {
            query = (await access.WarehousesAsync(query, ct)).Where(w => w.IsActive);
        }

        if (companyId is { } c)
        {
            query = query.Where(w => w.CompanyId == c);
        }

        if (branchId is { } b)
        {
            query = query.Where(w => w.BranchId == b);
        }

        var warehouses = await query.OrderBy(w => w.Code).ToListAsync(ct);
        var ids = warehouses.Select(w => w.Id).ToList();
        var defaults = await db.Locations.AsNoTracking().Where(l => ids.Contains(l.WarehouseId) && l.Kind == LocationKind.Default)
            .ToDictionaryAsync(l => l.WarehouseId, l => l.Id, ct);
        return warehouses.Select(w => w.ToInfo(defaults.GetValueOrDefault(w.Id))).ToList();
    }

    public async Task<IReadOnlyList<LocationInfo>> LocationsAsync(Guid warehouseId, CancellationToken ct = default) =>
        (await db.Locations.AsNoTracking().Where(l => l.WarehouseId == warehouseId).OrderBy(l => l.Kind).ThenBy(l => l.Code).ToListAsync(ct)).Select(l => l.ToInfo()).ToList();

    public async Task<LocationInfo?> FindLocationAsync(Guid locationId, CancellationToken ct = default) =>
        (await db.Locations.AsNoTracking().FirstOrDefaultAsync(l => l.Id == locationId, ct))?.ToInfo();

    public async Task<LocationInfo> LocationAsync(Guid warehouseId, LocationKind kind, CancellationToken ct = default) =>
        (await db.Locations.AsNoTracking().Where(l => l.WarehouseId == warehouseId && l.Kind == kind).OrderBy(l => l.Code).FirstOrDefaultAsync(ct))?.ToInfo()
        ?? throw ApiException.NotFound(InventoryErrorCodes.LocationNotFound);

    private Task<Guid> DefaultLocationAsync(Guid warehouseId, CancellationToken ct) =>
        db.Locations.AsNoTracking().Where(l => l.WarehouseId == warehouseId && l.Kind == LocationKind.Default).Select(l => l.Id).FirstOrDefaultAsync(ct);
}

/// <summary>The offline catalogue of P13: items (incremental by change time), units, tax categories, scale-barcode formats.</summary>
internal sealed class CatalogSnapshotService(InventoryDbContext db, ItemCatalog catalog, ITaxCategories taxCategories, TimeProvider time) : IInventoryCatalogSnapshot
{
    public async Task<CatalogSnapshot> SnapshotAsync(DateTimeOffset? since = null, CancellationToken ct = default)
    {
        var now = time.GetUtcNow();
        var query = db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Include(i => i.Units).Include(i => i.Barcodes)
            .Where(i => i.Type != ItemType.Consumable && !i.IsTemplate);
        if (since is { } s)
        {
            query = query.Where(i => i.CreatedAt > s || i.UpdatedAt > s || i.DeletedAt > s);
        }
        else
        {
            query = query.Where(i => i.DeletedAt == null);
        }

        var units = await catalog.UnitsAsync(ct);
        var items = (await query.OrderBy(i => i.Code).ToListAsync(ct)).Select(i =>
        {
            var info = ItemCatalog.ToInfo(i, units);
            return new CatalogItem(i.Id, i.Code, i.NameAr, i.NameEn, i.Type, i.Tracking, i.BaseUnitId, i.SalesUnitId, i.TaxCategoryId, i.IsWeighed, i.ScaleCode,
                info.IsActive, i.SalesBlocked, i.TemplateId, info.Units, info.Barcodes, info.UpdatedAt, i.GroupId, info.TaxCode);
        }).ToList();
        var categories = (await taxCategories.ListAsync(activeOnly: true, ct)).Select(c => new CatalogTaxCategory(c.Id, c.Code, c.NameAr, c.NameEn)).ToList();
        var formats = (await db.ScaleFormats.AsNoTracking().Where(f => f.IsActive).OrderBy(f => f.Code).ToListAsync(ct)).Select(f => f.ToInfo()).ToList();
        return new CatalogSnapshot(now, since, items,
            units.Values.Where(u => u.DeletedAt is null && u.IsActive).OrderBy(u => u.Code).Select(u => new CatalogUnit(u.Id, u.Code, u.NameAr, u.NameEn, u.Decimals, u.IsWeight)).ToList(),
            categories, formats);
    }
}
