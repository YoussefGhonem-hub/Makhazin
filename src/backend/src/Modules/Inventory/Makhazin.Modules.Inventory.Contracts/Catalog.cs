using Makhazin.Modules.Tax.Contracts;

namespace Makhazin.Modules.Inventory.Contracts;

// ------------------------------------------------------------------------------------------------
// Inventory core (SPEC §5.1–§5.4, §5.8, ADR 0010): items, units, barcodes, variants, warehouses and locations.
// P10–P13 find items with IItemCatalog, warehouses with IWarehouseDirectory, and post stock through IStockLedger.
// Prices are not here: P12 owns price lists.
// ------------------------------------------------------------------------------------------------

/// <summary>What an item is. Only stockable items have a stock ledger; services and consumables are expensed by their documents.</summary>
public enum ItemType
{
    Stockable,
    Service,

    /// <summary>Bought and used, but its stock is not tracked (cleaning supplies, stationery).</summary>
    Consumable,
}

/// <summary>How the units of a stockable item are told apart.</summary>
public enum ItemTracking
{
    None,

    /// <summary>By batch or lot (with production and expiry dates when the item has expiry).</summary>
    Batch,

    /// <summary>By serial number: one unit per serial.</summary>
    Serial,
}

/// <summary>D4: weighted average is the default; FIFO is set per company or per item group.</summary>
public enum CostingMethod
{
    Average,
    Fifo,
}

/// <summary>
/// A place inside a warehouse (SPEC §5.2). Every warehouse has a <see cref="Default"/> location (used when it has no bins) and the
/// virtual locations P10 and P12 move stock through. Only <see cref="Default"/> and <see cref="Bin"/> stock is available for sale.
/// </summary>
public enum LocationKind
{
    Default,

    /// <summary>An aisle / rack / bin.</summary>
    Bin,

    /// <summary>Input / receiving (2- and 3-step receipts, P10).</summary>
    Receiving,

    /// <summary>Quality control or quarantine (P10 inspection, P12 returns waiting for inspection).</summary>
    Quality,

    Damaged,

    /// <summary>Goods between two warehouses (P10 distant transfers).</summary>
    InTransit,

    /// <summary>Goods held by a sales rep (P12, P25).</summary>
    SalesRepCustody,

    /// <summary>The packing zone of a 3-step delivery (P10: picked goods waiting to be packed).</summary>
    Packing,

    /// <summary>The shipping dock of 2- and 3-step deliveries (P10: packed goods waiting to ship).</summary>
    Output,
}

public static class LocationKinds
{
    /// <summary>The locations every warehouse gets when it is created (P10 added the packing zone and the output dock; the seeder adds them to older warehouses).</summary>
    public static readonly LocationKind[] Automatic =
        [LocationKind.Default, LocationKind.Receiving, LocationKind.Quality, LocationKind.Damaged, LocationKind.InTransit, LocationKind.Packing, LocationKind.Output];

    public static bool IsVirtual(LocationKind kind) => kind is not (LocationKind.Default or LocationKind.Bin);

    /// <summary>Stock that can be sold or issued without moving it first.</summary>
    public static bool IsAvailable(LocationKind kind) => kind is LocationKind.Default or LocationKind.Bin;
}

/// <summary>The P3 document types of the Inventory module (P9). P10–P13 add their own.</summary>
public static class InventoryDocumentTypes
{
    /// <summary>Opening stock (رصيد أول المدة): Inventory against Opening balances.</summary>
    public const string Opening = "inv.opening";

    /// <summary>Scrap or damage (إهلاك أو تالف), with approval: Scrap expense against Inventory, or a move to the Damaged location.</summary>
    public const string Scrap = "inv.scrap";

    /// <summary>Internal issue and samples (صرف داخلي وعينات), with a cost center: an expense against Inventory.</summary>
    public const string InternalIssue = "inv.internalIssue";

    /// <summary>P10: a transfer between two warehouses of a company (تحويل بين مخزنين), direct or through In Transit with partial receipts.</summary>
    public const string Transfer = "inv.transfer";

    /// <summary>P10: a transfer request (طلب تحويل) with approval; released requests become transfers (Copy From).</summary>
    public const string TransferRequest = "inv.transferRequest";

    /// <summary>P10: a stock count session (جلسة جرد): snapshot, counting, variance, approval and the adjustment.</summary>
    public const string Count = "inv.count";
}

/// <summary>Journal sources of the entries the Inventory module posts itself.</summary>
public static class InventorySourceTypes
{
    /// <summary>The cost adjustment of stock entries after a back-dated posting, a late cost, a negative-stock resolution or a cancellation.</summary>
    public const string CostAdjustment = "inv.costAdjustment";

    /// <summary>P10: the moves inside a warehouse of an inbound flow (inspect, put away). Its receive step posts under the source document.</summary>
    public const string WarehouseReceipt = "inv.whReceipt";

    /// <summary>P10: the moves inside a warehouse of an outbound flow (pick, pack). Its ship step posts under the source document.</summary>
    public const string WarehouseShipment = "inv.whShipment";
}

/// <summary>One unit of measure of an item. <see cref="Factor"/> is how many base units one of it holds (carton = 12 packs).</summary>
public sealed record ItemUnitInfo(Guid UnitId, string Code, string NameAr, string NameEn, decimal Factor, int Decimals, bool IsBase, bool IsWeight);

public sealed record ItemBarcodeInfo(string Barcode, Guid? UnitId, bool IsPrimary);

/// <summary>
/// An item (a stock-keeping unit). A variant (size, color, pack size) is an item of its own, with its own code, barcodes and stock,
/// linked to its template by <see cref="TemplateId"/>; a template (<see cref="IsTemplate"/>) has no stock.
/// </summary>
public sealed record ItemInfo(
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
    Guid? TaxCategoryId,
    ItemTaxCode? TaxCode,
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
    IReadOnlyList<ItemUnitInfo> Units,
    IReadOnlyList<ItemBarcodeInfo> Barcodes,
    DateTimeOffset? UpdatedAt,
    IssuePolicy? IssuePolicy = null)
{
    public bool IsStockable => Type == ItemType.Stockable && !IsTemplate;

    public bool CanPurchase => IsActive && !PurchaseBlocked && !IsTemplate;

    public bool CanSell => IsActive && !SalesBlocked && !IsTemplate;

    public ItemUnitInfo BaseUnit => Units.First(u => u.IsBase);

    /// <summary>The unit, or the base unit for null; null when the item does not use it.</summary>
    public ItemUnitInfo? Unit(Guid? unitId) => unitId is null ? BaseUnit : Units.FirstOrDefault(u => u.UnitId == unitId);
}

/// <summary>What a scanned code is: an item in one of its units, or a scale label with an embedded weight or price (§5.8).</summary>
public sealed record ItemLookup(ItemInfo Item, ItemUnitInfo Unit, string Code, ScaleBarcodeReading? Scale)
{
    /// <summary>The quantity the scan stands for in the item's base unit: one unit, or the label's weight.</summary>
    public decimal? BaseQuantity { get; init; }
}

/// <summary>Items for other modules: by id, code or barcode, with their units and variants. Inactive items are returned too (callers decide).</summary>
public interface IItemCatalog
{
    Task<ItemInfo?> FindAsync(Guid itemId, CancellationToken ct = default);

    Task<IReadOnlyDictionary<Guid, ItemInfo>> FindManyAsync(IEnumerable<Guid> itemIds, CancellationToken ct = default);

    Task<ItemInfo?> FindByCodeAsync(string code, CancellationToken ct = default);

    /// <summary>
    /// A barcode of an item or of one of its units (which unit is returned), or a scale label read with the tenant's scale-barcode
    /// formats (the item by its scale code, with the weight or price). Arabic-Indic digits are read as 0-9. Null when nothing matches.
    /// </summary>
    Task<ItemLookup?> FindByBarcodeAsync(string barcode, CancellationToken ct = default);

    /// <summary>The variants of a template item.</summary>
    Task<IReadOnlyList<ItemInfo>> VariantsAsync(Guid templateId, CancellationToken ct = default);

    /// <summary>A quantity of a unit of the item in its base unit. Fails with <c>INV_UNIT_NOT_ALLOWED</c> or <c>INV_INVALID_QUANTITY</c>.</summary>
    Task<decimal> ToBaseAsync(Guid itemId, decimal quantity, Guid? unitId, CancellationToken ct = default);

    /// <summary>A quantity from one unit of the item to another (base units when <paramref name="toUnitId"/> is null).</summary>
    Task<decimal> ConvertAsync(Guid itemId, decimal quantity, Guid fromUnitId, Guid? toUnitId, CancellationToken ct = default);
}

/// <summary>An approved vendor of an item and the last price paid to them (SPEC §5.1). The price is a cost: screens show it with <c>sensitive.viewCost</c>.</summary>
public sealed record ApprovedVendorInfo(
    Guid ItemId,
    Guid PartnerId,
    string? VendorItemCode,
    bool IsPreferred,
    int? LeadTimeDays,
    decimal? LastPurchasePrice,
    string? LastPurchaseCurrency,
    Guid? LastPurchaseUnitId,
    DateOnly? LastPurchaseDate,
    string? LastPurchaseSourceNumber);

/// <summary>The last purchase price of an item from a vendor, as P11 records it on each goods receipt.</summary>
public sealed record LastPurchasePriceRequest
{
    public required Guid ItemId { get; init; }
    public required Guid PartnerId { get; init; }

    /// <summary>Per <see cref="UnitId"/>, in <see cref="CurrencyCode"/>, before tax.</summary>
    public required decimal UnitPrice { get; init; }

    public required string CurrencyCode { get; init; }

    /// <summary>Null: the base unit.</summary>
    public Guid? UnitId { get; init; }

    public required DateOnly Date { get; init; }
    public string? SourceType { get; init; }
    public Guid? SourceId { get; init; }
    public string? SourceNumber { get; init; }

    /// <summary>Adds the vendor to the item's approved vendors when it is not there yet (otherwise the price of an unlisted vendor is ignored).</summary>
    public bool AddVendorIfMissing { get; init; } = true;
}

public interface IItemVendors
{
    Task<IReadOnlyList<ApprovedVendorInfo>> ForItemAsync(Guid itemId, CancellationToken ct = default);

    Task<IReadOnlyList<ApprovedVendorInfo>> ForVendorAsync(Guid partnerId, CancellationToken ct = default);

    /// <summary>
    /// Records the last purchase price (P11 goods receipt). An older date never replaces a newer price. Saved at once, in the caller's
    /// transaction when there is one. Fails with <c>INV_ITEM_NOT_FOUND</c> or <c>INV_VENDOR_NOT_FOUND</c>.
    /// </summary>
    Task UpdateLastPurchasePriceAsync(LastPurchasePriceRequest request, CancellationToken ct = default);

    /// <summary>The same for the lines of one document, in a few queries (P11: a 100-line receipt). For one item and vendor the latest date wins.</summary>
    Task UpdateLastPurchasePricesAsync(IReadOnlyCollection<LastPurchasePriceRequest> requests, CancellationToken ct = default);
}

public sealed record WarehouseInfo(
    Guid Id,
    string Code,
    string NameAr,
    string NameEn,
    Guid CompanyId,
    Guid BranchId,
    bool UsesBins,
    bool IsActive,
    bool? AllowNegativeStock,
    Guid DefaultLocationId,
    int ReceiptSteps = 1,
    int DeliverySteps = 1,
    bool TransitTransfers = false,
    IssuePolicy? IssuePolicy = null);

public sealed record LocationInfo(
    Guid Id,
    Guid WarehouseId,
    string Code,
    string NameAr,
    string NameEn,
    LocationKind Kind,
    string? Aisle,
    string? Rack,
    string? Bin,
    bool IsActive);

/// <summary>Warehouses and their locations. With <c>usableOnly</c> only the warehouses of the current user's branches (data scope).</summary>
public interface IWarehouseDirectory
{
    Task<WarehouseInfo?> FindAsync(Guid warehouseId, CancellationToken ct = default);

    Task<IReadOnlyList<WarehouseInfo>> ListAsync(Guid? companyId = null, Guid? branchId = null, bool usableOnly = true, CancellationToken ct = default);

    Task<IReadOnlyList<LocationInfo>> LocationsAsync(Guid warehouseId, CancellationToken ct = default);

    Task<LocationInfo?> FindLocationAsync(Guid locationId, CancellationToken ct = default);

    /// <summary>The warehouse's location of a kind (its default, receiving, quality, damaged or in-transit location).</summary>
    Task<LocationInfo> LocationAsync(Guid warehouseId, LocationKind kind, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// The offline catalogue of P13 (PWA, IndexedDB)
// ------------------------------------------------------------------------------------------------

public sealed record CatalogUnit(Guid Id, string Code, string NameAr, string NameEn, int Decimals, bool IsWeight);

public sealed record CatalogTaxCategory(Guid Id, string Code, string NameAr, string NameEn);

/// <summary>
/// An item as the POS caches it. <see cref="IsActive"/> false tells the device to drop it; <see cref="GroupId"/> (P13) matches discount rules by item group
/// offline; <see cref="TaxCode"/> (D11) is its GS1 or EGS code, which the till puts on its ETA e-receipts.
/// </summary>
public sealed record CatalogItem(
    Guid Id,
    string Code,
    string NameAr,
    string NameEn,
    ItemType Type,
    ItemTracking Tracking,
    Guid BaseUnitId,
    Guid? SalesUnitId,
    Guid? TaxCategoryId,
    bool IsWeighed,
    string? ScaleCode,
    bool IsActive,
    bool SalesBlocked,
    Guid? TemplateId,
    IReadOnlyList<ItemUnitInfo> Units,
    IReadOnlyList<ItemBarcodeInfo> Barcodes,
    DateTimeOffset? UpdatedAt,
    Guid? GroupId = null,
    ItemTaxCode? TaxCode = null);

/// <param name="Changed">The items created or changed after the snapshot's <c>since</c>, all items without it.</param>
public sealed record CatalogSnapshot(
    DateTimeOffset GeneratedAt,
    DateTimeOffset? Since,
    IReadOnlyList<CatalogItem> Changed,
    IReadOnlyList<CatalogUnit> Units,
    IReadOnlyList<CatalogTaxCategory> TaxCategories,
    IReadOnlyList<ScaleBarcodeFormatInfo> ScaleFormats);

/// <summary>What P13 caches for offline selling: items with units and barcodes, units, tax categories and the scale-barcode formats.</summary>
public interface IInventoryCatalogSnapshot
{
    /// <param name="since">Only items changed after it (an incremental sync); null for everything.</param>
    Task<CatalogSnapshot> SnapshotAsync(DateTimeOffset? since = null, CancellationToken ct = default);
}
