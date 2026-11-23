using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Accounting.Application;

/// <summary>Fiscal years and monthly periods (SPEC §8.6): open, close and reopen.</summary>
public sealed class PeriodService(AccountingDbContext db, TenantDatabase database, AccountingCache cache, FiscalCalendarService calendar,
    ICurrentUser user, TimeProvider time)
{
    public async Task<FiscalYear> CreateYearAsync(Guid companyId, DateOnly containing, CancellationToken ct)
    {
        var company = await cache.CompanyAsync(companyId, ct);
        var (year, created) = await calendar.EnsureYearAsync(company, containing, ct);
        if (!created)
        {
            throw ApiException.Conflict(AccountingErrorCodes.YearExists, details: new { yearId = year.Id, year.Name });
        }

        return year;
    }

    /// <summary>Closes a period: postings into it then need <c>sensitive.postClosedPeriod</c>. It waits for postings still running in it.</summary>
    public async Task<FiscalPeriod> CloseAsync(Guid periodId, CancellationToken ct) =>
        await database.InTransactionAsync(async () =>
        {
            var period = await db.FiscalPeriods.FirstOrDefaultAsync(p => p.Id == periodId, ct) ?? throw ApiException.NotFound();
            if (period.Status == PeriodStatus.Open)
            {
                period.Status = PeriodStatus.Closed;
                period.ClosedAt = time.GetUtcNow();
                period.ClosedBy = user.UserId;
                await db.SaveChangesAsync(ct);
            }

            return period;
        }, ct: ct);

    public async Task<FiscalPeriod> ReopenAsync(Guid periodId, CancellationToken ct)
    {
        var period = await db.FiscalPeriods.FirstOrDefaultAsync(p => p.Id == periodId, ct) ?? throw ApiException.NotFound();
        var year = await db.FiscalYears.AsNoTracking().FirstAsync(y => y.Id == period.FiscalYearId, ct);
        if (year.Status == PeriodStatus.Closed)
        {
            throw ApiException.Conflict(AccountingErrorCodes.YearClosed, "Reopen the fiscal year first.");
        }

        if (period.Status == PeriodStatus.Closed)
        {
            period.Status = PeriodStatus.Open;
            period.ClosedAt = null;
            period.ClosedBy = null;
            await db.SaveChangesAsync(ct);
        }

        return period;
    }
}

public sealed record ClosingPreviewLine(Guid AccountId, string AccountCode, string AccountNameAr, string AccountNameEn, Guid BranchId, decimal Debit, decimal Credit);

public sealed record ClosingPreview(Guid FiscalYearId, string Name, DateOnly EndDate, Guid RetainedEarningsAccountId, decimal NetProfit,
    IReadOnlyList<ClosingPreviewLine> Lines);

/// <summary>
/// Year-end close (SPEC §8.6, ADR 0006): one closing entry, dated the last day of the year, moves every
/// profit-and-loss balance to retained earnings. Balance-sheet accounts are not touched: the new year's opening
/// balances are simply their balances, because a balance is always the sum of all lines (rule R1).
/// </summary>
public sealed class YearEndService(AccountingDbContext db, TenantDatabase database, JournalPoster poster, IPostingSetup setup,
    AccountingCache cache, ICurrentUser user, TimeProvider time)
{
    public const string SourceType = "gl.yearClose";

    public async Task<ClosingPreview> PreviewAsync(Guid yearId, CancellationToken ct)
    {
        var year = await db.FiscalYears.AsNoTracking().FirstOrDefaultAsync(y => y.Id == yearId, ct) ?? throw ApiException.NotFound();
        var (result, retained) = await CalculateAsync(year, ct);
        var ids = result.Lines.Select(l => l.AccountId).Distinct().ToList();
        var accounts = await db.Accounts.AsNoTracking().Where(a => ids.Contains(a.Id)).ToDictionaryAsync(a => a.Id, ct);
        return new ClosingPreview(year.Id, year.Name, year.EndDate, retained, result.NetProfit,
            result.Lines.Select(l => new ClosingPreviewLine(l.AccountId, accounts[l.AccountId].Code, accounts[l.AccountId].NameAr, accounts[l.AccountId].NameEn,
                l.BranchId, l.DebitBase, l.CreditBase)).ToList());
    }

    /// <summary>
    /// Posts the closing entry and closes the year and all its periods. On a year that is already closed it posts
    /// only what was booked into it afterwards (with the closed-period permission), so it can be run again.
    /// </summary>
    public async Task<ClosingPreview> CloseAsync(Guid yearId, CancellationToken ct) =>
        await database.InTransactionAsync(async () =>
        {
            // One close at a time per year (the temporal table hides its period columns from SELECT *, so the lock is taken apart).
            await db.Database.ExecuteSqlInterpolatedAsync($"SELECT COUNT(*) FROM [gl].[FiscalYears] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {yearId}", ct);
            var year = await db.FiscalYears.Include(y => y.Periods).FirstOrDefaultAsync(y => y.Id == yearId, ct) ?? throw ApiException.NotFound();
            if (await db.FiscalYears.AnyAsync(y => y.CompanyId == year.CompanyId && y.StartDate < year.StartDate && y.Status == PeriodStatus.Open, ct))
            {
                throw ApiException.Conflict(AccountingErrorCodes.PreviousYearOpen, "Close the previous fiscal year first.");
            }

            var (result, retained) = await CalculateAsync(year, ct);
            if (result.Lines.Count == 0 && year.Status == PeriodStatus.Closed)
            {
                throw ApiException.Conflict(AccountingErrorCodes.NothingToClose);
            }

            if (result.Lines.Count > 0)
            {
                var company = await cache.CompanyAsync(year.CompanyId, ct);
                var step = await db.JournalEntries.CountAsync(e => e.SourceType == SourceType && e.SourceId == year.Id && e.ReversalOfEntryId == null, ct) + 1;
                await poster.PostAsync(new JournalRequest
                {
                    CompanyId = year.CompanyId,
                    Date = year.EndDate,
                    SourceType = SourceType,
                    SourceId = year.Id,
                    SourceNumber = year.Name,
                    Step = $"close-{step}",
                    Description = $"إقفال السنة المالية {year.Name} | Year-end close {year.Name}",
                    CurrencyCode = company.BaseCurrency,
                    ExchangeRate = 1m,
                    Origin = JournalOrigin.System,
                    Kind = JournalEntryKind.Closing,
                    Lines = result.Lines.Select(l => new JournalLineRequest
                    {
                        AccountId = l.AccountId,
                        BranchId = l.BranchId,
                        Debit = l.DebitBase,
                        Credit = l.CreditBase,
                        Description = l.AccountId == retained ? "صافي ربح السنة | Net profit of the year" : null,
                    }).ToList(),
                }, allowClosedPeriod: true, ct);
            }

            var now = time.GetUtcNow();
            year.Status = PeriodStatus.Closed;
            year.ClosedAt = now;
            year.ClosedBy = user.UserId;
            foreach (var period in year.Periods.Where(p => p.Status == PeriodStatus.Open))
            {
                period.Status = PeriodStatus.Closed;
                period.ClosedAt = now;
                period.ClosedBy = user.UserId;
            }

            await db.SaveChangesAsync(ct);
            return await PreviewOf(year, result, retained, ct);
        }, ct: ct);

    /// <summary>Reverses the closing entries (dated the year's last day) and reopens the year; its periods stay closed until reopened one by one.</summary>
    public async Task ReopenAsync(Guid yearId, CancellationToken ct) =>
        await database.InTransactionAsync(async () =>
        {
            var year = await db.FiscalYears.FirstOrDefaultAsync(y => y.Id == yearId, ct) ?? throw ApiException.NotFound();
            if (year.Status != PeriodStatus.Closed)
            {
                throw ApiException.Conflict(AccountingErrorCodes.YearOpen);
            }

            if (await db.FiscalYears.AnyAsync(y => y.CompanyId == year.CompanyId && y.StartDate > year.StartDate && y.Status == PeriodStatus.Closed, ct))
            {
                throw ApiException.Conflict(AccountingErrorCodes.NextYearClosed, "Reopen the later fiscal years first.");
            }

            if (await db.JournalEntries.AnyAsync(e => e.SourceType == SourceType && e.SourceId == year.Id, ct))
            {
                try
                {
                    await poster.ReverseAsync(new JournalReversalRequest { SourceType = SourceType, SourceId = year.Id, Date = year.EndDate }, allowClosedPeriod: true, ct);
                }
                catch (ApiException e) when (e.Code == AccountingErrorCodes.AlreadyReversed)
                {
                    // Nothing left to reverse.
                }
            }

            year.Status = PeriodStatus.Open;
            year.ClosedAt = null;
            year.ClosedBy = null;
            await db.SaveChangesAsync(ct);
        }, ct);

    private async Task<(YearEndResult Result, Guid RetainedEarnings)> CalculateAsync(FiscalYear year, CancellationToken ct)
    {
        var retained = await setup.ResolveAsync(year.CompanyId, PostingPurposes.RetainedEarnings, ct: ct);
        var balances = await (from l in db.JournalLines.AsNoTracking()
                              join a in db.Accounts.AsNoTracking() on l.AccountId equals a.Id
                              where l.CompanyId == year.CompanyId && l.Date <= year.EndDate
                                    && (a.Type == AccountType.Revenue || a.Type == AccountType.Expense)
                              group l by new { l.AccountId, l.BranchId } into g
                              select new { g.Key.AccountId, g.Key.BranchId, Balance = g.Sum(x => x.DebitBase) - g.Sum(x => x.CreditBase) })
            .ToListAsync(ct);
        return (YearEndClose.Calculate(balances.Select(b => new ProfitAndLossBalance(b.AccountId, b.BranchId, b.Balance)), retained), retained);
    }

    private async Task<ClosingPreview> PreviewOf(FiscalYear year, YearEndResult result, Guid retained, CancellationToken ct)
    {
        var ids = result.Lines.Select(l => l.AccountId).Distinct().ToList();
        var accounts = await db.Accounts.AsNoTracking().Where(a => ids.Contains(a.Id)).ToDictionaryAsync(a => a.Id, ct);
        return new ClosingPreview(year.Id, year.Name, year.EndDate, retained, result.NetProfit,
            result.Lines.Select(l => new ClosingPreviewLine(l.AccountId, accounts[l.AccountId].Code, accounts[l.AccountId].NameAr, accounts[l.AccountId].NameEn,
                l.BranchId, l.DebitBase, l.CreditBase)).ToList());
    }
}

public sealed record RevaluationLineDto(Guid AccountId, string AccountCode, Guid BranchId, string CurrencyCode, decimal Amount, decimal CarryingBase,
    decimal Rate, decimal RevaluedBase, decimal Difference, string Source);

public sealed record RevaluationDto(Guid? RunId, Guid CompanyId, DateOnly AsOfDate, decimal TotalGain, decimal TotalLoss, IReadOnlyList<RevaluationLineDto> Lines);

/// <summary>
/// Period-end FX revaluation (SPEC §8.5, ADR 0006). Foreign-currency accounts are adjusted for good to the
/// closing rate; open items from <see cref="IFxRevaluationSource"/>s are revalued with an entry reversed the next
/// day, so the realized difference at settlement is still measured from the original rate.
/// </summary>
public sealed class FxRevaluationService(
    AccountingDbContext db,
    TenantDatabase database,
    JournalPoster poster,
    IPostingSetup setup,
    IExchangeRates rates,
    AccountingCache cache,
    IEnumerable<IFxRevaluationSource> sources,
    ICurrentUser user,
    TimeProvider time)
{
    public async Task<RevaluationDto> PreviewAsync(Guid companyId, DateOnly asOf, CancellationToken ct)
    {
        var (accounts, items) = await CalculateAsync(companyId, asOf, ct);
        return await ToDtoAsync(null, companyId, asOf, accounts, items, ct);
    }

    public async Task<RevaluationDto> RunAsync(Guid companyId, DateOnly asOf, CancellationToken ct) =>
        await database.InTransactionAsync(async () =>
        {
            if (await db.FxRevaluationRuns.AnyAsync(r => r.CompanyId == companyId && r.AsOfDate == asOf && r.Status == RevaluationStatus.Posted, ct))
            {
                throw ApiException.Conflict(AccountingErrorCodes.RevaluationExists);
            }

            var (accounts, items) = await CalculateAsync(companyId, asOf, ct);
            if (accounts.Count + items.Count == 0)
            {
                return await ToDtoAsync(null, companyId, asOf, accounts, items, ct);
            }

            var company = await cache.CompanyAsync(companyId, ct);
            var gain = await setup.ResolveAsync(companyId, PostingPurposes.FxUnrealizedGain, ct: ct);
            var loss = await setup.ResolveAsync(companyId, PostingPurposes.FxUnrealizedLoss, ct: ct);
            var all = accounts.Concat(items).ToList();
            var run = new FxRevaluationRun
            {
                CompanyId = companyId,
                AsOfDate = asOf,
                TotalGain = all.Where(a => a.Difference > 0).Sum(a => a.Difference),
                TotalLoss = -all.Where(a => a.Difference < 0).Sum(a => a.Difference),
                LineCount = all.Count,
            };
            db.FxRevaluationRuns.Add(run);
            await db.SaveChangesAsync(ct);

            JournalRequest Request(string step, IReadOnlyList<FxAdjustment> adjustments, string description) => new()
            {
                CompanyId = companyId,
                Date = asOf,
                SourceType = FxRevaluationRun.SourceType,
                SourceId = run.Id,
                SourceNumber = $"FX-{asOf:yyyyMMdd}",
                Step = step,
                Description = description,
                CurrencyCode = company.BaseCurrency,
                ExchangeRate = 1m,
                Kind = JournalEntryKind.Revaluation,
                Lines = FxRevaluation.Lines(adjustments, gain, loss, description),
            };

            if (accounts.Count > 0)
            {
                await poster.PostAsync(Request("adjust", accounts, $"إعادة تقييم العملات {asOf:yyyy-MM-dd} | FX revaluation {asOf:yyyy-MM-dd}"), ct);
            }

            if (items.Count > 0)
            {
                await poster.PostAsync(Request("items", items, $"إعادة تقييم الأرصدة المفتوحة {asOf:yyyy-MM-dd} | Open items FX revaluation {asOf:yyyy-MM-dd}"), ct);
                await poster.ReverseAsync(new JournalReversalRequest
                {
                    SourceType = FxRevaluationRun.SourceType,
                    SourceId = run.Id,
                    Step = "items",
                    Date = asOf.AddDays(1),
                    Description = $"عكس إعادة التقييم | Revaluation reversal {asOf:yyyy-MM-dd}",
                }, ct);
            }

            return await ToDtoAsync(run.Id, companyId, asOf, accounts, items, ct);
        }, ct: ct);

    /// <summary>Undoes a run: every entry of it gets its mirror at its own date, so the ledger is as if the run never happened.</summary>
    public async Task CancelAsync(Guid runId, CancellationToken ct) =>
        await database.InTransactionAsync(async () =>
        {
            var run = await db.FxRevaluationRuns.FirstOrDefaultAsync(r => r.Id == runId, ct) ?? throw ApiException.NotFound();
            if (run.Status != RevaluationStatus.Posted)
            {
                throw ApiException.Conflict(AccountingErrorCodes.AlreadyReversed);
            }

            var entries = await db.JournalEntries.AsNoTracking()
                .Where(e => e.SourceType == FxRevaluationRun.SourceType && e.SourceId == run.Id).OrderBy(e => e.EntryNumber).ToListAsync(ct);
            foreach (var entry in entries)
            {
                await poster.ReverseEntryAsync(entry.Id, entry.Date, FxRevaluationRun.SourceType, run.Id, allowClosedPeriod: false, ct);
            }

            run.Status = RevaluationStatus.Cancelled;
            run.CancelledAt = time.GetUtcNow();
            run.CancelledBy = user.UserId;
            await db.SaveChangesAsync(ct);
        }, ct);

    private async Task<(IReadOnlyList<FxAdjustment> Accounts, IReadOnlyList<FxAdjustment> Items)> CalculateAsync(Guid companyId, DateOnly asOf, CancellationToken ct)
    {
        var company = await cache.CompanyAsync(companyId, ct);
        var decimals = await cache.DecimalsAsync(company.BaseCurrency, ct);

        var openItems = new List<FxOpenItem>();
        foreach (var source in sources)
        {
            openItems.AddRange(await source.OpenItemsAsync(companyId, asOf, ct));
        }

        var bySources = openItems.Select(i => i.AccountId).ToHashSet();
        var foreignAccounts = await db.Accounts.AsNoTracking()
            .Where(a => a.CompanyId == companyId && a.CurrencyCode != null && a.CurrencyCode != company.BaseCurrency && !a.IsGroup)
            .Select(a => new { a.Id, a.CurrencyCode }).ToListAsync(ct);
        var accountIds = foreignAccounts.Where(a => !bySources.Contains(a.Id)).Select(a => a.Id).ToList();
        var currencyOf = foreignAccounts.ToDictionary(a => a.Id, a => a.CurrencyCode!);

        var sums = await db.JournalLines.AsNoTracking()
            .Where(l => l.CompanyId == companyId && l.Date <= asOf && accountIds.Contains(l.AccountId))
            .GroupBy(l => new { l.AccountId, l.BranchId, l.CurrencyCode })
            .Select(g => new { g.Key.AccountId, g.Key.BranchId, g.Key.CurrencyCode, Amount = g.Sum(l => l.Debit) - g.Sum(l => l.Credit), Base = g.Sum(l => l.DebitBase) - g.Sum(l => l.CreditBase) })
            .ToListAsync(ct);
        var balances = sums.GroupBy(s => new { s.AccountId, s.BranchId })
            .Select(g => new FxBalance(g.Key.AccountId, g.Key.BranchId, currencyOf[g.Key.AccountId],
                g.Where(s => s.CurrencyCode == currencyOf[g.Key.AccountId]).Sum(s => s.Amount), g.Sum(s => s.Base)))
            .ToList();

        var currencies = balances.Select(b => b.CurrencyCode).Concat(openItems.Select(i => i.CurrencyCode)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var rateTable = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase);
        foreach (var currency in currencies)
        {
            rateTable[currency] = await rates.GetRateAsync(companyId, currency, asOf, ct);
        }

        return (FxRevaluation.Calculate(balances, rateTable, decimals),
            FxRevaluation.Calculate(openItems.Select(i => new FxBalance(i.AccountId, i.BranchId, i.CurrencyCode, i.Amount, i.CarryingBase)), rateTable, decimals));
    }

    private async Task<RevaluationDto> ToDtoAsync(Guid? runId, Guid companyId, DateOnly asOf, IReadOnlyList<FxAdjustment> accounts, IReadOnlyList<FxAdjustment> items, CancellationToken ct)
    {
        var ids = accounts.Concat(items).Select(a => a.AccountId).Distinct().ToList();
        var codes = await db.Accounts.AsNoTracking().Where(a => ids.Contains(a.Id)).ToDictionaryAsync(a => a.Id, a => a.Code, ct);
        var lines = accounts.Select(a => (a, Source: "account")).Concat(items.Select(i => (a: i, Source: "openItems")))
            .Select(x => new RevaluationLineDto(x.a.AccountId, codes.GetValueOrDefault(x.a.AccountId) ?? "", x.a.BranchId, x.a.CurrencyCode, x.a.Amount,
                x.a.CarryingBase, x.a.Rate, x.a.RevaluedBase, x.a.Difference, x.Source)).ToList();
        return new RevaluationDto(runId, companyId, asOf, lines.Where(l => l.Difference > 0).Sum(l => l.Difference), -lines.Where(l => l.Difference < 0).Sum(l => l.Difference), lines);
    }
}
