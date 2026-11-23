using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

/// <summary>
/// P9: the costing algorithm (the exit criterion: weighted average, FIFO layers, late cost adjustment and negative-stock cost resolution),
/// back-dated replays and rounding, and the pure inventory rules: unit conversion, serials, scale labels and FEFO.
/// </summary>
public sealed class InventoryRulesTests
{
    private static readonly DateOnly D1 = new(2026, 11, 1);
    private long _order;

    private CostMove In(decimal quantity, decimal value, DateOnly? date = null, Guid? appliesTo = null) =>
        new(Guid.NewGuid(), date ?? D1, ++_order, quantity, value, appliesTo);

    private CostMove Out(decimal quantity, DateOnly? date = null, Guid? appliesTo = null) => new(Guid.NewGuid(), date ?? D1, ++_order, -quantity, 0, appliesTo);

    private static CostReplay Run(CostingMethod method, params CostMove[] moves) => CostEngine.Run(method, new CostPool(), moves);

    // ---------------------------------------------------------------------------------------------
    // Weighted average
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void Weighted_average_moves_with_each_receipt_and_issues_leave_at_the_current_average()
    {
        var r1 = In(10, 100m);
        var r2 = In(10, 120m);
        var issue = Out(5);
        var r3 = In(5, 75m);
        var issue2 = Out(10);
        var result = Run(CostingMethod.Average, r1, r2, issue, r3, issue2);

        // After r1 and r2: 20 units for 220 (average 11); the issue of 5 takes 55.
        Assert.Equal(-55m, result.Total(issue.EntryId));
        // 15 for 165, then 5 more at 15: 20 for 240 (average 12); the issue of 10 takes 120.
        Assert.Equal(-120m, result.Total(issue2.EntryId));
        Assert.Equal(10m, result.End.Quantity);
        Assert.Equal(120m, result.End.Value);
    }

    [Fact]
    public void A_sales_return_comes_back_at_its_delivery_cost_and_the_last_issue_empties_the_pool_exactly()
    {
        var r1 = In(10, 100m);
        var r2 = In(10, 120m);
        var delivery = Out(5);
        var salesReturn = In(2, 0, appliesTo: delivery.EntryId);
        var r3 = In(3, 39m);
        var last = Out(20);
        var result = Run(CostingMethod.Average, r1, r2, delivery, salesReturn, r3, last);

        Assert.Equal(-55m, result.Total(delivery.EntryId));
        Assert.Equal(22m, result.Total(salesReturn.EntryId)); // 2 × 11, the delivery's unit cost
        // 17 for 187, then 3 for 39: 20 for 226; the issue that empties the pool takes all of it.
        Assert.Equal(-226m, result.Total(last.EntryId));
        Assert.Equal(0m, result.End.Quantity);
        Assert.Equal(0m, result.End.Value);
    }

    [Fact]
    public void Average_rounding_never_drifts_the_last_issue_takes_what_is_left()
    {
        var receipt = In(3, 10m);
        var a = Out(1);
        var b = Out(1);
        var c = Out(1);
        var result = Run(CostingMethod.Average, receipt, a, b, c);

        Assert.Equal(-3.33m, result.Total(a.EntryId));
        Assert.Equal(-3.34m, result.Total(b.EntryId)); // 6.67 / 2 = 3.335, half away from zero
        Assert.Equal(-3.33m, result.Total(c.EntryId)); // what is left: 10 - 3.33 - 3.34
        Assert.Equal(0m, result.End.Value);
    }

    [Fact]
    public void Many_movements_keep_the_pool_equal_to_the_value_entries_to_the_piaster()
    {
        // A deterministic mix of receipts at odd costs and issues of odd quantities, weighted average and FIFO.
        foreach (var method in new[] { CostingMethod.Average, CostingMethod.Fifo })
        {
            var seed = 12345u;
            uint Next() => seed = seed * 1103515245u + 12345u;
            var moves = new List<CostMove>();
            var onHand = 0m;
            for (var i = 0; i < 2_000; i++)
            {
                if (onHand < 5 || Next() % 3 == 0)
                {
                    var quantity = 1 + Next() % 17;
                    var unit = 1 + (Next() % 9999) / 1000m;
                    moves.Add(In(quantity, Math.Round(quantity * unit / 3m, 2, MidpointRounding.AwayFromZero)));
                    onHand += quantity;
                }
                else
                {
                    var quantity = Math.Min(onHand, 1 + Next() % 7);
                    moves.Add(Out(quantity));
                    onHand -= quantity;
                }
            }

            moves.Add(Out(onHand));
            var result = CostEngine.Run(method, new CostPool(), moves);
            var total = moves.Sum(m => result.Total(m.EntryId));
            Assert.Equal(0m, result.End.Quantity);
            Assert.Equal(0m, result.End.Value);
            Assert.Equal(0m, total); // every piaster that came in went out: the valuation and the ledger agree
            Assert.All(moves, m => Assert.Equal(result.Total(m.EntryId), Math.Round(result.Total(m.EntryId), 2)));
        }
    }

    // ---------------------------------------------------------------------------------------------
    // FIFO
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void Fifo_consumes_the_oldest_layers_first_and_part_of_a_layer_in_proportion()
    {
        var l1 = In(10, 100m);
        var l2 = In(5, 60m);
        var l3 = In(5, 75m);
        var first = Out(12);
        var second = Out(6);
        var result = Run(CostingMethod.Fifo, l1, l2, l3, first, second);

        Assert.Equal(-124m, result.Total(first.EntryId)); // 10 × 10 + 2 × 12
        Assert.Equal(-81m, result.Total(second.EntryId)); // 3 × 12 + 3 × 15
        var left = Assert.Single(result.End.Layers);
        Assert.Equal(l3.EntryId, left.EntryId);
        Assert.Equal(2m, left.Quantity);
        Assert.Equal(30m, left.Value);
    }

    [Fact]
    public void Fifo_over_many_layers_issues_exactly_the_oldest_costs()
    {
        var layers = Enumerable.Range(1, 100).Select(i => In(1, i)).ToList();
        var issue = Out(50);
        var result = Run(CostingMethod.Fifo, [.. layers, issue]);

        Assert.Equal(-Enumerable.Range(1, 50).Sum(i => (decimal)i), result.Total(issue.EntryId));
        Assert.Equal(50, result.End.Layers.Count);
        Assert.Equal(layers[50].EntryId, result.End.Layers[0].EntryId);
        Assert.Equal(Enumerable.Range(51, 50).Sum(i => (decimal)i), result.End.Value);
    }

    [Fact]
    public void A_fixed_application_leaves_at_its_receipts_cost_from_that_layer()
    {
        var l1 = In(10, 100m);
        var l2 = In(10, 120m);
        var reversal = Out(10, appliesTo: l2.EntryId);
        var result = Run(CostingMethod.Fifo, l1, l2, reversal);

        Assert.Equal(-120m, result.Total(reversal.EntryId));
        var left = Assert.Single(result.End.Layers);
        Assert.Equal(l1.EntryId, left.EntryId);
        Assert.Equal(100m, result.End.Value);
    }

    // ---------------------------------------------------------------------------------------------
    // Late cost, negative stock, back-dated movements
    // ---------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(CostingMethod.Average)]
    [InlineData(CostingMethod.Fifo)]
    public void A_late_cost_is_split_between_the_quantity_still_in_stock_and_the_quantity_already_issued(CostingMethod method)
    {
        var receipt = In(10, 100m);
        var issue = Out(6);
        var before = Run(method, receipt, issue);
        Assert.Equal(-60m, before.Total(issue.EntryId));

        // The vendor bill adds 20 to the receipt after 6 of its 10 units were issued: the replay moves 12 to the issue (COGS) and keeps 8 in stock.
        var after = Run(method, receipt with { Booked = 120m }, issue with { });
        var toIssued = before.Total(issue.EntryId) - after.Total(issue.EntryId);
        Assert.Equal(12m, toIssued);
        Assert.Equal(48m, after.End.Value);
        Assert.Equal(20m, toIssued + (after.End.Value - before.End.Value));
    }

    [Fact]
    public void A_late_cost_on_a_fifo_layer_follows_its_units()
    {
        var old = In(10, 100m);
        var newer = In(10, 200m);
        var issue = Out(15);
        var before = Run(CostingMethod.Fifo, old, newer, issue);
        Assert.Equal(-200m, before.Total(issue.EntryId)); // 10 × 10 + 5 × 20

        var after = Run(CostingMethod.Fifo, old, newer with { Booked = 210m }, issue);
        Assert.Equal(-205m, after.Total(issue.EntryId)); // half of the late cost went out with the 5 units issued
        Assert.Equal(105m, after.End.Value);
    }

    [Fact]
    public void An_issue_below_zero_is_valued_at_the_last_cost_and_resolved_when_stock_arrives()
    {
        var first = In(5, 50m);
        var issue = Out(8);
        var partial = Run(CostingMethod.Average, first, issue);
        Assert.Equal(-80m, partial.Total(issue.EntryId)); // 5 for 50 and 3 more at the last unit cost of 10
        var deficit = Assert.Single(partial.End.Deficits);
        Assert.Equal(3m, deficit.Quantity);
        Assert.Equal(-3m, partial.End.NetQuantity);

        // The next receipt (at 12) covers the 3 units first: the issue now cost 50 + 36.
        var arrival = In(10, 120m);
        var resolved = Run(CostingMethod.Average, first, issue, arrival);
        Assert.Equal(-86m, resolved.Total(issue.EntryId));
        Assert.Empty(resolved.End.Deficits);
        Assert.Equal(7m, resolved.End.Quantity);
        Assert.Equal(84m, resolved.End.Value);

        // Forward from the saved pool, the same resolution is a delta on the issue (it is outside the replayed window).
        var forward = CostEngine.Run(CostingMethod.Average, partial.End, [arrival]);
        Assert.Equal(-6m, forward.Deltas[issue.EntryId]);
        Assert.Equal(84m, forward.End.Value);
    }

    [Fact]
    public void An_issue_with_no_stock_at_all_waits_at_the_last_cost_then_takes_the_receipts_cost()
    {
        var receipt = In(2, 30m);
        var empty = Out(2);
        var blind = Out(4);
        var arrival = In(4, 70m);
        var result = Run(CostingMethod.Fifo, receipt, empty, blind, arrival);

        Assert.Equal(-30m, result.Total(empty.EntryId));
        Assert.Equal(-70m, result.Total(blind.EntryId));
        Assert.Equal(0m, result.End.Quantity);
        Assert.Equal(0m, result.End.Value);
    }

    [Fact]
    public void A_back_dated_receipt_revalues_the_later_issues()
    {
        var day1 = new DateOnly(2026, 11, 1);
        var day3 = new DateOnly(2026, 11, 3);
        var day5 = new DateOnly(2026, 11, 5);
        var r1 = In(10, 100m, day1);
        var issue = Out(5, day5);
        var before = Run(CostingMethod.Average, r1, issue);
        Assert.Equal(-50m, before.Total(issue.EntryId));

        // Posted later but dated day 3, so it is replayed before the issue of day 5: 20 units for 300, the issue takes 75.
        var backDated = new CostMove(Guid.NewGuid(), day3, ++_order, 10, 200m);
        var moves = new[] { r1, issue, backDated }.OrderBy(m => m.Date).ThenBy(m => m.Order);
        var after = CostEngine.Run(CostingMethod.Average, new CostPool(), moves);
        Assert.Equal(-75m, after.Total(issue.EntryId));
        Assert.Equal(225m, after.End.Value);
    }

    [Fact]
    public void A_window_replay_from_the_sums_before_it_matches_a_full_replay()
    {
        var day = new DateOnly(2026, 11, 1);
        var history = Enumerable.Range(0, 30).Select(i => i % 3 == 2 ? Out(4, day.AddDays(i)) : In(5, 51m + i, day.AddDays(i))).ToList();
        var full = CostEngine.Run(CostingMethod.Average, new CostPool(), history);
        var cut = day.AddDays(15);
        var before = history.Where(m => m.Date < cut).ToList();
        var start = new CostPool
        {
            Quantity = before.Sum(m => m.Quantity), Value = before.Sum(m => full.Total(m.EntryId)),
        };
        var window = CostEngine.Run(CostingMethod.Average, start, history.Where(m => m.Date >= cut));
        Assert.All(history.Where(m => m.Date >= cut), m => Assert.Equal(full.Total(m.EntryId), window.Total(m.EntryId)));
        Assert.Equal(full.End.Value, window.End.Value);
    }

    // ---------------------------------------------------------------------------------------------
    // Units, serials, scale labels, FEFO
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void Units_convert_through_the_base_unit_within_its_decimals()
    {
        Assert.Equal(24m, UnitConversion.ToBase(2, 12, 0)); // 2 cartons of 12 packs
        Assert.Equal(6m, UnitConversion.ToBase(0.5m, 12, 0));
        Assert.Equal(750m, UnitConversion.ToBase(0.75m, 1000, 3)); // 0.75 ton in kilograms
        Assert.Equal(1.234m, UnitConversion.ToBase(1.234m, 1, 3));
        Assert.Equal("INV_INVALID_QUANTITY", Assert.Throws<ApiException>(() => UnitConversion.ToBase(1m / 3m, 12, 0)).Code);
        Assert.Equal("INV_INVALID_QUANTITY", Assert.Throws<ApiException>(() => UnitConversion.ToBase(1.5m, 1, 0)).Code);
        Assert.Equal("INV_UNIT_NOT_ALLOWED", Assert.Throws<ApiException>(() => UnitConversion.ToBase(1, 0, 0)).Code);
        Assert.Equal(2m, UnitConversion.Convert(24, 1, 12));
        Assert.Equal(0.25m, UnitConversion.FromBase(250, 1000));
        Assert.True(UnitConversion.Fits(1.5m, 1));
        Assert.False(UnitConversion.Fits(1.25m, 1));
    }

    [Fact]
    public void Serial_items_take_one_serial_per_unit_each_once()
    {
        Assert.Equal(["SN-1", "SN-2"], TrackingNumbers.CheckSerials(ItemTracking.Serial, 2, [" sn-1 ", "SN-2"]));
        Assert.Equal(["123"], TrackingNumbers.CheckSerials(ItemTracking.Serial, 1, ["١٢٣"]));
        Assert.Equal("INV_SERIAL_REQUIRED", Assert.Throws<ApiException>(() => TrackingNumbers.CheckSerials(ItemTracking.Serial, 2, null)).Code);
        Assert.Equal("INV_SERIAL_COUNT", Assert.Throws<ApiException>(() => TrackingNumbers.CheckSerials(ItemTracking.Serial, 3, ["A", "B"])).Code);
        Assert.Equal("INV_SERIAL_DUPLICATE", Assert.Throws<ApiException>(() => TrackingNumbers.CheckSerials(ItemTracking.Serial, 2, ["A", "a"])).Code);
        Assert.Equal("INV_TRACKING_NOT_ALLOWED", Assert.Throws<ApiException>(() => TrackingNumbers.CheckSerials(ItemTracking.None, 1, ["A"])).Code);
        Assert.Empty(TrackingNumbers.CheckSerials(ItemTracking.Batch, 5, null));
        Assert.Equal("LOT-7", TrackingNumbers.Normalize(" lot-٧ "));
    }

    private static readonly ScaleBarcodeFormatInfo Weight = new(Guid.NewGuid(), "W", "وزن", "Weight", "2", 6, ScaleValueKind.Weight, 5, 3, true);
    private static readonly ScaleBarcodeFormatInfo Price = new(Guid.NewGuid(), "P", "سعر", "Price", "29", 4, ScaleValueKind.Price, 6, 2, true);

    [Fact]
    public void A_scale_label_gives_the_item_code_and_the_weight_or_the_price()
    {
        var label = ScaleBarcodes.Build(Weight, "12345", 1.234m);
        Assert.Equal(13, label.Length);
        Assert.StartsWith("201234501234", label, StringComparison.Ordinal);
        Assert.True(Makhazin.Modules.Tax.Contracts.ItemCodes.IsValidGs1(label));
        Assert.True(ScaleBarcodes.TryParse(label, [Weight, Price], out var reading));
        Assert.Equal("012345", reading!.ItemCode);
        Assert.Equal(ScaleValueKind.Weight, reading.ValueKind);
        Assert.Equal(1.234m, reading.Value);

        // The longer prefix wins: 29 is the price format.
        var priced = ScaleBarcodes.Build(Price, "0042", 37.5m);
        Assert.True(ScaleBarcodes.TryParse(priced, [Weight, Price], out var price));
        Assert.Equal(ScaleValueKind.Price, price!.ValueKind);
        Assert.Equal("0042", price.ItemCode);
        Assert.Equal(37.5m, price.Value);

        // A misread digit fails the check digit; a normal EAN or another length is not a scale label.
        var broken = label[..^1] + (char)('0' + (label[^1] - '0' + 1) % 10);
        Assert.False(ScaleBarcodes.TryParse(broken, [Weight], out _));
        Assert.False(ScaleBarcodes.TryParse("6221234567897", [Weight], out _));
        Assert.False(ScaleBarcodes.TryParse("212345", [Weight], out _));
        Assert.False(ScaleBarcodes.IsValid(Weight with { ValueLength = 4 }));
        Assert.True(ScaleBarcodes.TryParse(string.Concat(label.Select(c => (char)('٠' + (c - '0')))), [Weight], out _)); // Arabic-Indic digits
    }

    [Fact]
    public void Fefo_picks_the_nearest_expiry_first_and_skips_expired_batches()
    {
        var today = new DateOnly(2026, 11, 23);
        var candidates = new[]
        {
            new FefoCandidate(Guid.NewGuid(), "LATE", today.AddDays(90), 10),
            new FefoCandidate(Guid.NewGuid(), "SOON", today.AddDays(5), 4),
            new FefoCandidate(Guid.NewGuid(), "EXPIRED", today.AddDays(-1), 50),
            new FefoCandidate(Guid.NewGuid(), "NONE", null, 100),
            new FefoCandidate(Guid.NewGuid(), "TODAY", today, 3),
        };
        var (allocations, shortQuantity) = Fefo.Allocate(candidates, 12, today);
        Assert.Equal(["TODAY", "SOON", "LATE"], allocations.Select(a => a.Number));
        Assert.Equal([3m, 4m, 5m], allocations.Select(a => a.Quantity));
        Assert.Equal(0m, shortQuantity);

        var (all, left) = Fefo.Allocate(candidates, 200, today);
        Assert.DoesNotContain(all, a => a.Number == "EXPIRED");
        Assert.Equal("NONE", all[^1].Number);
        Assert.Equal(83m, left);
        Assert.Contains(Fefo.Allocate(candidates, 1000, today, allowExpired: true).Allocations, a => a.Number == "EXPIRED");
        Assert.True(Fefo.IsExpired(today.AddDays(-1), today));
        Assert.False(Fefo.IsExpired(today, today));
    }
}
