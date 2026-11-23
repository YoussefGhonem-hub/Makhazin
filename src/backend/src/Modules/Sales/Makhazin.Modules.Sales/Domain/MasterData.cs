using Makhazin.Modules.Sales.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Sales.Domain;

/// <summary>What a document does with a discount above the user's limit, or a price below the minimum, when the user lacks the permission.</summary>
public enum ExceptionAction
{
    /// <summary>The line is refused (<c>SA_DISCOUNT_ABOVE_LIMIT</c>, <c>SA_BELOW_MINIMUM_PRICE</c>).</summary>
    Refuse,

    /// <summary>The document must be approved (an approval rule of its type decides who).</summary>
    Approval,
}

/// <summary>What a released order reserves (P10 reservations).</summary>
public enum ReservationPolicy
{
    /// <summary>Every stock line in full, or the release is refused (<c>INV_INSUFFICIENT_AVAILABLE</c>).</summary>
    Strict,

    /// <summary>What is available (expected receipts counted): the rest is a backorder.</summary>
    Partial,

    /// <summary>Nothing is reserved.</summary>
    None,
}

/// <summary>A customer's credit control: the company's setting, or its own.</summary>
public enum CustomerCreditControl
{
    Inherit,
    None,
    Block,
    Approval,
}

/// <summary>The sales settings of a company (created with these defaults on first use).</summary>
public sealed class SalesSettings : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid CompanyId { get; set; }

    /// <summary>What exceeding a credit limit (amount or days) does. Block by default.</summary>
    public CreditControlMode CreditControl { get; set; } = CreditControlMode.Block;

    /// <summary>The days overdue every customer is held to unless its profile says otherwise (null: no days limit).</summary>
    public int? DefaultMaxOverdueDays { get; set; }

    public ExceptionAction DiscountLimitAction { get; set; } = ExceptionAction.Refuse;
    public ExceptionAction BelowMinimumAction { get; set; } = ExceptionAction.Refuse;

    /// <summary>Stock lines of an order may be invoiced before they are delivered (services always may).</summary>
    public bool InvoiceBeforeDelivery { get; set; }

    public ReservationPolicy Reservation { get; set; } = ReservationPolicy.Strict;

    /// <summary>Sales are posted at the gross price with the discounts to the sales-discounts account (else net of discounts).</summary>
    public bool PostDiscountsSeparately { get; set; }

    /// <summary>The default price basis of new documents without a price list.</summary>
    public bool PricesIncludeTax { get; set; }

    public int QuotationValidityDays { get; set; } = 14;

    /// <summary>The quotation-expiring alert, this many days before the validity ends.</summary>
    public int QuotationExpiryAlertDays { get; set; } = 3;

    /// <summary>An order line not delivered this many days after its expected date alerts.</summary>
    public int LateDeliveryGraceDays { get; set; }

    /// <summary>New returns go through the inspection (Quality) location first.</summary>
    public bool ReturnsToInspection { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>
/// The sales profile of a customer (SPEC §7 "المندوب المسؤول، قائمة الأسعار، وحد ائتمان بالمبلغ وبعدد أيام التأخير"): its rep (who owns it for the
/// "own customers" scope), price list and credit control. The region, terms, tax numbers and addresses stay on the partner (P6).
/// </summary>
public sealed class CustomerProfile : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid PartnerId { get; set; }
    public Guid? SalesRepId { get; set; }
    public Guid? PriceListId { get; set; }

    /// <summary>The credit limit by amount (null: none), in <see cref="CreditLimitCurrency"/> (null: each company's base currency).</summary>
    public decimal? CreditLimit { get; set; }

    public string? CreditLimitCurrency { get; set; }

    /// <summary>The credit limit by days overdue: the oldest overdue invoice may be at most this late (null: the company's default).</summary>
    public int? MaxOverdueDays { get; set; }

    public CustomerCreditControl CreditControl { get; set; }
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>A sales rep (مندوب): on every document, the owner of its customers, paid a commission on sales or collections, with monthly targets.</summary>
public sealed class SalesRep : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public const string EntityType = "sa.rep";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";

    /// <summary>The tenant user who is this rep: with "own customers only" they see the customers and documents of the rep.</summary>
    public Guid? UserId { get; set; }

    public Guid? BranchId { get; set; }
    public string? Email { get; set; }
    public string? Phone { get; set; }
    public CommissionBasis CommissionBasis { get; set; }
    public decimal CommissionPercent { get; set; }

    /// <summary>The rep's value of the sales-rep dimension (P5), put on journal lines.</summary>
    public Guid? DimensionValueId { get; set; }

    public bool IsActive { get; set; } = true;
    public List<RepCommissionRate> Rates { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>A rep's commission rate on an item group (sales basis), instead of the rep's own rate.</summary>
public sealed class RepCommissionRate : Entity
{
    public Guid RepId { get; set; }
    public Guid ItemGroupId { get; set; }
    public decimal Percent { get; set; }
}

/// <summary>A rep's monthly target in a company (net sales, base currency).</summary>
public sealed class RepTarget : Entity, IHasTimestamps
{
    public const string EntityType = "sa.target";

    public Guid RepId { get; set; }
    public Guid CompanyId { get; set; }
    public int Year { get; set; }
    public int Month { get; set; }
    public decimal Amount { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>A price list (قائمة أسعار): one currency, validity dates, per unit with quantity breaks and minimum prices.</summary>
public sealed class PriceList : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public const string EntityType = "sa.priceList";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public PriceListKind Kind { get; set; }
    public string CurrencyCode { get; set; } = "";
    public bool PricesIncludeTax { get; set; }

    /// <summary>The fallback list of its currency (one per currency and company; a list of every company when <see cref="CompanyId"/> is null).</summary>
    public bool IsDefault { get; set; }

    public Guid? CompanyId { get; set; }
    public DateOnly? ValidFrom { get; set; }
    public DateOnly? ValidTo { get; set; }
    public bool IsActive { get; set; } = true;
    public string? Notes { get; set; }
    public List<PriceListLine> Lines { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public PriceListInfo ToInfo() => new(Id, Code, NameAr, NameEn, Kind, CurrencyCode, PricesIncludeTax, IsDefault, CompanyId, ValidFrom, ValidTo, IsActive,
        Lines.Select(l => l.ToInfo()).ToList());
}

public sealed class PriceListLine : Entity, IHasTimestamps
{
    public Guid PriceListId { get; set; }
    public Guid ItemId { get; set; }

    /// <summary>Null: the item's base unit.</summary>
    public Guid? UnitId { get; set; }

    /// <summary>The quantity from which the price applies (in <see cref="UnitId"/>): quantity breaks.</summary>
    public decimal MinQuantity { get; set; }

    public decimal UnitPrice { get; set; }

    /// <summary>The lowest price a document may sell at without <c>sensitive.sellBelowMinimum</c> or an approval.</summary>
    public decimal? MinimumPrice { get; set; }

    public DateOnly? ValidFrom { get; set; }
    public DateOnly? ValidTo { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public PriceListLineInfo ToInfo() => new(Id, ItemId, UnitId, MinQuantity, UnitPrice, MinimumPrice, ValidFrom, ValidTo);
}

/// <summary>An item's own sales price (the last fallback of the resolution) and its minimum price, in a currency and unit.</summary>
public sealed class ItemSalesPrice : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid ItemId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public Guid? UnitId { get; set; }
    public decimal Price { get; set; }
    public decimal? MinimumPrice { get; set; }
    public bool PricesIncludeTax { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public ItemPriceInfo ToInfo() => new(Id, ItemId, CurrencyCode, UnitId, Price, MinimumPrice, PricesIncludeTax);
}

/// <summary>A discount rule (قاعدة خصم): see <see cref="DiscountRuleInfo"/> and ADR 0014 §4 for the matching and stacking.</summary>
public sealed class DiscountRule : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public const string EntityType = "sa.discountRule";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public DiscountKind Kind { get; set; }
    public decimal Value { get; set; }
    public Guid? ItemId { get; set; }
    public Guid? ItemGroupId { get; set; }
    public Guid? CustomerId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public decimal MinQuantity { get; set; }
    public decimal BuyQuantity { get; set; }
    public decimal FreeQuantity { get; set; }
    public Guid? FreeItemId { get; set; }
    public string? CurrencyCode { get; set; }
    public DateOnly? ValidFrom { get; set; }
    public DateOnly? ValidTo { get; set; }
    public int Priority { get; set; } = 100;
    public bool Stackable { get; set; }
    public Guid? CompanyId { get; set; }
    public bool IsActive { get; set; } = true;
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public DiscountRuleInfo ToInfo() => new(Id, Code, NameAr, NameEn, Kind, Value, ItemId, ItemGroupId, CustomerId, PartnerGroupId, MinQuantity, BuyQuantity, FreeQuantity,
        FreeItemId, CurrencyCode, ValidFrom, ValidTo, Priority, Stackable, CompanyId, IsActive);
}
