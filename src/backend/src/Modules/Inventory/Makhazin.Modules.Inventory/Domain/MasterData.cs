using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Inventory.Domain;

/// <summary>Master data shared by the inventory entities: temporal tables, audit, the recycle bin while unused, a rowversion.</summary>
public abstract class InventoryMaster : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable
{
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>
/// A unit of measure of the tenant (piece, kilogram, carton...). Its <see cref="Code"/> is what the Tax module maps to the authority's
/// unit code (ETA unit types, UN/ECE Rec 20); <see cref="Decimals"/> is how finely it can be counted (0 for pieces, 3 for kilograms).
/// </summary>
public sealed class UnitOfMeasure : InventoryMaster, IBilingualName
{
    public const string EntityType = "inv.unit";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public int Decimals { get; set; }

    /// <summary>A weight unit (kilogram, gram): weighed items are sold in one (§5.8).</summary>
    public bool IsWeight { get; set; }

    /// <summary>Base units of the weight unit per kilogram (1 for KG, 1000 for G), to read scale labels; null for other units.</summary>
    public decimal? PerKilogram { get; set; }

    public bool IsActive { get; set; } = true;
}

/// <summary>The item category tree (SPEC §5.1 "تصنيف شجري").</summary>
public sealed class ItemCategory : InventoryMaster, IBilingualName
{
    public const string EntityType = "inv.category";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid? ParentId { get; set; }
    public int Level { get; set; } = 1;
    public bool IsActive { get; set; } = true;
}

/// <summary>
/// An item group: the posting group of the general ledger's posting setup (inventory, COGS, scrap and GRNI accounts per group, P5) and,
/// optionally, its own costing method (D4: per company or per item group).
/// </summary>
public sealed class ItemGroup : InventoryMaster, IBilingualName
{
    public const string EntityType = "inv.group";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";

    /// <summary>Null: the company's method.</summary>
    public CostingMethod? CostingMethod { get; set; }

    public bool IsActive { get; set; } = true;
}

public sealed class Brand : InventoryMaster, IBilingualName
{
    public const string EntityType = "inv.brand";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public bool IsActive { get; set; } = true;
}

/// <summary>
/// An item (SPEC §5.1): a stock-keeping unit. Variants are items of their own linked to a template (<see cref="TemplateId"/>); the
/// template holds no stock. Once an item has stock entries its type, tracking, base unit, group and expiry can no longer change; it can be
/// blocked or deactivated, never deleted.
/// </summary>
public sealed class Item : InventoryMaster, IBilingualName
{
    public const string EntityType = "inv.item";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";

    /// <summary>Normalized code, names and the variant values for search (Arabic forms folded, <see cref="ArabicText.Normalize"/>).</summary>
    public string SearchText { get; set; } = "";

    public ItemType Type { get; set; } = ItemType.Stockable;
    public ItemTracking Tracking { get; set; }
    public bool HasExpiry { get; set; }

    /// <summary>Days before a batch expires to alert; null takes the company's setting.</summary>
    public int? ExpiryAlertDays { get; set; }

    public Guid? CategoryId { get; set; }
    public Guid? GroupId { get; set; }
    public Guid? BrandId { get; set; }
    public Guid BaseUnitId { get; set; }
    public Guid? PurchaseUnitId { get; set; }
    public Guid? SalesUnitId { get; set; }
    public Guid? TaxCategoryId { get; set; }
    public ItemCodeType? TaxCodeType { get; set; }
    public string? TaxItemCode { get; set; }
    public string? HsCode { get; set; }

    /// <summary>ISO 3166 alpha-2.</summary>
    public string? CountryOfOrigin { get; set; }

    /// <summary>In kilograms.</summary>
    public decimal? Weight { get; set; }

    /// <summary>In cubic metres.</summary>
    public decimal? Volume { get; set; }

    /// <summary>Sold by weight (§5.8): its base unit is a weight unit and scale labels find it by <see cref="ScaleCode"/>.</summary>
    public bool IsWeighed { get; set; }

    /// <summary>The PLU code scales print on labels.</summary>
    public string? ScaleCode { get; set; }

    public bool IsActive { get; set; } = true;
    public bool PurchaseBlocked { get; set; }
    public bool SalesBlocked { get; set; }
    public bool IsTemplate { get; set; }
    public Guid? TemplateId { get; set; }
    public string? Size { get; set; }
    public string? Color { get; set; }
    public string? PackSize { get; set; }

    /// <summary>P10: which batches leave first; null takes the warehouse's, else FEFO for items with expiry and FIFO for the others.</summary>
    public IssuePolicy? IssuePolicy { get; set; }

    /// <summary>The image in the tenant's file storage (P4 files).</summary>
    public string? ImageKey { get; set; }

    public string? Description { get; set; }
    public string? Notes { get; set; }

    public List<ItemUnit> Units { get; set; } = [];
    public List<ItemBarcode> Barcodes { get; set; } = [];

    public bool IsStockable => Type == ItemType.Stockable && !IsTemplate;

    public ItemTaxCode? TaxCode => TaxCodeType is { } type && !string.IsNullOrWhiteSpace(TaxItemCode) ? new ItemTaxCode(type, TaxItemCode) : null;

    public void RefreshSearchText() =>
        SearchText = ArabicText.Normalize(string.Join(' ', new[] { Code, NameAr, NameEn, Size, Color, PackSize }.Where(s => !string.IsNullOrWhiteSpace(s))));
}

/// <summary>A unit an item is bought, sold or counted in, with how many base units it holds. The base unit's factor is 1.</summary>
public sealed class ItemUnit : Entity
{
    public Guid ItemId { get; set; }
    public Guid UnitId { get; set; }
    public decimal Factor { get; set; } = 1m;
}

/// <summary>A barcode of an item (several per item, and per unit: a carton has its own). Unique in the tenant.</summary>
public sealed class ItemBarcode : Entity
{
    public Guid ItemId { get; set; }
    public string Barcode { get; set; } = "";

    /// <summary>Null: the base unit.</summary>
    public Guid? UnitId { get; set; }

    public bool IsPrimary { get; set; }
}

/// <summary>An approved vendor of an item (SPEC §5.1) and the last price paid to them, which P11 updates on each goods receipt.</summary>
public sealed class ItemVendor : Entity, IHasTimestamps
{
    public Guid ItemId { get; set; }
    public Guid PartnerId { get; set; }
    public string? VendorItemCode { get; set; }
    public bool IsPreferred { get; set; }
    public int? LeadTimeDays { get; set; }
    public decimal? LastPurchasePrice { get; set; }
    public string? LastPurchaseCurrency { get; set; }
    public Guid? LastPurchaseUnitId { get; set; }
    public DateOnly? LastPurchaseDate { get; set; }
    public string? LastPurchaseSourceType { get; set; }
    public Guid? LastPurchaseSourceId { get; set; }
    public string? LastPurchaseSourceNumber { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>A scale-barcode format (§5.8). Stored here for P13; P10 adds the screens per scale brand.</summary>
public sealed class ScaleBarcodeFormat : InventoryMaster, IBilingualName
{
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string Prefix { get; set; } = "2";
    public int ItemCodeLength { get; set; } = 6;
    public ScaleValueKind ValueKind { get; set; } = ScaleValueKind.Weight;
    public int ValueLength { get; set; } = 5;
    public int ValueDecimals { get; set; } = 3;
    public bool HasCheckDigit { get; set; } = true;
    public int TotalLength { get; set; } = 13;
    public string WeightUnitCode { get; set; } = "KG";
    public bool IsActive { get; set; } = true;

    public ScaleBarcodeFormatInfo ToInfo() =>
        new(Id, Code, NameAr, NameEn, Prefix, ItemCodeLength, ValueKind, ValueLength, ValueDecimals, HasCheckDigit, TotalLength, WeightUnitCode, IsActive);
}

/// <summary>
/// A warehouse of a branch (SPEC §5.2). Users see the warehouses of their branches (data scope). Its locations are created with it: the
/// default location (where stock goes when it has no bins) and the virtual ones (receiving, quality, damaged, in transit).
/// </summary>
public sealed class Warehouse : InventoryMaster, IBilingualName
{
    public const string EntityType = "inv.warehouse";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }

    /// <summary>Stock is put away in aisle / rack / bin locations; without bins it stays in the default location.</summary>
    public bool UsesBins { get; set; }

    /// <summary>Null: the company's setting. Negative stock still needs <c>sensitive.sellNegativeStock</c> (rule R8).</summary>
    public bool? AllowNegativeStock { get; set; }

    /// <summary>P10 (SPEC §5.2): receipts in 1 (receive), 2 (receive, put away) or 3 steps (receive, inspect, put away).</summary>
    public int ReceiptSteps { get; set; } = 1;

    /// <summary>P10: deliveries in 1 (ship), 2 (pick, ship) or 3 steps (pick, pack, ship).</summary>
    public int DeliverySteps { get; set; } = 1;

    /// <summary>P10: a distant warehouse: transfers to or from it go through In Transit even inside one branch.</summary>
    public bool TransitTransfers { get; set; }

    /// <summary>P10: the issue rule of the warehouse's items that do not set their own.</summary>
    public IssuePolicy? IssuePolicy { get; set; }

    public bool IsActive { get; set; } = true;
    public string? Address { get; set; }
    public string? Notes { get; set; }

    public WarehouseInfo ToInfo(Guid defaultLocationId) =>
        new(Id, Code, NameAr, NameEn, CompanyId, BranchId, UsesBins, IsActive, AllowNegativeStock, defaultLocationId, ReceiptSteps, DeliverySteps, TransitTransfers, IssuePolicy);
}

/// <summary>A location inside a warehouse: the default one, a bin (aisle / rack / bin), or a virtual one (§5.2).</summary>
public sealed class StockLocation : Entity, IHasTimestamps, IBilingualName
{
    public Guid WarehouseId { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public LocationKind Kind { get; set; }
    public string? Aisle { get; set; }
    public string? Rack { get; set; }
    public string? Bin { get; set; }
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public LocationInfo ToInfo() => new(Id, WarehouseId, Code, NameAr, NameEn, Kind, Aisle, Rack, Bin, IsActive);
}

/// <summary>Inventory settings of a company.</summary>
public sealed class InventorySettings : Entity, IHasTimestamps
{
    public Guid CompanyId { get; set; }

    /// <summary>D4: weighted average by default; an item group may set its own. Locked once the company has stock entries.</summary>
    public CostingMethod CostingMethod { get; set; } = CostingMethod.Average;

    /// <summary>Rule R8: off by default; with it on, users holding <c>sensitive.sellNegativeStock</c> may issue below zero.</summary>
    public bool AllowNegativeStock { get; set; }

    /// <summary>The batch-expiry alert's lead days for items that do not set their own.</summary>
    public int ExpiryAlertDays { get; set; } = 30;

    /// <summary>Scrap must go through an approval rule (SPEC §5.3 "يدوي باعتماد"): a scrap no rule approved is refused.</summary>
    public bool ScrapRequiresApproval { get; set; } = true;

    /// <summary>P10: what a transfer's receipt does with what never arrived when it closes the transfer.</summary>
    public TransitShortageMode TransitShortage { get; set; } = TransitShortageMode.WriteOff;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}
