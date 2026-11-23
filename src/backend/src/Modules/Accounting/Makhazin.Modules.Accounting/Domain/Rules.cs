using Makhazin.Modules.Accounting.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Accounting.Domain;

// ------------------------------------------------------------------------------------------------
// Accounting rules with no database: balance checks, cost-center splits, posting-setup resolution,
// FX revaluation, year-end close, fiscal calendars and recurrence. Unit-tested one by one.
// ------------------------------------------------------------------------------------------------

public static class LedgerMath
{
    public static decimal Round(decimal value, int decimals) => Math.Round(value, decimals, MidpointRounding.AwayFromZero);

    /// <summary>The smallest amount in a currency with <paramref name="decimals"/> decimals (0.01 for EGP).</summary>
    public static decimal MinorUnit(int decimals) => 1m / (decimal)Math.Pow(10, decimals);
}

/// <summary>A ledger line being built by the posting engine, before it is saved.</summary>
public sealed class DraftLine
{
    public int SourceLineNo { get; set; }
    public Guid AccountId { get; set; }
    public Guid BranchId { get; set; }
    public Guid? CostCenterId { get; set; }
    public Guid? ProjectId { get; set; }
    public Guid? SalesRepId { get; set; }
    public Guid? PartnerId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal ExchangeRate { get; set; } = 1m;
    public decimal Debit { get; set; }
    public decimal Credit { get; set; }
    public decimal DebitBase { get; set; }
    public decimal CreditBase { get; set; }

    /// <summary>The caller gave the base amount; the rounding fix never touches it.</summary>
    public bool ExplicitBase { get; set; }
    public string? Description { get; set; }
    public string? Reference { get; set; }
}

public static class Balancing
{
    /// <summary>
    /// Checks that the entry balances in base currency, and in the transaction currency when every line
    /// shares one (rule R4: an unbalanced entry is rejected). When the transaction currency balances but
    /// per-line rounding to base leaves a difference of at most one minor unit per line, the difference is
    /// added to the largest converted line on the short side, so a balanced foreign-currency document always posts.
    /// When the short side has only explicit base amounts (the subledger's control line of an invoice, P6), the
    /// difference comes off the largest converted line on the long side instead.
    /// </summary>
    public static void Balance(IReadOnlyList<DraftLine> lines, int baseDecimals)
    {
        var singleCurrency = lines.Select(l => l.CurrencyCode).Distinct(StringComparer.Ordinal).Count() == 1;
        var debit = lines.Sum(l => l.Debit);
        var credit = lines.Sum(l => l.Credit);
        if (singleCurrency && debit != credit)
        {
            throw Unbalanced(lines[0].CurrencyCode, debit, credit);
        }

        var difference = lines.Sum(l => l.DebitBase) - lines.Sum(l => l.CreditBase);
        if (difference != 0 && singleCurrency)
        {
            var converted = lines.Where(l => !l.ExplicitBase).ToList();
            var tolerance = LedgerMath.MinorUnit(baseDecimals) * Math.Max(1, converted.Count);
            if (Math.Abs(difference) <= tolerance)
            {
                // Debits are larger: the credit side is short, and the other way round.
                var target = difference > 0
                    ? converted.Where(l => l.CreditBase > 0).MaxBy(l => l.CreditBase)
                    : converted.Where(l => l.DebitBase > 0).MaxBy(l => l.DebitBase);
                if (target is not null)
                {
                    if (difference > 0)
                    {
                        target.CreditBase += difference;
                    }
                    else
                    {
                        target.DebitBase -= difference;
                    }

                    difference = 0;
                }
                else
                {
                    var longSide = difference > 0
                        ? converted.Where(l => l.DebitBase > 0).MaxBy(l => l.DebitBase)
                        : converted.Where(l => l.CreditBase > 0).MaxBy(l => l.CreditBase);
                    if (longSide is not null)
                    {
                        if (difference > 0)
                        {
                            longSide.DebitBase -= difference;
                        }
                        else
                        {
                            longSide.CreditBase += difference;
                        }

                        difference = 0;
                    }
                }
            }
        }

        if (difference != 0)
        {
            throw Unbalanced(null, lines.Sum(l => l.DebitBase), lines.Sum(l => l.CreditBase));
        }
    }

    private static ApiException Unbalanced(string? currency, decimal debit, decimal credit) =>
        ApiException.BadRequest(AccountingErrorCodes.Unbalanced, "The entry does not balance.",
            new { currency, debit, credit, difference = debit - credit });
}

public sealed record SplitPart(Guid CostCenterId, decimal Debit, decimal Credit, decimal DebitBase, decimal CreditBase);

public static class CostCenterSplitter
{
    /// <summary>
    /// Spreads a line over cost centers by percentage (SPEC §8.1). Each share is rounded; the last share gets
    /// whatever is left, so the parts always add up to the line exactly, in both currencies.
    /// </summary>
    public static IReadOnlyList<SplitPart> Split(decimal debit, decimal credit, decimal debitBase, decimal creditBase,
        IReadOnlyList<CostCenterShare> shares, int decimals, int baseDecimals)
    {
        if (shares.Count == 0 || shares.Any(s => s.Percent <= 0 || s.CostCenterId == Guid.Empty)
                              || shares.Sum(s => s.Percent) != 100m
                              || shares.Select(s => s.CostCenterId).Distinct().Count() != shares.Count)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.InvalidSplit, "Cost-center shares must be positive, distinct and add up to 100%.");
        }

        var parts = new List<SplitPart>(shares.Count);
        decimal d = 0, c = 0, db = 0, cb = 0;
        for (var i = 0; i < shares.Count; i++)
        {
            if (i == shares.Count - 1)
            {
                parts.Add(new SplitPart(shares[i].CostCenterId, debit - d, credit - c, debitBase - db, creditBase - cb));
                break;
            }

            var share = shares[i].Percent / 100m;
            var part = new SplitPart(shares[i].CostCenterId,
                LedgerMath.Round(debit * share, decimals), LedgerMath.Round(credit * share, decimals),
                LedgerMath.Round(debitBase * share, baseDecimals), LedgerMath.Round(creditBase * share, baseDecimals));
            parts.Add(part);
            d += part.Debit;
            c += part.Credit;
            db += part.DebitBase;
            cb += part.CreditBase;
        }

        return parts;
    }
}

public static class PostingSetupResolver
{
    /// <summary>
    /// The most specific rule wins: item group + partner group, then item group only, then partner group only,
    /// then the company default (neither). Rules of other purposes are ignored.
    /// </summary>
    public static PostingSetupRule? Resolve(IEnumerable<PostingSetupRule> rules, string purpose, Guid? itemGroupId, Guid? partnerGroupId)
    {
        var candidates = rules.Where(r => string.Equals(r.Purpose, purpose, StringComparison.Ordinal)).ToList();
        PostingSetupRule? Find(Guid? item, Guid? partner) => candidates.FirstOrDefault(r => r.ItemGroupId == item && r.PartnerGroupId == partner);

        return (itemGroupId is not null && partnerGroupId is not null ? Find(itemGroupId, partnerGroupId) : null)
               ?? (itemGroupId is not null ? Find(itemGroupId, null) : null)
               ?? (partnerGroupId is not null ? Find(null, partnerGroupId) : null)
               ?? Find(null, null);
    }
}

/// <summary>A foreign-currency balance to revalue. Amounts are debit-positive.</summary>
public sealed record FxBalance(Guid AccountId, Guid BranchId, string CurrencyCode, decimal Amount, decimal CarryingBase);

/// <summary><see cref="Difference"/> is positive for a gain (the balance is worth more in base) and negative for a loss.</summary>
public sealed record FxAdjustment(Guid AccountId, Guid BranchId, string CurrencyCode, decimal Amount, decimal CarryingBase, decimal Rate,
    decimal RevaluedBase, decimal Difference);

public static class FxRevaluation
{
    /// <summary>
    /// Revalues each balance at the period-end rate: the new base value is amount × rate, rounded, and the
    /// difference from what the ledger carries is the unrealized gain or loss. Zero differences are skipped.
    /// </summary>
    public static IReadOnlyList<FxAdjustment> Calculate(IEnumerable<FxBalance> balances, IReadOnlyDictionary<string, decimal> rates, int baseDecimals)
    {
        var result = new List<FxAdjustment>();
        foreach (var b in balances)
        {
            if (!rates.TryGetValue(b.CurrencyCode, out var rate))
            {
                throw ApiException.Conflict(AccountingErrorCodes.RateMissing, details: new { currency = b.CurrencyCode });
            }

            var revalued = LedgerMath.Round(b.Amount * rate, baseDecimals);
            var difference = revalued - b.CarryingBase;
            if (difference != 0)
            {
                result.Add(new FxAdjustment(b.AccountId, b.BranchId, b.CurrencyCode, b.Amount, b.CarryingBase, rate, revalued, difference));
            }
        }

        return result;
    }

    /// <summary>
    /// The entry lines for <paramref name="adjustments"/>: a base-only line on each revalued account, and per
    /// branch one line to the gain account (credit) and one to the loss account (debit).
    /// </summary>
    public static IReadOnlyList<JournalLineRequest> Lines(IReadOnlyList<FxAdjustment> adjustments, Guid gainAccountId, Guid lossAccountId, string description)
    {
        var lines = new List<JournalLineRequest>();
        foreach (var a in adjustments)
        {
            lines.Add(new JournalLineRequest
            {
                AccountId = a.AccountId,
                BranchId = a.BranchId,
                CurrencyCode = a.CurrencyCode,
                ExchangeRate = a.Rate,
                DebitBase = a.Difference > 0 ? a.Difference : 0,
                CreditBase = a.Difference < 0 ? -a.Difference : 0,
                Description = description,
            });
        }

        foreach (var branch in adjustments.GroupBy(a => a.BranchId))
        {
            var gain = branch.Where(a => a.Difference > 0).Sum(a => a.Difference);
            var loss = -branch.Where(a => a.Difference < 0).Sum(a => a.Difference);
            if (gain > 0)
            {
                lines.Add(new JournalLineRequest { AccountId = gainAccountId, BranchId = branch.Key, CreditBase = gain, Description = description });
            }

            if (loss > 0)
            {
                lines.Add(new JournalLineRequest { AccountId = lossAccountId, BranchId = branch.Key, DebitBase = loss, Description = description });
            }
        }

        return lines;
    }
}

/// <summary>A profit-and-loss balance at year end, debit-positive (expenses positive, revenue negative).</summary>
public sealed record ProfitAndLossBalance(Guid AccountId, Guid BranchId, decimal BalanceBase);

public sealed record ClosingLine(Guid AccountId, Guid BranchId, decimal DebitBase, decimal CreditBase);

/// <summary>The closing entry and the year's net profit (positive) or loss (negative).</summary>
public sealed record YearEndResult(IReadOnlyList<ClosingLine> Lines, decimal NetProfit);

public static class YearEndClose
{
    /// <summary>
    /// The year-end closing entry (SPEC §8.6): every profit-and-loss balance is brought to zero per branch and
    /// the net goes to retained earnings on the same branch. Balance-sheet accounts are not touched: their
    /// balances carry into the new year, because balances are always sums of all lines (rule R1).
    /// </summary>
    public static YearEndResult Calculate(IEnumerable<ProfitAndLossBalance> balances, Guid retainedEarningsAccountId)
    {
        var lines = new List<ClosingLine>();
        var list = balances.Where(b => b.BalanceBase != 0).ToList();
        foreach (var b in list.OrderBy(b => b.BranchId).ThenBy(b => b.AccountId))
        {
            lines.Add(b.BalanceBase > 0
                ? new ClosingLine(b.AccountId, b.BranchId, 0, b.BalanceBase)
                : new ClosingLine(b.AccountId, b.BranchId, -b.BalanceBase, 0));
        }

        foreach (var branch in list.GroupBy(b => b.BranchId).OrderBy(g => g.Key))
        {
            var net = branch.Sum(b => b.BalanceBase);
            if (net > 0)
            {
                lines.Add(new ClosingLine(retainedEarningsAccountId, branch.Key, net, 0));
            }
            else if (net < 0)
            {
                lines.Add(new ClosingLine(retainedEarningsAccountId, branch.Key, 0, -net));
            }
        }

        return new YearEndResult(lines, -list.Sum(b => b.BalanceBase));
    }
}

public static class FiscalCalendar
{
    /// <summary>The fiscal year that contains <paramref name="date"/> for a company whose year starts in <paramref name="startMonth"/>.</summary>
    public static (DateOnly Start, DateOnly End) YearContaining(DateOnly date, int startMonth)
    {
        startMonth = Math.Clamp(startMonth, 1, 12);
        var year = date.Month >= startMonth ? date.Year : date.Year - 1;
        var start = new DateOnly(year, startMonth, 1);
        return (start, start.AddYears(1).AddDays(-1));
    }

    public static string YearName(DateOnly start, DateOnly end) => start.Year == end.Year ? start.Year.ToString() : $"{start.Year}/{end.Year}";

    /// <summary>The monthly periods of a year: calendar months, the first and last cut to the year's dates.</summary>
    public static IEnumerable<(int Number, DateOnly Start, DateOnly End)> MonthlyPeriods(DateOnly start, DateOnly end)
    {
        var number = 1;
        var from = start;
        while (from <= end)
        {
            var to = LastDayOfMonth(from);
            if (to > end)
            {
                to = end;
            }

            yield return (number++, from, to);
            from = to.AddDays(1);
        }
    }

    public static DateOnly LastDayOfMonth(DateOnly date) => new(date.Year, date.Month, DateTime.DaysInMonth(date.Year, date.Month));
}

public static class Recurrence
{
    public static int Months(RecurrenceFrequency frequency) => frequency switch
    {
        RecurrenceFrequency.Quarterly => 3,
        RecurrenceFrequency.SemiAnnually => 6,
        RecurrenceFrequency.Yearly => 12,
        _ => 1,
    };

    /// <summary>The date in the month of <paramref name="anyDayOfMonth"/> on <paramref name="dayOfMonth"/>, or the month's last day.</summary>
    public static DateOnly OnDay(DateOnly anyDayOfMonth, int dayOfMonth) =>
        new(anyDayOfMonth.Year, anyDayOfMonth.Month, Math.Min(Math.Max(1, dayOfMonth), DateTime.DaysInMonth(anyDayOfMonth.Year, anyDayOfMonth.Month)));

    /// <summary>The first run on or after <paramref name="start"/>.</summary>
    public static DateOnly First(DateOnly start, int dayOfMonth)
    {
        var candidate = OnDay(start, dayOfMonth);
        return candidate >= start ? candidate : OnDay(start.AddMonths(1), dayOfMonth);
    }

    /// <summary>The run after <paramref name="current"/>, or null when it falls after <paramref name="end"/>.</summary>
    public static DateOnly? Next(DateOnly current, RecurrenceFrequency frequency, int dayOfMonth, DateOnly? end)
    {
        var next = OnDay(new DateOnly(current.Year, current.Month, 1).AddMonths(Months(frequency)), dayOfMonth);
        return end is { } last && next > last ? null : next;
    }
}
