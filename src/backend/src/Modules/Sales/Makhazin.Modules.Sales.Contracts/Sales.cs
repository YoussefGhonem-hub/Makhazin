namespace Makhazin.Modules.Sales.Contracts;

// ------------------------------------------------------------------------------------------------
// P12 sales (SPEC §7, ADR 0014): quotation → order → delivery → invoice → collection, direct invoices, returns and credit notes, price lists,
// discount rules, minimum prices, credit control and sales reps. Other phases reach it only through this contract:
//   ISalesPricing       price and discount resolution online, and the snapshot P13 caches to price offline (PricingRules is the pure resolver)
//   IPosSales           P13: a POS sale posted idempotently by its client id (offline sync), and its return
//   ISalesInvoices      P20 installments, P46 WhatsApp sending, P21 loyalty: posted invoices and their lines
//   ISalesEInvoices     P44 ETA, P45 ZATCA: the full e-invoice document of an invoice or credit note, and its status written back
//   SalesDocumentIssued the outbox event every posted invoice, POS sale and credit note writes (P21, P44, P45, P46 subscribe)
// The pure rules (PriceResolver, DiscountResolver, CreditCheck, SalesLineMath, CommissionMath) are shared so P13 and the reports compute alike.
// ------------------------------------------------------------------------------------------------

/// <summary>The P3 document types of the Sales module.</summary>
public static class SalesDocumentTypes
{
    /// <summary>عرض سعر: valid until a date, sent as a PDF or a share link the customer accepts or rejects; revised; copied into orders.</summary>
    public const string Quotation = "sa.quotation";

    /// <summary>أمر بيع: credit-checked, released (posted) to reserve stock; copied into deliveries and invoices.</summary>
    public const string Order = "sa.order";

    /// <summary>إذن تسليم: goods out of a warehouse through its outbound flow (1–3 steps): COGS against Inventory.</summary>
    public const string Delivery = "sa.delivery";

    /// <summary>فاتورة بيع: from deliveries or an order, or direct (sale and delivery in one step): Customer against Sales and Output VAT.</summary>
    public const string Invoice = "sa.invoice";

    /// <summary>A POS sale (P13): a simplified invoice / e-receipt, posted by the POS contract on its own authority, numbered per device.</summary>
    public const string PosSale = "sa.posSale";

    /// <summary>مرتجع مبيعات: goods back from a customer at their delivery cost, optionally through inspection first.</summary>
    public const string Return = "sa.return";

    /// <summary>إشعار دائن: a return's or a price adjustment's credit to the customer, Output VAT taken back.</summary>
    public const string CreditNote = "sa.creditNote";

    public static readonly string[] All = [Quotation, Order, Delivery, Invoice, PosSale, Return, CreditNote];

    /// <summary>The types that carry an invoice row (standard, direct and POS).</summary>
    public static bool IsInvoice(string typeKey) => typeKey is Invoice or PosSale;
}

/// <summary>Permission keys outside the document matrix (SPEC §4.1 sensitive permissions of sales).</summary>
public static class SalesPermissions
{
    /// <summary>Sells below an item's minimum price without an approval (SPEC §7 "البيع تحته محتاج صلاحية أو اعتماد").</summary>
    public const string SellBelowMinimum = "sensitive.sellBelowMinimum";
}

/// <summary>The error codes of the Sales module. Each comes back as the ProblemDetails <c>code</c>.</summary>
public static class SalesErrorCodes
{
    // Master data and lines
    public const string CustomerNotFound = "SA_CUSTOMER_NOT_FOUND";
    public const string NotACustomer = "SA_NOT_A_CUSTOMER";
    public const string CustomerInactive = "SA_CUSTOMER_INACTIVE";
    public const string CustomerRequired = "SA_CUSTOMER_REQUIRED";
    public const string ItemNotFound = "SA_ITEM_NOT_FOUND";
    public const string ItemBlocked = "SA_ITEM_BLOCKED";
    public const string UnitNotAllowed = "SA_UNIT_NOT_ALLOWED";
    public const string LinesRequired = "SA_LINES_REQUIRED";
    public const string LineNotFound = "SA_LINE_NOT_FOUND";
    public const string WarehouseRequired = "SA_WAREHOUSE_REQUIRED";
    public const string WarehouseNotFound = "SA_WAREHOUSE_NOT_FOUND";
    public const string CompanyMismatch = "SA_COMPANY_MISMATCH";
    public const string CustomerMismatch = "SA_CUSTOMER_MISMATCH";
    public const string CurrencyMismatch = "SA_CURRENCY_MISMATCH";
    public const string RepNotFound = "SA_REP_NOT_FOUND";
    public const string DuplicateCode = "SA_DUPLICATE_CODE";

    // Prices and discounts
    public const string PriceRequired = "SA_PRICE_REQUIRED";
    public const string InvalidPrice = "SA_INVALID_PRICE";
    public const string PriceListNotFound = "SA_PRICE_LIST_NOT_FOUND";
    public const string DuplicatePrice = "SA_DUPLICATE_PRICE";
    public const string InvalidDiscount = "SA_INVALID_DISCOUNT";
    public const string InvalidDiscountRule = "SA_INVALID_DISCOUNT_RULE";

    /// <summary>A discount above the user's role limit (<c>IRoleLimits.MaxDiscountPercent</c>) without <c>sensitive.discountAboveLimit</c>, and the company refuses.</summary>
    public const string DiscountAboveLimit = "SA_DISCOUNT_ABOVE_LIMIT";

    /// <summary>A price below the item's minimum without <c>sensitive.sellBelowMinimum</c>, and the company refuses.</summary>
    public const string BelowMinimumPrice = "SA_BELOW_MINIMUM_PRICE";

    // Credit control
    /// <summary>The customer's credit limit (amount) or overdue limit (days) is exceeded and the company blocks (or the document was not approved).</summary>
    public const string CreditLimitExceeded = "SA_CREDIT_LIMIT_EXCEEDED";

    // The chain
    public const string SourceNotReleased = "SA_SOURCE_NOT_RELEASED";
    public const string NothingRemaining = "SA_NOTHING_REMAINING";
    public const string ExceedsRemaining = "SA_QUANTITY_EXCEEDS_REMAINING";
    public const string OrderClosed = "SA_ORDER_CLOSED";
    public const string OrderHasDocuments = "SA_ORDER_HAS_DOCUMENTS";
    public const string InsufficientAvailable = "SA_INSUFFICIENT_AVAILABLE";

    // Quotations
    public const string QuotationExpired = "SA_QUOTATION_EXPIRED";
    public const string QuotationAnswered = "SA_QUOTATION_ANSWERED";
    public const string QuotationRejected = "SA_QUOTATION_REJECTED";
    public const string QuotationConverted = "SA_QUOTATION_CONVERTED";
    public const string QuotationSuperseded = "SA_QUOTATION_SUPERSEDED";
    public const string RevisionPending = "SA_REVISION_PENDING";

    // Deliveries and returns
    public const string DeliveryInWarehouseFlow = "SA_DELIVERY_IN_WAREHOUSE_FLOW";
    public const string FlowStarted = "SA_FLOW_STARTED";
    public const string NotMultiStep = "SA_NOT_MULTI_STEP";
    public const string DeliveryInvoiced = "SA_DELIVERY_INVOICED";
    public const string ReturnExceedsInvoiced = "SA_RETURN_EXCEEDS_INVOICED";
    public const string NotReturnable = "SA_NOT_RETURNABLE";

    // Invoices, credit notes and collections
    public const string InvoiceHasReturns = "SA_INVOICE_HAS_RETURNS";
    public const string CreditNoteExceedsInvoice = "SA_CREDIT_NOTE_EXCEEDS_INVOICE";
    public const string PaymentsExceedTotal = "SA_PAYMENTS_EXCEED_TOTAL";
    public const string WalkInMustPay = "SA_WALK_IN_MUST_PAY";

    /// <summary>Only a walk-in credit note (no customer) is refunded on the document; a customer's credit is applied, or paid back by a voucher.</summary>
    public const string RefundWalkInOnly = "SA_REFUND_WALK_IN_ONLY";

    /// <summary>Goods on a typed invoice leave with a delivery or with a direct invoice: a standard invoice copies them from deliveries or an order.</summary>
    public const string StockNeedsDelivery = "SA_STOCK_NEEDS_DELIVERY";
    public const string NothingToCollect = "SA_NOTHING_TO_COLLECT";
    public const string EInvoiceNotReady = "SA_EINVOICE_NOT_READY";

    /// <summary>An e-invoice the authority accepted (or is processing) is never cancelled: a credit note corrects it (SPEC §10.4).</summary>
    public const string EInvoiceAccepted = "SA_EINVOICE_ACCEPTED";

    /// <summary>A POS client id already used by another kind of document, or by a sale of different content.</summary>
    public const string ClientIdConflict = "SA_CLIENT_ID_CONFLICT";

    /// <summary>A POS receipt number (the device's series) another sale, return or credit note already carries.</summary>
    public const string NumberTaken = "SA_NUMBER_TAKEN";

    /// <summary>A POS sale or credit note whose entry is (or waits to be) in its shift's summary is not cancelled: a return corrects it (P13).</summary>
    public const string PosSummarized = "SA_POS_SUMMARIZED";

    // Reps and targets
    public const string InvalidTarget = "SA_INVALID_TARGET";
    public const string InvalidCommission = "SA_INVALID_COMMISSION";
}

// ------------------------------------------------------------------------------------------------
// Credit control (SPEC §7 "حد ائتمان بالمبلغ وبعدد أيام التأخير. التجاوز بيوقف الأمر أو يبعته للاعتماد حسب الإعداد")
// ------------------------------------------------------------------------------------------------

/// <summary>What happens when a customer's credit limit or overdue limit is exceeded.</summary>
public enum CreditControlMode
{
    /// <summary>No check.</summary>
    None,

    /// <summary>The order (or invoice without an order) is refused, unless the user holds <c>sensitive.exceedCreditLimit</c>.</summary>
    Block,

    /// <summary>The document goes to approval (an approval rule of its type decides who approves); the permission passes it at once.</summary>
    Approval,
}

/// <param name="LimitBase">The credit limit by amount in base currency; null means none.</param>
/// <param name="MaxOverdueDays">The most days the oldest overdue item may be late; null means none.</param>
public sealed record CreditPolicy(CreditControlMode Mode, decimal? LimitBase, int? MaxOverdueDays);

/// <summary>The customer's position in base currency: the subledger balance, the released orders not invoiced yet, and the document checked.</summary>
public sealed record CreditPosition(decimal BalanceBase, decimal OpenOrdersBase, decimal DocumentBase, int OldestOverdueDays, decimal OverdueBase = 0);

public sealed record CreditCheckResult(bool ExceedsAmount, bool ExceedsDays, decimal ExposureBase, decimal? LimitBase, decimal? AvailableBase, int OldestOverdueDays,
    int? MaxOverdueDays)
{
    public bool Exceeded => ExceedsAmount || ExceedsDays;
}

/// <summary>
/// The credit check (pure): exposure = balance + open orders + this document; it exceeds the amount limit when above it, and the days limit when
/// the oldest overdue item is later than the maximum. A document of zero or less never exceeds the amount limit.
/// </summary>
public static class CreditCheck
{
    public static CreditCheckResult Evaluate(CreditPolicy policy, CreditPosition position)
    {
        var exposure = position.BalanceBase + position.OpenOrdersBase + position.DocumentBase;
        if (policy.Mode == CreditControlMode.None)
        {
            return new CreditCheckResult(false, false, exposure, policy.LimitBase, policy.LimitBase - exposure, position.OldestOverdueDays, policy.MaxOverdueDays);
        }

        var amount = policy.LimitBase is { } limit && position.DocumentBase > 0 && exposure > limit;
        var days = policy.MaxOverdueDays is { } max && position.OldestOverdueDays > max;
        return new CreditCheckResult(amount, days, exposure, policy.LimitBase, policy.LimitBase is { } l ? l - exposure : null, position.OldestOverdueDays,
            policy.MaxOverdueDays);
    }
}

// ------------------------------------------------------------------------------------------------
// Line arithmetic shared by documents and P13 (discounts in the document's price basis: tax included or not)
// ------------------------------------------------------------------------------------------------

public static class SalesLineMath
{
    public static decimal Round(decimal value, int decimals) => Math.Round(value, decimals, MidpointRounding.AwayFromZero);

    /// <summary>The unit price after the rule discounts (percent compounded, then the amount per unit), never below zero, 6 decimals.</summary>
    public static decimal AfterRules(decimal unitPrice, decimal rulePercent, decimal ruleAmountPerUnit) =>
        Round(Math.Max(0, unitPrice * (1 - rulePercent / 100m) - ruleAmountPerUnit), 6);

    /// <summary>The unit price after the rules and the manual line discount (before the document discount), 6 decimals.</summary>
    public static decimal NetUnitPrice(decimal unitPrice, decimal rulePercent, decimal ruleAmountPerUnit, decimal manualPercent) =>
        Round(Math.Max(0, unitPrice * (1 - rulePercent / 100m) - ruleAmountPerUnit) * (1 - manualPercent / 100m), 6);

    /// <summary>The line's discount amount (rules and the manual percent) at 5 decimals, as the tax engine takes it.</summary>
    public static decimal LineDiscount(decimal quantity, decimal unitPrice, decimal rulePercent, decimal ruleAmountPerUnit, decimal manualPercent)
    {
        var gross = quantity * unitPrice;
        var net = quantity * Math.Max(0, unitPrice * (1 - rulePercent / 100m) - ruleAmountPerUnit) * (1 - manualPercent / 100m);
        return Round(Math.Min(gross, gross - net), 5);
    }

    /// <summary>The manual discount a user gives on a line, with the document's: 1 − (1 − line)(1 − document), in percent (4 decimals).</summary>
    public static decimal ManualPercent(decimal? linePercent, decimal? documentPercent) =>
        Round(100m * (1 - (1 - (linePercent ?? 0) / 100m) * (1 - (documentPercent ?? 0) / 100m)), 4);

    /// <summary>The price a customer really pays per unit (rules, line and document discounts), compared with the minimum price.</summary>
    public static decimal EffectiveUnitPrice(decimal unitPrice, decimal rulePercent, decimal ruleAmountPerUnit, decimal? manualPercent, decimal? documentPercent) =>
        Round(NetUnitPrice(unitPrice, rulePercent, ruleAmountPerUnit, manualPercent ?? 0) * (1 - (documentPercent ?? 0) / 100m), 6);

    /// <summary>Compounds percentages: 1 − Π(1 − p), in percent (4 decimals).</summary>
    public static decimal Compound(IEnumerable<decimal> percents)
    {
        var factor = 1m;
        foreach (var p in percents)
        {
            factor *= 1 - p / 100m;
        }

        return Round(100m * (1 - factor), 4);
    }
}

// ------------------------------------------------------------------------------------------------
// Sales reps: commission and targets (SPEC §7 "عمولة نسبة من المبيعات أو التحصيل، وتارجت شهري")
// ------------------------------------------------------------------------------------------------

public enum CommissionBasis
{
    /// <summary>On net sales (invoices less credit notes, before tax) of the period.</summary>
    Sales,

    /// <summary>On what was collected in the period on the rep's invoices (payments matched to them).</summary>
    Collections,
}

public static class CommissionMath
{
    public static decimal Commission(decimal amountBase, decimal percent, int decimals = 2) => SalesLineMath.Round(amountBase * percent / 100m, decimals);

    /// <summary>Achievement in percent of the target (two decimals); 0 without a target.</summary>
    public static decimal Achievement(decimal actual, decimal target) => target <= 0 ? 0 : SalesLineMath.Round(actual / target * 100m, 2);

    /// <summary>The rate of a line: the rep's item-group rate when it has one, else the rep's own.</summary>
    public static decimal RateFor(decimal repPercent, IReadOnlyDictionary<Guid, decimal> groupRates, Guid? itemGroupId) =>
        itemGroupId is { } g && groupRates.TryGetValue(g, out var rate) ? rate : repPercent;
}
