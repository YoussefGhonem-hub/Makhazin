using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Treasury.Application;

// ------------------------------------------------------------------------------------------------
// Bank statement import (Excel or CSV, through the P4 import engine)
// ------------------------------------------------------------------------------------------------

/// <summary>
/// A bank statement from Excel or CSV (SPEC §8.4). The bank account is an upload parameter. A line's amount is the signed
/// <c>amount</c> column (deposit positive), or <c>credit</c> (deposits) minus <c>debit</c> (withdrawals), as banks print them for the
/// account holder. A row with a balance and no amount (an opening-balance row) gives the statement's opening balance.
/// </summary>
internal sealed class BankStatementImport : IImportDefinition
{
    public string Key => "tr.bankStatement";
    public string ModuleKey => ModuleKeys.Treasury;
    public string NameAr => "كشف حساب بنكي";
    public string NameEn => "Bank statement";
    public string Permission => Permissions.Key(TreasuryModule.Reconciliation, PermissionAction.Create);

    public IReadOnlyList<ImportParameter> Parameters { get; } =
    [
        new("bankAccountId", "الحساب البنكي", "Bank account", ImportColumnType.Text, true, 40),
        new("closingBalance", "الرصيد الختامي", "Closing balance", ImportColumnType.Number, false),
        new("reference", "مرجع الكشف", "Statement reference", ImportColumnType.Text, false, 100),
    ];

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("date", "التاريخ", "Date", ImportColumnType.Date, true, "2026-11-05",
            ["Transaction date", "Posting date", "Txn date", "تاريخ العملية", "تاريخ الحركة", "تاريخ القيد"]),
        new("valueDate", "تاريخ القيمة", "Value date", ImportColumnType.Date, false, "2026-11-05", ["Value dt"]),
        new("description", "البيان", "Description", ImportColumnType.Text, false, "إيداع شيك 100234",
            ["Narration", "Details", "Particulars", "Transaction details", "الوصف", "التفاصيل", "شرح"], 500),
        new("reference", "المرجع", "Reference", ImportColumnType.Text, false, "100234", ["Ref", "Ref no", "Cheque no", "Cheque number", "رقم الشيك", "رقم المرجع"], 100),
        new("debit", "مدين (سحب)", "Debit (withdrawal)", ImportColumnType.Number, false, "", ["Debit", "Withdrawal", "Withdrawals", "مدين", "سحب", "مسحوبات"]),
        new("credit", "دائن (إيداع)", "Credit (deposit)", ImportColumnType.Number, false, "15000", ["Credit", "Deposit", "Deposits", "دائن", "إيداع", "ايداع", "إيداعات"]),
        new("amount", "المبلغ", "Amount", ImportColumnType.Number, false, "", ["Amount", "Signed amount", "المبلغ"]),
        new("balance", "الرصيد", "Balance", ImportColumnType.Number, false, "", ["Balance", "Running balance", "الرصيد"]),
    ];

    /// <summary>The signed amount of a row: deposit positive. Null when the row has none.</summary>
    internal static decimal? AmountOf(ImportRow row)
    {
        if (row.Number("amount") is { } signed && signed != 0)
        {
            return signed;
        }

        var amount = Math.Abs(row.Number("credit") ?? 0) - Math.Abs(row.Number("debit") ?? 0);
        return amount == 0 ? null : amount;
    }

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var errors = new List<ImportRowError>();
        if (await BankAsync(services, ct) is null)
        {
            errors.Add(new ImportRowError(1, "bankAccountId", TreasuryErrorCodes.AccountNotFound));
        }

        if (rows.All(r => AmountOf(r) is null))
        {
            errors.Add(new ImportRowError(2, "amount", "NO_AMOUNTS"));
        }

        foreach (var row in rows.Where(r => r.Number("debit") is { } d && d != 0 && r.Number("credit") is { } c && c != 0))
        {
            errors.Add(new ImportRowError(row.RowNumber, "credit", "TR_DEBIT_AND_CREDIT"));
        }

        return errors;
    }

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var bank = (await BankAsync(services, ct))!;
        var db = services.GetRequiredService<TreasuryDbContext>();
        var context = services.GetRequiredService<IImportContext>();
        var statement = new BankStatement
        {
            BankAccountId = bank.Id, CompanyId = bank.CompanyId, BranchId = bank.BranchId, Reference = context.Parameter("reference"),
        };
        var lines = new List<BankStatementLine>();
        decimal? opening = null;
        foreach (var row in rows)
        {
            var amount = AmountOf(row);
            if (amount is null)
            {
                opening ??= lines.Count == 0 ? row.Number("balance") : null;
                continue;
            }

            lines.Add(new BankStatementLine
            {
                StatementId = statement.Id, BankAccountId = bank.Id, LineNo = lines.Count + 1, Date = row.Date("date")!.Value, ValueDate = row.Date("valueDate"),
                Description = row.Text("description"), Reference = row.Text("reference"), Amount = amount.Value, Balance = row.Number("balance"),
            });
        }

        statement.FromDate = lines.Min(l => l.Date);
        statement.ToDate = lines.Max(l => l.Date);
        statement.LineCount = lines.Count;
        statement.TotalDeposits = lines.Where(l => l.Amount > 0).Sum(l => l.Amount);
        statement.TotalWithdrawals = -lines.Where(l => l.Amount < 0).Sum(l => l.Amount);
        var closing = context.Parameter("closingBalance") is { } given
            ? new ImportRow(0, new Dictionary<string, string?> { ["v"] = given }).Number("v")
            : lines[^1].Balance;
        statement.ClosingBalance = closing;
        statement.OpeningBalance = opening ?? (lines[0].Balance is { } first ? first - lines[0].Amount : closing is { } c ? c - lines.Sum(l => l.Amount) : null);
        db.Statements.Add(statement);
        db.StatementLines.AddRange(lines);
        await db.SaveChangesAsync(ct);
        return lines.Count;
    }

    private static async Task<TreasuryAccount?> BankAsync(IServiceProvider services, CancellationToken ct)
    {
        var context = services.GetRequiredService<IImportContext>();
        if (!Guid.TryParse(context.Parameter("bankAccountId"), out var id))
        {
            return null;
        }

        try
        {
            var bank = await services.GetRequiredService<TreasuryAccess>().RequireVisibleAsync(id, ct);
            return bank.Kind == TreasuryAccountKind.BankAccount ? bank : null;
        }
        catch (ApiException)
        {
            return null;
        }
    }
}

// ------------------------------------------------------------------------------------------------
// Reconciliation
// ------------------------------------------------------------------------------------------------

public sealed record ReconciliationLineDto(Guid Id, ReconciliationSide Side, DateOnly Date, decimal Amount, string? Description, string? Reference,
    string? SourceType, string? SourceNumber, Guid? MatchId, bool HasEntry, Guid? SourceId = null);

public sealed record ReconciliationMatchDto(Guid Id, BankMatchKind Kind, string? Rule, decimal Amount, IReadOnlyList<Guid> StatementLineIds, IReadOnlyList<Guid> LedgerLineIds);

public sealed record ReconciliationDto(
    Guid Id,
    Guid BankAccountId,
    string AccountCode,
    string AccountNameAr,
    string AccountNameEn,
    string CurrencyCode,
    DateOnly Date,
    DateOnly? StartDate,
    ReconciliationStatus Status,
    decimal StatementBalance,
    decimal BookBalance,
    decimal UnmatchedStatementTotal,
    decimal UnmatchedBookTotal,
    decimal ReconciledBalance,
    decimal Difference,
    int MatchedCount,
    int UnmatchedStatementCount,
    int UnmatchedBookCount,
    IReadOnlyList<ReconciliationLineDto> StatementLines,
    IReadOnlyList<ReconciliationLineDto> BookLines,
    IReadOnlyList<ReconciliationMatchDto> Matches,
    DateTimeOffset? ClosedAt,
    string? Notes,
    string RowVersion);

public sealed record MatchSuggestionDto(Guid StatementLineId, Guid LedgerLineId, MatchRule Rule, int Score, int DayGap, decimal Amount, DateOnly StatementDate,
    DateOnly LedgerDate, string? StatementReference, string? LedgerReference);

public enum StatementEntryKind
{
    /// <summary>Bank charges and commissions (the posting setup's bank-charges account).</summary>
    BankCharges,

    /// <summary>Interest the bank paid (the bank-interest-income account).</summary>
    Interest,

    /// <summary>Any other account of the chart.</summary>
    Account,
}

/// <summary>
/// The reconciliation screen (SPEC §8.4): statement lines against the book lines of the bank's ledger account up to a date,
/// rule-based match suggestions (<see cref="MatchingRules"/>), manual match and unmatch, an entry made straight from a statement
/// line (bank charges, interest), and closing once the adjusted balances agree, with the lines still unmatched kept as outstanding.
/// </summary>
public sealed class ReconciliationService(
    TreasuryDbContext db,
    TreasuryAccess access,
    IGeneralLedger ledger,
    IExchangeRates rates,
    IJournalPoster poster,
    IPostingSetup setup,
    TenantDatabase database,
    ICurrentUser user,
    TimeProvider time)
{
    private sealed record Working(
        BankReconciliation Reconciliation,
        TreasuryAccount Account,
        List<BankStatementLine> Statement,
        List<(AccountLineInfo Line, decimal Amount)> Book,
        List<BankMatch> Matches,
        HashSet<Guid> MatchedLedger);

    public async Task<BankReconciliation> CreateAsync(Guid bankAccountId, DateOnly date, decimal? statementBalance, DateOnly? startDate, string? notes, CancellationToken ct)
    {
        var bank = await access.RequireVisibleAsync(bankAccountId, ct);
        if (bank.Kind != TreasuryAccountKind.BankAccount)
        {
            throw ApiException.Validation("bankAccountId", TreasuryErrorCodes.WrongAccountKind);
        }

        if (await db.Reconciliations.AnyAsync(r => r.BankAccountId == bank.Id && r.Status == ReconciliationStatus.Open, ct))
        {
            throw ApiException.Conflict(TreasuryErrorCodes.ReconciliationOpen);
        }

        var last = await db.Reconciliations.AsNoTracking().Where(r => r.BankAccountId == bank.Id && r.Status == ReconciliationStatus.Closed)
            .OrderByDescending(r => r.Date).FirstOrDefaultAsync(ct);
        if (last is not null && date <= last.Date)
        {
            throw ApiException.Validation("date", TreasuryErrorCodes.ReconciliationDate);
        }

        if (last is null && startDate is { } start && start >= date)
        {
            throw ApiException.Validation("startDate", TreasuryErrorCodes.ReconciliationDate);
        }

        // The statement balance at the date: as given, else the running balance the bank printed on the last line up to it.
        var balance = statementBalance ?? await (from l in db.StatementLines
                                                 where l.BankAccountId == bank.Id && l.Date <= date && l.Balance != null
                                                 orderby l.Date descending, l.LineNo descending
                                                 select l.Balance).FirstOrDefaultAsync(ct)
            ?? throw ApiException.Validation("statementBalance", "REQUIRED");
        var reconciliation = new BankReconciliation
        {
            BankAccountId = bank.Id, CompanyId = bank.CompanyId, BranchId = bank.BranchId, Date = date, StartDate = last?.StartDate ?? startDate,
            StatementBalance = balance, Notes = TreasuryClock.Trim(notes, 1000),
        };
        db.Reconciliations.Add(reconciliation);
        await db.SaveChangesAsync(ct);
        return reconciliation;
    }

    public async Task<ReconciliationDto> GetAsync(Guid id, CancellationToken ct)
    {
        var reconciliation = await FindAsync(id, tracking: false, ct);
        var account = await access.RequireVisibleAsync(reconciliation.BankAccountId, ct);
        if (reconciliation.Status == ReconciliationStatus.Closed)
        {
            var items = await db.ReconciliationItems.AsNoTracking().Where(i => i.ReconciliationId == id).OrderBy(i => i.Date).ToListAsync(ct);
            var closedMatches = await db.Matches.AsNoTracking().Include(m => m.Lines).Where(m => m.ReconciliationId == id).ToListAsync(ct);
            ReconciliationLineDto Item(BankReconciliationItem i) => new(i.LineId, i.Side, i.Date, i.Amount, i.Description, i.Reference, null, null, i.MatchId, false);
            return ToDto(reconciliation, account, reconciliation.StatementBalance, reconciliation.BookBalance,
                items.Where(i => i.Side == ReconciliationSide.Statement).Select(Item).ToList(), items.Where(i => i.Side == ReconciliationSide.Book).Select(Item).ToList(),
                closedMatches);
        }

        var working = await LoadAsync(reconciliation, account, ct);
        var figures = await FiguresAsync(working, ct);
        reconciliation.BookBalance = figures.BookBalance;
        reconciliation.UnmatchedStatementTotal = figures.UnmatchedStatement;
        reconciliation.UnmatchedBookTotal = figures.UnmatchedBook;
        reconciliation.ReconciledBalance = figures.AdjustedStatement;
        reconciliation.Difference = figures.Difference;
        reconciliation.MatchedCount = working.Matches.Count;
        reconciliation.UnmatchedStatementCount = working.Statement.Count(l => l.MatchId is null);
        reconciliation.UnmatchedBookCount = working.Book.Count(b => !working.MatchedLedger.Contains(b.Line.LineId));
        return ToDto(reconciliation, account, reconciliation.StatementBalance, figures.BookBalance, StatementDtos(working), BookDtos(working), working.Matches);
    }

    public async Task<IReadOnlyList<MatchSuggestionDto>> SuggestAsync(Guid id, int? windowDays, CancellationToken ct)
    {
        var working = await OpenWorkingAsync(id, tracking: false, ct);
        var settings = await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == working.Account.CompanyId, ct);
        var statement = working.Statement.Where(l => l.MatchId is null).ToList();
        var book = working.Book.Where(b => !working.MatchedLedger.Contains(b.Line.LineId)).ToList();
        var suggestions = MatchingRules.Suggest(
            statement.Select(l => new StatementItem(l.Id, l.Date, l.Amount, l.Reference, l.Description)).ToList(),
            book.Select(b => new BookItem(b.Line.LineId, b.Line.Date, b.Amount, b.Line.Reference, b.Line.SourceNumber, b.Line.Description)).ToList(),
            new MatchOptions(windowDays ?? settings?.MatchDateWindowDays ?? 3));
        var byStatement = statement.ToDictionary(l => l.Id);
        var byBook = book.ToDictionary(b => b.Line.LineId);
        return suggestions.Select(s => new MatchSuggestionDto(s.StatementLineId, s.BookLineId, s.Rule, s.Score, s.DayGap, byStatement[s.StatementLineId].Amount,
            byStatement[s.StatementLineId].Date, byBook[s.BookLineId].Line.Date, byStatement[s.StatementLineId].Reference,
            byBook[s.BookLineId].Line.Reference ?? byBook[s.BookLineId].Line.SourceNumber)).ToList();
    }

    /// <summary>Matches statement lines with book lines whose totals are equal (one or more of each; one side alone when it nets to zero).</summary>
    public Task<BankMatch> MatchAsync(Guid id, IReadOnlyList<Guid> statementLineIds, IReadOnlyList<Guid> ledgerLineIds, BankMatchKind kind, string? rule, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var working = await OpenWorkingAsync(id, tracking: true, ct);
            var match = Match(working, statementLineIds, ledgerLineIds, kind, rule);
            await db.SaveChangesAsync(ct);
            return match;
        }, ct: ct);

    /// <summary>Accepts suggestions: the ones given (statement line, ledger line), or all of them.</summary>
    public Task<int> AcceptAsync(Guid id, IReadOnlyList<(Guid StatementLineId, Guid LedgerLineId)>? chosen, int? windowDays, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var suggestions = await SuggestAsync(id, windowDays, ct);
            var working = await OpenWorkingAsync(id, tracking: true, ct);
            var count = 0;
            foreach (var s in suggestions.Where(s => chosen is null || chosen.Contains((s.StatementLineId, s.LedgerLineId))))
            {
                Match(working, [s.StatementLineId], [s.LedgerLineId], BankMatchKind.Suggested, s.Rule.ToString());
                count++;
            }

            await db.SaveChangesAsync(ct);
            return count;
        }, ct: ct);

    public Task UnmatchAsync(Guid id, Guid matchId, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var working = await OpenWorkingAsync(id, tracking: true, ct);
            var match = await db.Matches.Include(m => m.Lines).FirstOrDefaultAsync(m => m.Id == matchId && m.BankAccountId == working.Account.Id, ct)
                        ?? throw ApiException.NotFound(TreasuryErrorCodes.MatchNotFound);
            if (match.ReconciliationId is not null)
            {
                throw ApiException.Conflict(TreasuryErrorCodes.ReconciliationClosed, "The match belongs to a closed reconciliation.");
            }

            var lineIds = match.Lines.Where(l => l.StatementLineId != null).Select(l => l.StatementLineId!.Value).ToList();
            foreach (var line in await db.StatementLines.Where(l => lineIds.Contains(l.Id)).ToListAsync(ct))
            {
                line.MatchId = null;
            }

            db.MatchLines.RemoveRange(match.Lines);
            db.Matches.Remove(match);
            await db.SaveChangesAsync(ct);
        }, ct);

    /// <summary>
    /// Books a statement line the ledger does not have yet (bank charges, interest) on the line's date, and matches the line with
    /// the new book line. A withdrawal debits the account and credits the bank; a deposit the other way round.
    /// </summary>
    public Task<BankMatch> CreateEntryAsync(Guid id, Guid statementLineId, StatementEntryKind kind, Guid? accountId, string? description, Guid? costCenterId,
        CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var working = await OpenWorkingAsync(id, tracking: true, ct);
            var line = working.Statement.FirstOrDefault(l => l.Id == statementLineId) ?? throw ApiException.NotFound(TreasuryErrorCodes.StatementLineNotFound);
            if (line.MatchId is not null || line.JournalEntryId is not null)
            {
                throw ApiException.Conflict(TreasuryErrorCodes.AlreadyMatched);
            }

            var bank = working.Account;
            var target = kind switch
            {
                StatementEntryKind.BankCharges => await setup.ResolveAsync(bank.CompanyId, PostingPurposes.BankCharges, ct: ct),
                StatementEntryKind.Interest => accountId ?? await setup.ResolveAsync(bank.CompanyId, PostingPurposes.BankInterestIncome, ct: ct),
                _ => accountId ?? throw ApiException.Validation("accountId", "REQUIRED"),
            };
            var account = await ledger.FindAccountAsync(target, ct);
            if (account is null || account.CompanyId != bank.CompanyId || account.IsGroup || !account.IsActive || account.IsControl || account.Id == bank.GlAccountId)
            {
                throw ApiException.Validation("accountId", TreasuryErrorCodes.InvalidGlAccount);
            }

            var baseCurrency = await rates.BaseCurrencyAsync(bank.CompanyId, ct);
            var rate = bank.CurrencyCode == baseCurrency ? 1m : await rates.GetRateAsync(bank.CompanyId, bank.CurrencyCode, line.Date, ct);
            var amount = Math.Abs(line.Amount);
            var withdrawal = line.Amount < 0;
            var text = TreasuryClock.Trim(description, 300) ?? line.Description ?? (kind == StatementEntryKind.Interest ? "فوائد بنكية | Bank interest" : "مصروفات بنكية | Bank charges");
            var posted = await poster.PostAsync(new JournalRequest
            {
                CompanyId = bank.CompanyId, Date = line.Date, SourceType = TreasurySourceTypes.StatementLine, SourceId = line.Id,
                SourceNumber = TreasuryClock.Trim(line.Reference, 60) ?? $"BS-{line.Date:yyyyMMdd}-{line.LineNo}", Description = text, Reference = line.Reference,
                CurrencyCode = bank.CurrencyCode, ExchangeRate = rate, Origin = JournalOrigin.System,
                Lines =
                [
                    new JournalLineRequest { AccountId = bank.GlAccountId, BranchId = bank.BranchId, Debit = withdrawal ? 0 : amount, Credit = withdrawal ? amount : 0, Description = text, Reference = line.Reference },
                    new JournalLineRequest { AccountId = account.Id, BranchId = bank.BranchId, Debit = withdrawal ? amount : 0, Credit = withdrawal ? 0 : amount, Description = text, CostCenterId = costCenterId, Reference = line.Reference },
                ],
            }, ct);
            line.JournalEntryId = posted.EntryId;
            var created = (await ledger.AccountLinesAsync(bank.CompanyId, bank.GlAccountId, line.Date, line.Date, ct: ct)).First(l => l.EntryId == posted.EntryId);
            var amountInAccount = TreasuryBalances.InAccountCurrency(created, bank.CurrencyCode, bank.CurrencyCode == baseCurrency)!.Value;
            working.Book.Add((created, amountInAccount));
            var match = Match(working, [line.Id], [created.LineId], BankMatchKind.CreatedEntry, kind.ToString());
            await db.SaveChangesAsync(ct);
            return match;
        }, ct: ct);

    /// <summary>Closes the reconciliation when the adjusted balances agree: the matches are locked and every line is kept as it stood.</summary>
    public Task<BankReconciliation> CloseAsync(Guid id, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var working = await OpenWorkingAsync(id, tracking: true, ct);
            var figures = await FiguresAsync(working, ct);
            if (figures.Difference != 0)
            {
                throw ApiException.Conflict(TreasuryErrorCodes.ReconciliationDifference, details: new
                {
                    figures.StatementBalance, figures.BookBalance, figures.UnmatchedStatement, figures.UnmatchedBook, figures.Difference,
                });
            }

            var r = working.Reconciliation;
            foreach (var match in working.Matches)
            {
                match.ReconciliationId = r.Id;
            }

            var ledgerMatch = working.Matches.SelectMany(m => m.Lines.Where(l => l.LedgerLineId != null).Select(l => (l.LedgerLineId!.Value, m.Id)))
                .ToDictionary(x => x.Item1, x => x.Item2);
            db.ReconciliationItems.AddRange(working.Statement.Select(l => new BankReconciliationItem
            {
                ReconciliationId = r.Id, Side = ReconciliationSide.Statement, LineId = l.Id, Date = l.Date, Amount = l.Amount, Description = l.Description,
                Reference = l.Reference, Matched = l.MatchId is not null, MatchId = l.MatchId,
            }));
            db.ReconciliationItems.AddRange(working.Book.Select(b => new BankReconciliationItem
            {
                ReconciliationId = r.Id, Side = ReconciliationSide.Book, LineId = b.Line.LineId, Date = b.Line.Date, Amount = b.Amount,
                Description = TreasuryClock.Trim(b.Line.Description, 500), Reference = TreasuryClock.Trim(b.Line.Reference ?? b.Line.SourceNumber, 100),
                Matched = ledgerMatch.ContainsKey(b.Line.LineId), MatchId = ledgerMatch.TryGetValue(b.Line.LineId, out var m) ? m : null,
            }));
            r.BookBalance = figures.BookBalance;
            r.UnmatchedStatementTotal = figures.UnmatchedStatement;
            r.UnmatchedBookTotal = figures.UnmatchedBook;
            r.ReconciledBalance = figures.AdjustedStatement;
            r.Difference = 0;
            r.MatchedCount = working.Matches.Count;
            r.UnmatchedStatementCount = working.Statement.Count(l => l.MatchId is null);
            r.UnmatchedBookCount = working.Book.Count(b => !ledgerMatch.ContainsKey(b.Line.LineId));
            r.Status = ReconciliationStatus.Closed;
            r.ClosedAt = time.GetUtcNow();
            r.ClosedBy = user.UserId;
            await db.SaveChangesAsync(ct);
            return r;
        }, ct: ct);

    /// <summary>Drops an open reconciliation; its matches stay for the next one.</summary>
    public async Task DeleteAsync(Guid id, CancellationToken ct)
    {
        var working = await OpenWorkingAsync(id, tracking: true, ct);
        db.Reconciliations.Remove(working.Reconciliation);
        await db.SaveChangesAsync(ct);
    }

    // --------------------------------------------------------------------------------------------

    private BankMatch Match(Working working, IReadOnlyList<Guid> statementLineIds, IReadOnlyList<Guid> ledgerLineIds, BankMatchKind kind, string? rule)
    {
        if (statementLineIds.Count + ledgerLineIds.Count == 0 || statementLineIds.Distinct().Count() != statementLineIds.Count
            || ledgerLineIds.Distinct().Count() != ledgerLineIds.Count)
        {
            throw ApiException.Validation("lines", "REQUIRED");
        }

        var statement = statementLineIds.Select(id => working.Statement.FirstOrDefault(l => l.Id == id)
                                                     ?? throw ApiException.BadRequest(TreasuryErrorCodes.LineNotInReconciliation, details: new { id })).ToList();
        var book = ledgerLineIds.Select(id => working.Book.FirstOrDefault(b => b.Line.LineId == id) is { Line: not null } b
            ? b
            : throw ApiException.BadRequest(TreasuryErrorCodes.LineNotInReconciliation, details: new { id })).ToList();
        if (statement.Any(l => l.MatchId is not null) || book.Any(b => working.MatchedLedger.Contains(b.Line.LineId)))
        {
            throw ApiException.Conflict(TreasuryErrorCodes.AlreadyMatched);
        }

        var statementTotal = statement.Sum(l => l.Amount);
        var bookTotal = book.Sum(b => b.Amount);
        if (statementTotal != bookTotal || (statement.Count == 0 || book.Count == 0) && statementTotal + bookTotal != 0)
        {
            throw ApiException.BadRequest(TreasuryErrorCodes.MatchUnbalanced, details: new { statement = statementTotal, book = bookTotal });
        }

        var match = new BankMatch { BankAccountId = working.Account.Id, Kind = kind, Rule = rule, Amount = statementTotal != 0 ? statementTotal : bookTotal };
        foreach (var l in statement)
        {
            match.Lines.Add(new BankMatchLine { MatchId = match.Id, BankAccountId = working.Account.Id, StatementLineId = l.Id, Date = l.Date, Amount = l.Amount });
            l.MatchId = match.Id;
        }

        foreach (var b in book)
        {
            match.Lines.Add(new BankMatchLine
            {
                MatchId = match.Id, BankAccountId = working.Account.Id, LedgerLineId = b.Line.LineId, LedgerEntryId = b.Line.EntryId, Date = b.Line.Date, Amount = b.Amount,
            });
            working.MatchedLedger.Add(b.Line.LineId);
        }

        db.Matches.Add(match);
        working.Matches.Add(match);
        return match;
    }

    private async Task<BankReconciliation> FindAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var query = tracking ? db.Reconciliations : db.Reconciliations.AsNoTracking();
        var visible = await access.VisibleIdsAsync(ct);
        return await query.FirstOrDefaultAsync(r => r.Id == id && visible.Contains(r.BankAccountId), ct)
               ?? throw ApiException.NotFound(TreasuryErrorCodes.ReconciliationNotFound);
    }

    private async Task<Working> OpenWorkingAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var reconciliation = await FindAsync(id, tracking, ct);
        if (reconciliation.Status != ReconciliationStatus.Open)
        {
            throw ApiException.Conflict(TreasuryErrorCodes.ReconciliationClosed);
        }

        return await LoadAsync(reconciliation, await access.RequireVisibleAsync(reconciliation.BankAccountId, ct), ct, tracking);
    }

    /// <summary>
    /// Everything not reconciled before: statement lines and book lines up to the date (after the start date), less those matched
    /// in closed reconciliations; with the open matches.
    /// </summary>
    private async Task<Working> LoadAsync(BankReconciliation r, TreasuryAccount account, CancellationToken ct, bool tracking = false)
    {
        var from = r.StartDate?.AddDays(1) ?? new DateOnly(1900, 1, 1);
        var statementQuery = (tracking ? db.StatementLines : db.StatementLines.AsNoTracking())
            .Where(l => l.BankAccountId == account.Id && l.Date >= from && l.Date <= r.Date
                        && (l.MatchId == null || db.Matches.Any(m => m.Id == l.MatchId && m.ReconciliationId == null)));
        var statement = await statementQuery.OrderBy(l => l.Date).ThenBy(l => l.LineNo).ToListAsync(ct);
        var matches = await (tracking ? db.Matches : db.Matches.AsNoTracking()).Include(m => m.Lines)
            .Where(m => m.BankAccountId == account.Id && m.ReconciliationId == null).ToListAsync(ct);
        var closed = (await (from l in db.MatchLines
                             join m in db.Matches on l.MatchId equals m.Id
                             where l.BankAccountId == account.Id && l.LedgerLineId != null && m.ReconciliationId != null
                             select l.LedgerLineId!.Value).ToListAsync(ct)).ToHashSet();
        var baseCurrency = await rates.BaseCurrencyAsync(account.CompanyId, ct);
        var isBase = account.CurrencyCode == baseCurrency;
        var book = (await ledger.AccountLinesAsync(account.CompanyId, account.GlAccountId, from, r.Date, ct: ct))
            .Where(l => !closed.Contains(l.LineId))
            .Select(l => (Line: l, Amount: TreasuryBalances.InAccountCurrency(l, account.CurrencyCode, isBase)))
            .Where(x => x.Amount is not null)
            .Select(x => (x.Line, x.Amount!.Value)).ToList();
        var matchedLedger = matches.SelectMany(m => m.Lines).Where(l => l.LedgerLineId != null).Select(l => l.LedgerLineId!.Value).ToHashSet();
        return new Working(r, account, statement, book, matches, matchedLedger);
    }

    private async Task<ReconciliationFigures> FiguresAsync(Working w, CancellationToken ct)
    {
        var bookBalance = (await TreasuryBalances.OfAsync(ledger, rates, w.Account, w.Reconciliation.Date, ct)).Balance;
        return ReconciliationMath.Compute(w.Reconciliation.StatementBalance, bookBalance,
            w.Statement.Where(l => l.MatchId is null).Sum(l => l.Amount),
            w.Book.Where(b => !w.MatchedLedger.Contains(b.Line.LineId)).Sum(b => b.Amount));
    }

    private static List<ReconciliationLineDto> StatementDtos(Working w) =>
        w.Statement.Select(l => new ReconciliationLineDto(l.Id, ReconciliationSide.Statement, l.Date, l.Amount, l.Description, l.Reference, null, null, l.MatchId,
            l.JournalEntryId is not null)).ToList();

    private static List<ReconciliationLineDto> BookDtos(Working w)
    {
        var byLine = w.Matches.SelectMany(m => m.Lines.Where(l => l.LedgerLineId != null).Select(l => (l.LedgerLineId!.Value, m.Id))).ToDictionary(x => x.Item1, x => x.Item2);
        return w.Book.Select(b => new ReconciliationLineDto(b.Line.LineId, ReconciliationSide.Book, b.Line.Date, b.Amount, b.Line.Description, b.Line.Reference,
            b.Line.SourceType, b.Line.SourceNumber, byLine.TryGetValue(b.Line.LineId, out var m) ? m : null, false, b.Line.SourceId)).ToList();
    }

    private static ReconciliationDto ToDto(BankReconciliation r, TreasuryAccount account, decimal statementBalance, decimal bookBalance,
        IReadOnlyList<ReconciliationLineDto> statement, IReadOnlyList<ReconciliationLineDto> book, IReadOnlyList<BankMatch> matches) =>
        new(r.Id, account.Id, account.Code, account.NameAr, account.NameEn, account.CurrencyCode, r.Date, r.StartDate, r.Status, statementBalance, bookBalance,
            r.UnmatchedStatementTotal, r.UnmatchedBookTotal, r.ReconciledBalance, r.Difference, r.MatchedCount, r.UnmatchedStatementCount, r.UnmatchedBookCount,
            statement, book,
            matches.Select(m => new ReconciliationMatchDto(m.Id, m.Kind, m.Rule, m.Amount,
                m.Lines.Where(l => l.StatementLineId != null).Select(l => l.StatementLineId!.Value).ToList(),
                m.Lines.Where(l => l.LedgerLineId != null).Select(l => l.LedgerLineId!.Value).ToList())).ToList(),
            r.ClosedAt, r.Notes, Convert.ToBase64String(r.RowVersion));
}
