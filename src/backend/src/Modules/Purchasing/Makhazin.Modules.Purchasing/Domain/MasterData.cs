using Makhazin.SharedKernel;

namespace Makhazin.Modules.Purchasing.Domain;

/// <summary>How a bill posts the part of a price difference that comes from the exchange rate (receipt rate vs bill rate).</summary>
public enum BillFxTreatment
{
    /// <summary>To the stock (and COGS for what was sold), like any late cost: the item costs what the bill says in base currency (the default).</summary>
    Inventory,

    /// <summary>To the realized FX gain or loss accounts: the stock keeps the receipt's rate.</summary>
    FxGainLoss,
}

/// <summary>What happens when the person who created a purchase order pays its vendor (SPEC §4.1 segregation of duties, D18).</summary>
public enum CreatorPaymentPolicy
{
    /// <summary>The payment goes through with a warning, written to the audit log and the bill's timeline (the default).</summary>
    Warn,

    /// <summary>The payment is refused (<c>PU_CREATOR_CANNOT_PAY</c>).</summary>
    Refuse,
}

/// <summary>The purchasing settings of a company.</summary>
public sealed class PurchasingSettings : Entity, IHasTimestamps
{
    public Guid CompanyId { get; set; }

    /// <summary>How much more than ordered a receipt may bring in, in percent; above it needs <c>pu.receipts.overTolerance</c>.</summary>
    public decimal OverReceiptPercent { get; set; }

    /// <summary>A line short by at most this percent is complete: what is missing stops being expected.</summary>
    public decimal UnderReceiptPercent { get; set; }

    /// <summary>Three-way match: billed quantity above received (or ordered) by more than this percent holds the bill.</summary>
    public decimal MatchQuantityPercent { get; set; }

    /// <summary>Three-way match: bill price above the order's by more than this percent holds the bill.</summary>
    public decimal MatchPricePercent { get; set; }

    /// <summary>Three-way match: a difference below this amount (base currency) never holds a bill, whatever its percent.</summary>
    public decimal MatchAmountTolerance { get; set; }

    public BillFxTreatment BillFxDifference { get; set; }
    public CreatorPaymentPolicy CreatorPayment { get; set; }

    /// <summary>RFQ comparison weights (they need not add up to 100).</summary>
    public decimal PriceWeight { get; set; } = 60;

    public decimal LeadTimeWeight { get; set; } = 25;
    public decimal PaymentTermsWeight { get; set; } = 15;

    /// <summary>An order line is late this many days after its expected date (the late-order alert and report).</summary>
    public int LateOrderGraceDays { get; set; }

    /// <summary>The bill-due alert goes this many days before the due date.</summary>
    public int BillDueAlertDays { get; set; } = 3;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>A tolerance of a vendor, an item, or a vendor's item, over the company's (the most specific wins, field by field).</summary>
public sealed class ToleranceOverride : Entity, IHasTimestamps
{
    public Guid? PartnerId { get; set; }
    public Guid? ItemId { get; set; }
    public decimal? OverReceiptPercent { get; set; }
    public decimal? UnderReceiptPercent { get; set; }
    public decimal? MatchQuantityPercent { get; set; }
    public decimal? MatchPricePercent { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>A vendor's price for an item (قائمة أسعار المورد): unit, currency, minimum quantity and validity. Orders default their prices from it.</summary>
public sealed class VendorPrice : Entity, IHasTimestamps, ISoftDeletable
{
    public const string EntityType = "pu.vendorPrice";

    public Guid PartnerId { get; set; }
    public Guid ItemId { get; set; }
    public Guid UnitId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal UnitPrice { get; set; }
    public decimal MinQuantity { get; set; }
    public DateOnly? ValidFrom { get; set; }
    public DateOnly? ValidTo { get; set; }
    public string? VendorItemCode { get; set; }
    public int? LeadTimeDays { get; set; }
    public string? Notes { get; set; }
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
}
