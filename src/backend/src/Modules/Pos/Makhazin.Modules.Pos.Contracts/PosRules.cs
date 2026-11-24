using System.Globalization;

namespace Makhazin.Modules.Pos.Contracts;

// ------------------------------------------------------------------------------------------------
// The pure rules of the till. The server runs them on what it stores; the PWA ports them (ADR 0015 describes each), so a receipt, a
// shift count and a sync order come out the same on both sides.
// ------------------------------------------------------------------------------------------------

/// <summary>One tender the cashier took: the method (a key of the terminal's payment methods) and the amount handed over.</summary>
public sealed record TenderInput(string MethodKey, PosPaymentKind Kind, decimal Amount);

/// <summary>A tender settled against the sale: <see cref="Applied"/> is what pays the sale (the cash after the change).</summary>
public sealed record TenderLine(string MethodKey, PosPaymentKind Kind, decimal Tendered, decimal Applied);

/// <param name="Change">Given back in cash: tendered − due.</param>
/// <param name="Error">Null when valid; else <see cref="PosErrorCodes.TenderInvalid"/> with <see cref="Reason"/>.</param>
public sealed record TenderResult(IReadOnlyList<TenderLine> Lines, decimal Due, decimal Tendered, decimal Applied, decimal Change, string? Error = null, string? Reason = null)
{
    public bool IsValid => Error is null;
}

/// <summary>
/// Split tender and change (SPEC §7 "دفع متعدد في نفس الفاتورة"): every tender is positive; card and other tenders together never exceed what is
/// due (no change is given on a card); a walk-in sale is paid in full; the change is tendered − due and comes out of the cash tenders, the last
/// one first. A customer's sale may be paid in part (<c>requireFull: false</c>).
/// </summary>
public static class PosTender
{
    public static TenderResult Settle(decimal due, IReadOnlyList<TenderInput> tenders, bool requireFull = true)
    {
        TenderResult Fail(string reason) => new([], due, tenders.Sum(t => t.Amount), 0, 0, PosErrorCodes.TenderInvalid, reason);

        if (due < 0)
        {
            return Fail("negativeDue");
        }

        if (tenders.Any(t => t.Amount <= 0))
        {
            return Fail("nonPositiveTender");
        }

        var tendered = tenders.Sum(t => t.Amount);
        if (tenders.Where(t => t.Kind != PosPaymentKind.Cash).Sum(t => t.Amount) > due)
        {
            return Fail("nonCashAboveDue");
        }

        if (requireFull && tendered < due)
        {
            return Fail("short");
        }

        var change = Math.Max(0, tendered - due);
        var lines = tenders.Select(t => new TenderLine(t.MethodKey, t.Kind, t.Amount, t.Amount)).ToList();
        var left = change;
        for (var i = lines.Count - 1; i >= 0 && left > 0; i--)
        {
            if (lines[i].Kind != PosPaymentKind.Cash)
            {
                continue;
            }

            var take = Math.Min(left, lines[i].Applied);
            lines[i] = lines[i] with { Applied = lines[i].Applied - take };
            left -= take;
        }

        return new TenderResult(lines, due, tendered, lines.Sum(l => l.Applied), change);
    }
}

/// <summary>The cash count of a shift (SPEC §7 "إغلاق بجرد الخزينة، وتقرير فروقات").</summary>
public static class PosCash
{
    /// <summary>Expected in the drawer = float + cash sales − cash refunds + cash in − cash out.</summary>
    public static decimal Expected(decimal openingFloat, decimal cashSales, decimal cashRefunds, decimal cashIn, decimal cashOut) =>
        openingFloat + cashSales - cashRefunds + cashIn - cashOut;

    /// <summary>Counted − expected: negative is short (Cash differences debited), positive is over (credited).</summary>
    public static decimal Variance(decimal counted, decimal expected) => counted - expected;

    public static string Outcome(decimal variance) => variance < 0 ? "short" : variance > 0 ? "over" : "balanced";
}

public enum PosNumberKind
{
    Receipt,
    Shift,
    CashMovement,
}

/// <summary>
/// The number series of a device (SPEC §3 "كل جهاز أوفلاين ليه مسلسل ترقيم خاص بيه"): the prefix is the terminal's code and the device's sequence
/// on it (<c>T01-02</c>), unique in the tenant, so numbers made offline on two devices never collide. Receipts (sales and returns) share one
/// running number (<c>T01-02-000123</c>), shifts and cash movements have their own (<c>T01-02-S0007</c>, <c>T01-02-C0003</c>).
/// </summary>
public static class DeviceNumbering
{
    public const int MaxTerminalCode = 10;

    public static bool IsValidTerminalCode(string? code) =>
        !string.IsNullOrWhiteSpace(code) && code.Length <= MaxTerminalCode && code.All(c => char.IsAsciiLetterUpper(c) || char.IsAsciiDigit(c));

    public static string Prefix(string terminalCode, int deviceSequence) =>
        $"{terminalCode.Trim().ToUpperInvariant()}-{deviceSequence.ToString("00", CultureInfo.InvariantCulture)}";

    public static string Format(string prefix, PosNumberKind kind, long sequence) => kind switch
    {
        PosNumberKind.Receipt => $"{prefix}-{sequence.ToString("000000", CultureInfo.InvariantCulture)}",
        PosNumberKind.Shift => $"{prefix}-S{sequence.ToString("0000", CultureInfo.InvariantCulture)}",
        _ => $"{prefix}-C{sequence.ToString("0000", CultureInfo.InvariantCulture)}",
    };

    /// <summary>Reads a number back into its prefix, kind and sequence; false for anything else.</summary>
    public static bool TryParse(string? number, out string prefix, out PosNumberKind kind, out long sequence)
    {
        prefix = "";
        kind = PosNumberKind.Receipt;
        sequence = 0;
        if (string.IsNullOrWhiteSpace(number))
        {
            return false;
        }

        var at = number.LastIndexOf('-');
        if (at <= 0 || at == number.Length - 1)
        {
            return false;
        }

        var tail = number[(at + 1)..];
        (kind, var digits) = tail[0] switch
        {
            'S' => (PosNumberKind.Shift, tail[1..]),
            'C' => (PosNumberKind.CashMovement, tail[1..]),
            _ => (PosNumberKind.Receipt, tail),
        };
        if (digits.Length == 0 || !digits.All(char.IsAsciiDigit) || !long.TryParse(digits, NumberStyles.None, CultureInfo.InvariantCulture, out sequence) || sequence <= 0)
        {
            return false;
        }

        prefix = number[..at];
        return Format(prefix, kind, sequence) == number;
    }

    /// <summary>The number belongs to the device's series of <paramref name="kind"/>.</summary>
    public static bool Belongs(string? number, string prefix, PosNumberKind kind, out long sequence) =>
        TryParse(number, out var p, out var k, out sequence) && p == prefix && k == kind;

    /// <summary>The sequences missing below the highest one used (receipts a device numbered but never synced), at most <paramref name="max"/>.</summary>
    public static IReadOnlyList<long> Gaps(IEnumerable<long> used, int max = 200)
    {
        var set = used.ToHashSet();
        if (set.Count == 0)
        {
            return [];
        }

        var gaps = new List<long>();
        for (var n = 1L; n < set.Max() && gaps.Count < max; n++)
        {
            if (!set.Contains(n))
            {
                gaps.Add(n);
            }
        }

        return gaps;
    }
}

/// <summary>One item of a sync batch as the ordering sees it.</summary>
public sealed record SyncItemRef(int Index, PosSyncKind Kind, Guid? ShiftId, DateTimeOffset CreatedAt, long Sequence);

/// <summary>
/// The order a sync batch is processed in, whatever order it came in: customers first; then shift by shift in the order the shifts were opened
/// (the shift-open item's time, else the earliest item of the shift); inside a shift its open, sales, returns, cash movements, then its close;
/// ties by the device's sequence, the time, then the position in the batch. A return of a sale of the same shift therefore follows it, and a
/// device's next shift opens after its previous one closed.
/// </summary>
public static class SyncOrdering
{
    public static int Rank(PosSyncKind kind) => kind switch
    {
        PosSyncKind.Customer => 0,
        PosSyncKind.ShiftOpen => 1,
        PosSyncKind.Sale => 2,
        PosSyncKind.Return => 3,
        PosSyncKind.CashMovement => 4,
        _ => 5,
    };

    public static IReadOnlyList<int> Order(IReadOnlyList<SyncItemRef> items)
    {
        var customers = items.Where(i => i.Kind == PosSyncKind.Customer).OrderBy(i => i.Sequence).ThenBy(i => i.CreatedAt).ThenBy(i => i.Index);
        var shifts = items.Where(i => i.Kind != PosSyncKind.Customer).GroupBy(i => i.ShiftId)
            .OrderBy(g => g.FirstOrDefault(i => i.Kind == PosSyncKind.ShiftOpen)?.CreatedAt ?? g.Min(i => i.CreatedAt))
            .ThenBy(g => g.Min(i => i.Sequence))
            .ThenBy(g => g.Min(i => i.Index))
            .SelectMany(g => g.OrderBy(i => Rank(i.Kind)).ThenBy(i => i.Sequence).ThenBy(i => i.CreatedAt).ThenBy(i => i.Index));
        return customers.Concat(shifts).Select(i => i.Index).ToList();
    }
}

/// <summary>
/// How a refused item is classified (SPEC §3 conflict rules): structural problems are rejected (never retried unchanged); business rules refuse an
/// online item (the till fixes it) and never an offline one (it is posted and flagged instead, so a code of that list from an offline item is a
/// server-side failure); everything else is a server-side failure, retried later.
/// </summary>
public static class SyncConflicts
{
    public static readonly IReadOnlySet<string> Structural = new HashSet<string>(StringComparer.Ordinal)
    {
        PosErrorCodes.DeviceRequired, PosErrorCodes.DeviceNotFound, PosErrorCodes.DeviceKeyInvalid, PosErrorCodes.DeviceRevoked, PosErrorCodes.TrustedDeviceRequired,
        PosErrorCodes.Malformed, PosErrorCodes.ClientIdConflict, PosErrorCodes.BatchTooLarge, PosErrorCodes.ShiftNotFound, PosErrorCodes.ShiftDeviceMismatch,
        PosErrorCodes.NumberInvalid, PosErrorCodes.PaymentMethodUnknown, PosErrorCodes.ReceiptNotFound, PosErrorCodes.LineNotFound, PosErrorCodes.ShiftAlreadyOpen,
        PosErrorCodes.ShiftNotOpen, PosErrorCodes.CashReasonNotFound, PosErrorCodes.TerminalNotFound,
        // Shared and sales codes that mean the item cannot exist on the server's books.
        "VALIDATION_FAILED", "TENANT_REQUIRED", "NOT_FOUND", "SA_CLIENT_ID_CONFLICT", "SA_RETURN_EXCEEDS_INVOICED", "SA_NOT_RETURNABLE", "SA_LINE_NOT_FOUND",
        "SA_ITEM_NOT_FOUND", "SA_UNIT_NOT_ALLOWED", "SA_LINES_REQUIRED", "SA_INVALID_DISCOUNT", "SA_INVALID_PRICE",
    };

    public static readonly IReadOnlySet<string> BusinessRules = new HashSet<string>(StringComparer.Ordinal)
    {
        PosErrorCodes.TerminalShiftOpen, PosErrorCodes.ShiftClosed, PosErrorCodes.DiscountAboveLimit, PosErrorCodes.ReturnNotAllowed, PosErrorCodes.CashPayoutLimit,
        PosErrorCodes.OverrideInvalid, PosErrorCodes.TenderInvalid, PosErrorCodes.TerminalInactive,
        "PERMISSION_DENIED", "INV_NEGATIVE_STOCK", "SA_CREDIT_LIMIT_EXCEEDED", "SA_ITEM_BLOCKED", "SA_CUSTOMER_INACTIVE", "SA_WALK_IN_MUST_PAY",
        "SA_PAYMENTS_EXCEED_TOTAL",
        // D11: an e-receipt the server cannot take as it is. Online the till builds it again; offline the sale posts, flagged, NeedsCorrection.
        PosErrorCodes.EReceiptRequired, PosErrorCodes.EReceiptInvalid, PosErrorCodes.EReceiptUuidMismatch, PosErrorCodes.EReceiptChainBroken,
        PosErrorCodes.EReceiptTotalsMismatch,
    };

    public static PosItemStatus Classify(string code, bool offline) =>
        Structural.Contains(code) ? PosItemStatus.Rejected
        : BusinessRules.Contains(code) && !offline ? PosItemStatus.Refused
        : PosItemStatus.Failed;
}

/// <summary>A scale label read into a line (SPEC §5.8): a weight label sells the weight at the unit price, a price label the weight the price buys.</summary>
public static class PosScale
{
    /// <param name="isPrice">The label carries the price (else the weight, in the unit the item is priced in).</param>
    /// <returns>The quantity in the item's priced unit and the line amount before discounts.</returns>
    public static (decimal Quantity, decimal Amount) Line(bool isPrice, decimal value, decimal unitPrice, int quantityDecimals = 3, int amountDecimals = 2)
    {
        if (value <= 0 || unitPrice <= 0)
        {
            return (0, 0);
        }

        return isPrice
            ? (Math.Round(value / unitPrice, quantityDecimals, MidpointRounding.AwayFromZero), value)
            : (value, Math.Round(value * unitPrice, amountDecimals, MidpointRounding.AwayFromZero));
    }
}

// ------------------------------------------------------------------------------------------------
// The shift report (X during the shift, Z at its close): pure aggregation of the receipts, cash movements and counts.
// ------------------------------------------------------------------------------------------------

public sealed record ShiftMethodInfo(string MethodKey, PosPaymentKind Kind, string NameAr = "", string NameEn = "");

public sealed record ShiftPaymentFacts(string MethodKey, decimal Amount);

public sealed record ShiftTaxFacts(string Code, decimal Rate, decimal BaseAmount, decimal TaxAmount);

public sealed record ShiftItemFacts(Guid ItemId, decimal BaseQuantity, decimal NetAmount);

/// <param name="Discount">Rule and manual discounts of the receipt; <paramref name="ManualDiscount"/> the manual part.</param>
/// <param name="Payments">Applied (after the change) for a sale, refunded for a return.</param>
public sealed record ShiftReceiptFacts(PosReceiptKind Kind, decimal Gross, decimal Discount, decimal ManualDiscount, decimal Net, decimal Tax, decimal Total,
    IReadOnlyList<ShiftPaymentFacts> Payments, IReadOnlyList<ShiftTaxFacts> Taxes, IReadOnlyList<ShiftItemFacts> Items, bool Overridden = false, int VoidedLines = 0,
    decimal VoidedAmount = 0, IReadOnlyList<string>? Flags = null);

public sealed record ShiftCashFacts(PosCashDirection Direction, decimal Amount);

public sealed record ShiftCountFacts(string MethodKey, decimal Counted);

/// <param name="Float">The opening float (cash method only).</param>
/// <param name="Expected">Float + sales − refunds + cash in − cash out of the method.</param>
public sealed record ShiftMethodTotals(string MethodKey, PosPaymentKind Kind, string NameAr, string NameEn, decimal Float, decimal Sales, decimal Refunds, decimal CashIn,
    decimal CashOut, decimal Expected, decimal? Counted, decimal? Variance);

public sealed record ShiftTaxTotals(string Code, decimal Rate, decimal SalesBase, decimal SalesTax, decimal ReturnsBase, decimal ReturnsTax)
{
    public decimal NetTax => SalesTax - ReturnsTax;
}

public sealed record ShiftItemTotals(Guid ItemId, decimal Quantity, decimal NetAmount);

/// <param name="NetTotal">Sales totals − returns totals (tax included).</param>
public sealed record ShiftTotals(
    int Sales,
    int Returns,
    decimal GrossSales,
    decimal Discounts,
    decimal ManualDiscounts,
    decimal NetSales,
    decimal SalesTax,
    decimal SalesTotal,
    decimal ReturnsNet,
    decimal ReturnsTax,
    decimal ReturnsTotal,
    decimal NetTotal,
    decimal CashIn,
    decimal CashOut,
    int Overrides,
    int VoidedLines,
    decimal VoidedLinesAmount,
    int VoidedReceipts,
    decimal VoidedReceiptsAmount,
    IReadOnlyList<ShiftMethodTotals> Methods,
    IReadOnlyList<ShiftTaxTotals> Taxes,
    IReadOnlyList<ShiftItemTotals> TopItems,
    IReadOnlyDictionary<string, int> Flags)
{
    public decimal? CashVariance => Methods.FirstOrDefault(m => m.Kind == PosPaymentKind.Cash)?.Variance;
}

public static class ShiftSummary
{
    /// <summary>
    /// The X or Z figures of a shift. Methods are the terminal's (the float, cash in and cash out go to the cash method); a method with no count
    /// (a card method nobody counted) has no variance; top items are the most sold by net amount.
    /// </summary>
    public static ShiftTotals Aggregate(decimal openingFloat, IReadOnlyList<ShiftMethodInfo> methods, IReadOnlyList<ShiftReceiptFacts> receipts,
        IReadOnlyList<ShiftCashFacts> cash, IReadOnlyList<ShiftCountFacts>? counts = null, int voidedReceipts = 0, decimal voidedReceiptsAmount = 0, int topItems = 10)
    {
        var sales = receipts.Where(r => r.Kind == PosReceiptKind.Sale).ToList();
        var returns = receipts.Where(r => r.Kind == PosReceiptKind.Return).ToList();
        var cashIn = cash.Where(c => c.Direction == PosCashDirection.In).Sum(c => c.Amount);
        var cashOut = cash.Where(c => c.Direction == PosCashDirection.Out).Sum(c => c.Amount);
        var cashKey = methods.FirstOrDefault(m => m.Kind == PosPaymentKind.Cash)?.MethodKey;
        var known = methods.Select(m => m.MethodKey).ToHashSet(StringComparer.Ordinal);
        var all = methods.Concat(receipts.SelectMany(r => r.Payments).Select(p => p.MethodKey).Where(k => !known.Contains(k)).Distinct()
            .Select(k => new ShiftMethodInfo(k, PosPaymentKind.Other, k, k))).ToList();
        var methodTotals = all.Select(m =>
        {
            var isCash = m.MethodKey == cashKey;
            var paid = sales.SelectMany(r => r.Payments).Where(p => p.MethodKey == m.MethodKey).Sum(p => p.Amount);
            var refunded = returns.SelectMany(r => r.Payments).Where(p => p.MethodKey == m.MethodKey).Sum(p => p.Amount);
            var opening = isCash ? openingFloat : 0;
            var inflow = isCash ? cashIn : 0;
            var outflow = isCash ? cashOut : 0;
            var expected = PosCash.Expected(opening, paid, refunded, inflow, outflow);
            var counted = counts?.FirstOrDefault(c => c.MethodKey == m.MethodKey)?.Counted;
            return new ShiftMethodTotals(m.MethodKey, m.Kind, m.NameAr, m.NameEn, opening, paid, refunded, inflow, outflow, expected, counted,
                counted is { } c ? PosCash.Variance(c, expected) : null);
        }).ToList();

        var taxes = receipts.SelectMany(r => r.Taxes.Select(t => (r.Kind, Tax: t))).GroupBy(x => (x.Tax.Code, x.Tax.Rate))
            .Select(g => new ShiftTaxTotals(g.Key.Code, g.Key.Rate,
                g.Where(x => x.Kind == PosReceiptKind.Sale).Sum(x => x.Tax.BaseAmount), g.Where(x => x.Kind == PosReceiptKind.Sale).Sum(x => x.Tax.TaxAmount),
                g.Where(x => x.Kind == PosReceiptKind.Return).Sum(x => x.Tax.BaseAmount), g.Where(x => x.Kind == PosReceiptKind.Return).Sum(x => x.Tax.TaxAmount)))
            .OrderBy(t => t.Code, StringComparer.Ordinal).ToList();

        var items = receipts.SelectMany(r => r.Items.Select(i => (Sign: r.Kind == PosReceiptKind.Sale ? 1m : -1m, Item: i))).GroupBy(x => x.Item.ItemId)
            .Select(g => new ShiftItemTotals(g.Key, g.Sum(x => x.Sign * x.Item.BaseQuantity), g.Sum(x => x.Sign * x.Item.NetAmount)))
            .Where(i => i.Quantity != 0 || i.NetAmount != 0)
            .OrderByDescending(i => i.NetAmount).ThenByDescending(i => i.Quantity).ThenBy(i => i.ItemId).Take(Math.Max(0, topItems)).ToList();

        var flags = receipts.SelectMany(r => r.Flags ?? []).GroupBy(f => f, StringComparer.Ordinal).ToDictionary(g => g.Key, g => g.Count(), StringComparer.Ordinal);
        var salesTotal = sales.Sum(r => r.Total);
        var returnsTotal = returns.Sum(r => r.Total);
        return new ShiftTotals(sales.Count, returns.Count, sales.Sum(r => r.Gross), sales.Sum(r => r.Discount), sales.Sum(r => r.ManualDiscount), sales.Sum(r => r.Net),
            sales.Sum(r => r.Tax), salesTotal, returns.Sum(r => r.Net), returns.Sum(r => r.Tax), returnsTotal, salesTotal - returnsTotal, cashIn, cashOut,
            receipts.Count(r => r.Overridden), sales.Sum(r => r.VoidedLines), sales.Sum(r => r.VoidedAmount), voidedReceipts, voidedReceiptsAmount, methodTotals, taxes,
            items, flags);
    }
}
