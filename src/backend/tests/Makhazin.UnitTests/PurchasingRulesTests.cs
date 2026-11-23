using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

/// <summary>
/// P11's pure rules (ADR 0013): remaining quantities along the chain with tolerances, tolerance resolution, the three-way match, the bill's
/// price and FX split, landed-cost allocation (every method, rounding that adds up exactly), the RFQ comparison, price lists, the vendor rating
/// and the return rules.
/// </summary>
public sealed class PurchasingRulesTests
{
    // ---------------------------------------------------------------------------------------------
    // Remaining quantities and tolerances
    // ---------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(100, 0, 0, 100)]
    [InlineData(100, 60, 0, 40)]
    [InlineData(100, 60, 30, 10)]
    [InlineData(100, 120, 0, 0)]
    public void Remaining_is_the_quantity_less_what_was_taken_and_closed_never_below_zero(decimal quantity, decimal taken, decimal closed, decimal expected) =>
        Assert.Equal(expected, QuantityChain.Remaining(quantity, taken, closed));

    [Fact]
    public void An_over_delivery_tolerance_lets_a_target_take_a_little_more()
    {
        Assert.Equal(40m, QuantityChain.Allowed(100, 60, 0));
        Assert.Equal(45m, QuantityChain.Allowed(100, 60, 5));
        Assert.Equal(0m, QuantityChain.Allowed(100, 110, 5));
        Assert.Equal(15m, QuantityChain.Allowed(100, 60, 5, closed: 30));
        Assert.Equal(3.333333m, QuantityChain.Allowed(3, 0, 11.11111111m));
    }

    [Fact]
    public void A_line_short_within_the_under_delivery_tolerance_is_complete()
    {
        Assert.True(QuantityChain.CompleteWithin(100, 100, 0));
        Assert.True(QuantityChain.CompleteWithin(100, 98, 2));
        Assert.False(QuantityChain.CompleteWithin(100, 97.9m, 2));
        Assert.False(QuantityChain.CompleteWithin(100, 60, 0));
        Assert.True(QuantityChain.CompleteWithin(100, 101, 0));
    }

    [Fact]
    public void Tolerances_resolve_from_the_company_to_the_vendor_the_item_and_the_vendors_item_field_by_field()
    {
        var vendor = Guid.NewGuid();
        var item = Guid.NewGuid();
        var settings = new PurchasingSettings
        {
            OverReceiptPercent = 5, UnderReceiptPercent = 2, MatchQuantityPercent = 1, MatchPricePercent = 3, MatchAmountTolerance = 10,
        };
        Assert.Equal(new Tolerances(5, 2, 1, 3, 10), Tolerances.Resolve(settings, [], vendor, item));
        Assert.Equal(Tolerances.Strict, Tolerances.Resolve(null, [], vendor, item));
        var overrides = new[]
        {
            new ToleranceOverride { PartnerId = vendor, OverReceiptPercent = 10, MatchPricePercent = 4 },
            new ToleranceOverride { ItemId = item, OverReceiptPercent = 0, UnderReceiptPercent = 5 },
            new ToleranceOverride { PartnerId = vendor, ItemId = item, MatchPricePercent = 8 },
            new ToleranceOverride { PartnerId = Guid.NewGuid(), OverReceiptPercent = 50 },
        };
        Assert.Equal(new Tolerances(0, 5, 1, 8, 10), Tolerances.Resolve(settings, overrides, vendor, item));
        Assert.Equal(new Tolerances(10, 2, 1, 4, 10), Tolerances.Resolve(settings, overrides, vendor, Guid.NewGuid()));
        Assert.Equal(new Tolerances(0, 5, 1, 3, 10), Tolerances.Resolve(settings, overrides, Guid.NewGuid(), item));
        Assert.True(Tolerances.IsValidPercent(null));
        Assert.False(Tolerances.IsValidPercent(101));
        Assert.False(Tolerances.IsValidPercent(-1));
    }

    // ---------------------------------------------------------------------------------------------
    // Three-way match
    // ---------------------------------------------------------------------------------------------

    private static MatchInput Match(decimal ordered, decimal received, decimal billedBefore, decimal billing, decimal orderPrice, decimal billPrice, Tolerances? t = null,
        bool stock = true, decimal rate = 1) => new(Guid.NewGuid(), stock, ordered, received, billedBefore, billing, orderPrice, billPrice, rate, t ?? Tolerances.Strict);

    [Fact]
    public void A_bill_that_matches_the_order_and_the_receipt_raises_nothing()
    {
        Assert.Empty(ThreeWayMatch.Check(Match(100, 60, 0, 60, 10, 10)));
        Assert.Empty(ThreeWayMatch.Check(Match(100, 100, 60, 40, 10, 10)));
        // A lower price or a smaller quantity never holds a bill.
        Assert.Empty(ThreeWayMatch.Check(Match(100, 60, 0, 30, 10, 9.5m)));
    }

    [Fact]
    public void Billing_more_than_received_is_a_quantity_exception_unless_within_the_tolerance()
    {
        var exception = Assert.Single(ThreeWayMatch.Check(Match(100, 60, 0, 70, 10, 10)));
        Assert.Equal((MatchExceptionKind.Quantity, 60m, 70m), (exception.Kind, exception.Expected, exception.Actual));
        Assert.Equal(16.6667m, exception.DifferencePercent);
        Assert.Equal(100m, exception.DifferenceBase);
        Assert.Empty(ThreeWayMatch.Check(Match(100, 60, 0, 61, 10, 10, new Tolerances(0, 0, 2, 0, 0))));
        Assert.Single(ThreeWayMatch.Check(Match(100, 60, 0, 62, 10, 10, new Tolerances(0, 0, 2, 0, 0))));
        // Nothing received: goods billed before they arrive.
        Assert.Equal(MatchExceptionKind.Quantity, Assert.Single(ThreeWayMatch.Check(Match(100, 0, 0, 10, 10, 10))).Kind);
    }

    [Fact]
    public void A_line_that_is_not_stock_matches_against_ordered_until_it_is_received()
    {
        Assert.Empty(ThreeWayMatch.Check(Match(5, 0, 0, 5, 100, 100, stock: false)));
        Assert.Single(ThreeWayMatch.Check(Match(5, 0, 0, 6, 100, 100, stock: false)));
        Assert.Single(ThreeWayMatch.Check(Match(5, 3, 0, 4, 100, 100, stock: false)));
    }

    [Fact]
    public void A_price_above_the_order_by_more_than_the_tolerance_and_the_amount_floor_is_an_exception()
    {
        var e = Assert.Single(ThreeWayMatch.Check(Match(10, 10, 0, 10, 100, 120, rate: 2)));
        Assert.Equal((MatchExceptionKind.Price, 100m, 120m, 20m, 400m), (e.Kind, e.Expected, e.Actual, e.DifferencePercent, e.DifferenceBase));
        Assert.Empty(ThreeWayMatch.Check(Match(10, 10, 0, 10, 100, 104, new Tolerances(0, 0, 0, 5, 0))));
        Assert.Single(ThreeWayMatch.Check(Match(10, 10, 0, 10, 100, 106, new Tolerances(0, 0, 0, 5, 0))));
        // Above the percent but below the amount floor (10 × 6 = 60 ≤ 100): no hold.
        Assert.Empty(ThreeWayMatch.Check(Match(10, 10, 0, 10, 100, 106, new Tolerances(0, 0, 0, 5, 100))));
        // Both at once.
        Assert.Equal(2, ThreeWayMatch.Check(Match(10, 5, 0, 10, 100, 120)).Count);
    }

    // ---------------------------------------------------------------------------------------------
    // The bill's split against its receipt
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void A_bill_line_clears_the_receipt_value_and_posts_the_price_difference_to_the_stock()
    {
        // 60 received at 10 USD at 50 = 30,000 in GRNI; billed 60 at 10.5 USD at 51 = 32,130.
        var split = BillMath.Split(32_130m, 60, 60, 30_000m, 630m, 51m, 50m, fxToGainLoss: false);
        Assert.Equal((60m, 30_000m, 0m, 2_130m), (split.MatchedQuantity, split.Grni, split.Excess, split.Adjustment));
        Assert.Equal(630m, split.Fx); // 630 × (51 − 50)
        var toFx = BillMath.Split(32_130m, 60, 60, 30_000m, 630m, 51m, 50m, fxToGainLoss: true);
        Assert.Equal((1_500m, 630m), (toFx.Adjustment, toFx.Fx)); // 630 × 50 − 30,000 = 1,500 of price, 630 of rate
    }

    [Fact]
    public void Partial_bills_take_the_receipt_value_in_proportion_and_the_last_takes_what_is_left()
    {
        var first = BillMath.Split(333.33m, 1, 3, 1_000m, 333.33m, 1, 1, false);
        Assert.Equal((333.33m, 0m), (first.Grni, first.Adjustment));
        var last = BillMath.Split(666.67m, 2, 2, 666.67m, 666.67m, 1, 1, false);
        Assert.Equal((666.67m, 0m), (last.Grni, last.Adjustment));
        // Billed beyond what is unbilled: the excess stays in GRNI at the bill's value.
        var over = BillMath.Split(1_200m, 12, 10, 1_000m, 1_200m, 1, 1, false);
        Assert.Equal((10m, 1_000m, 200m, 0m), (over.MatchedQuantity, over.Grni, over.Excess, over.Adjustment));
        var none = BillMath.Split(100m, 1, 0, 0m, 100m, 1, 1, false);
        Assert.Equal((0m, 0m, 100m, 0m), (none.MatchedQuantity, none.Grni, none.Excess, none.Adjustment));
    }

    // ---------------------------------------------------------------------------------------------
    // Landed cost allocation
    // ---------------------------------------------------------------------------------------------

    private static readonly AllocationTarget[] Targets =
    [
        new("a", Value: 1_000m, Quantity: 10, Weight: 50, Volume: 1),
        new("b", Value: 3_000m, Quantity: 30, Weight: 25, Volume: 1),
        new("c", Value: 2_000m, Quantity: 60, Weight: 25, Volume: 1),
    ];

    [Theory]
    [InlineData(AllocationMethod.Value, new[] { 16.67, 50, 33.33 })]
    [InlineData(AllocationMethod.Quantity, new[] { 10.0, 30.0, 60.0 })]
    [InlineData(AllocationMethod.Weight, new[] { 50.0, 25.0, 25.0 })]
    [InlineData(AllocationMethod.Volume, new[] { 33.34, 33.33, 33.33 })]
    public void Each_method_allocates_by_its_basis_and_the_shares_add_up_exactly(AllocationMethod method, double[] expected)
    {
        var shares = LandedCostAllocation.Allocate(100m, Targets, method);
        Assert.Equal(expected.Select(e => (decimal)e), shares);
        Assert.Equal(100m, shares.Sum());
    }

    [Fact]
    public void Rounding_never_loses_or_adds_a_piaster()
    {
        var random = new Random(11);
        for (var run = 0; run < 500; run++)
        {
            var weights = Enumerable.Range(0, random.Next(1, 12)).Select(_ => (decimal)random.Next(0, 1000) + 1).ToList();
            var amount = Math.Round((decimal)random.NextDouble() * 10_000m, 2);
            var shares = LandedCostAllocation.Spread(amount, weights);
            Assert.Equal(amount, shares.Sum());
            Assert.All(shares, s => Assert.Equal(s, Math.Round(s, 2)));
        }

        Assert.Equal([-33.34m, -33.33m, -33.33m], LandedCostAllocation.Spread(-100m, [1m, 1m, 1m]));
        Assert.Equal([0.334m, 0.333m, 0.333m], LandedCostAllocation.Spread(1m, [1m, 1m, 1m], 3));
    }

    [Fact]
    public void Manual_amounts_must_add_up_and_a_basis_must_not_be_zero()
    {
        AllocationTarget[] manual = [new("a", 1, 1, 0, 0, 70m), new("b", 1, 1, 0, 0, 30m)];
        Assert.Equal([70m, 30m], LandedCostAllocation.Allocate(100m, manual, AllocationMethod.Manual));
        var wrong = Assert.Throws<ApiException>(() => LandedCostAllocation.Allocate(90m, manual, AllocationMethod.Manual));
        Assert.Equal(PurchasingErrorCodes.AllocationInvalid, wrong.Code);
        var zero = Assert.Throws<ApiException>(() => LandedCostAllocation.Allocate(100m, manual, AllocationMethod.Weight));
        Assert.Equal(PurchasingErrorCodes.AllocationBasisZero, zero.Code);
        Assert.Equal(PurchasingErrorCodes.TargetsRequired, Assert.Throws<ApiException>(() => LandedCostAllocation.Allocate(1m, [], AllocationMethod.Value)).Code);
    }

    // ---------------------------------------------------------------------------------------------
    // RFQ comparison
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void The_comparison_ranks_quotes_by_weighted_price_lead_time_and_terms()
    {
        var line = Guid.NewGuid();
        var (cheap, fast) = (Guid.NewGuid(), Guid.NewGuid());
        var quotes = new[]
        {
            new QuoteInput(Guid.NewGuid(), cheap, line, 500m, LeadTimeDays: 7, PaymentDays: 30, MinQuantity: null, ValidUntil: null),
            new QuoteInput(Guid.NewGuid(), fast, line, 520m, LeadTimeDays: 3, PaymentDays: 0, MinQuantity: 200, ValidUntil: null),
        };
        var date = new DateOnly(2026, 11, 5);
        var result = RfqComparison.Compare([(line, 100m)], quotes, new ComparisonWeights(60, 25, 15), date);
        var ranked = Assert.Single(result.Lines).Quotes;
        Assert.Equal(cheap, ranked[0].VendorId);
        Assert.Equal((1m, 0.5m, 1m, 0.875m), (ranked[0].PriceScore, ranked[0].LeadTimeScore, ranked[0].TermsScore, ranked[0].Score));
        Assert.Equal((0.9615m, 1m, 0m, 0.8269m), (ranked[1].PriceScore, ranked[1].LeadTimeScore, ranked[1].TermsScore, ranked[1].Score));
        Assert.True(ranked[1].MinQuantityAboveRequested);
        Assert.Equal(cheap, result.Lines[0].BestVendorId);
        // Speed first: the other vendor wins.
        Assert.Equal(fast, RfqComparison.Compare([(line, 100m)], quotes, new ComparisonWeights(10, 90, 0), date).Lines[0].BestVendorId);
        Assert.Equal(PurchasingErrorCodes.InvalidWeights,
            Assert.Throws<ApiException>(() => RfqComparison.Compare([(line, 1m)], quotes, new ComparisonWeights(0, 0, 0), date)).Code);
    }

    [Fact]
    public void Expired_quotes_rank_last_and_a_vendor_quoting_fewer_lines_scores_less()
    {
        var (l1, l2) = (Guid.NewGuid(), Guid.NewGuid());
        var (a, b) = (Guid.NewGuid(), Guid.NewGuid());
        var date = new DateOnly(2026, 11, 5);
        var quotes = new[]
        {
            new QuoteInput(Guid.NewGuid(), a, l1, 100m, 5, 30, null, date.AddDays(-1)),
            new QuoteInput(Guid.NewGuid(), b, l1, 120m, 5, 30, null, null),
            new QuoteInput(Guid.NewGuid(), b, l2, 50m, 5, 30, null, null),
        };
        var result = RfqComparison.Compare([(l1, 10m), (l2, 4m)], quotes, new ComparisonWeights(60, 25, 15), date);
        var first = result.Lines[0].Quotes;
        Assert.Equal(b, first[0].VendorId);
        Assert.True(first[1].Expired);
        Assert.Equal(0m, first[1].Score);
        Assert.Equal(b, result.Vendors[0].VendorId);
        Assert.Equal((2, 2, 1400m, 2), (result.Vendors[0].LinesQuoted, result.Vendors[0].Lines, result.Vendors[0].TotalBase, result.Vendors[0].LinesBest));
        Assert.Equal((a, 0, 0m), (result.Vendors[1].VendorId, result.Vendors[1].LinesQuoted, result.Vendors[1].Score));
    }

    // ---------------------------------------------------------------------------------------------
    // Price lists, vendor rating, returns
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void The_price_list_default_is_the_valid_price_of_the_highest_minimum_the_quantity_reaches()
    {
        var (pcs, ctn) = (Guid.NewGuid(), Guid.NewGuid());
        var prices = new[]
        {
            new PriceCandidate(Guid.NewGuid(), pcs, "EGP", 10m, 0, null, null, true),
            new PriceCandidate(Guid.NewGuid(), pcs, "EGP", 9m, 100, null, null, true),
            new PriceCandidate(Guid.NewGuid(), pcs, "EGP", 8m, 100, new DateOnly(2027, 1, 1), null, true),
            new PriceCandidate(Guid.NewGuid(), pcs, "USD", 0.2m, 0, null, null, true),
            new PriceCandidate(Guid.NewGuid(), ctn, "EGP", 110m, 0, null, new DateOnly(2026, 10, 31), true),
            new PriceCandidate(Guid.NewGuid(), pcs, "EGP", 1m, 0, null, null, false),
        };
        var date = new DateOnly(2026, 11, 5);
        Assert.Equal(10m, PriceListRules.Pick(prices, pcs, "EGP", 50, date)!.UnitPrice);
        Assert.Equal(9m, PriceListRules.Pick(prices, pcs, "egp", 150, date)!.UnitPrice);
        Assert.Equal(8m, PriceListRules.Pick(prices, pcs, "EGP", 150, new DateOnly(2027, 2, 1))!.UnitPrice);
        Assert.Equal(0.2m, PriceListRules.Pick(prices, pcs, "USD", 1, date)!.UnitPrice);
        Assert.Null(PriceListRules.Pick(prices, ctn, "EGP", 1, date));
        Assert.True(PriceListRules.Overlaps(prices[1], prices[2]));
        Assert.False(PriceListRules.Overlaps(prices[0], prices[1]));
        Assert.False(PriceListRules.Overlaps(prices[0], prices[3]));
    }

    [Fact]
    public void The_vendor_rating_weighs_on_time_delivery_returns_and_price_variance()
    {
        var expected = new DateOnly(2026, 11, 10);
        var deliveries = new[]
        {
            new DeliveryFact(expected, expected, 60), new DeliveryFact(expected, expected.AddDays(3), 40), new DeliveryFact(null, expected.AddDays(9), 0),
        };
        var rating = VendorRatingMath.Compute(deliveries, 5, [new PriceFact(11m, 10m, 50), new PriceFact(10m, 10m, 50)]);
        Assert.Equal((60m, 5m, 5m), (rating.OnTimePercent, rating.ReturnRatePercent, rating.PriceVariancePercent));
        Assert.Equal(30m + 28.5m + 19m, rating.Score);
        Assert.Equal(100m, VendorRatingMath.Compute(deliveries, 5, [], graceDays: 3).OnTimePercent);
        var cheaper = VendorRatingMath.Compute([new DeliveryFact(expected, expected, 10)], 0, [new PriceFact(9m, 10m, 10)]);
        Assert.Equal((-10m, 100m), (cheaper.PriceVariancePercent, cheaper.Score));
        var empty = VendorRatingMath.Compute([], 0, []);
        Assert.Equal((100m, 0m, 0m, 100m), (empty.OnTimePercent, empty.ReturnRatePercent, empty.PriceVariancePercent, empty.Score));
    }

    [Fact]
    public void A_return_takes_what_was_not_billed_first_and_never_more_than_was_received()
    {
        Assert.Equal(new ReturnSplit(3, 0), ReturnRules.Split(3, received: 10, billed: 0, returnedUnbilledBefore: 0, returnedBefore: 0));
        Assert.Equal(new ReturnSplit(0, 5), ReturnRules.Split(5, received: 20, billed: 20, returnedUnbilledBefore: 0, returnedBefore: 0));
        Assert.Equal(new ReturnSplit(4, 2), ReturnRules.Split(6, received: 20, billed: 14, returnedUnbilledBefore: 2, returnedBefore: 2));
        Assert.Equal(PurchasingErrorCodes.ReturnExceedsReceived, Assert.Throws<ApiException>(() => ReturnRules.Split(9, 10, 0, 0, 2)).Code);
        Assert.Equal(PurchasingErrorCodes.ReturnExceedsReceived, Assert.Throws<ApiException>(() => ReturnRules.Split(0, 10, 0, 0, 0)).Code);
        Assert.Equal(8m, ReturnRules.Returnable(10, 2));
        Assert.Equal(4m, ReturnRules.Billable(received: 10, billed: 4, returnedUnbilled: 2));
        Assert.Equal(0m, ReturnRules.Billable(received: 10, billed: 9, returnedUnbilled: 2));
    }
}
