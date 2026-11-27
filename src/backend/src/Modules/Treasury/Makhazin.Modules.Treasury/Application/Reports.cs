using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Treasury.Application;

public sealed record BookLineDto(DateOnly Date, long EntryNumber, string SourceType, string? SourceNumber, string? Description, string? Reference, decimal Debit,
    decimal Credit, decimal Balance, decimal DebitBase, decimal CreditBase, decimal BalanceBase, Guid? SourceId = null);

/// <summary>The cash or bank book: the account's ledger lines with the opening balance and a running balance, in its currency and in base.</summary>
public sealed record CashBookDto(Guid AccountId, string Code, string NameAr, string NameEn, TreasuryAccountKind Kind, string CurrencyCode, string BaseCurrency,
    DateOnly From, DateOnly To, decimal OpeningBalance, decimal OpeningBalanceBase, decimal TotalDebit, decimal TotalCredit, decimal ClosingBalance,
    decimal ClosingBalanceBase, IReadOnlyList<BookLineDto> Lines);

public sealed record ChequeReportRow(Guid Id, TreasuryDirection Direction, string Number, string? BankName, string? Party, Guid? PartnerId, string? PartnerName,
    DateOnly Date, DateOnly DueDate, int DaysToDue, decimal Amount, string CurrencyCode, decimal AmountBase, string Status, string? SourceNumber, Guid AccountId,
    string AccountCode);

public sealed record ChequeStatusTotal(TreasuryDirection Direction, string Status, int Count, decimal AmountBase);

/// <summary>Open cheques (in the safe, under collection, issued) by how soon they fall due.</summary>
public sealed record ChequeDueBucket(TreasuryDirection Direction, string Bucket, int Count, decimal AmountBase);

public sealed record ChequeReport(Guid CompanyId, DateOnly AsOf, string BaseCurrency, IReadOnlyList<ChequeReportRow> Rows, IReadOnlyList<ChequeStatusTotal> ByStatus,
    IReadOnlyList<ChequeDueBucket> ByDue);

public sealed record ChequeReportQuery(Guid CompanyId, TreasuryDirection? Direction = null, string? Status = null, DateOnly? DueFrom = null, DateOnly? DueTo = null,
    Guid? AccountId = null, DateOnly? AsOf = null);

public sealed record CustodyRow(Guid CustodianId, string Code, string NameAr, string NameEn, string CurrencyCode, decimal Advanced, decimal Settled, decimal Balance,
    decimal BalanceBase, DateOnly? OldestOpenAdvance, int DaysOpen, DateOnly? LastMovement);

/// <summary>Open custody per employee and currency, with the employee-custody account's ledger balance for comparison.</summary>
public sealed record CustodyReport(Guid CompanyId, DateOnly AsOf, string BaseCurrency, IReadOnlyList<CustodyRow> Rows, decimal TotalBase, decimal LedgerBalanceBase);

public sealed record ReconciliationStatusRow(
    Guid AccountId,
    string Code,
    string NameAr,
    string NameEn,
    string CurrencyCode,
    DateOnly? LastReconciledOn,
    decimal? LastStatementBalance,
    Guid? OpenReconciliationId,
    DateOnly? OpenReconciliationDate,
    DateOnly? LastStatementDate,
    int UnmatchedStatementLines,
    decimal UnmatchedStatementAmount,
    [property: SensitiveField(TreasuryPermissions.ViewBalances)] decimal? BookBalance);

/// <summary>The treasury reports (PHASES P7): cash and bank book, cheques by status and due date, open custody, reconciliation status.</summary>
public sealed class TreasuryReports(
    TreasuryDbContext db,
    TreasuryAccess access,
    IGeneralLedger ledger,
    IExchangeRates rates,
    IPostingSetup setup,
    IPartnerDirectory partners,
    IOrganizationDirectory organization,
    TimeProvider time)
{
    public async Task<CompanyInfo> CompanyAsync(Guid companyId, CancellationToken ct) =>
        await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);

    public async Task<DateOnly> TodayAsync(Guid companyId, CancellationToken ct) => TreasuryClock.Today(time, (await CompanyAsync(companyId, ct)).TimeZone);

    public async Task<CashBookDto> BookAsync(Guid accountId, DateOnly? from, DateOnly? to, CancellationToken ct)
    {
        var account = await access.RequireVisibleAsync(accountId, ct);
        var today = await TodayAsync(account.CompanyId, ct);
        var end = to ?? today;
        var start = from ?? new DateOnly(end.Year, end.Month, 1);
        if (start > end)
        {
            throw ApiException.Validation("from", "AFTER_TO");
        }

        var baseCurrency = await rates.BaseCurrencyAsync(account.CompanyId, ct);
        var opening = await TreasuryBalances.OfAsync(ledger, rates, account, start.AddDays(-1), ct);
        var lines = await ledger.AccountLinesAsync(account.CompanyId, account.GlAccountId, start, end, ct: ct);
        var isBase = account.CurrencyCode == baseCurrency;
        var balance = opening.Balance;
        var balanceBase = opening.BalanceBase;
        var rows = new List<BookLineDto>(lines.Count);
        foreach (var l in lines)
        {
            var own = TreasuryBalances.InAccountCurrency(l, account.CurrencyCode, isBase) ?? 0;
            balance += own;
            balanceBase += l.DebitBase - l.CreditBase;
            rows.Add(new BookLineDto(l.Date, l.EntryNumber, l.SourceType, l.SourceNumber, l.Description, l.Reference, own > 0 ? own : 0, own < 0 ? -own : 0, balance,
                l.DebitBase, l.CreditBase, balanceBase, l.SourceId));
        }

        return new CashBookDto(account.Id, account.Code, account.NameAr, account.NameEn, account.Kind, account.CurrencyCode, baseCurrency, start, end, opening.Balance,
            opening.BalanceBase, rows.Sum(r => r.Debit), rows.Sum(r => r.Credit), balance, balanceBase, rows);
    }

    public async Task<ChequeReport> ChequesAsync(ChequeReportQuery q, CancellationToken ct)
    {
        var company = await CompanyAsync(q.CompanyId, ct);
        var asOf = q.AsOf ?? TreasuryClock.Today(time, company.TimeZone);
        var visible = await access.VisibleIdsAsync(ct);
        var accounts = await db.Accounts.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(a => a.CompanyId == company.Id)
            .ToDictionaryAsync(a => a.Id, a => a.Code, ct);
        var rows = new List<ChequeReportRow>();
        if (q.Direction is null or TreasuryDirection.Receipt)
        {
            var incoming = db.IncomingCheques.AsNoTracking().Where(c => c.CompanyId == company.Id && visible.Contains(c.HoldingAccountId));
            if (q.Status is { } status && Enum.TryParse<IncomingChequeStatus>(status, true, out var s))
            {
                incoming = incoming.Where(c => c.Status == s);
            }

            incoming = Filter(incoming, q);
            rows.AddRange((await incoming.OrderBy(c => c.DueDate).Take(5000).ToListAsync(ct)).Select(c => new ChequeReportRow(c.Id, TreasuryDirection.Receipt, c.Number,
                c.BankName, c.Drawer, c.PartnerId, null, c.ReceivedOn, c.DueDate, c.DueDate.DayNumber - asOf.DayNumber, c.Amount, c.CurrencyCode, c.AmountBase,
                c.Status.ToString(), c.SourceNumber, c.DepositAccountId ?? c.HoldingAccountId, accounts.GetValueOrDefault(c.DepositAccountId ?? c.HoldingAccountId) ?? "")));
        }

        if (q.Direction is null or TreasuryDirection.Payment)
        {
            var outgoing = db.OutgoingCheques.AsNoTracking().Where(c => c.CompanyId == company.Id && visible.Contains(c.BankAccountId));
            if (q.Status is { } status && Enum.TryParse<OutgoingChequeStatus>(status, true, out var s))
            {
                outgoing = outgoing.Where(c => c.Status == s);
            }

            if (q.AccountId is { } account)
            {
                outgoing = outgoing.Where(c => c.BankAccountId == account);
            }

            if (q.DueFrom is { } dueFrom)
            {
                outgoing = outgoing.Where(c => c.DueDate >= dueFrom);
            }

            if (q.DueTo is { } dueTo)
            {
                outgoing = outgoing.Where(c => c.DueDate <= dueTo);
            }

            rows.AddRange((await outgoing.OrderBy(c => c.DueDate).Take(5000).ToListAsync(ct)).Select(c => new ChequeReportRow(c.Id, TreasuryDirection.Payment, c.Number,
                null, c.Payee, c.PartnerId, null, c.IssuedOn, c.DueDate, c.DueDate.DayNumber - asOf.DayNumber, c.Amount, c.CurrencyCode, c.AmountBase, c.Status.ToString(),
                c.SourceNumber, c.BankAccountId, accounts.GetValueOrDefault(c.BankAccountId) ?? "")));
        }

        var names = await partners.FindManyAsync(rows.Where(r => r.PartnerId is not null).Select(r => r.PartnerId!.Value), ct);
        rows = rows.Select(r => r.PartnerId is { } p && names.TryGetValue(p, out var info) ? r with { PartnerName = info.NameAr } : r)
            .OrderBy(r => r.DueDate).ThenBy(r => r.Number, StringComparer.Ordinal).ToList();
        var open = rows.Where(r => r.Status is nameof(IncomingChequeStatus.InSafe) or nameof(IncomingChequeStatus.Deposited) or nameof(OutgoingChequeStatus.Issued)).ToList();
        string Bucket(int days) => days switch
        {
            < 0 => "overdue",
            <= 7 => "0-7",
            <= 30 => "8-30",
            <= 90 => "31-90",
            _ => "90+",
        };
        return new ChequeReport(company.Id, asOf, company.BaseCurrency, rows,
            rows.GroupBy(r => (r.Direction, r.Status)).Select(g => new ChequeStatusTotal(g.Key.Direction, g.Key.Status, g.Count(), g.Sum(r => r.AmountBase)))
                .OrderBy(t => t.Direction).ThenBy(t => t.Status, StringComparer.Ordinal).ToList(),
            open.GroupBy(r => (r.Direction, Bucket: Bucket(r.DaysToDue))).Select(g => new ChequeDueBucket(g.Key.Direction, g.Key.Bucket, g.Count(), g.Sum(r => r.AmountBase)))
                .OrderBy(b => b.Direction).ThenBy(b => b.Bucket, StringComparer.Ordinal).ToList());
    }

    private static IQueryable<IncomingCheque> Filter(IQueryable<IncomingCheque> query, ChequeReportQuery q)
    {
        if (q.AccountId is { } account)
        {
            query = query.Where(c => c.HoldingAccountId == account || c.DepositAccountId == account);
        }

        if (q.DueFrom is { } from)
        {
            query = query.Where(c => c.DueDate >= from);
        }

        if (q.DueTo is { } to)
        {
            query = query.Where(c => c.DueDate <= to);
        }

        return query;
    }

    public async Task<CustodyReport> CustodyAsync(Guid companyId, DateOnly? asOf, CancellationToken ct)
    {
        var company = await CompanyAsync(companyId, ct);
        var date = asOf ?? TreasuryClock.Today(time, company.TimeZone);
        var scope = await access.ScopeAsync(ct);
        var entries = db.CustodyEntries.AsNoTracking().Where(e => e.CompanyId == company.Id && e.Date <= date);
        if (!scope.AllBranches)
        {
            var branches = scope.BranchIds.ToList();
            entries = entries.Where(e => branches.Contains(e.BranchId));
        }

        var all = await entries.ToListAsync(ct);
        var custodians = await db.Custodians.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(c => c.CompanyId == company.Id).ToDictionaryAsync(c => c.Id, ct);
        var rows = all.GroupBy(e => (e.CustodianId, e.CurrencyCode))
            .Select(g =>
            {
                var c = custodians[g.Key.CustodianId];
                var oldest = CustodyMath.OldestOpenAdvance(g.Select(e => (e.Date, e.Amount)));
                return new CustodyRow(c.Id, c.Code, c.NameAr, c.NameEn, g.Key.CurrencyCode, g.Where(e => e.Amount > 0).Sum(e => e.Amount), -g.Where(e => e.Amount < 0).Sum(e => e.Amount),
                    g.Sum(e => e.Amount), g.Sum(e => e.AmountBase), oldest, oldest is { } o ? date.DayNumber - o.DayNumber : 0, g.Max(e => e.Date));
            })
            .Where(r => r.Balance != 0 || r.BalanceBase != 0)
            .OrderBy(r => r.Code, StringComparer.Ordinal).ToList();
        var account = await setup.TryResolveAsync(company.Id, PostingPurposes.EmployeeCustody, ct: ct);
        var ledgerBalance = account is { } a ? (await ledger.BalanceAsync(company.Id, a, date, ct: ct)).BalanceBase : 0;
        return new CustodyReport(company.Id, date, company.BaseCurrency, rows, rows.Sum(r => r.BalanceBase), ledgerBalance);
    }

    public async Task<IReadOnlyList<ReconciliationStatusRow>> ReconciliationStatusAsync(Guid companyId, CancellationToken ct)
    {
        await CompanyAsync(companyId, ct);
        var banks = await (await access.AccountsAsync(db.Accounts.AsNoTracking(), ct))
            .Where(a => a.CompanyId == companyId && a.Kind == TreasuryAccountKind.BankAccount).OrderBy(a => a.Code).ToListAsync(ct);
        var showBalances = await access.SeesBalancesAsync(ct);
        var rows = new List<ReconciliationStatusRow>();
        foreach (var bank in banks)
        {
            var last = await db.Reconciliations.AsNoTracking().Where(r => r.BankAccountId == bank.Id && r.Status == ReconciliationStatus.Closed)
                .OrderByDescending(r => r.Date).FirstOrDefaultAsync(ct);
            var open = await db.Reconciliations.AsNoTracking().FirstOrDefaultAsync(r => r.BankAccountId == bank.Id && r.Status == ReconciliationStatus.Open, ct);
            var unmatched = await db.StatementLines.AsNoTracking().Where(l => l.BankAccountId == bank.Id && l.MatchId == null)
                .GroupBy(_ => 1).Select(g => new { Count = g.Count(), Amount = g.Sum(l => l.Amount) }).FirstOrDefaultAsync(ct);
            var lastStatement = await db.Statements.AsNoTracking().Where(s => s.BankAccountId == bank.Id).MaxAsync(s => (DateOnly?)s.ToDate, ct);
            decimal? book = showBalances ? (await TreasuryBalances.OfAsync(ledger, rates, bank, null, ct)).Balance : null;
            rows.Add(new ReconciliationStatusRow(bank.Id, bank.Code, bank.NameAr, bank.NameEn, bank.CurrencyCode, last?.Date, last?.StatementBalance, open?.Id, open?.Date,
                lastStatement, unmatched?.Count ?? 0, unmatched?.Amount ?? 0, book));
        }

        return rows;
    }
}

/// <summary>The treasury reports as Excel/PDF tables (<see cref="ITableExporter"/>).</summary>
public static class TreasuryReportTables
{
    private static string T(bool arabic, string ar, string en) => arabic ? ar : en;

    public static ExportTable Book(CashBookDto b, bool arabic) => new("tr.book", "دفتر الخزينة والبنك", "Cash and bank book",
    [
        new("date", "التاريخ", "Date", ListFieldType.Date),
        new("entry", "رقم القيد", "Entry", ListFieldType.Number),
        new("document", "المستند", "Document"),
        new("description", "البيان", "Description"),
        new("debit", "مدين", "Debit", ListFieldType.Money),
        new("credit", "دائن", "Credit", ListFieldType.Money),
        new("balance", "الرصيد", "Balance", ListFieldType.Money),
    ],
    [
        new Dictionary<string, object?> { ["description"] = T(arabic, "رصيد أول المدة", "Opening balance"), ["balance"] = b.OpeningBalance },
        .. b.Lines.Select(l => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["date"] = l.Date, ["entry"] = l.EntryNumber, ["document"] = l.SourceNumber, ["description"] = l.Description, ["debit"] = l.Debit, ["credit"] = l.Credit,
            ["balance"] = l.Balance,
        }),
        new Dictionary<string, object?> { ["description"] = T(arabic, "الإجمالي", "Total"), ["debit"] = b.TotalDebit, ["credit"] = b.TotalCredit, ["balance"] = b.ClosingBalance },
    ],
    $"{b.Code} · {b.NameAr} · {b.CurrencyCode} · {b.From:yyyy-MM-dd} → {b.To:yyyy-MM-dd}", $"{b.Code} · {b.NameEn} · {b.CurrencyCode} · {b.From:yyyy-MM-dd} → {b.To:yyyy-MM-dd}");

    public static ExportTable Cheques(ChequeReport r, bool arabic) => new("tr.cheques", "الشيكات حسب الحالة والاستحقاق", "Cheques by status and due date",
    [
        new("direction", "النوع", "Direction"),
        new("number", "رقم الشيك", "Cheque no."),
        new("bank", "البنك", "Bank"),
        new("party", "الساحب / المستفيد", "Drawer / payee"),
        new("partner", "العميل / المورد", "Partner"),
        new("dueDate", "الاستحقاق", "Due date", ListFieldType.Date),
        new("days", "أيام للاستحقاق", "Days to due", ListFieldType.Number),
        new("amount", "المبلغ", "Amount", ListFieldType.Money),
        new("currency", "العملة", "Currency"),
        new("status", "الحالة", "Status"),
        new("document", "المستند", "Document"),
    ],
    r.Rows.Select(c => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
    {
        ["direction"] = c.Direction == TreasuryDirection.Receipt ? T(arabic, "وارد", "Incoming") : T(arabic, "صادر", "Outgoing"), ["number"] = c.Number,
        ["bank"] = c.BankName ?? c.AccountCode, ["party"] = c.Party, ["partner"] = c.PartnerName, ["dueDate"] = c.DueDate, ["days"] = c.DaysToDue, ["amount"] = c.Amount,
        ["currency"] = c.CurrencyCode, ["status"] = c.Status, ["document"] = c.SourceNumber,
    }).ToList(),
    $"{r.AsOf:yyyy-MM-dd}", $"{r.AsOf:yyyy-MM-dd}");

    public static ExportTable Custody(CustodyReport r, bool arabic) => new("tr.custody", "العهد المفتوحة", "Open custody",
    [
        new("code", "الكود", "Code"),
        new("name", "الموظف", "Employee"),
        new("currency", "العملة", "Currency"),
        new("advanced", "المصروف كعهدة", "Advanced", ListFieldType.Money),
        new("settled", "المسوّى", "Settled", ListFieldType.Money),
        new("balance", "الرصيد المفتوح", "Open balance", ListFieldType.Money),
        new("oldest", "أقدم عهدة مفتوحة", "Oldest open advance", ListFieldType.Date),
        new("days", "أيام", "Days", ListFieldType.Number),
    ],
    r.Rows.Select(c => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
    {
        ["code"] = c.Code, ["name"] = arabic ? c.NameAr : c.NameEn, ["currency"] = c.CurrencyCode, ["advanced"] = c.Advanced, ["settled"] = c.Settled,
        ["balance"] = c.Balance, ["oldest"] = c.OldestOpenAdvance, ["days"] = c.DaysOpen,
    }).ToList(),
    $"{r.AsOf:yyyy-MM-dd}", $"{r.AsOf:yyyy-MM-dd}");

    public static ExportTable Reconciliation(IReadOnlyList<ReconciliationStatusRow> rows, bool arabic) => new("tr.reconciliation", "حالة التسويات البنكية",
        "Bank reconciliation status",
    [
        new("code", "الكود", "Code"),
        new("name", "الحساب البنكي", "Bank account"),
        new("currency", "العملة", "Currency"),
        new("lastReconciledOn", "آخر تسوية", "Last reconciled", ListFieldType.Date),
        new("lastStatementBalance", "رصيد الكشف", "Statement balance", ListFieldType.Money),
        new("openReconciliationDate", "تسوية مفتوحة", "Open reconciliation", ListFieldType.Date),
        new("lastStatementDate", "آخر كشف", "Last statement", ListFieldType.Date),
        new("unmatchedLines", "سطور غير مطابقة", "Unmatched lines", ListFieldType.Number),
        new("unmatchedAmount", "مبلغ غير مطابق", "Unmatched amount", ListFieldType.Money),
    ],
    rows.Select(r => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
    {
        ["code"] = r.Code, ["name"] = arabic ? r.NameAr : r.NameEn, ["currency"] = r.CurrencyCode, ["lastReconciledOn"] = r.LastReconciledOn,
        ["lastStatementBalance"] = r.LastStatementBalance, ["openReconciliationDate"] = r.OpenReconciliationDate, ["lastStatementDate"] = r.LastStatementDate,
        ["unmatchedLines"] = r.UnmatchedStatementLines, ["unmatchedAmount"] = r.UnmatchedStatementAmount,
    }).ToList());
}
