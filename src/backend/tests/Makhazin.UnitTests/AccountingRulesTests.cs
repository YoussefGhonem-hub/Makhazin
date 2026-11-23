using Makhazin.Modules.Accounting.Application;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

/// <summary>P5 accounting rules: posting-setup resolution, balance checks, cost-center splits, FX, year-end close, calendars.</summary>
public sealed class PostingSetupResolutionTests
{
    private static readonly Guid Company = Guid.NewGuid();
    private static readonly Guid Retail = Guid.NewGuid();
    private static readonly Guid Wholesale = Guid.NewGuid();
    private static readonly Guid Electronics = Guid.NewGuid();
    private static readonly Guid Food = Guid.NewGuid();
    private static readonly Guid DefaultSales = Guid.NewGuid();
    private static readonly Guid ElectronicsSales = Guid.NewGuid();
    private static readonly Guid WholesaleSales = Guid.NewGuid();
    private static readonly Guid ElectronicsWholesaleSales = Guid.NewGuid();
    private static readonly Guid Receivable = Guid.NewGuid();

    private static PostingSetupRule Rule(string purpose, Guid account, Guid? item = null, Guid? partner = null) =>
        new() { CompanyId = Company, Purpose = purpose, AccountId = account, ItemGroupId = item, PartnerGroupId = partner };

    private static readonly PostingSetupRule[] Rules =
    [
        Rule(PostingPurposes.Sales, DefaultSales),
        Rule(PostingPurposes.Sales, ElectronicsSales, item: Electronics),
        Rule(PostingPurposes.Sales, WholesaleSales, partner: Wholesale),
        Rule(PostingPurposes.Sales, ElectronicsWholesaleSales, item: Electronics, partner: Wholesale),
        Rule(PostingPurposes.Receivable, Receivable),
    ];

    [Fact]
    public void Item_group_and_partner_group_together_win()
    {
        Assert.Equal(ElectronicsWholesaleSales, PostingSetupResolver.Resolve(Rules, PostingPurposes.Sales, Electronics, Wholesale)!.AccountId);
    }

    [Fact]
    public void The_item_group_comes_before_the_partner_group()
    {
        Assert.Equal(ElectronicsSales, PostingSetupResolver.Resolve(Rules, PostingPurposes.Sales, Electronics, Retail)!.AccountId);
        Assert.Equal(ElectronicsSales, PostingSetupResolver.Resolve(Rules, PostingPurposes.Sales, Electronics, null)!.AccountId);
    }

    [Fact]
    public void The_partner_group_applies_when_the_item_group_has_no_rule()
    {
        Assert.Equal(WholesaleSales, PostingSetupResolver.Resolve(Rules, PostingPurposes.Sales, Food, Wholesale)!.AccountId);
        Assert.Equal(WholesaleSales, PostingSetupResolver.Resolve(Rules, PostingPurposes.Sales, null, Wholesale)!.AccountId);
    }

    [Fact]
    public void Anything_else_falls_back_to_the_company_default()
    {
        Assert.Equal(DefaultSales, PostingSetupResolver.Resolve(Rules, PostingPurposes.Sales, Food, Retail)!.AccountId);
        Assert.Equal(DefaultSales, PostingSetupResolver.Resolve(Rules, PostingPurposes.Sales, null, null)!.AccountId);
        Assert.Equal(Receivable, PostingSetupResolver.Resolve(Rules, PostingPurposes.Receivable, Electronics, Wholesale)!.AccountId);
    }

    [Fact]
    public void A_purpose_without_rules_resolves_to_nothing()
    {
        Assert.Null(PostingSetupResolver.Resolve(Rules, PostingPurposes.CostOfGoodsSold, Electronics, Wholesale));
        Assert.Null(PostingSetupResolver.Resolve([Rule(PostingPurposes.Sales, ElectronicsSales, item: Electronics)], PostingPurposes.Sales, Food, null));
    }
}

public sealed class BalanceCheckTests
{
    private static DraftLine Line(string currency, decimal debit, decimal credit, decimal debitBase, decimal creditBase, bool explicitBase = false) =>
        new() { AccountId = Guid.NewGuid(), BranchId = Guid.NewGuid(), CurrencyCode = currency, Debit = debit, Credit = credit, DebitBase = debitBase, CreditBase = creditBase,
            ExplicitBase = explicitBase };

    [Fact]
    public void A_balanced_entry_passes()
    {
        Balancing.Balance([Line("EGP", 100, 0, 100, 0), Line("EGP", 0, 60, 0, 60), Line("EGP", 0, 40, 0, 40)], 2);
    }

    [Fact]
    public void An_entry_unbalanced_in_base_is_rejected()
    {
        var e = Assert.Throws<ApiException>(() => Balancing.Balance([Line("EGP", 100, 0, 100, 0), Line("EGP", 0, 99, 0, 99)], 2));
        Assert.Equal(AccountingErrorCodes.Unbalanced, e.Code);
    }

    [Fact]
    public void One_currency_must_balance_in_that_currency_too()
    {
        // Balanced in base by explicit amounts, but not in USD.
        var e = Assert.Throws<ApiException>(() => Balancing.Balance([Line("USD", 100, 0, 5000, 0, true), Line("USD", 0, 90, 0, 5000, true)], 2));
        Assert.Equal(AccountingErrorCodes.Unbalanced, e.Code);
    }

    [Fact]
    public void Mixed_currencies_balance_in_base_only()
    {
        Balancing.Balance([Line("USD", 100, 0, 5000, 0), Line("EGP", 0, 5000, 0, 5000)], 2);
    }

    [Fact]
    public void A_rounding_residue_goes_to_the_largest_converted_line_on_the_short_side()
    {
        var small = Line("USD", 0, 0.40m, 0, 20.00m);
        var large = Line("USD", 0, 0.60m, 0, 30.01m);
        Balancing.Balance([Line("USD", 0.50m, 0, 25.01m, 0), Line("USD", 0.50m, 0, 25.01m, 0), small, large], 2);
        Assert.Equal(20.00m, small.CreditBase);
        Assert.Equal(30.02m, large.CreditBase);
    }

    [Fact]
    public void When_the_short_side_holds_only_explicit_base_amounts_the_residue_comes_off_the_long_side()
    {
        // A USD invoice of 1.00 at 50.01: the subledger fixes the receivable at 50.01, and the two sales lines of 0.50 round to 25.01 each.
        var receivable = Line("USD", 1.00m, 0, 50.01m, 0, explicitBase: true);
        var first = Line("USD", 0, 0.50m, 0, 25.01m);
        var second = Line("USD", 0, 0.50m, 0, 25.01m);
        Balancing.Balance([receivable, first, second], 2);
        Assert.Equal(50.01m, receivable.DebitBase);
        Assert.Equal(50.01m, first.CreditBase + second.CreditBase);
    }

    [Fact]
    public void A_residue_larger_than_rounding_is_still_rejected()
    {
        var e = Assert.Throws<ApiException>(() => Balancing.Balance([Line("USD", 1, 0, 51, 0), Line("USD", 0, 1, 0, 50)], 2));
        Assert.Equal(AccountingErrorCodes.Unbalanced, e.Code);
    }

    [Fact]
    public void Explicit_base_amounts_are_never_adjusted()
    {
        var e = Assert.Throws<ApiException>(() => Balancing.Balance([Line("USD", 1, 0, 50.01m, 0, true), Line("USD", 0, 1, 0, 50.00m, true)], 2));
        Assert.Equal(AccountingErrorCodes.Unbalanced, e.Code);
    }
}

public sealed class CostCenterSplitTests
{
    private static readonly Guid A = Guid.NewGuid();
    private static readonly Guid B = Guid.NewGuid();
    private static readonly Guid C = Guid.NewGuid();

    [Fact]
    public void Each_share_is_rounded_and_the_remainder_goes_to_the_last_line()
    {
        var parts = CostCenterSplitter.Split(100m, 0, 100m, 0, [new(A, 33.33m), new(B, 33.33m), new(C, 33.34m)], 2, 2);
        Assert.Equal(new[] { 33.33m, 33.33m, 33.34m }, parts.Select(p => p.Debit));

        var thirds = CostCenterSplitter.Split(0, 10m, 0, 487.53m, [new(A, 33.3333m), new(B, 33.3333m), new(C, 33.3334m)], 2, 2);
        Assert.Equal(new[] { 3.33m, 3.33m, 3.34m }, thirds.Select(p => p.Credit));
        Assert.Equal(new[] { 162.51m, 162.51m, 162.51m }, thirds.Select(p => p.CreditBase));
        Assert.Equal(487.53m, thirds.Sum(p => p.CreditBase));
        Assert.Equal(new[] { C }, thirds.Skip(2).Select(p => p.CostCenterId));
    }

    [Fact]
    public void The_parts_always_add_up_to_the_line()
    {
        var parts = CostCenterSplitter.Split(1000.01m, 0, 48_500.49m, 0, [new(A, 12.5m), new(B, 62.5m), new(C, 25m)], 2, 2);
        Assert.Equal(1000.01m, parts.Sum(p => p.Debit));
        Assert.Equal(48_500.49m, parts.Sum(p => p.DebitBase));
        Assert.Equal(125.00m, parts[0].Debit);
        Assert.Equal(250.00m, parts[2].Debit);
    }

    [Theory]
    [InlineData(50, 40)]
    [InlineData(100, 0)]
    [InlineData(-10, 110)]
    public void Shares_must_be_positive_and_add_up_to_100(decimal first, decimal second)
    {
        var e = Assert.Throws<ApiException>(() => CostCenterSplitter.Split(100m, 0, 100m, 0, [new(A, first), new(B, second)], 2, 2));
        Assert.Equal(AccountingErrorCodes.InvalidSplit, e.Code);
    }

    [Fact]
    public void A_cost_center_appears_once()
    {
        Assert.Throws<ApiException>(() => CostCenterSplitter.Split(100m, 0, 100m, 0, [new(A, 50), new(A, 50)], 2, 2));
    }
}

public sealed class FxTests
{
    private static readonly Guid Bank = Guid.NewGuid();
    private static readonly Guid Loan = Guid.NewGuid();
    private static readonly Guid Branch = Guid.NewGuid();
    private static readonly Guid Gain = Guid.NewGuid();
    private static readonly Guid Loss = Guid.NewGuid();

    [Fact]
    public void Revaluation_books_the_difference_between_the_closing_rate_and_the_carrying_amount()
    {
        var adjustments = FxRevaluation.Calculate(
        [
            new FxBalance(Bank, Branch, "USD", 1000m, 50_000m),       // worth 52,000 now: a gain
            new FxBalance(Loan, Branch, "USD", -2000m, -100_000m),    // owes 104,000 now: a loss
            new FxBalance(Guid.NewGuid(), Branch, "EUR", 100m, 5_500m), // unchanged
        ], new Dictionary<string, decimal> { ["USD"] = 52m, ["EUR"] = 55m }, 2);

        Assert.Equal(2, adjustments.Count);
        Assert.Equal(2000m, adjustments.Single(a => a.AccountId == Bank).Difference);
        Assert.Equal(-4000m, adjustments.Single(a => a.AccountId == Loan).Difference);
        Assert.Equal(-104_000m, adjustments.Single(a => a.AccountId == Loan).RevaluedBase);

        var lines = FxRevaluation.Lines(adjustments, Gain, Loss, "FX");
        Assert.Equal(2000m, lines.Single(l => l.AccountId == Bank).DebitBase);
        Assert.Equal(4000m, lines.Single(l => l.AccountId == Loan).CreditBase);
        Assert.Equal(2000m, lines.Single(l => l.AccountId == Gain).CreditBase);
        Assert.Equal(4000m, lines.Single(l => l.AccountId == Loss).DebitBase);
        Assert.Equal(lines.Sum(l => l.DebitBase ?? 0), lines.Sum(l => l.CreditBase ?? 0));
        Assert.All(lines, l => Assert.Equal(0m, l.Debit + l.Credit));
    }

    [Fact]
    public void Revaluation_rounds_to_the_base_currency()
    {
        var adjustment = Assert.Single(FxRevaluation.Calculate([new FxBalance(Bank, Branch, "USD", 333.33m, 16_000m)],
            new Dictionary<string, decimal> { ["USD"] = 48.12345678m }, 2));
        Assert.Equal(16_040.99m, adjustment.RevaluedBase);
        Assert.Equal(40.99m, adjustment.Difference);
    }

    [Fact]
    public void Revaluation_needs_a_rate_for_every_currency()
    {
        var e = Assert.Throws<ApiException>(() => FxRevaluation.Calculate([new FxBalance(Bank, Branch, "GBP", 1m, 60m)], new Dictionary<string, decimal>(), 2));
        Assert.Equal(AccountingErrorCodes.RateMissing, e.Code);
    }

    [Theory]
    [InlineData(FxExposure.Asset, 52, 200)]
    [InlineData(FxExposure.Asset, 49.5, -50)]
    [InlineData(FxExposure.Liability, 52, -200)]
    [InlineData(FxExposure.Liability, 49.5, 50)]
    public void A_realized_difference_depends_on_the_side(FxExposure exposure, decimal settlementRate, decimal expected)
    {
        var fx = FxMath.Realized(100m, 50m, settlementRate, exposure);
        Assert.Equal(5000m, fx.OriginalBase);
        Assert.Equal(expected, fx.Difference);
        Assert.Equal(expected > 0, fx.IsGain);
    }
}

public sealed class YearEndCloseTests
{
    private static readonly Guid Sales = Guid.NewGuid();
    private static readonly Guid Rent = Guid.NewGuid();
    private static readonly Guid Salaries = Guid.NewGuid();
    private static readonly Guid Retained = Guid.NewGuid();
    private static readonly Guid Cairo = Guid.NewGuid();
    private static readonly Guid Alex = Guid.NewGuid();

    [Fact]
    public void Profit_and_loss_moves_to_retained_earnings_per_branch()
    {
        var result = YearEndClose.Calculate(
        [
            new ProfitAndLossBalance(Sales, Cairo, -50_000m),
            new ProfitAndLossBalance(Rent, Cairo, 10_000m),
            new ProfitAndLossBalance(Sales, Alex, -5_000m),
            new ProfitAndLossBalance(Salaries, Alex, 8_000m),
            new ProfitAndLossBalance(Rent, Alex, 0m),
        ], Retained);

        Assert.Equal(37_000m, result.NetProfit);
        Assert.Equal(result.Lines.Sum(l => l.DebitBase), result.Lines.Sum(l => l.CreditBase));
        Assert.Equal(50_000m, result.Lines.Single(l => l.AccountId == Sales && l.BranchId == Cairo).DebitBase);
        Assert.Equal(10_000m, result.Lines.Single(l => l.AccountId == Rent && l.BranchId == Cairo).CreditBase);
        Assert.Equal(40_000m, result.Lines.Single(l => l.AccountId == Retained && l.BranchId == Cairo).CreditBase);
        // Alex lost 3,000: retained earnings are debited there.
        Assert.Equal(3_000m, result.Lines.Single(l => l.AccountId == Retained && l.BranchId == Alex).DebitBase);
        Assert.DoesNotContain(result.Lines, l => l.AccountId == Rent && l.BranchId == Alex);
    }

    [Fact]
    public void A_year_with_nothing_to_close_has_no_lines()
    {
        var result = YearEndClose.Calculate([new ProfitAndLossBalance(Sales, Cairo, 0m)], Retained);
        Assert.Empty(result.Lines);
        Assert.Equal(0m, result.NetProfit);
    }
}

public sealed class FiscalCalendarTests
{
    [Theory]
    [InlineData("2026-11-22", 1, "2026-01-01", "2026-12-31")]
    [InlineData("2026-03-15", 7, "2025-07-01", "2026-06-30")]
    [InlineData("2026-07-01", 7, "2026-07-01", "2027-06-30")]
    public void The_year_follows_the_company_start_month(string date, int startMonth, string start, string end)
    {
        var (s, e) = FiscalCalendar.YearContaining(DateOnly.Parse(date), startMonth);
        Assert.Equal(DateOnly.Parse(start), s);
        Assert.Equal(DateOnly.Parse(end), e);
    }

    [Fact]
    public void A_year_has_twelve_calendar_month_periods()
    {
        var periods = FiscalCalendar.MonthlyPeriods(new DateOnly(2025, 7, 1), new DateOnly(2026, 6, 30)).ToList();
        Assert.Equal(12, periods.Count);
        Assert.Equal((2, new DateOnly(2025, 8, 1), new DateOnly(2025, 8, 31)), periods[1]);
        Assert.Equal(new DateOnly(2026, 2, 28), periods[7].End);
        Assert.Equal("2025/2026", FiscalCalendar.YearName(new DateOnly(2025, 7, 1), new DateOnly(2026, 6, 30)));
    }

    [Fact]
    public void Monthly_recurrence_keeps_the_day_or_takes_the_month_end()
    {
        Assert.Equal(new DateOnly(2026, 2, 28), Recurrence.Next(new DateOnly(2026, 1, 31), RecurrenceFrequency.Monthly, 31, null));
        Assert.Equal(new DateOnly(2026, 3, 31), Recurrence.Next(new DateOnly(2026, 2, 28), RecurrenceFrequency.Monthly, 31, null));
        Assert.Equal(new DateOnly(2026, 4, 15), Recurrence.Next(new DateOnly(2026, 1, 15), RecurrenceFrequency.Quarterly, 15, null));
        Assert.Null(Recurrence.Next(new DateOnly(2026, 11, 1), RecurrenceFrequency.Monthly, 1, new DateOnly(2026, 11, 30)));
        Assert.Equal(new DateOnly(2026, 10, 1), Recurrence.First(new DateOnly(2026, 9, 2), 1));
    }

    [Fact]
    public void Comparison_periods_keep_whole_months_whole()
    {
        Assert.Equal((new DateOnly(2026, 9, 1), new DateOnly(2026, 9, 30)),
            ReportService.CompareRange(ReportComparison.PreviousPeriod, new DateOnly(2026, 10, 1), new DateOnly(2026, 10, 31)));
        Assert.Equal((new DateOnly(2025, 10, 1), new DateOnly(2025, 12, 31)),
            ReportService.CompareRange(ReportComparison.PreviousPeriod, new DateOnly(2026, 1, 1), new DateOnly(2026, 3, 31)));
        Assert.Equal((new DateOnly(2025, 1, 1), new DateOnly(2025, 11, 22)),
            ReportService.CompareRange(ReportComparison.PreviousYear, new DateOnly(2026, 1, 1), new DateOnly(2026, 11, 22)));
        Assert.Equal(new DateOnly(2026, 9, 30), ReportService.CompareDate(ReportComparison.PreviousPeriod, new DateOnly(2026, 10, 31)));
    }

    [Fact]
    public void Every_template_is_a_valid_tree_with_one_account_per_role()
    {
        foreach (var template in ChartTemplates.All)
        {
            var codes = template.Accounts.ToDictionary(a => a.Code);
            Assert.Equal(template.Accounts.Count, codes.Count);
            foreach (var account in template.Accounts)
            {
                if (account.ParentCode is { } parent)
                {
                    Assert.True(codes[parent].IsGroup, $"{template.Key} {account.Code}: parent {parent} is not a group");
                    Assert.Equal(codes[parent].Type, account.Type);
                }

                Assert.True(AccountRules.Fits(account.Type, account.Category), $"{template.Key} {account.Code}");
                Assert.False(account.IsGroup && account.Role is not null, $"{template.Key} {account.Code}: a group cannot fill a purpose");
            }

            var roles = template.Accounts.Where(a => a.Role is not null).Select(a => a.Role).ToList();
            Assert.Equal(roles.Count, roles.Distinct().Count());
            Assert.Contains(PostingPurposes.RetainedEarnings, roles);
            Assert.Contains(PostingPurposes.FxUnrealizedLoss, roles);
            Assert.All(template.Accounts.Where(a => a.IsControl), a => Assert.NotNull(a.Role));
        }
    }
}
