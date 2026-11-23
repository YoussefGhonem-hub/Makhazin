using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Pos.Application;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Sales.Application;
using Makhazin.Modules.Treasury.Contracts;

namespace Makhazin.UnitTests;

/// <summary>
/// P13 (ADR 0015): the till's pure rules — expected cash and variance, split tender and change, the device number series, the sync order and
/// the classification of a refused item, the shift report's aggregation, scale labels — and the server's content hash and delta cursor.
/// </summary>
public sealed class PosRulesTests
{
    // ---------------------------------------------------------------------------------------------
    // Expected cash and variance
    // ---------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(500, 164, 57, 100, 30, 677)]
    [InlineData(0, 0, 0, 0, 0, 0)]
    [InlineData(200, 1000, 0, 0, 1150, 50)]
    [InlineData(100, 0, 40, 0, 0, 60)]
    public void Expected_cash_is_float_plus_cash_sales_less_refunds_plus_cash_in_less_cash_out(decimal opening, decimal sales, decimal refunds, decimal cashIn,
        decimal cashOut, decimal expected) =>
        Assert.Equal(expected, PosCash.Expected(opening, sales, refunds, cashIn, cashOut));

    [Theory]
    [InlineData(672, 677, -5, "short")]
    [InlineData(680.5, 677, 3.5, "over")]
    [InlineData(677, 677, 0, "balanced")]
    public void The_variance_is_counted_less_expected(decimal counted, decimal expected, decimal variance, string outcome)
    {
        Assert.Equal(variance, PosCash.Variance(counted, expected));
        Assert.Equal(outcome, PosCash.Outcome(variance));
    }

    // ---------------------------------------------------------------------------------------------
    // Split tender and change
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void Cash_above_the_total_gives_change_and_applies_only_what_is_due()
    {
        var r = PosTender.Settle(114m, [new TenderInput("cash", PosPaymentKind.Cash, 200m)]);
        Assert.True(r.IsValid);
        Assert.Equal((200m, 86m, 114m), (r.Tendered, r.Change, r.Applied));
        Assert.Equal(114m, Assert.Single(r.Lines).Applied);
    }

    [Fact]
    public void A_split_tender_takes_the_card_in_full_and_the_change_from_the_cash()
    {
        var r = PosTender.Settle(114m, [new TenderInput("card", PosPaymentKind.Card, 64m), new TenderInput("cash", PosPaymentKind.Cash, 100m)]);
        Assert.True(r.IsValid);
        Assert.Equal(50m, r.Change);
        Assert.Equal([64m, 50m], r.Lines.Select(l => l.Applied));
        Assert.Equal(114m, r.Applied);
    }

    [Fact]
    public void The_change_comes_out_of_the_last_cash_tender_first()
    {
        var r = PosTender.Settle(30m, [new TenderInput("cash", PosPaymentKind.Cash, 20m), new TenderInput("wallet", PosPaymentKind.Other, 5m),
            new TenderInput("cash", PosPaymentKind.Cash, 20m)]);
        Assert.True(r.IsValid);
        Assert.Equal(15m, r.Change);
        Assert.Equal([20m, 5m, 5m], r.Lines.Select(l => l.Applied));
    }

    [Theory]
    [InlineData("nonCashAboveDue", "card", 120)]
    [InlineData("short", "cash", 100)]
    [InlineData("nonPositiveTender", "cash", 0)]
    public void Tenders_that_cannot_settle_a_walk_in_sale_are_refused(string reason, string kind, decimal amount)
    {
        var r = PosTender.Settle(114m, [new TenderInput(kind, kind == "card" ? PosPaymentKind.Card : PosPaymentKind.Cash, amount)]);
        Assert.False(r.IsValid);
        Assert.Equal((PosErrorCodes.TenderInvalid, reason), (r.Error, r.Reason));
    }

    [Fact]
    public void A_customer_may_pay_part_of_a_sale()
    {
        var r = PosTender.Settle(114m, [new TenderInput("cash", PosPaymentKind.Cash, 50m)], requireFull: false);
        Assert.True(r.IsValid);
        Assert.Equal((0m, 50m), (r.Change, r.Applied));
        Assert.True(PosTender.Settle(0m, [], requireFull: true).IsValid);
    }

    [Fact]
    public void The_server_moves_the_tenders_to_its_payable_on_the_cash_first()
    {
        var lines = new List<SavePaymentLine> { new(Guid.NewGuid(), 60m, PaymentMethod.Card), new(Guid.NewGuid(), 54m) };
        var (up, added) = PosSalesContract.Adjust(lines, 114.01m, exact: true);
        Assert.Equal((0.01m, 60m, 54.01m), (added, up[0].Amount, up[1].Amount));
        var (down, taken) = PosSalesContract.Adjust(lines, 113.99m, exact: true);
        Assert.Equal((-0.01m, 53.99m), (taken, down[1].Amount));
        var (customer, none) = PosSalesContract.Adjust(lines, 200m, exact: false);
        Assert.Equal((0m, 114m), (none, customer.Sum(l => l.Amount)));
        var (dropped, _) = PosSalesContract.Adjust([new SavePaymentLine(Guid.NewGuid(), 10m), new SavePaymentLine(Guid.NewGuid(), 50m, PaymentMethod.Card)], 50m, exact: true);
        Assert.Equal(PaymentMethod.Card, Assert.Single(dropped).Method);
    }

    // ---------------------------------------------------------------------------------------------
    // The device number series
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void A_device_numbers_receipts_shifts_and_cash_movements_with_its_own_prefix()
    {
        var prefix = DeviceNumbering.Prefix("t01", 2);
        Assert.Equal("T01-02", prefix);
        Assert.Equal("T01-02-000123", DeviceNumbering.Format(prefix, PosNumberKind.Receipt, 123));
        Assert.Equal("T01-02-S0007", DeviceNumbering.Format(prefix, PosNumberKind.Shift, 7));
        Assert.Equal("T01-02-C0003", DeviceNumbering.Format(prefix, PosNumberKind.CashMovement, 3));
        Assert.Equal("T01-02-1234567", DeviceNumbering.Format(prefix, PosNumberKind.Receipt, 1_234_567));

        foreach (var (kind, sequence) in new[] { (PosNumberKind.Receipt, 1L), (PosNumberKind.Shift, 42L), (PosNumberKind.CashMovement, 9999L), (PosNumberKind.Receipt, 1_234_567L) })
        {
            Assert.True(DeviceNumbering.TryParse(DeviceNumbering.Format(prefix, kind, sequence), out var p, out var k, out var s));
            Assert.Equal((prefix, kind, sequence), (p, k, s));
        }
    }

    [Theory]
    [InlineData("T01-02-000123", true)]
    [InlineData("T01-01-000123", false)]
    [InlineData("T01-02-S0001", false)]
    [InlineData("T01-02-00123", false)]
    [InlineData("T01-02-000000", false)]
    [InlineData("T01-02-", false)]
    [InlineData("POS-2026-00001", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void Only_the_devices_own_receipt_numbers_belong_to_its_series(string? number, bool belongs) =>
        Assert.Equal(belongs, DeviceNumbering.Belongs(number, "T01-02", PosNumberKind.Receipt, out _));

    [Fact]
    public void Two_devices_never_share_a_number_and_gaps_show_the_receipts_not_synced()
    {
        var a = Enumerable.Range(1, 50).Select(n => DeviceNumbering.Format(DeviceNumbering.Prefix("T01", 1), PosNumberKind.Receipt, n));
        var b = Enumerable.Range(1, 50).Select(n => DeviceNumbering.Format(DeviceNumbering.Prefix("T01", 2), PosNumberKind.Receipt, n));
        var c = Enumerable.Range(1, 50).Select(n => DeviceNumbering.Format(DeviceNumbering.Prefix("T02", 1), PosNumberKind.Receipt, n));
        var all = a.Concat(b).Concat(c).ToList();
        Assert.Equal(all.Count, all.Distinct(StringComparer.Ordinal).Count());
        Assert.Equal([3L, 4L, 7L], DeviceNumbering.Gaps([1, 2, 5, 6, 8]));
        Assert.Empty(DeviceNumbering.Gaps([]));
        Assert.True(DeviceNumbering.IsValidTerminalCode("T01"));
        Assert.False(DeviceNumbering.IsValidTerminalCode("t-1"));
        Assert.False(DeviceNumbering.IsValidTerminalCode("TOOLONGCODE1"));
    }

    // ---------------------------------------------------------------------------------------------
    // Sync order and classification
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void A_batch_is_processed_customers_first_then_shift_by_shift_open_sales_returns_cash_close()
    {
        var s1 = Guid.NewGuid();
        var s2 = Guid.NewGuid();
        var t0 = new DateTimeOffset(2026, 11, 20, 8, 0, 0, TimeSpan.Zero);
        var items = new List<SyncItemRef>
        {
            new(0, PosSyncKind.ShiftClose, s1, t0.AddHours(8), 9),
            new(1, PosSyncKind.Return, s1, t0.AddHours(2), 4),
            new(2, PosSyncKind.Sale, s2, t0.AddHours(9), 11),
            new(3, PosSyncKind.ShiftOpen, s2, t0.AddHours(8.5), 10),
            new(4, PosSyncKind.Sale, s1, t0.AddHours(1), 2),
            new(5, PosSyncKind.Customer, null, t0.AddHours(1), 1),
            new(6, PosSyncKind.CashMovement, s1, t0.AddHours(0.5), 3),
            new(7, PosSyncKind.ShiftOpen, s1, t0, 0),
            new(8, PosSyncKind.Sale, s1, t0.AddHours(3), 5),
        };
        Assert.Equal([5, 7, 4, 8, 1, 6, 0, 3, 2], SyncOrdering.Order(items));

        // The same items in any order come out the same.
        var shuffled = items.OrderBy(i => (i.Index * 7) % 5).ThenBy(i => i.Index).Select((i, n) => i).ToList();
        Assert.Equal([5, 7, 4, 8, 1, 6, 0, 3, 2], SyncOrdering.Order(shuffled));
    }

    [Fact]
    public void Shifts_without_their_open_in_the_batch_follow_their_earliest_item()
    {
        var old = Guid.NewGuid();
        var next = Guid.NewGuid();
        var t0 = new DateTimeOffset(2026, 11, 20, 8, 0, 0, TimeSpan.Zero);
        var items = new List<SyncItemRef>
        {
            new(0, PosSyncKind.ShiftOpen, next, t0.AddHours(10), 20),
            new(1, PosSyncKind.ShiftClose, old, t0.AddHours(9), 19),
            new(2, PosSyncKind.Sale, old, t0.AddHours(8), 18),
        };
        Assert.Equal([2, 1, 0], SyncOrdering.Order(items));
    }

    [Theory]
    [InlineData(PosErrorCodes.DeviceRevoked, true, PosItemStatus.Rejected)]
    [InlineData(PosErrorCodes.DeviceRevoked, false, PosItemStatus.Rejected)]
    [InlineData(PosErrorCodes.ClientIdConflict, true, PosItemStatus.Rejected)]
    [InlineData(PosErrorCodes.Malformed, false, PosItemStatus.Rejected)]
    [InlineData(PosErrorCodes.ShiftNotFound, true, PosItemStatus.Rejected)]
    [InlineData("VALIDATION_FAILED", true, PosItemStatus.Rejected)]
    [InlineData("SA_RETURN_EXCEEDS_INVOICED", true, PosItemStatus.Rejected)]
    [InlineData(PosErrorCodes.DiscountAboveLimit, false, PosItemStatus.Refused)]
    [InlineData(PosErrorCodes.CashPayoutLimit, false, PosItemStatus.Refused)]
    [InlineData("INV_NEGATIVE_STOCK", false, PosItemStatus.Refused)]
    [InlineData(PosErrorCodes.TerminalShiftOpen, false, PosItemStatus.Refused)]
    [InlineData("INV_NEGATIVE_STOCK", true, PosItemStatus.Failed)]
    [InlineData("GL_PERIOD_CLOSED", true, PosItemStatus.Failed)]
    [InlineData("GL_PERIOD_CLOSED", false, PosItemStatus.Failed)]
    [InlineData("SOMETHING_NEW", true, PosItemStatus.Failed)]
    public void A_refused_item_is_rejected_when_structural_refused_online_for_a_rule_and_failed_otherwise(string code, bool offline, PosItemStatus status) =>
        Assert.Equal(status, SyncConflicts.Classify(code, offline));

    // ---------------------------------------------------------------------------------------------
    // Content hash and cursor (idempotency)
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void The_same_content_hashes_alike_whatever_its_number_formatting_and_other_content_does_not()
    {
        var shift = Guid.NewGuid();
        var item = Guid.NewGuid();
        SaleItem Sale(decimal quantity, decimal price, decimal total) => new(shift, "T01-01-000001", new DateOnly(2026, 11, 20),
            [new SaleLineItem(item, quantity, price)], [new TenderItem("cash", total)], total);
        var a = PosText.Hash(PosSyncKind.Sale, Sale(2m, 11.4m, 22.8m));
        var b = PosText.Hash(PosSyncKind.Sale, Sale(2.000m, 11.40m, 22.80m));
        var c = PosText.Hash(PosSyncKind.Sale, Sale(3m, 11.4m, 34.2m));
        Assert.Equal(a, b);
        Assert.NotEqual(a, c);
        Assert.NotEqual(a, PosText.Hash(PosSyncKind.Return, Sale(2m, 11.4m, 22.8m)));
    }

    [Fact]
    public void The_delta_cursor_round_trips_and_garbage_starts_over()
    {
        var cursor = new PosCursor(1, new DateTimeOffset(2026, 11, 20, 8, 0, 0, TimeSpan.Zero), null, "P", "T", "C");
        Assert.Equal(cursor, PosCursor.Decode(cursor.Encode()));
        Assert.DoesNotContain('+', cursor.Encode());
        Assert.Null(PosCursor.Decode("not a cursor"));
        Assert.Null(PosCursor.Decode(null));
        Assert.Null(PosCursor.Decode((cursor with { V = 2 }).Encode()));
    }

    // ---------------------------------------------------------------------------------------------
    // Shift report aggregation
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void The_shift_report_adds_sales_returns_tenders_taxes_discounts_voids_and_top_items()
    {
        var bread = Guid.NewGuid();
        var milk = Guid.NewGuid();
        ShiftReceiptFacts Sale(decimal net, decimal tax, decimal discount, decimal manual, (string Key, decimal Amount)[] payments, (Guid Item, decimal Qty, decimal Net)[] items,
            bool overridden = false, int voided = 0, decimal voidedAmount = 0, string[]? flags = null) =>
            new(PosReceiptKind.Sale, net + discount, discount, manual, net, tax, net + tax, payments.Select(p => new ShiftPaymentFacts(p.Key, p.Amount)).ToList(),
                [new ShiftTaxFacts("VAT14", 14m, net, tax)], items.Select(i => new ShiftItemFacts(i.Item, i.Qty, i.Net)).ToList(), overridden, voided, voidedAmount, flags);

        var receipts = new List<ShiftReceiptFacts>
        {
            Sale(100m, 14m, 0, 0, [("cash", 114m)], [(bread, 10, 100m)]),
            Sale(200m, 28m, 10m, 10m, [("card", 228m)], [(milk, 4, 200m)], overridden: true, flags: ["discountAboveLimit", "overridden"]),
            Sale(100m, 14m, 0, 0, [("cash", 50m), ("card", 64m)], [(bread, 10, 100m)], voided: 2, voidedAmount: 22.8m, flags: ["negativeStock"]),
            new(PosReceiptKind.Return, 50m, 0, 0, 50m, 7m, 57m, [new ShiftPaymentFacts("cash", 57m)], [new ShiftTaxFacts("VAT14", 14m, 50m, 7m)],
                [new ShiftItemFacts(bread, 5, 50m)]),
        };
        var methods = new List<ShiftMethodInfo> { new("cash", PosPaymentKind.Cash, "نقدي", "Cash"), new("card", PosPaymentKind.Card, "بطاقة", "Card") };
        var cash = new List<ShiftCashFacts> { new(PosCashDirection.In, 100m), new(PosCashDirection.Out, 30m) };
        var t = ShiftSummary.Aggregate(500m, methods, receipts, cash, [new ShiftCountFacts("cash", 672m)], voidedReceipts: 1, voidedReceiptsAmount: 11.4m);

        Assert.Equal((3, 1), (t.Sales, t.Returns));
        Assert.Equal((410m, 10m, 10m, 400m, 56m, 456m), (t.GrossSales, t.Discounts, t.ManualDiscounts, t.NetSales, t.SalesTax, t.SalesTotal));
        Assert.Equal((50m, 7m, 57m, 399m), (t.ReturnsNet, t.ReturnsTax, t.ReturnsTotal, t.NetTotal));
        Assert.Equal((100m, 30m), (t.CashIn, t.CashOut));
        var cashTotals = t.Methods.Single(m => m.MethodKey == "cash");
        Assert.Equal((500m, 164m, 57m, 677m, (decimal?)672m, (decimal?)-5m), (cashTotals.Float, cashTotals.Sales, cashTotals.Refunds, cashTotals.Expected, cashTotals.Counted,
            cashTotals.Variance));
        var card = t.Methods.Single(m => m.MethodKey == "card");
        Assert.Equal((292m, 292m, (decimal?)null), (card.Sales, card.Expected, card.Variance));
        Assert.Equal(-5m, t.CashVariance);
        var vat = Assert.Single(t.Taxes);
        Assert.Equal((400m, 56m, 50m, 7m, 49m), (vat.SalesBase, vat.SalesTax, vat.ReturnsBase, vat.ReturnsTax, vat.NetTax));
        Assert.Equal([(milk, 4m, 200m), (bread, 15m, 150m)], t.TopItems.Select(i => (i.ItemId, i.Quantity, i.NetAmount)));
        Assert.Equal((1, 2, 22.8m, 1, 11.4m), (t.Overrides, t.VoidedLines, t.VoidedLinesAmount, t.VoidedReceipts, t.VoidedReceiptsAmount));
        Assert.Equal(1, t.Flags["negativeStock"]);
    }

    [Fact]
    public void An_empty_shift_expects_its_float_and_a_tender_the_terminal_lost_still_counts()
    {
        var t = ShiftSummary.Aggregate(250m, [new ShiftMethodInfo("cash", PosPaymentKind.Cash)],
            [new ShiftReceiptFacts(PosReceiptKind.Sale, 10, 0, 0, 10, 0, 10, [new ShiftPaymentFacts("voucher", 10m)], [], [])], [], [new ShiftCountFacts("cash", 250m)]);
        Assert.Equal((250m, (decimal?)0m), (t.Methods[0].Expected, t.Methods[0].Variance));
        Assert.Equal(10m, t.Methods.Single(m => m.MethodKey == "voucher").Sales);
    }

    // ---------------------------------------------------------------------------------------------
    // Scale labels
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void A_weight_label_sells_its_weight_and_a_price_label_the_weight_its_price_buys()
    {
        var weight = new ScaleBarcodeFormatInfo(Guid.NewGuid(), "W", "وزن", "Weight", "21", 5, ScaleValueKind.Weight, 5, 3, true);
        var price = new ScaleBarcodeFormatInfo(Guid.NewGuid(), "P", "سعر", "Price", "22", 5, ScaleValueKind.Price, 5, 2, true);
        var label = ScaleBarcodes.Build(weight, "123", 1.255m);
        Assert.True(ScaleBarcodes.TryParse(label, [weight, price], out var w));
        Assert.Equal((ScaleValueKind.Weight, "00123", 1.255m), (w!.ValueKind, w.ItemCode, w.Value));
        Assert.Equal((1.255m, 100.40m), PosScale.Line(isPrice: false, w.Value, unitPrice: 80m));

        var priced = ScaleBarcodes.Build(price, "123", 47.5m);
        Assert.True(ScaleBarcodes.TryParse(priced, [weight, price], out var p));
        Assert.Equal((ScaleValueKind.Price, 47.5m), (p!.ValueKind, p.Value));
        Assert.Equal((0.594m, 47.5m), PosScale.Line(isPrice: true, p.Value, unitPrice: 80m));

        // A misread label (bad check digit) is not read at a wrong weight.
        Assert.False(ScaleBarcodes.TryParse(label[..^1] + (char)('0' + (label[^1] - '0' + 1) % 10), [weight], out _));
        Assert.Equal((0m, 0m), PosScale.Line(false, 1m, 0m));
    }
}
