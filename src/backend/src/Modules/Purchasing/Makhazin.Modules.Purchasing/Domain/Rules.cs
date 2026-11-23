namespace Makhazin.Modules.Purchasing.Domain;

// ------------------------------------------------------------------------------------------------
// The pure rules of purchasing (ADR 0013): tolerances, three-way match, the bill's price and FX difference, returns, the RFQ comparison,
// price lists and the vendor rating. No database: unit tests cover them one by one.
// ------------------------------------------------------------------------------------------------

/// <summary>The tolerances that apply to one vendor and item.</summary>
public sealed record Tolerances(decimal OverReceiptPercent, decimal UnderReceiptPercent, decimal MatchQuantityPercent, decimal MatchPricePercent,
    decimal MatchAmount)
{
    public static readonly Tolerances Strict = new(0, 0, 0, 0, 0);

    /// <summary>The company's settings, then the vendor's override, the item's, and the vendor's item's (the most specific wins, field by field).</summary>
    public static Tolerances Resolve(PurchasingSettings? settings, IEnumerable<ToleranceOverride> overrides, Guid? vendorId, Guid? itemId)
    {
        var t = settings is null
            ? Strict
            : new Tolerances(settings.OverReceiptPercent, settings.UnderReceiptPercent, settings.MatchQuantityPercent, settings.MatchPricePercent,
                settings.MatchAmountTolerance);
        var list = overrides.ToList();
        foreach (var o in new[]
                 {
                     list.FirstOrDefault(x => x.PartnerId == vendorId && x.ItemId == null && vendorId != null),
                     list.FirstOrDefault(x => x.ItemId == itemId && x.PartnerId == null && itemId != null),
                     list.FirstOrDefault(x => x.PartnerId == vendorId && x.ItemId == itemId && vendorId != null && itemId != null),
                 })
        {
            if (o is null)
            {
                continue;
            }

            t = t with
            {
                OverReceiptPercent = o.OverReceiptPercent ?? t.OverReceiptPercent,
                UnderReceiptPercent = o.UnderReceiptPercent ?? t.UnderReceiptPercent,
                MatchQuantityPercent = o.MatchQuantityPercent ?? t.MatchQuantityPercent,
                MatchPricePercent = o.MatchPricePercent ?? t.MatchPricePercent,
            };
        }

        return t;
    }

    public static bool IsValidPercent(decimal? value) => value is null or (>= 0 and <= 100);
}

/// <summary>One bill line as the three-way match sees it, in base units and the order currency per base unit.</summary>
/// <param name="Received">Received on posted receipts of the order line (all of them, net of returns).</param>
/// <param name="BilledBefore">Billed on other posted bills of the order line.</param>
/// <param name="Billing">This bill's quantity of the order line.</param>
/// <param name="OrderPrice">The order's net price per base unit.</param>
/// <param name="BillPrice">The bill's net price per base unit (same currency).</param>
/// <param name="Rate">The bill's rate, to weigh a difference in base currency.</param>
public sealed record MatchInput(Guid LineId, bool IsStock, decimal Ordered, decimal Received, decimal BilledBefore, decimal Billing, decimal OrderPrice, decimal BillPrice,
    decimal Rate, Tolerances Tolerances, int Decimals = 2);

public sealed record MatchResult(Guid LineId, MatchExceptionKind Kind, decimal Expected, decimal Actual, decimal DifferencePercent, decimal DifferenceBase,
    decimal TolerancePercent, decimal ToleranceAmount);

/// <summary>
/// The three-way match (SPEC §6 "المطابقة الثلاثية"): quantity billed against received (stock lines; other lines against received when they
/// were received, else ordered), and the bill's price against the order's. A difference holds the bill when it is above the percent tolerance
/// and above the amount tolerance (a materiality floor). A lower price or quantity never holds.
/// </summary>
public static class ThreeWayMatch
{
    public static IReadOnlyList<MatchResult> Check(MatchInput m)
    {
        var results = new List<MatchResult>();
        var reference = m.IsStock || m.Received > 0 ? m.Received : m.Ordered;
        var allowed = Math.Max(reference - m.BilledBefore, 0);
        if (m.Billing > allowed)
        {
            var excess = m.Billing - allowed;
            var percent = allowed == 0 ? 100m : Math.Round(excess / allowed * 100m, 4, MidpointRounding.AwayFromZero);
            var amount = Math.Round(excess * m.BillPrice * m.Rate, m.Decimals, MidpointRounding.AwayFromZero);
            var withinPercent = reference > 0 && m.BilledBefore + m.Billing <= reference * (1 + m.Tolerances.MatchQuantityPercent / 100m);
            if (!withinPercent && amount > m.Tolerances.MatchAmount)
            {
                results.Add(new MatchResult(m.LineId, MatchExceptionKind.Quantity, allowed, m.Billing, percent, amount, m.Tolerances.MatchQuantityPercent,
                    m.Tolerances.MatchAmount));
            }
        }

        if (m.BillPrice > m.OrderPrice)
        {
            var percent = m.OrderPrice == 0 ? 100m : Math.Round((m.BillPrice - m.OrderPrice) / m.OrderPrice * 100m, 4, MidpointRounding.AwayFromZero);
            var amount = Math.Round((m.BillPrice - m.OrderPrice) * m.Billing * m.Rate, m.Decimals, MidpointRounding.AwayFromZero);
            if (percent > m.Tolerances.MatchPricePercent && amount > m.Tolerances.MatchAmount)
            {
                results.Add(new MatchResult(m.LineId, MatchExceptionKind.Price, m.OrderPrice, m.BillPrice, percent, amount, m.Tolerances.MatchPricePercent,
                    m.Tolerances.MatchAmount));
            }
        }

        return results;
    }
}

/// <summary>What a bill line posts against the receipt it was copied from (base currency).</summary>
/// <param name="Grni">The receipt value cleared from GRNI for the quantity matched.</param>
/// <param name="Excess">The bill value of what was billed beyond what is still unbilled on the receipt (stays in GRNI until it arrives).</param>
/// <param name="Adjustment">The late cost to the stock: bill value of the matched quantity − receipt value (less the FX part when it goes to FX).</param>
/// <param name="Fx">The part of the difference due to the rates: the matched bill amount at the bill's rate − at the receipt's rate.</param>
public sealed record BillLineSplit(decimal MatchedQuantity, decimal Grni, decimal Excess, decimal Adjustment, decimal Fx);

public static class BillMath
{
    /// <param name="billValueBase">The line's net (with non-recoverable taxes) in base currency at the bill's rate.</param>
    /// <param name="billQuantity">The line's base quantity.</param>
    /// <param name="unbilledQuantity">What of the receipt line is not billed (nor returned unbilled) yet.</param>
    /// <param name="unbilledValueBase">The receipt value still in GRNI for that quantity.</param>
    /// <param name="billNetDocument">The line's net in the bill currency (for the FX part).</param>
    /// <param name="billRate">The bill's rate.</param>
    /// <param name="receiptRate">The receipt's rate.</param>
    public static BillLineSplit Split(decimal billValueBase, decimal billQuantity, decimal unbilledQuantity, decimal unbilledValueBase, decimal billNetDocument,
        decimal billRate, decimal receiptRate, bool fxToGainLoss, int decimals = 2)
    {
        var matched = Math.Min(billQuantity, Math.Max(unbilledQuantity, 0));
        var grni = matched <= 0 ? 0 : matched == unbilledQuantity ? unbilledValueBase : R(unbilledValueBase * matched / unbilledQuantity, decimals);
        var matchedValue = billQuantity == 0 ? 0 : matched == billQuantity ? billValueBase : R(billValueBase * matched / billQuantity, decimals);
        var excess = billValueBase - matchedValue;
        var fx = 0m;
        if (billRate != receiptRate && matched > 0)
        {
            var matchedDocument = billQuantity == 0 ? 0 : billNetDocument * matched / billQuantity;
            fx = R(matchedDocument * billRate, decimals) - R(matchedDocument * receiptRate, decimals);
        }

        var difference = matchedValue - grni;
        return fxToGainLoss ? new BillLineSplit(matched, grni, excess, difference - fx, fx) : new BillLineSplit(matched, grni, excess, difference, fx);
    }

    private static decimal R(decimal value, int decimals) => Math.Round(value, decimals, MidpointRounding.AwayFromZero);
}

/// <summary>How a return splits between what was never billed (it lowers GRNI) and what was billed (a debit note credits it).</summary>
public sealed record ReturnSplit(decimal Unbilled, decimal Billed);

/// <summary>
/// Returns (SPEC §6 "مرتجع مشتريات مرتبط باستلام سابق"): a receipt line gives back at most what was received less what earlier returns took; a return
/// takes what is not billed first (the bill has not come: GRNI goes down), the rest was billed and needs a debit note.
/// </summary>
public static class ReturnRules
{
    public static decimal Returnable(decimal received, decimal returnedBefore) => Math.Max(received - returnedBefore, 0);

    public static ReturnSplit Split(decimal returning, decimal received, decimal billed, decimal returnedUnbilledBefore, decimal returnedBefore)
    {
        if (returning <= 0 || returning > Returnable(received, returnedBefore))
        {
            throw new SharedKernel.ApiException(409, Contracts.PurchasingErrorCodes.ReturnExceedsReceived,
                details: new { returning, returnable = Returnable(received, returnedBefore) });
        }

        var unbilledLeft = Math.Max(received - billed - returnedUnbilledBefore, 0);
        var unbilled = Math.Min(returning, unbilledLeft);
        return new ReturnSplit(unbilled, returning - unbilled);
    }

    /// <summary>What may still be billed of a receipt line: received − billed − returned before it was billed.</summary>
    public static decimal Billable(decimal received, decimal billed, decimal returnedUnbilled) => Math.Max(received - billed - returnedUnbilled, 0);
}

/// <summary>A vendor price candidate for an order line.</summary>
public sealed record PriceCandidate(Guid Id, Guid UnitId, string CurrencyCode, decimal UnitPrice, decimal MinQuantity, DateOnly? ValidFrom, DateOnly? ValidTo, bool IsActive);

/// <summary>The vendor price list's default for an order line: active, valid on the date, in the order's currency and the line's unit, the highest minimum quantity the line reaches.</summary>
public static class PriceListRules
{
    public static PriceCandidate? Pick(IEnumerable<PriceCandidate> prices, Guid unitId, string currency, decimal quantity, DateOnly date) =>
        prices.Where(p => p.IsActive && p.UnitId == unitId && string.Equals(p.CurrencyCode, currency, StringComparison.OrdinalIgnoreCase)
                          && (p.ValidFrom is null || p.ValidFrom <= date) && (p.ValidTo is null || date <= p.ValidTo) && p.MinQuantity <= quantity)
            .OrderByDescending(p => p.MinQuantity).ThenByDescending(p => p.ValidFrom).ThenBy(p => p.UnitPrice).FirstOrDefault();

    /// <summary>Two prices of a vendor's item in one unit and currency may not overlap for the same minimum quantity.</summary>
    public static bool Overlaps(PriceCandidate a, PriceCandidate b) =>
        a.Id != b.Id && a.UnitId == b.UnitId && string.Equals(a.CurrencyCode, b.CurrencyCode, StringComparison.OrdinalIgnoreCase) && a.MinQuantity == b.MinQuantity
        && (a.ValidFrom ?? DateOnly.MinValue) <= (b.ValidTo ?? DateOnly.MaxValue) && (b.ValidFrom ?? DateOnly.MinValue) <= (a.ValidTo ?? DateOnly.MaxValue);
}

/// <summary>The weights of the RFQ comparison (they are normalised: 60/25/15 and 12/5/3 rank the same).</summary>
public sealed record ComparisonWeights(decimal Price, decimal LeadTime, decimal PaymentTerms)
{
    public decimal Total => Price + LeadTime + PaymentTerms;

    public bool IsValid => Price >= 0 && LeadTime >= 0 && PaymentTerms >= 0 && Total > 0;
}

/// <param name="PriceBase">The unit price in base currency (the quote's currency at today's rate).</param>
public sealed record QuoteInput(Guid QuoteId, Guid VendorId, Guid LineId, decimal PriceBase, int LeadTimeDays, int PaymentDays, decimal? MinQuantity, DateOnly? ValidUntil);

public sealed record RankedQuote(Guid QuoteId, Guid VendorId, decimal PriceBase, int LeadTimeDays, int PaymentDays, decimal PriceScore, decimal LeadTimeScore,
    decimal TermsScore, decimal Score, int Rank, bool Expired, bool MinQuantityAboveRequested);

public sealed record LineComparison(Guid LineId, decimal Quantity, IReadOnlyList<RankedQuote> Quotes, Guid? BestVendorId, Guid? BestQuoteId);

public sealed record VendorComparison(Guid VendorId, int LinesQuoted, int Lines, decimal TotalBase, decimal Score, int Rank, int LinesBest);

public sealed record RfqComparisonResult(IReadOnlyList<LineComparison> Lines, IReadOnlyList<VendorComparison> Vendors);

/// <summary>
/// The RFQ comparison (SPEC §6 "شاشة مقارنة بالسعر ومدة التوريد وشروط الدفع"): per line, each valid quote scores price (cheapest = 1), lead time
/// (fastest = 1, by (min + 1) / (days + 1)) and payment terms (longest credit = 1), weighted; expired quotes rank last with a score of 0. A vendor's
/// overall score is the average of its line scores over all lines (a line it did not quote counts 0), so coverage matters.
/// </summary>
public static class RfqComparison
{
    public static RfqComparisonResult Compare(IReadOnlyList<(Guid LineId, decimal Quantity)> lines, IReadOnlyList<QuoteInput> quotes, ComparisonWeights weights, DateOnly date)
    {
        if (!weights.IsValid)
        {
            throw new SharedKernel.ApiException(400, Contracts.PurchasingErrorCodes.InvalidWeights);
        }

        var comparisons = new List<LineComparison>();
        foreach (var (lineId, quantity) in lines)
        {
            var own = quotes.Where(q => q.LineId == lineId).ToList();
            var valid = own.Where(q => (q.ValidUntil is null || q.ValidUntil >= date) && q.PriceBase > 0).ToList();
            var minPrice = valid.Count == 0 ? 0 : valid.Min(q => q.PriceBase);
            var minLead = valid.Count == 0 ? 0 : valid.Min(q => q.LeadTimeDays);
            var maxDays = valid.Count == 0 ? 0 : valid.Max(q => q.PaymentDays);
            var ranked = own.Select(q =>
            {
                var expired = !valid.Contains(q);
                var price = expired ? 0 : minPrice / q.PriceBase;
                var lead = expired ? 0 : (decimal)(minLead + 1) / (Math.Max(q.LeadTimeDays, 0) + 1);
                var terms = expired ? 0 : maxDays == 0 ? 1 : (decimal)Math.Max(q.PaymentDays, 0) / maxDays;
                var score = expired ? 0 : (weights.Price * price + weights.LeadTime * lead + weights.PaymentTerms * terms) / weights.Total;
                return new RankedQuote(q.QuoteId, q.VendorId, q.PriceBase, q.LeadTimeDays, q.PaymentDays, R(price), R(lead), R(terms), R(score), 0, expired,
                    q.MinQuantity is { } moq && moq > quantity);
            }).OrderByDescending(q => q.Score).ThenBy(q => q.Expired).ThenBy(q => q.PriceBase).ThenBy(q => q.LeadTimeDays).ToList();
            ranked = ranked.Select((q, i) => q with { Rank = i + 1 }).ToList();
            var best = ranked.FirstOrDefault(q => !q.Expired);
            comparisons.Add(new LineComparison(lineId, quantity, ranked, best?.VendorId, best?.QuoteId));
        }

        var vendors = quotes.Select(q => q.VendorId).Distinct().Select(vendorId =>
        {
            var mine = comparisons.SelectMany(c => c.Quotes.Where(q => q.VendorId == vendorId && !q.Expired).Select(q => (c.LineId, c.Quantity, Quote: q))).ToList();
            var total = mine.Sum(x => Math.Round(x.Quote.PriceBase * x.Quantity, 2, MidpointRounding.AwayFromZero));
            var score = lines.Count == 0 ? 0 : R(mine.Sum(x => x.Quote.Score) / lines.Count);
            return new VendorComparison(vendorId, mine.Count, lines.Count, total, score, 0, comparisons.Count(c => c.BestVendorId == vendorId));
        }).OrderByDescending(v => v.Score).ThenByDescending(v => v.LinesQuoted).ThenBy(v => v.TotalBase).ToList();
        return new RfqComparisonResult(comparisons, vendors.Select((v, i) => v with { Rank = i + 1 }).ToList());
    }

    private static decimal R(decimal value) => Math.Round(value, 4, MidpointRounding.AwayFromZero);
}

/// <summary>A receipt line for the on-time rating: received on <see cref="Received"/> against the order's expected date.</summary>
public sealed record DeliveryFact(DateOnly? Expected, DateOnly Received, decimal Quantity);

/// <summary>A price paid against its reference (the price list on the order date, else the vendor's previous price), per base unit in base currency.</summary>
public sealed record PriceFact(decimal Paid, decimal Reference, decimal Quantity);

public sealed record VendorRating(decimal OnTimePercent, decimal ReturnRatePercent, decimal PriceVariancePercent, decimal Score, decimal ReceivedQuantity,
    decimal ReturnedQuantity, int Deliveries);

/// <summary>
/// The vendor rating (SPEC §6 "تقييم المورد"): on-time delivery (quantity received by the expected date plus the grace days), return rate (returned /
/// received) and price variance (paid against reference, positive = dearer). Score = 50% on time + 30% (1 − return rate) + 20% price (1 − variance,
/// a cheaper vendor gets the full 20%).
/// </summary>
public static class VendorRatingMath
{
    public static VendorRating Compute(IReadOnlyList<DeliveryFact> deliveries, decimal returned, IReadOnlyList<PriceFact> prices, int graceDays = 0)
    {
        var received = deliveries.Sum(d => d.Quantity);
        var onTime = deliveries.Where(d => d.Expected is null || d.Received <= d.Expected.Value.AddDays(graceDays)).Sum(d => d.Quantity);
        var onTimePercent = received == 0 ? 100m : P(onTime / received);
        var returnRate = received == 0 ? 0m : P(Math.Min(returned / received, 1));
        var reference = prices.Sum(p => p.Reference * p.Quantity);
        var variance = reference == 0 ? 0m : P((prices.Sum(p => p.Paid * p.Quantity) - reference) / reference);
        var priceScore = Math.Clamp(1 - Math.Max(variance, 0) / 100m, 0, 1);
        var score = Math.Round(50m * onTimePercent / 100m + 30m * (1 - returnRate / 100m) + 20m * priceScore, 2, MidpointRounding.AwayFromZero);
        return new VendorRating(onTimePercent, returnRate, variance, score, received, returned, deliveries.Count);
    }

    private static decimal P(decimal ratio) => Math.Round(ratio * 100m, 2, MidpointRounding.AwayFromZero);
}
