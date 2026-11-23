using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Partners.Domain;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

/// <summary>P6 rules: due dates for every payment-term kind, settlement allocation and realized FX, oldest-first matching, aging buckets, tax ids.</summary>
public sealed class PartnersRulesTests
{
    private static readonly Guid Receivable = Guid.NewGuid();
    private static readonly Guid Advances = Guid.NewGuid();
    private static readonly DateOnly Day = new(2026, 11, 10);

    private static OpenItem Item(decimal remaining, decimal remainingBase, Guid? account = null, string due = "2026-11-10", string date = "2026-11-01", long number = 1) =>
        new(Guid.NewGuid(), account ?? Receivable, remaining, remainingBase, DateOnly.Parse(date), DateOnly.Parse(due), number);

    // --------------------------------------------------------------------------------------------
    // Payment terms
    // --------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(0, "2026-11-10")]
    [InlineData(30, "2026-12-10")]
    [InlineData(60, "2027-01-09")]
    public void Net_terms_are_due_days_after_the_document_date(int days, string due)
    {
        var schedule = PaymentSchedule.Compute(PaymentTermKind.Net, days, [], Day, 1000m, 2);
        var single = Assert.Single(schedule);
        Assert.Equal(DateOnly.Parse(due), single.DueDate);
        Assert.Equal(1000m, single.Amount);
    }

    [Theory]
    [InlineData("2026-11-10", 30, "2026-12-30")]
    [InlineData("2026-11-30", 0, "2026-11-30")]
    [InlineData("2028-02-03", 10, "2028-03-10")] // 2028 is a leap year: February ends on the 29th.
    [InlineData("2026-12-15", 15, "2027-01-15")]
    public void End_of_month_terms_count_from_the_last_day_of_the_document_month(string date, int days, string due)
    {
        var single = Assert.Single(PaymentSchedule.Compute(PaymentTermKind.EndOfMonth, days, [], DateOnly.Parse(date), 500m, 2));
        Assert.Equal(DateOnly.Parse(due), single.DueDate);
    }

    [Fact]
    public void Installment_terms_split_by_percentage_and_the_last_one_takes_the_rounding()
    {
        InstallmentRule[] rules = [new(1, 34m, 30), new(2, 33m, 60), new(3, 33m, 90)];
        var schedule = PaymentSchedule.Compute(PaymentTermKind.Installments, 0, rules, Day, 1000.01m, 2);
        Assert.Equal([340.00m, 330.00m, 330.01m], schedule.Select(s => s.Amount));
        Assert.Equal([Day.AddDays(30), Day.AddDays(60), Day.AddDays(90)], schedule.Select(s => s.DueDate));
        Assert.Equal([1, 2, 3], schedule.Select(s => s.Sequence));
        Assert.Equal(1000.01m, schedule.Sum(s => s.Amount));

        // A three-decimal currency (KWD) rounds to its own minor unit.
        var kwd = PaymentSchedule.Compute(PaymentTermKind.Installments, 0, [new(1, 50m, 0), new(2, 50m, 30)], Day, 10.001m, 3);
        Assert.Equal([5.001m, 5.000m], kwd.Select(s => s.Amount));
    }

    [Fact]
    public void Installment_percentages_must_add_up_to_100_and_never_go_backwards()
    {
        Assert.True(PaymentSchedule.AreValid([new(1, 50m, 30), new(2, 50m, 60)]));
        Assert.False(PaymentSchedule.AreValid([new(1, 50m, 30), new(2, 40m, 60)]));
        Assert.False(PaymentSchedule.AreValid([new(1, 50m, 60), new(2, 50m, 30)]));
        Assert.False(PaymentSchedule.AreValid([new(1, 0m, 30), new(2, 100m, 60)]));
        Assert.False(PaymentSchedule.AreValid([]));
    }

    [Fact]
    public void Base_amounts_split_in_proportion_and_add_up_exactly()
    {
        var parts = PaymentSchedule.SplitBase([340.00m, 330.00m, 330.01m], 48_765.43m, 2);
        Assert.Equal(48_765.43m, parts.Sum());
        Assert.Equal(16_580.08m, parts[0]);
    }

    // --------------------------------------------------------------------------------------------
    // Settlement allocation
    // --------------------------------------------------------------------------------------------

    [Fact]
    public void A_partial_payment_leaves_the_rest_of_the_invoice_open_and_posts_nothing_in_base_currency()
    {
        var invoice = Item(1000m, 1000m);
        var payment = Item(-400m, -400m);
        var result = SettlementMath.Settle([invoice, payment], [new(invoice.Id, 400m), new(payment.Id, 400m)], 2);
        Assert.Equal(400m, result.Amount);
        Assert.Equal(400m, result.Lines.Single(l => l.EntryId == invoice.Id).Amount);
        Assert.Equal(-400m, result.Lines.Single(l => l.EntryId == payment.Id).Amount);
        Assert.Empty(result.Deltas); // same account, same rate: the ledger already holds it
        Assert.Equal(0m, result.FxDifference);
    }

    [Fact]
    public void Many_to_many_matching_needs_equal_sides_and_never_more_than_an_item_has_open()
    {
        var a = Item(500m, 500m);
        var b = Item(700m, 700m);
        var p1 = Item(-300m, -300m);
        var p2 = Item(-900m, -900m);
        var result = SettlementMath.Settle([a, b, p1, p2], [new(a.Id, 500m), new(b.Id, 700m), new(p1.Id, 300m), new(p2.Id, 900m)], 2);
        Assert.Equal(1200m, result.Amount);
        Assert.Equal(4, result.Lines.Count);

        var partial = SettlementMath.Settle([a, b, p2], [new(a.Id, 500m), new(b.Id, 100m), new(p2.Id, 600m)], 2);
        Assert.Equal(600m, partial.Amount);

        Assert.Equal(PartnersErrorCodes.UnbalancedSettlement,
            Assert.Throws<ApiException>(() => SettlementMath.Settle([a, p1], [new(a.Id, 500m), new(p1.Id, 300m)], 2)).Code);
        Assert.Equal(PartnersErrorCodes.OverApplied,
            Assert.Throws<ApiException>(() => SettlementMath.Settle([a, p2], [new(a.Id, 600m), new(p2.Id, 600m)], 2)).Code);
        Assert.Equal(PartnersErrorCodes.InvalidAllocation,
            Assert.Throws<ApiException>(() => SettlementMath.Settle([a], [new(a.Id, 100m)], 2)).Code);
        Assert.Equal(PartnersErrorCodes.InvalidAllocation,
            Assert.Throws<ApiException>(() => SettlementMath.Settle([a, p1], [new(a.Id, 0m), new(p1.Id, 0m)], 2)).Code);
    }

    [Fact]
    public void A_settled_foreign_invoice_leaves_at_its_booked_base_and_the_difference_is_realized()
    {
        // USD 100 invoiced at 50 (5,000) and collected at 52 (5,200): a gain of 200 on a receivable.
        var invoice = Item(100m, 5000m);
        var receipt = Item(-100m, -5200m);
        var result = SettlementMath.Settle([invoice, receipt], [new(invoice.Id, 100m), new(receipt.Id, 100m)], 2);
        Assert.Equal(5000m, result.Lines.Single(l => l.EntryId == invoice.Id).AmountBase);
        Assert.Equal(-5200m, result.Lines.Single(l => l.EntryId == receipt.Id).AmountBase);
        var delta = Assert.Single(result.Deltas);
        Assert.Equal(0m, delta.Amount);
        Assert.Equal(200m, delta.AmountBase);
        Assert.Equal(SettlementMath.RealizedFor(100m, 50m, 52m, PartnerRole.Customer, 2).Difference, result.FxDifference);
        Assert.Equal(200m, result.FxDifference);

        // A vendor bill of USD 100 at 50 paid at 52 is a loss of 200.
        var bill = Item(-100m, -5000m);
        var payment = Item(100m, 5200m);
        var vendor = SettlementMath.Settle([bill, payment], [new(bill.Id, 100m), new(payment.Id, 100m)], 2);
        Assert.Equal(-200m, vendor.FxDifference);
        Assert.Equal(SettlementMath.RealizedFor(100m, 50m, 52m, PartnerRole.Vendor, 2).Difference, vendor.FxDifference);
    }

    [Fact]
    public void A_partial_foreign_settlement_takes_base_in_proportion()
    {
        // USD 40 of a USD 100 invoice at 50 is paid at 52: the invoice gives 2,000 of its 5,000, the payment all its 2,080.
        var invoice = Item(100m, 5000m);
        var receipt = Item(-40m, -2080m);
        var result = SettlementMath.Settle([invoice, receipt], [new(invoice.Id, 40m), new(receipt.Id, 40m)], 2);
        Assert.Equal(2000m, result.Lines.Single(l => l.EntryId == invoice.Id).AmountBase);
        Assert.Equal(80m, result.FxDifference);
        Assert.Equal(FxMath.Realized(40m, 50m, 52m, FxExposure.Asset).Difference, result.FxDifference);

        // A third of 100.00 rounds to 33.33; settling the rest later takes exactly the 66.67 left.
        var odd = Item(3m, 100m);
        var one = Item(-1m, -33.33m);
        var third = SettlementMath.Settle([odd, one], [new(odd.Id, 1m), new(one.Id, 1m)], 2);
        Assert.Equal(33.33m, third.Lines.Single(l => l.EntryId == odd.Id).AmountBase);
        Assert.Equal(0m, third.FxDifference);
        var rest = odd with { Remaining = 2m, RemainingBase = 66.67m };
        var two = Item(-2m, -66.67m);
        Assert.Equal(66.67m, SettlementMath.Settle([rest, two], [new(rest.Id, 2m), new(two.Id, 2m)], 2).Lines.Single(l => l.EntryId == rest.Id).AmountBase);
    }

    [Fact]
    public void An_advance_applied_to_an_invoice_moves_the_amount_between_control_accounts()
    {
        var invoice = Item(1140m, 1140m);
        var advance = Item(-1000m, -1000m, Advances);
        var result = SettlementMath.Settle([invoice, advance], [new(invoice.Id, 1000m), new(advance.Id, 1000m)], 2);
        Assert.Equal(0m, result.FxDifference);
        Assert.Equal(-1000m, result.Deltas.Single(d => d.AccountId == Receivable).AmountBase);
        Assert.Equal(1000m, result.Deltas.Single(d => d.AccountId == Advances).AmountBase);
        var lines = SettlementMath.ControlLines(result.Deltas);
        Assert.Equal(1000m, lines.Single(l => l.AccountId == Receivable).Credit);
        Assert.Equal(1000m, lines.Single(l => l.AccountId == Advances).DebitBase);
        Assert.Equal(lines.Sum(l => l.DebitBase), lines.Sum(l => l.CreditBase));
    }

    [Fact]
    public void A_delta_whose_amount_and_base_point_opposite_ways_posts_on_two_lines()
    {
        var lines = SettlementMath.ControlLines([new AccountDelta(Receivable, -10m, 400m)]);
        Assert.Equal(2, lines.Count);
        Assert.Contains(lines, l => l is { Credit: 10m, CreditBase: 0m, DebitBase: 0m });
        Assert.Contains(lines, l => l is { Debit: 0m, Credit: 0m, DebitBase: 400m });
    }

    // --------------------------------------------------------------------------------------------
    // Oldest first
    // --------------------------------------------------------------------------------------------

    [Fact]
    public void Automatic_matching_pays_the_oldest_due_invoices_first()
    {
        var march = Item(300m, 300m, due: "2026-03-10", date: "2026-02-08", number: 3);
        var january = Item(500m, 500m, due: "2026-01-10", date: "2026-01-01", number: 1);
        var february = Item(400m, 400m, due: "2026-02-10", date: "2026-01-11", number: 2);
        var receipt = Item(-700m, -700m, due: "2026-02-20", date: "2026-02-20", number: 4);
        var matches = AutoMatch.Suggest([march, january, february, receipt], receipt.Id);
        Assert.Equal([(january.Id, 500m), (february.Id, 200m)], matches.Select(m => (m.DebitEntryId, m.Amount)));
        Assert.All(matches, m => Assert.Equal(receipt.Id, m.CreditEntryId));

        var allocations = AutoMatch.Allocations(matches);
        Assert.Equal(700m, allocations.Single(a => a.EntryId == receipt.Id).Amount);

        // Without a focus every open credit goes to the oldest open debits.
        var credit = Item(-100m, -100m, due: "2026-01-05", date: "2026-01-05", number: 5);
        var all = AutoMatch.Suggest([march, january, february, receipt, credit]);
        Assert.Equal(800m, all.Sum(m => m.Amount));
        Assert.Equal((january.Id, credit.Id, 100m), (all[0].DebitEntryId, all[0].CreditEntryId, all[0].Amount));
    }

    // --------------------------------------------------------------------------------------------
    // Aging
    // --------------------------------------------------------------------------------------------

    [Theory]
    [InlineData("2026-11-23", AgingBucket.NotDue)]
    [InlineData("2026-11-22", AgingBucket.Days0To30)]
    [InlineData("2026-10-23", AgingBucket.Days0To30)]
    [InlineData("2026-10-22", AgingBucket.Days31To60)]
    [InlineData("2026-09-23", AgingBucket.Days31To60)]
    [InlineData("2026-09-22", AgingBucket.Days61To90)]
    [InlineData("2026-08-24", AgingBucket.Days61To90)]
    [InlineData("2026-08-23", AgingBucket.Over90)]
    [InlineData("2025-01-01", AgingBucket.Over90)]
    public void Aging_buckets_count_days_past_the_due_date(string due, AgingBucket bucket) =>
        Assert.Equal(bucket, Aging.Bucket(DateOnly.Parse(due), new DateOnly(2026, 11, 22)));

    // --------------------------------------------------------------------------------------------
    // Tax numbers, national IDs, phones
    // --------------------------------------------------------------------------------------------

    [Theory]
    [InlineData("EG", PartnerType.Business, "123456789", true)]
    [InlineData("EG", PartnerType.Business, "123-456-789", true)]
    [InlineData("EG", PartnerType.Business, "١٢٣٤٥٦٧٨٩", true)]
    [InlineData("EG", PartnerType.Business, "12345678", false)]
    [InlineData("EG", PartnerType.Business, "1234567890", false)]
    [InlineData("EG", PartnerType.Business, "12345678A", false)]
    [InlineData("SA", PartnerType.Business, "300000000000003", true)]
    [InlineData("SA", PartnerType.Business, "310122393500003", true)]
    [InlineData("SA", PartnerType.Business, "300000000000001", false)]
    [InlineData("SA", PartnerType.Business, "100000000000003", false)]
    [InlineData("SA", PartnerType.Business, "30000000000003", false)]
    [InlineData("SA", PartnerType.Foreign, "anything goes", true)]
    [InlineData("AE", PartnerType.Business, "100000000000003", true)]
    public void Tax_numbers_follow_the_country_format(string country, PartnerType type, string taxNumber, bool valid) =>
        Assert.Equal(valid, TaxIds.Check(country, type, taxNumber, null, null).Count == 0);

    [Theory]
    [InlineData("EG", "29001011234567", true)] // born 1990-01-01
    [InlineData("EG", "30402291234567", true)] // born 2004-02-29
    [InlineData("EG", "30302291234567", false)] // 2003-02-29 does not exist
    [InlineData("EG", "29013011234567", false)] // month 13
    [InlineData("EG", "19001011234567", false)] // century digit must be 2 or 3
    [InlineData("EG", "2900101123456", false)]
    [InlineData("SA", "1012345678", true)]
    [InlineData("SA", "2512345678", true)]
    [InlineData("SA", "3012345678", false)]
    [InlineData("SA", "101234567", false)]
    public void National_ids_follow_the_country_format(string country, string id, bool valid) =>
        Assert.Equal(valid, TaxIds.Check(country, PartnerType.Person, null, id, null).Count == 0);

    [Fact]
    public void Saudi_commercial_registrations_have_ten_digits()
    {
        Assert.Empty(TaxIds.Check("SA", PartnerType.Business, null, null, "1010123456"));
        Assert.Equal(PartnersErrorCodes.InvalidCommercialRegistration, Assert.Single(TaxIds.Check("SA", PartnerType.Business, null, null, "10101234")).Code);
        Assert.Equal("123456789", TaxIds.Normalize("123 456 789", "EG", PartnerType.Business));
        Assert.Equal("GB123456789", TaxIds.Normalize(" gb123456789 ", "GB", PartnerType.Foreign));
    }

    [Theory]
    [InlineData("01012345678")]
    [InlineData("+20 101 234 5678")]
    [InlineData("00201012345678")]
    [InlineData("٠١٠١٢٣٤٥٦٧٨")]
    public void Phone_numbers_in_any_format_share_one_key(string phone) => Assert.Equal("1012345678", PhoneKeys.Normalize(phone));

    [Fact]
    public void Saudi_phones_drop_the_country_code_too()
    {
        Assert.Equal("501234567", PhoneKeys.Normalize("+966 50 123 4567"));
        Assert.Equal("501234567", PhoneKeys.Normalize("0501234567"));
        Assert.Null(PhoneKeys.Normalize("123"));
        Assert.Null(PhoneKeys.Normalize("call me"));
    }

    [Theory]
    [InlineData(PartnerRole.Customer, PartnerEntryKind.Invoice, true)]
    [InlineData(PartnerRole.Customer, PartnerEntryKind.DebitNote, true)]
    [InlineData(PartnerRole.Customer, PartnerEntryKind.Refund, true)]
    [InlineData(PartnerRole.Customer, PartnerEntryKind.CreditNote, false)]
    [InlineData(PartnerRole.Customer, PartnerEntryKind.Payment, false)]
    [InlineData(PartnerRole.Customer, PartnerEntryKind.Advance, false)]
    [InlineData(PartnerRole.Vendor, PartnerEntryKind.Invoice, false)]
    [InlineData(PartnerRole.Vendor, PartnerEntryKind.Refund, false)]
    [InlineData(PartnerRole.Vendor, PartnerEntryKind.Payment, true)]
    [InlineData(PartnerRole.Vendor, PartnerEntryKind.CreditNote, true)]
    [InlineData(PartnerRole.Vendor, PartnerEntryKind.DebitNote, true)]
    [InlineData(PartnerRole.Vendor, PartnerEntryKind.Advance, true)]
    public void Each_kind_posts_one_way_on_each_ledger(PartnerRole role, PartnerEntryKind kind, bool debit)
    {
        Assert.Equal(debit, PartnerEntryKinds.IsDebit(role, kind));
        Assert.Equal(kind == PartnerEntryKind.Advance
            ? role == PartnerRole.Customer ? PostingPurposes.CustomerAdvances : PostingPurposes.VendorAdvances
            : role == PartnerRole.Customer ? PostingPurposes.Receivable : PostingPurposes.Payable, PartnerEntryKinds.Purpose(role, kind));
    }
}
