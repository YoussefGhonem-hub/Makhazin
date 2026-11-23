using System.Text;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Treasury.Application;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Workspace.Application;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

/// <summary>P7 rules: the cheque state machine and its entries, reconciliation matching, CSV reading, custody settlement and transfer FX.</summary>
public sealed class TreasuryRulesTests
{
    private static readonly DateOnly Day = new(2026, 11, 10);

    // --------------------------------------------------------------------------------------------
    // The cheque state machine
    // --------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(IncomingChequeStatus.InSafe, IncomingChequeAction.Deposit, IncomingChequeStatus.Deposited)]
    [InlineData(IncomingChequeStatus.Deposited, IncomingChequeAction.Collect, IncomingChequeStatus.Collected)]
    [InlineData(IncomingChequeStatus.Deposited, IncomingChequeAction.Bounce, IncomingChequeStatus.Bounced)]
    [InlineData(IncomingChequeStatus.InSafe, IncomingChequeAction.Cancel, IncomingChequeStatus.Cancelled)]
    public void An_incoming_cheque_moves_from_the_safe_to_collection_and_then_to_collected_or_bounced(IncomingChequeStatus from, IncomingChequeAction action,
        IncomingChequeStatus to)
    {
        Assert.Equal(to, ChequeRules.Next(from, action));
        Assert.True(ChequeRules.CanApply(from, action));
    }

    [Theory]
    [InlineData(IncomingChequeStatus.InSafe, IncomingChequeAction.Collect)]
    [InlineData(IncomingChequeStatus.InSafe, IncomingChequeAction.Bounce)]
    [InlineData(IncomingChequeStatus.Deposited, IncomingChequeAction.Deposit)]
    [InlineData(IncomingChequeStatus.Deposited, IncomingChequeAction.Cancel)]
    [InlineData(IncomingChequeStatus.Collected, IncomingChequeAction.Bounce)]
    [InlineData(IncomingChequeStatus.Collected, IncomingChequeAction.Deposit)]
    [InlineData(IncomingChequeStatus.Bounced, IncomingChequeAction.Collect)]
    [InlineData(IncomingChequeStatus.Bounced, IncomingChequeAction.Deposit)]
    [InlineData(IncomingChequeStatus.Cancelled, IncomingChequeAction.Deposit)]
    public void Any_other_incoming_move_is_refused(IncomingChequeStatus from, IncomingChequeAction action)
    {
        var e = Assert.Throws<ApiException>(() => ChequeRules.Next(from, action));
        Assert.Equal(TreasuryErrorCodes.InvalidChequeTransition, e.Code);
        Assert.Equal(409, e.Status);
        Assert.False(ChequeRules.CanApply(from, action));
    }

    [Theory]
    [InlineData(OutgoingChequeStatus.Issued, OutgoingChequeAction.Clear, OutgoingChequeStatus.Cleared)]
    [InlineData(OutgoingChequeStatus.Issued, OutgoingChequeAction.Cancel, OutgoingChequeStatus.Cancelled)]
    public void An_outgoing_cheque_is_cleared_or_cancelled_once_issued(OutgoingChequeStatus from, OutgoingChequeAction action, OutgoingChequeStatus to) =>
        Assert.Equal(to, ChequeRules.Next(from, action));

    [Theory]
    [InlineData(OutgoingChequeStatus.Cleared, OutgoingChequeAction.Cancel)]
    [InlineData(OutgoingChequeStatus.Cleared, OutgoingChequeAction.Clear)]
    [InlineData(OutgoingChequeStatus.Cancelled, OutgoingChequeAction.Clear)]
    [InlineData(OutgoingChequeStatus.Cancelled, OutgoingChequeAction.Cancel)]
    public void A_cleared_or_cancelled_cheque_does_not_move_again(OutgoingChequeStatus from, OutgoingChequeAction action) =>
        Assert.Equal(TreasuryErrorCodes.InvalidChequeTransition, Assert.Throws<ApiException>(() => ChequeRules.Next(from, action)).Code);

    [Fact]
    public void Every_step_posts_the_entry_of_the_accounting_table()
    {
        Assert.Equal(new ChequeEntryRule(ChequeLeg.ChequesUnderCollection, ChequeLeg.NotesReceivable, ChequeSteps.Deposited), ChequeRules.Entry(IncomingChequeAction.Deposit));
        Assert.Equal(new ChequeEntryRule(ChequeLeg.Bank, ChequeLeg.ChequesUnderCollection, ChequeSteps.Collected), ChequeRules.Entry(IncomingChequeAction.Collect));
        Assert.Equal(new ChequeEntryRule(ChequeLeg.Counterpart, ChequeLeg.ChequesUnderCollection, ChequeSteps.Bounced), ChequeRules.Entry(IncomingChequeAction.Bounce));
        Assert.Null(ChequeRules.Entry(IncomingChequeAction.Cancel)); // the receipt's own reversal takes it off notes receivable
        Assert.Equal(new ChequeEntryRule(ChequeLeg.NotesPayable, ChequeLeg.Bank, ChequeSteps.Cleared), ChequeRules.Entry(OutgoingChequeAction.Clear));
        Assert.Equal(new ChequeEntryRule(ChequeLeg.NotesPayable, ChequeLeg.Counterpart, ChequeSteps.Cancelled), ChequeRules.Entry(OutgoingChequeAction.Cancel));
    }

    [Fact]
    public void A_cheque_stands_in_the_safe_then_under_collection_until_it_is_collected_or_bounced()
    {
        var received = new DateOnly(2026, 11, 1);
        var deposited = new DateOnly(2026, 11, 5);
        var collected = new DateOnly(2026, 11, 9);
        Assert.Null(ChequeRules.StatusOn(new DateOnly(2026, 10, 31), received, deposited, collected));
        Assert.Equal(IncomingChequeStatus.InSafe, ChequeRules.StatusOn(new DateOnly(2026, 11, 4), received, deposited, collected));
        Assert.Equal(IncomingChequeStatus.Deposited, ChequeRules.StatusOn(new DateOnly(2026, 11, 8), received, deposited, collected));
        Assert.Null(ChequeRules.StatusOn(collected, received, deposited, collected));
        Assert.True(ChequeRules.OutstandingOn(new DateOnly(2026, 11, 30), received, null));
        Assert.False(ChequeRules.OutstandingOn(new DateOnly(2026, 11, 30), received, new DateOnly(2026, 11, 20)));
    }

    // --------------------------------------------------------------------------------------------
    // Vouchers
    // --------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(TreasuryDirection.Receipt, PartnerRole.Customer, false, PartnerEntryKind.Payment)]
    [InlineData(TreasuryDirection.Receipt, PartnerRole.Customer, true, PartnerEntryKind.Advance)]
    [InlineData(TreasuryDirection.Receipt, PartnerRole.Vendor, false, PartnerEntryKind.Refund)]
    [InlineData(TreasuryDirection.Payment, PartnerRole.Vendor, false, PartnerEntryKind.Payment)]
    [InlineData(TreasuryDirection.Payment, PartnerRole.Vendor, true, PartnerEntryKind.Advance)]
    [InlineData(TreasuryDirection.Payment, PartnerRole.Customer, false, PartnerEntryKind.Refund)]
    public void A_partner_line_gets_the_item_kind_that_posts_on_the_right_side(TreasuryDirection direction, PartnerRole role, bool advance, PartnerEntryKind kind)
    {
        Assert.Equal(kind, VoucherService.EntryKind(direction, role, advance));
        // A receipt credits the partner; a payment debits it (ADR 0007's sign rules).
        Assert.Equal(direction == TreasuryDirection.Payment, PartnerEntryKinds.IsDebit(role, kind));
    }

    [Theory]
    [InlineData(TreasuryDirection.Receipt, PartnerRole.Vendor)]
    [InlineData(TreasuryDirection.Payment, PartnerRole.Customer)]
    public void An_advance_the_wrong_way_round_is_not_a_line(TreasuryDirection direction, PartnerRole role) =>
        Assert.Null(VoucherService.EntryKind(direction, role, true));

    [Fact]
    public void The_account_side_is_in_the_accounts_own_currency()
    {
        Assert.Equal((100m, 50m), VoucherMath.AccountSide(100m, 5_000m, 50m, "USD", "USD", "EGP", null));
        // A dollar invoice paid from a pound box: the box gives the base amount.
        Assert.Equal((5_000m, 1m), VoucherMath.AccountSide(100m, 5_000m, 50m, "USD", "EGP", "EGP", null));
        // A pound voucher from a riyal box: the riyals given, at the rate they imply.
        Assert.Equal((380m, 13.15789474m), VoucherMath.AccountSide(5_000m, 5_000m, 1m, "EGP", "SAR", "EGP", 380m));
        Assert.Throws<ApiException>(() => VoucherMath.AccountSide(5_000m, 5_000m, 1m, "EGP", "SAR", "EGP", null));
    }

    [Fact]
    public void Cheque_base_amounts_add_up_to_the_voucher_exactly()
    {
        var bases = TreasuryPostingService.SplitBase([333.33m, 333.33m, 333.34m], 16_666.67m, 1_000m, 2);
        Assert.Equal(16_666.67m, bases.Sum());
        Assert.Equal(5_555.50m, bases[0]);
        Assert.Equal(5_555.67m, bases[2]); // the last cheque takes the rounding
    }

    // --------------------------------------------------------------------------------------------
    // Transfers in two currencies
    // --------------------------------------------------------------------------------------------

    [Fact]
    public void A_transfer_in_one_currency_moves_the_same_amount_at_the_same_rate()
    {
        var t = TransferMath.Compute(1_000m, 48m, "USD", null, 48m, "USD", 2, 2);
        Assert.Equal(1_000m, t.ToAmount);
        Assert.Equal(48_000m, t.AmountBase);
        Assert.Equal(48_000m, t.ToAmountBase);
        Assert.Equal(0m, t.Difference);
        Assert.Throws<ApiException>(() => TransferMath.Compute(1_000m, 48m, "USD", 999m, 48m, "USD", 2, 2));
    }

    [Theory]
    [InlineData(9_800, 200, 50, 200)] // bought 200 dollars worth 10,000 for 9,800: a gain
    [InlineData(10_100, 200, 50, -100)] // paid 10,100: a loss
    public void Buying_another_currency_books_each_side_at_its_own_rate_and_the_difference_as_realized_fx(decimal pounds, decimal dollars, decimal rate, decimal difference)
    {
        var t = TransferMath.Compute(pounds, 1m, "EGP", dollars, rate, "USD", 2, 2);
        Assert.Equal(pounds, t.AmountBase);
        Assert.Equal(dollars * rate, t.ToAmountBase);
        Assert.Equal(difference, t.Difference);
    }

    [Fact]
    public void Without_the_amount_received_it_is_converted_through_base_at_the_two_rates()
    {
        var t = TransferMath.Compute(1_000m, 50m, "USD", null, 13.5m, "SAR", 2, 2);
        Assert.Equal(3_703.70m, t.ToAmount);
        Assert.Equal(50_000m, t.AmountBase);
        Assert.Equal(49_999.95m, t.ToAmountBase);
        Assert.Equal(-0.05m, t.Difference);
        Assert.Throws<ApiException>(() => TransferMath.Compute(0m, 1m, "EGP", null, 1m, "EGP", 2, 2));
    }

    // --------------------------------------------------------------------------------------------
    // Custody settlement
    // --------------------------------------------------------------------------------------------

    [Fact]
    public void A_settlement_takes_the_expenses_and_the_cash_given_back_off_the_custody()
    {
        var r = CustodyMath.Settle(open: 2_000m, expenses: 1_200m, returned: 800m, reimbursed: 0m);
        Assert.Equal(2_000m, r.CustodyCredit);
        Assert.Equal(0m, r.Remaining);
        var partial = CustodyMath.Settle(2_000m, 500m, 0m, 0m);
        Assert.Equal(1_500m, partial.Remaining);
    }

    [Fact]
    public void Expenses_above_the_custody_are_reimbursed_and_close_it()
    {
        Assert.Equal((0m, 200m), CustodyMath.Close(500m, 700m));
        Assert.Equal((300m, 0m), CustodyMath.Close(500m, 200m));
        var r = CustodyMath.Settle(500m, 700m, 0m, 200m);
        Assert.Equal(500m, r.CustodyCredit);
        Assert.Equal(0m, r.Remaining);
    }

    [Theory]
    [InlineData(100, 50, 100, 0, TreasuryErrorCodes.CustodyExceeded)] // more than is open
    [InlineData(100, 50, 10, 10, TreasuryErrorCodes.InvalidCustodySettlement)] // cash both ways
    [InlineData(500, 700, 0, 300, TreasuryErrorCodes.InvalidCustodySettlement)] // a reimbursement that does not close the custody
    [InlineData(500, 700, 0, 100, TreasuryErrorCodes.CustodyExceeded)] // too small a reimbursement takes more than is open
    [InlineData(100, 0, 0, 0, TreasuryErrorCodes.InvalidCustodySettlement)] // nothing settled
    [InlineData(100, -5, 0, 0, TreasuryErrorCodes.InvalidCustodySettlement)] // negative
    public void A_settlement_never_takes_more_than_is_open_or_moves_cash_both_ways(decimal open, decimal expenses, decimal returned, decimal reimbursed, string code) =>
        Assert.Equal(code, Assert.Throws<ApiException>(() => CustodyMath.Settle(open, expenses, returned, reimbursed)).Code);

    [Fact]
    public void The_oldest_open_advance_is_found_first_in_first_out()
    {
        var entries = new (DateOnly, decimal)[] { (Day, 1_000m), (Day.AddDays(5), 500m), (Day.AddDays(7), -1_200m) };
        Assert.Equal(Day.AddDays(5), CustodyMath.OldestOpenAdvance(entries));
        Assert.Null(CustodyMath.OldestOpenAdvance([(Day, 1_000m), (Day.AddDays(1), -1_000m)]));
        Assert.Equal(Day, CustodyMath.OldestOpenAdvance([(Day, 1_000m), (Day.AddDays(1), -999m)]));
    }

    // --------------------------------------------------------------------------------------------
    // Reconciliation matching
    // --------------------------------------------------------------------------------------------

    private static StatementItem S(decimal amount, int day, string? reference = null, string? description = null) =>
        new(Guid.NewGuid(), Day.AddDays(day), amount, reference, description);

    private static BookItem B(decimal amount, int day, string? reference = null, string? number = null) =>
        new(Guid.NewGuid(), Day.AddDays(day), amount, reference, number, null);

    [Fact]
    public void Same_amount_within_the_date_window_is_suggested_and_outside_it_is_not()
    {
        var s = new[] { S(3_000m, 0), S(-1_200m, 1), S(500m, 0) };
        var b = new[] { B(3_000m, 0), B(-1_200m, 0), B(500m, 10) };
        var matches = MatchingRules.Suggest(s, b);
        Assert.Equal(2, matches.Count);
        Assert.Contains(matches, m => m.StatementLineId == s[0].Id && m.BookLineId == b[0].Id && m.DayGap == 0);
        Assert.Contains(matches, m => m.StatementLineId == s[1].Id && m.BookLineId == b[1].Id && m.DayGap == 1 && m.Rule == MatchRule.AmountAndDate);
        Assert.Single(MatchingRules.Suggest(s, b, new MatchOptions(DateWindowDays: 0)));
        Assert.Equal(3, MatchingRules.Suggest(s, b, new MatchOptions(DateWindowDays: 10)).Count);
    }

    [Fact]
    public void The_sign_must_match_a_deposit_never_matches_a_payment()
    {
        Assert.Empty(MatchingRules.Suggest([S(1_000m, 0)], [B(-1_000m, 0)]));
        Assert.Empty(MatchingRules.Suggest([S(1_000m, 0)], [B(1_000.01m, 0)]));
    }

    [Fact]
    public void A_reference_found_in_the_statement_wins_over_dates_and_reaches_further()
    {
        var cheque = B(4_000m, 0, reference: "100234", number: "RV-2026-00012");
        var other = B(4_000m, 12);
        var line = S(4_000m, 12, description: "إيداع شيك رقم ١٠٠٢٣٤");
        var match = Assert.Single(MatchingRules.Suggest([line], [other, cheque]));
        Assert.Equal(cheque.Id, match.BookLineId);
        Assert.Equal(MatchRule.AmountAndReference, match.Rule);

        // The voucher number written as the statement reference also matches.
        var byNumber = Assert.Single(MatchingRules.Suggest([S(250m, 20, reference: "RV-2026-00012")], [B(250m, 0, number: "RV-2026-00012")]));
        Assert.Equal(MatchRule.AmountAndReference, byNumber.Rule);
        Assert.Empty(MatchingRules.Suggest([S(250m, 40, reference: "RV-2026-00012")], [B(250m, 0, number: "RV-2026-00012")]));
    }

    [Fact]
    public void Two_equal_amounts_on_one_day_are_left_to_the_user_unless_a_reference_tells_them_apart()
    {
        var s = new[] { S(500m, 0), S(500m, 0) };
        var b = new[] { B(500m, 0), B(500m, 0) };
        Assert.Empty(MatchingRules.Suggest(s, b));

        var withRef = new[] { S(500m, 0, "INV-0001"), S(500m, 0, "INV-0002") };
        var books = new[] { B(500m, 0, "INV-0002"), B(500m, 0, "INV-0001") };
        var matches = MatchingRules.Suggest(withRef, books);
        Assert.Equal(2, matches.Count);
        Assert.Contains(matches, m => m.StatementLineId == withRef[0].Id && m.BookLineId == books[1].Id);
        Assert.Contains(matches, m => m.StatementLineId == withRef[1].Id && m.BookLineId == books[0].Id);
    }

    [Fact]
    public void Each_line_is_matched_once_and_the_closest_date_wins()
    {
        var s = new[] { S(700m, 0) };
        var b = new[] { B(700m, 2), B(700m, 1) };
        var match = Assert.Single(MatchingRules.Suggest(s, b));
        Assert.Equal(b[1].Id, match.BookLineId);
        Assert.Equal("CHQ100234", MatchingRules.Compact(" chq-100 234 "));
        Assert.Equal("100234", MatchingRules.Compact("١٠٠٢٣٤"));
    }

    [Fact]
    public void A_reconciliation_agrees_when_the_unmatched_lines_explain_the_difference()
    {
        // Statement 1,815; books 2,475; interest 40 not booked yet; a 700 deposit the bank has not shown yet.
        var r = ReconciliationMath.Compute(1_815m, 2_475m, 40m, 700m);
        Assert.Equal(2_515m, r.AdjustedStatement);
        Assert.Equal(2_515m, r.AdjustedBook);
        Assert.Equal(0m, r.Difference);
        Assert.Equal(-15m, ReconciliationMath.Compute(1_800m, 2_475m, 40m, 700m).Difference);
    }

    // --------------------------------------------------------------------------------------------
    // CSV import
    // --------------------------------------------------------------------------------------------

    [Fact]
    public void Commas_and_semicolons_are_both_read_and_the_header_decides()
    {
        var comma = CsvReader.Parse(Encoding.UTF8.GetBytes("Date,Amount,Note\n2026-11-01,100.50,a;b\n"));
        Assert.Equal(',', comma.Separator);
        Assert.Equal(["2026-11-01", "100.50", "a;b"], comma.Records[1]);
        var semicolon = CsvReader.Parse(Encoding.UTF8.GetBytes("Date;Amount;Note\r\n2026-11-01;1,234.50;a,b\r\n"));
        Assert.Equal(';', semicolon.Separator);
        Assert.Equal(["2026-11-01", "1,234.50", "a,b"], semicolon.Records[1]);
        Assert.Equal('\t', CsvReader.Parse(Encoding.UTF8.GetBytes("a\tb\tc\n1\t2\t3")).Separator);
    }

    [Fact]
    public void A_byte_order_mark_is_dropped_and_arabic_text_survives()
    {
        var bytes = Encoding.UTF8.GetPreamble().Concat(Encoding.UTF8.GetBytes("التاريخ;البيان\n٠٢/١١/٢٠٢٦;إيداع نقدي من فرع الإسكندرية\n")).ToArray();
        var table = CsvReader.Parse(bytes);
        Assert.Equal("التاريخ", table.Records[0][0]);
        Assert.Equal("إيداع نقدي من فرع الإسكندرية", table.Records[1][1]);
        Assert.Equal(2, table.Records.Count);
        Assert.Equal("2026-11-02", ImportValues.FromText(table.Records[1][0], ImportColumnType.Date));
        Assert.Equal("نص", CsvReader.Parse(Encoding.Unicode.GetPreamble().Concat(Encoding.Unicode.GetBytes("نص\n")).ToArray()).Records[0][0]);
    }

    [Fact]
    public void Quoted_fields_hold_separators_quotes_and_line_breaks()
    {
        var csv = "Ref,Description,Amount\r\n"
                  + "\"A-1\",\"تحويل; \"\"عاجل\"\", فرع 2\",\"1,000.00\"\r\n"
                  + "A-2,\"line one\nline two\",5\r\n"
                  + "\r\n"
                  + "A-3,,\r\n";
        var table = CsvReader.Parse(Encoding.UTF8.GetBytes(csv));
        Assert.Equal(4, table.Records.Count);
        Assert.Equal(["A-1", "تحويل; \"عاجل\", فرع 2", "1,000.00"], table.Records[1]);
        Assert.Equal("line one\nline two", table.Records[2][1]);
        Assert.Equal(["A-3", "", ""], table.Records[3]);
        Assert.Equal(["x", "y"], CsvReader.Parse(Encoding.UTF8.GetBytes("h1,h2\n  \"x\",y")).Records[1]);
        Assert.Equal("5\" screen", CsvReader.Parse(Encoding.UTF8.GetBytes("a\n5\" screen")).Records[1][0]);
    }

    [Fact]
    public void A_file_that_is_not_utf8_is_refused() =>
        Assert.Throws<FormatException>(() => CsvReader.Parse([0x44, 0x61, 0xE1, 0x2C, 0xFF, 0x0A]));

    [Theory]
    [InlineData("02/11/2026", "2026-11-02")]
    [InlineData("2/1/2026", "2026-01-02")]
    [InlineData("2026-11-02", "2026-11-02")]
    [InlineData("2026/11/02", "2026-11-02")]
    [InlineData("02-11-2026", "2026-11-02")]
    [InlineData("02.11.2026", "2026-11-02")]
    [InlineData("02-Nov-2026", "2026-11-02")]
    [InlineData("02/11/2026 14:30", "2026-11-02")]
    [InlineData("٠٢/١١/٢٠٢٦", "2026-11-02")]
    public void Dates_are_read_day_first(string text, string iso) => Assert.Equal(iso, ImportValues.FromText(text, ImportColumnType.Date));

    [Theory]
    [InlineData("1,234.50", "1,234.50")]
    [InlineData("(250.00)", "-250.00")]
    [InlineData("250.00-", "-250.00")]
    [InlineData("١٬٢٣٤٫٥٠", "1,234.50")]
    [InlineData(" 1 000 ", "1000")]
    public void Numbers_take_arabic_digits_and_bank_style_negatives(string text, string normalized)
    {
        Assert.Equal(normalized, ImportValues.FromText(text, ImportColumnType.Number));
        Assert.NotNull(new ImportRow(1, new Dictionary<string, string?> { ["n"] = normalized }).Number("n"));
    }

    [Fact]
    public void Blank_values_are_missing_and_text_is_trimmed()
    {
        Assert.Null(ImportValues.FromText("   ", ImportColumnType.Text));
        Assert.Equal("نص", ImportValues.FromText("  نص ", ImportColumnType.Text));
    }
}
