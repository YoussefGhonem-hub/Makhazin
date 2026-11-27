using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Accounting.Application;

public enum ReportComparison
{
    None,
    PreviousPeriod,
    PreviousYear,
}

/// <summary>
/// The filters every report takes (SPEC §8.6): the company, a date range (or a fiscal period or year), a branch
/// and a cost center. Branches outside the user's data scope are always left out.
/// </summary>
public sealed record ReportQuery(
    Guid CompanyId,
    DateOnly? From = null,
    DateOnly? To = null,
    Guid? PeriodId = null,
    Guid? FiscalYearId = null,
    Guid? BranchId = null,
    Guid? CostCenterId = null,
    Guid? AccountId = null,
    ReportComparison Compare = ReportComparison.None,
    int? Level = null,
    bool IncludeZero = false,
    bool ExcludeClosing = false,
    int Page = 1,
    int PageSize = 50);

public sealed record TrialBalanceRow(Guid AccountId, string Code, string NameAr, string NameEn, Guid? ParentId, int Level, bool IsGroup, AccountType Type,
    decimal OpeningDebit, decimal OpeningCredit, decimal PeriodDebit, decimal PeriodCredit, decimal ClosingDebit, decimal ClosingCredit);

public sealed record TrialBalanceTotals(decimal OpeningDebit, decimal OpeningCredit, decimal PeriodDebit, decimal PeriodCredit, decimal ClosingDebit, decimal ClosingCredit)
{
    /// <summary>Always zero: every entry balances (rule R4).</summary>
    public decimal Difference => ClosingDebit - ClosingCredit;
}

public sealed record TrialBalanceDto(Guid CompanyId, string CurrencyCode, DateOnly From, DateOnly To, IReadOnlyList<TrialBalanceRow> Rows, TrialBalanceTotals Totals);

public sealed record LedgerLineDto(Guid EntryId, long EntryNumber, DateOnly Date, JournalEntryKind Kind, string SourceType, Guid SourceId, string? SourceNumber,
    string? Description, Guid BranchId, Guid? CostCenterId, string CurrencyCode, decimal Debit, decimal Credit, decimal DebitBase, decimal CreditBase, decimal Balance);

public sealed record LedgerAccountDto(Guid AccountId, string Code, string NameAr, string NameEn, decimal OpeningBalance, decimal TotalDebit, decimal TotalCredit,
    decimal ClosingBalance, IReadOnlyList<LedgerLineDto> Lines);

public sealed record GeneralLedgerDto(Guid CompanyId, string CurrencyCode, DateOnly From, DateOnly To, IReadOnlyList<LedgerAccountDto> Accounts);

public sealed record JournalReportLine(int LineNo, Guid AccountId, string AccountCode, string AccountNameAr, string AccountNameEn, Guid BranchId, Guid? CostCenterId,
    string? Description, string CurrencyCode, decimal Debit, decimal Credit, decimal DebitBase, decimal CreditBase);

public sealed record JournalReportEntry(Guid EntryId, long EntryNumber, DateOnly Date, JournalEntryKind Kind, string SourceType, Guid SourceId, string? SourceNumber,
    string? Description, Guid? ReversalOfEntryId, decimal TotalDebit, decimal TotalCredit, IReadOnlyList<JournalReportLine> Lines);

public sealed record JournalReportDto(Guid CompanyId, DateOnly From, DateOnly To, int Page, int PageSize, int Total, IReadOnlyList<JournalReportEntry> Entries);

/// <summary>One line of a financial statement: a heading, an account, or a total. <see cref="Compare"/> is the comparison period's amount.</summary>
public sealed record StatementLine(string Key, string LabelAr, string LabelEn, decimal Amount, decimal? Compare, bool IsTotal, int Level,
    Guid? AccountId = null, string? AccountCode = null)
{
    public decimal? Change => Compare is { } c ? Amount - c : null;
}

public sealed record StatementDto(string Report, Guid CompanyId, string CurrencyCode, DateOnly From, DateOnly To, DateOnly? CompareFrom, DateOnly? CompareTo,
    IReadOnlyList<StatementLine> Lines, decimal Result, decimal? CompareResult, bool Balanced);

/// <summary>
/// The general-ledger reports (SPEC §8.6): journal, general ledger, trial balance, income statement, balance
/// sheet and cash flow, each with comparison to an earlier period. All of them are sums of ledger lines (rule R1),
/// aggregated in SQL on the report index.
/// </summary>
public sealed class ReportService(AccountingDbContext db, AccountingCache cache, IDataScopeProvider scopes, TimeProvider time)
{
    public const int MaxLedgerLines = 20_000;

    private static readonly AccountCategory[] CurrentAssets =
        [AccountCategory.CashAndEquivalents, AccountCategory.Receivables, AccountCategory.Inventory, AccountCategory.OtherCurrentAssets];

    private static readonly AccountCategory[] NonCurrentAssets = [AccountCategory.FixedAssets, AccountCategory.OtherNonCurrentAssets];

    public async Task<TrialBalanceDto> TrialBalanceAsync(ReportQuery query, CancellationToken ct)
    {
        var (company, from, to) = await RangeAsync(query, ct);
        var lines = await LinesAsync(query, ct);
        var sums = await lines.Where(l => l.Date <= to && !(query.ExcludeClosing && l.Kind == JournalEntryKind.Closing && l.Date >= from))
            .GroupBy(l => l.AccountId)
            .Select(g => new
            {
                AccountId = g.Key,
                OpeningD = g.Sum(l => l.Date < from ? l.DebitBase : 0m),
                OpeningC = g.Sum(l => l.Date < from ? l.CreditBase : 0m),
                PeriodD = g.Sum(l => l.Date >= from ? l.DebitBase : 0m),
                PeriodC = g.Sum(l => l.Date >= from ? l.CreditBase : 0m),
            }).ToListAsync(ct);
        var accounts = await AccountsAsync(company.Id, ct);
        var leaf = sums.ToDictionary(s => s.AccountId, s => (Opening: s.OpeningD - s.OpeningC, PeriodD: s.PeriodD, PeriodC: s.PeriodC));

        // Group accounts show the sum of their leaves.
        var rolled = accounts.Values.ToDictionary(a => a.Id, _ => (Opening: 0m, PeriodD: 0m, PeriodC: 0m));
        foreach (var (accountId, v) in leaf)
        {
            for (var a = accounts.GetValueOrDefault(accountId); a is not null; a = a.ParentId is { } p ? accounts.GetValueOrDefault(p) : null)
            {
                var r = rolled[a.Id];
                rolled[a.Id] = (r.Opening + v.Opening, r.PeriodD + v.PeriodD, r.PeriodC + v.PeriodC);
            }
        }

        var rows = accounts.Values
            .Where(a => query.Level is null || a.Level <= query.Level)
            .Select(a => (Account: a, V: rolled[a.Id]))
            .Where(x => query.IncludeZero || x.V.Opening != 0 || x.V.PeriodD != 0 || x.V.PeriodC != 0)
            .OrderBy(x => x.Account.Code, StringComparer.Ordinal)
            .Select(x =>
            {
                var closing = x.V.Opening + x.V.PeriodD - x.V.PeriodC;
                return new TrialBalanceRow(x.Account.Id, x.Account.Code, x.Account.NameAr, x.Account.NameEn, x.Account.ParentId, x.Account.Level, x.Account.IsGroup,
                    x.Account.Type, Math.Max(x.V.Opening, 0), Math.Max(-x.V.Opening, 0), x.V.PeriodD, x.V.PeriodC, Math.Max(closing, 0), Math.Max(-closing, 0));
            }).ToList();

        var totals = leaf.Values.Aggregate(new TrialBalanceTotals(0, 0, 0, 0, 0, 0), (t, v) =>
        {
            var closing = v.Opening + v.PeriodD - v.PeriodC;
            return new TrialBalanceTotals(t.OpeningDebit + Math.Max(v.Opening, 0), t.OpeningCredit + Math.Max(-v.Opening, 0), t.PeriodDebit + v.PeriodD,
                t.PeriodCredit + v.PeriodC, t.ClosingDebit + Math.Max(closing, 0), t.ClosingCredit + Math.Max(-closing, 0));
        });
        return new TrialBalanceDto(company.Id, company.BaseCurrency, from, to, rows, totals);
    }

    public async Task<GeneralLedgerDto> GeneralLedgerAsync(ReportQuery query, CancellationToken ct)
    {
        var (company, from, to) = await RangeAsync(query, ct);
        var accounts = await AccountsAsync(company.Id, ct);
        var lines = await LinesAsync(query, ct);
        if (query.AccountId is { } accountId)
        {
            if (!accounts.ContainsKey(accountId))
            {
                throw ApiException.NotFound(AccountingErrorCodes.AccountNotFound);
            }

            var ids = Leaves(accounts, accountId).ToList();
            lines = lines.Where(l => ids.Contains(l.AccountId));
        }

        var opening = await lines.Where(l => l.Date < from).GroupBy(l => l.AccountId)
            .Select(g => new { AccountId = g.Key, Balance = g.Sum(l => l.DebitBase) - g.Sum(l => l.CreditBase) })
            .ToDictionaryAsync(x => x.AccountId, x => x.Balance, ct);
        var inRange = lines.Where(l => l.Date >= from && l.Date <= to);
        if (await inRange.CountAsync(ct) > MaxLedgerLines)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.ReportTooLarge, "Choose an account or a shorter period.", new { max = MaxLedgerLines });
        }

        var rows = await (from l in inRange
                          join e in db.JournalEntries.AsNoTracking() on l.EntryId equals e.Id
                          orderby l.AccountId, l.Date, e.EntryNumber, l.LineNo
                          select new
                          {
                              l.AccountId, e.Id, e.EntryNumber, l.Date, e.Kind, e.SourceType, e.SourceId, e.SourceNumber,
                              Description = l.Description ?? e.Description, l.BranchId, l.CostCenterId, l.CurrencyCode, l.Debit, l.Credit, l.DebitBase, l.CreditBase,
                          }).ToListAsync(ct);

        var result = new List<LedgerAccountDto>();
        foreach (var id in rows.Select(r => r.AccountId).Concat(opening.Where(o => o.Value != 0).Select(o => o.Key)).Distinct()
                     .OrderBy(id => accounts.TryGetValue(id, out var a) ? a.Code : "", StringComparer.Ordinal))
        {
            var account = accounts[id];
            var balance = opening.GetValueOrDefault(id);
            var openingBalance = balance;
            var ledger = new List<LedgerLineDto>();
            foreach (var r in rows.Where(r => r.AccountId == id))
            {
                balance += r.DebitBase - r.CreditBase;
                ledger.Add(new LedgerLineDto(r.Id, r.EntryNumber, r.Date, r.Kind, r.SourceType, r.SourceId, r.SourceNumber, r.Description, r.BranchId, r.CostCenterId,
                    r.CurrencyCode, r.Debit, r.Credit, r.DebitBase, r.CreditBase, balance));
            }

            result.Add(new LedgerAccountDto(id, account.Code, account.NameAr, account.NameEn, openingBalance, ledger.Sum(l => l.DebitBase), ledger.Sum(l => l.CreditBase),
                balance, ledger));
        }

        return new GeneralLedgerDto(company.Id, company.BaseCurrency, from, to, result);
    }

    public async Task<JournalReportDto> JournalAsync(ReportQuery query, CancellationToken ct)
    {
        var (company, from, to) = await RangeAsync(query, ct);
        var lines = (await LinesAsync(query, ct)).Where(l => l.Date >= from && l.Date <= to);
        var entryIds = lines.Select(l => l.EntryId).Distinct();
        var entries = db.JournalEntries.AsNoTracking().Where(e => entryIds.Contains(e.Id));
        var total = await entries.CountAsync(ct);
        var pageSize = Math.Clamp(query.PageSize, 1, 500);
        var page = Math.Max(1, query.Page);
        var pageEntries = await entries.OrderBy(e => e.Date).ThenBy(e => e.EntryNumber).Skip((page - 1) * pageSize).Take(pageSize).ToListAsync(ct);
        var ids = pageEntries.Select(e => e.Id).ToList();
        var pageLines = await lines.Where(l => ids.Contains(l.EntryId)).OrderBy(l => l.LineNo).ToListAsync(ct);
        var accounts = await AccountsAsync(company.Id, ct);
        return new JournalReportDto(company.Id, from, to, page, pageSize, total, pageEntries.Select(e =>
        {
            var own = pageLines.Where(l => l.EntryId == e.Id).Select(l => new JournalReportLine(l.LineNo, l.AccountId, accounts[l.AccountId].Code, accounts[l.AccountId].NameAr,
                accounts[l.AccountId].NameEn, l.BranchId, l.CostCenterId, l.Description, l.CurrencyCode, l.Debit, l.Credit, l.DebitBase, l.CreditBase)).ToList();
            return new JournalReportEntry(e.Id, e.EntryNumber, e.Date, e.Kind, e.SourceType, e.SourceId, e.SourceNumber, e.Description, e.ReversalOfEntryId,
                own.Sum(l => l.DebitBase), own.Sum(l => l.CreditBase), own);
        }).ToList());
    }

    /// <summary>Every entry of the range (the export of the journal), up to <see cref="MaxLedgerLines"/> lines.</summary>
    public async Task<JournalReportDto> JournalAllAsync(ReportQuery query, CancellationToken ct)
    {
        var (_, from, to) = await RangeAsync(query, ct);
        if (await (await LinesAsync(query, ct)).CountAsync(l => l.Date >= from && l.Date <= to, ct) > MaxLedgerLines)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.ReportTooLarge, "Choose a shorter period.", new { max = MaxLedgerLines });
        }

        var first = await JournalAsync(query with { Page = 1, PageSize = 500 }, ct);
        var entries = first.Entries.ToList();
        for (var page = 2; entries.Count < first.Total; page++)
        {
            var next = await JournalAsync(query with { Page = page, PageSize = 500 }, ct);
            if (next.Entries.Count == 0)
            {
                break;
            }

            entries.AddRange(next.Entries);
        }

        return first with { PageSize = entries.Count, Entries = entries };
    }

    /// <summary>The income statement for the range. Closing entries are left out, so a closed year still shows its profit.</summary>
    public async Task<StatementDto> IncomeStatementAsync(ReportQuery query, CancellationToken ct)
    {
        var (company, from, to) = await RangeAsync(query, ct);
        var compare = CompareRange(query.Compare, from, to);
        var accounts = await AccountsAsync(company.Id, ct);
        var current = await MovementsAsync(query, from, to, excludeClosing: true, ct);
        var previous = compare is { } c ? await MovementsAsync(query, c.From, c.To, excludeClosing: true, ct) : null;

        var lines = new List<StatementLine>();
        decimal Section(string key, string ar, string en, AccountCategory[] categories, bool creditPositive, out decimal? compareTotal)
        {
            var (amount, cmp) = AddSection(lines, key, ar, en, accounts, categories, creditPositive, current, previous);
            compareTotal = cmp;
            return amount;
        }

        var revenue = Section("revenue", "الإيرادات", "Revenue", [AccountCategory.Revenue], true, out var revenueC);
        var cost = Section("costOfSales", "تكلفة المبيعات", "Cost of sales", [AccountCategory.CostOfSales], false, out var costC);
        var gross = Total(lines, "grossProfit", "مجمل الربح", "Gross profit", revenue - cost, revenueC - costC);
        var operating = Section("operatingExpenses", "المصروفات التشغيلية", "Operating expenses", [AccountCategory.OperatingExpenses], false, out var operatingC);
        var operatingProfit = Total(lines, "operatingProfit", "الربح التشغيلي", "Operating profit", gross.Amount - operating, gross.Compare - operatingC);
        var otherIncome = Section("otherIncome", "إيرادات أخرى", "Other income", [AccountCategory.OtherIncome], true, out var otherIncomeC);
        var otherExpenses = Section("otherExpenses", "مصروفات أخرى", "Other expenses", [AccountCategory.OtherExpenses], false, out var otherExpensesC);
        var beforeTax = Total(lines, "profitBeforeTax", "الربح قبل الضريبة", "Profit before tax", operatingProfit.Amount + otherIncome - otherExpenses,
            operatingProfit.Compare + otherIncomeC - otherExpensesC);
        var tax = Section("incomeTax", "الضرائب والزكاة", "Income tax and zakat", [AccountCategory.IncomeTax], false, out var taxC);
        var net = Total(lines, "netProfit", "صافي الربح", "Net profit", beforeTax.Amount - tax, beforeTax.Compare - taxC);
        return new StatementDto("income-statement", company.Id, company.BaseCurrency, from, to, compare?.From, compare?.To, lines, net.Amount, net.Compare, true);
    }

    /// <summary>The balance sheet at <c>To</c>. Profit not yet closed into retained earnings shows as its own equity line.</summary>
    public async Task<StatementDto> BalanceSheetAsync(ReportQuery query, CancellationToken ct)
    {
        var (company, _, asOf) = await RangeAsync(query, ct);
        var compareDate = CompareDate(query.Compare, asOf);
        var accounts = await AccountsAsync(company.Id, ct);
        var current = await BalancesAsync(query, asOf, ct);
        var previous = compareDate is { } d ? await BalancesAsync(query, d, ct) : null;
        var lines = new List<StatementLine>();

        var currentAssets = AddSection(lines, "currentAssets", "الأصول المتداولة", "Current assets", accounts, CurrentAssets, false, current, previous);
        var nonCurrentAssets = AddSection(lines, "nonCurrentAssets", "الأصول غير المتداولة", "Non-current assets", accounts, NonCurrentAssets, false, current, previous);
        var assets = Total(lines, "totalAssets", "إجمالي الأصول", "Total assets", currentAssets.Amount + nonCurrentAssets.Amount,
            currentAssets.Compare + nonCurrentAssets.Compare);
        var currentLiabilities = AddSection(lines, "currentLiabilities", "الخصوم المتداولة", "Current liabilities", accounts,
            [AccountCategory.CurrentLiabilities], true, current, previous);
        var nonCurrentLiabilities = AddSection(lines, "nonCurrentLiabilities", "الخصوم غير المتداولة", "Non-current liabilities", accounts,
            [AccountCategory.NonCurrentLiabilities], true, current, previous);
        var liabilities = Total(lines, "totalLiabilities", "إجمالي الخصوم", "Total liabilities", currentLiabilities.Amount + nonCurrentLiabilities.Amount,
            currentLiabilities.Compare + nonCurrentLiabilities.Compare);

        var unclosed = -ProfitAndLoss(accounts, current);
        var unclosedCompare = previous is null ? (decimal?)null : -ProfitAndLoss(accounts, previous);
        var equityLines = new List<StatementLine>();
        var equity = AddSection(equityLines, "equity", "حقوق الملكية", "Equity", accounts, [AccountCategory.Equity], true, current, previous);
        // The heading and the section total stay around the extra line.
        var totalLine = equityLines[^1];
        equityLines.Insert(equityLines.Count - 1, new StatementLine("currentProfit", "أرباح الفترة غير المقفلة", "Profit of the period (not yet closed)",
            unclosed, unclosedCompare, false, 2));
        equityLines[^1] = totalLine with { Amount = equity.Amount + unclosed, Compare = equity.Compare + unclosedCompare };
        lines.AddRange(equityLines);
        var liabilitiesAndEquity = Total(lines, "totalLiabilitiesAndEquity", "إجمالي الخصوم وحقوق الملكية", "Total liabilities and equity",
            liabilities.Amount + equity.Amount + unclosed, liabilities.Compare + equity.Compare + unclosedCompare);

        return new StatementDto("balance-sheet", company.Id, company.BaseCurrency, asOf, asOf, compareDate, compareDate, lines, assets.Amount, assets.Compare,
            assets.Amount == liabilitiesAndEquity.Amount);
    }

    /// <summary>
    /// The cash-flow statement, indirect method: net profit, then the change of every non-cash balance-sheet account
    /// by its activity (operating, investing, financing). It always explains the change in cash and equivalents.
    /// </summary>
    public async Task<StatementDto> CashFlowAsync(ReportQuery query, CancellationToken ct)
    {
        var (company, from, to) = await RangeAsync(query, ct);
        var compare = CompareRange(query.Compare, from, to);
        var accounts = await AccountsAsync(company.Id, ct);
        var current = await MovementsAsync(query, from, to, excludeClosing: true, ct);
        var previous = compare is { } c ? await MovementsAsync(query, c.From, c.To, excludeClosing: true, ct) : null;
        var lines = new List<StatementLine>();

        var net = -ProfitAndLoss(accounts, current);
        var netCompare = previous is null ? (decimal?)null : -ProfitAndLoss(accounts, previous);
        lines.Add(new StatementLine("netProfit", "صافي الربح", "Net profit", net, netCompare, false, 1));
        var operating = ActivitySection(lines, "operating", CashFlowActivity.Operating, accounts, current, previous);
        var operatingTotal = Total(lines, "netOperating", "صافي التدفق من الأنشطة التشغيلية", "Net cash from operating activities",
            net + operating.Amount, netCompare + operating.Compare);
        var investing = ActivitySection(lines, "investing", CashFlowActivity.Investing, accounts, current, previous);
        var investingTotal = Total(lines, "netInvesting", "صافي التدفق من الأنشطة الاستثمارية", "Net cash from investing activities", investing.Amount, investing.Compare);
        var financing = ActivitySection(lines, "financing", CashFlowActivity.Financing, accounts, current, previous);
        var financingTotal = Total(lines, "netFinancing", "صافي التدفق من الأنشطة التمويلية", "Net cash from financing activities", financing.Amount, financing.Compare);
        var change = Total(lines, "netChange", "صافي التغير في النقدية", "Net change in cash",
            operatingTotal.Amount + investingTotal.Amount + financingTotal.Amount, operatingTotal.Compare + investingTotal.Compare + financingTotal.Compare);

        var cashIds = accounts.Values.Where(a => !a.IsGroup && a.CashFlow == CashFlowActivity.Cash).Select(a => a.Id).ToHashSet();
        var openingCash = (await BalancesAsync(query, from.AddDays(-1), ct)).Where(b => cashIds.Contains(b.Key)).Sum(b => b.Value);
        var closingCash = (await BalancesAsync(query, to, ct)).Where(b => cashIds.Contains(b.Key)).Sum(b => b.Value);
        decimal? openingCompare = null, closingCompare = null;
        if (compare is { } range)
        {
            openingCompare = (await BalancesAsync(query, range.From.AddDays(-1), ct)).Where(b => cashIds.Contains(b.Key)).Sum(b => b.Value);
            closingCompare = (await BalancesAsync(query, range.To, ct)).Where(b => cashIds.Contains(b.Key)).Sum(b => b.Value);
        }

        lines.Add(new StatementLine("openingCash", "النقدية أول الفترة", "Cash at the beginning", openingCash, openingCompare, false, 1));
        lines.Add(new StatementLine("closingCash", "النقدية آخر الفترة", "Cash at the end", closingCash, closingCompare, true, 1));
        return new StatementDto("cash-flow", company.Id, company.BaseCurrency, from, to, compare?.From, compare?.To, lines, change.Amount, change.Compare,
            openingCash + change.Amount == closingCash);
    }

    // ---------------------------------------------------------------------------------------------

    private (decimal Amount, decimal? Compare) ActivitySection(List<StatementLine> lines, string key, CashFlowActivity activity,
        IReadOnlyDictionary<Guid, Account> accounts, IReadOnlyDictionary<Guid, decimal> current, IReadOnlyDictionary<Guid, decimal>? previous)
    {
        var (ar, en) = activity switch
        {
            CashFlowActivity.Operating => ("التغير في رأس المال العامل", "Changes in working capital"),
            CashFlowActivity.Investing => ("الأنشطة الاستثمارية", "Investing activities"),
            _ => ("الأنشطة التمويلية", "Financing activities"),
        };
        lines.Add(new StatementLine(key, ar, en, 0, null, false, 1));
        var members = accounts.Values.Where(a => !a.IsGroup && AccountRules.IsBalanceSheet(a.Type)
                                                 && (a.CashFlow == activity || (activity == CashFlowActivity.Operating && a.CashFlow == CashFlowActivity.None)))
            .OrderBy(a => a.Code, StringComparer.Ordinal).ToList();
        decimal amount = 0;
        decimal? compare = previous is null ? null : 0;
        foreach (var a in members)
        {
            // A rise in an asset uses cash; a rise in a liability or equity brings it.
            var value = -current.GetValueOrDefault(a.Id);
            var cmp = previous is null ? (decimal?)null : -previous.GetValueOrDefault(a.Id);
            if (value == 0 && (cmp ?? 0) == 0)
            {
                continue;
            }

            lines.Add(new StatementLine($"{key}.{a.Code}", a.NameAr, a.NameEn, value, cmp, false, 2, a.Id, a.Code));
            amount += value;
            compare += cmp;
        }

        return (amount, compare);
    }

    private static (decimal Amount, decimal? Compare) AddSection(List<StatementLine> lines, string key, string ar, string en, IReadOnlyDictionary<Guid, Account> accounts,
        AccountCategory[] categories, bool creditPositive, IReadOnlyDictionary<Guid, decimal> current, IReadOnlyDictionary<Guid, decimal>? previous)
    {
        lines.Add(new StatementLine(key, ar, en, 0, null, false, 1));
        var sign = creditPositive ? -1m : 1m;
        decimal amount = 0;
        decimal? compare = previous is null ? null : 0;
        foreach (var a in accounts.Values.Where(a => !a.IsGroup && categories.Contains(a.Category)).OrderBy(a => a.Code, StringComparer.Ordinal))
        {
            var value = sign * current.GetValueOrDefault(a.Id);
            var cmp = previous is null ? (decimal?)null : sign * previous.GetValueOrDefault(a.Id);
            if (value == 0 && (cmp ?? 0) == 0)
            {
                continue;
            }

            lines.Add(new StatementLine($"{key}.{a.Code}", a.NameAr, a.NameEn, value, cmp, false, 2, a.Id, a.Code));
            amount += value;
            compare += cmp;
        }

        lines.Add(new StatementLine($"{key}.total", $"إجمالي {ar}", $"Total {en.ToLowerInvariant()}", amount, compare, true, 1));
        return (amount, compare);
    }

    private static StatementLine Total(List<StatementLine> lines, string key, string ar, string en, decimal amount, decimal? compare)
    {
        var line = new StatementLine(key, ar, en, amount, compare, true, 0);
        lines.Add(line);
        return line;
    }

    /// <summary>Debit-minus-credit of all income-statement accounts (negative is a profit).</summary>
    private static decimal ProfitAndLoss(IReadOnlyDictionary<Guid, Account> accounts, IReadOnlyDictionary<Guid, decimal> values) =>
        values.Where(v => accounts.TryGetValue(v.Key, out var a) && !AccountRules.IsBalanceSheet(a.Type)).Sum(v => v.Value);

    private async Task<IReadOnlyDictionary<Guid, decimal>> MovementsAsync(ReportQuery query, DateOnly from, DateOnly to, bool excludeClosing, CancellationToken ct)
    {
        var lines = (await LinesAsync(query, ct)).Where(l => l.Date >= from && l.Date <= to);
        if (excludeClosing)
        {
            lines = lines.Where(l => l.Kind != JournalEntryKind.Closing);
        }

        return await lines.GroupBy(l => l.AccountId)
            .Select(g => new { g.Key, Value = g.Sum(l => l.DebitBase) - g.Sum(l => l.CreditBase) })
            .ToDictionaryAsync(x => x.Key, x => x.Value, ct);
    }

    private async Task<IReadOnlyDictionary<Guid, decimal>> BalancesAsync(ReportQuery query, DateOnly asOf, CancellationToken ct) =>
        await (await LinesAsync(query, ct)).Where(l => l.Date <= asOf).GroupBy(l => l.AccountId)
            .Select(g => new { g.Key, Value = g.Sum(l => l.DebitBase) - g.Sum(l => l.CreditBase) })
            .ToDictionaryAsync(x => x.Key, x => x.Value, ct);

    /// <summary>The company's lines, cut to the branch and cost-center filters and to the user's data scope.</summary>
    private async Task<IQueryable<JournalLine>> LinesAsync(ReportQuery query, CancellationToken ct)
    {
        var lines = db.JournalLines.AsNoTracking().Where(l => l.CompanyId == query.CompanyId);
        var scope = await scopes.GetAsync(ct);
        if (query.BranchId is { } branch)
        {
            if (!scope.Allows(branch))
            {
                throw ApiException.Forbidden(OrganizationErrorCodes.BranchOutOfScope);
            }

            lines = lines.Where(l => l.BranchId == branch);
        }
        else if (!scope.AllBranches)
        {
            var allowed = scope.BranchIds.ToList();
            lines = lines.Where(l => allowed.Contains(l.BranchId));
        }

        if (query.CostCenterId is { } costCenter)
        {
            lines = lines.Where(l => l.CostCenterId == costCenter);
        }

        return lines;
    }

    private async Task<IReadOnlyDictionary<Guid, Account>> AccountsAsync(Guid companyId, CancellationToken ct) =>
        await db.Accounts.AsNoTracking().IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete])
            .Where(a => a.CompanyId == companyId).ToDictionaryAsync(a => a.Id, ct);

    private static IEnumerable<Guid> Leaves(IReadOnlyDictionary<Guid, Account> accounts, Guid rootId)
    {
        var children = accounts.Values.Where(a => a.ParentId is not null).ToLookup(a => a.ParentId!.Value);
        var stack = new Stack<Guid>([rootId]);
        while (stack.Count > 0)
        {
            var id = stack.Pop();
            if (!accounts[id].IsGroup)
            {
                yield return id;
            }

            foreach (var child in children[id])
            {
                stack.Push(child.Id);
            }
        }
    }

    /// <summary>The date range of a query: an explicit range, a fiscal period, or a fiscal year; by default the year to date.</summary>
    internal async Task<(CompanyInfo Company, DateOnly From, DateOnly To)> RangeAsync(ReportQuery query, CancellationToken ct)
    {
        var company = await cache.CompanyAsync(query.CompanyId, ct);
        if (query.PeriodId is { } periodId)
        {
            var period = await db.FiscalPeriods.AsNoTracking().FirstOrDefaultAsync(p => p.Id == periodId && p.CompanyId == company.Id, ct) ?? throw ApiException.NotFound();
            return (company, period.StartDate, period.EndDate);
        }

        if (query.FiscalYearId is { } yearId)
        {
            var year = await db.FiscalYears.AsNoTracking().FirstOrDefaultAsync(y => y.Id == yearId && y.CompanyId == company.Id, ct) ?? throw ApiException.NotFound();
            return (company, year.StartDate, year.EndDate);
        }

        var to = query.To ?? AccountingClock.Today(time, company.TimeZone);
        var from = query.From ?? FiscalCalendar.YearContaining(to, company.FiscalYearStartMonth).Start;
        if (from > to)
        {
            throw ApiException.Validation("from", "AFTER_TO");
        }

        return (company, from, to);
    }

    /// <summary>The previous period of the same length (whole months stay whole months), or the same dates a year earlier.</summary>
    internal static (DateOnly From, DateOnly To)? CompareRange(ReportComparison compare, DateOnly from, DateOnly to)
    {
        switch (compare)
        {
            case ReportComparison.PreviousYear:
                return (from.AddYears(-1), to.AddYears(-1));
            case ReportComparison.PreviousPeriod:
                if (from.Day == 1 && to == FiscalCalendar.LastDayOfMonth(to))
                {
                    var months = (to.Year - from.Year) * 12 + to.Month - from.Month + 1;
                    var start = from.AddMonths(-months);
                    return (start, FiscalCalendar.LastDayOfMonth(start.AddMonths(months - 1)));
                }

                var days = to.DayNumber - from.DayNumber + 1;
                return (from.AddDays(-days), from.AddDays(-1));
            default:
                return null;
        }
    }

    internal static DateOnly? CompareDate(ReportComparison compare, DateOnly asOf) => compare switch
    {
        ReportComparison.PreviousYear => asOf.AddYears(-1),
        ReportComparison.PreviousPeriod => asOf == FiscalCalendar.LastDayOfMonth(asOf)
            ? FiscalCalendar.LastDayOfMonth(asOf.AddMonths(-1))
            : asOf.AddMonths(-1),
        _ => null,
    };
}
