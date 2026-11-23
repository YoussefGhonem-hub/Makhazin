using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.SharedKernel;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;

namespace Makhazin.Modules.Accounting.Application;

/// <summary>Companies, branches and currencies, read once per scope (a 100-line posting looks them up 100 times).</summary>
public sealed class AccountingCache(IOrganizationDirectory organization, AccountingDbContext db)
{
    private Dictionary<Guid, CompanyInfo>? _companies;
    private Dictionary<Guid, BranchInfo>? _branches;
    private Dictionary<string, Currency>? _currencies;

    public async Task<CompanyInfo> CompanyAsync(Guid companyId, CancellationToken ct) =>
        await FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(AccountingErrorCodes.CompanyNotFound);

    public async Task<CompanyInfo?> FindCompanyAsync(Guid companyId, CancellationToken ct)
    {
        _companies ??= (await organization.ListCompaniesAsync(ct)).ToDictionary(c => c.Id);
        return _companies.GetValueOrDefault(companyId);
    }

    public async Task<IReadOnlyDictionary<Guid, BranchInfo>> BranchesAsync(CancellationToken ct) =>
        _branches ??= (await organization.ListBranchesAsync(ct)).ToDictionary(b => b.Id);

    public async Task<IReadOnlyDictionary<string, Currency>> CurrenciesAsync(CancellationToken ct) =>
        _currencies ??= await db.Currencies.AsNoTracking().ToDictionaryAsync(c => c.Code, StringComparer.OrdinalIgnoreCase, ct);

    public async Task<int> DecimalsAsync(string currencyCode, CancellationToken ct) =>
        (await CurrenciesAsync(ct)).TryGetValue(currencyCode, out var c) ? c.Decimals : 2;

    public void Forget()
    {
        _companies = null;
        _branches = null;
        _currencies = null;
    }
}

/// <summary>Finds the fiscal period of a posting date, creating the fiscal year (with its monthly periods) when it does not exist yet.</summary>
public sealed class FiscalCalendarService(AccountingDbContext db, TenantDatabase database)
{
    /// <summary>
    /// The period of <paramref name="date"/>, read with a shared lock held to the end of the transaction, so a
    /// period cannot be closed while a posting into it is still open.
    /// </summary>
    public async Task<FiscalPeriod> PeriodForPostingAsync(CompanyInfo company, DateOnly date, CancellationToken ct)
    {
        var period = await FindPeriodAsync(company.Id, date, ct);
        if (period is not null)
        {
            return period;
        }

        await EnsureYearAsync(company, date, ct);
        return await FindPeriodAsync(company.Id, date, ct) ?? throw new InvalidOperationException($"No fiscal period for {date}.");
    }

    private async Task<FiscalPeriod?> FindPeriodAsync(Guid companyId, DateOnly date, CancellationToken ct)
    {
        // The temporal table hides its period columns from SELECT *, so the lock is taken on the id alone.
        var ids = await db.Database.SqlQuery<Guid>(
                $"SELECT [Id] AS [Value] FROM [gl].[FiscalPeriods] WITH (REPEATABLEREAD) WHERE [CompanyId] = {companyId} AND [StartDate] <= {date} AND [EndDate] >= {date}")
            .ToListAsync(ct);
        return ids.Count == 0 ? null : await db.FiscalPeriods.AsNoTracking().FirstOrDefaultAsync(p => p.Id == ids[0], ct);
    }

    /// <summary>The fiscal year containing <paramref name="date"/>; created with twelve monthly periods when missing.</summary>
    public async Task<(FiscalYear Year, bool Created)> EnsureYearAsync(CompanyInfo company, DateOnly date, CancellationToken ct)
    {
        var existing = await db.FiscalYears.Include(y => y.Periods).FirstOrDefaultAsync(y => y.CompanyId == company.Id && y.StartDate <= date && y.EndDate >= date, ct);
        if (existing is not null)
        {
            return (existing, false);
        }

        return await database.InTransactionAsync(async () =>
        {
            // A key-range lock on the company's years: parallel postings that need the same new year wait here, then find it.
            await db.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT COUNT(*) FROM [gl].[FiscalYears] WITH (UPDLOCK, HOLDLOCK) WHERE [CompanyId] = {company.Id}", ct);
            var found = await db.FiscalYears.Include(y => y.Periods).FirstOrDefaultAsync(y => y.CompanyId == company.Id && y.StartDate <= date && y.EndDate >= date, ct);
            if (found is not null)
            {
                return (found, false);
            }

            var (start, end) = FiscalCalendar.YearContaining(date, company.FiscalYearStartMonth);
            var previousEnd = await db.FiscalYears.Where(y => y.CompanyId == company.Id && y.EndDate < date).MaxAsync(y => (DateOnly?)y.EndDate, ct);
            if (previousEnd is { } p && p >= start)
            {
                start = p.AddDays(1);
            }

            var nextStart = await db.FiscalYears.Where(y => y.CompanyId == company.Id && y.StartDate > date).MinAsync(y => (DateOnly?)y.StartDate, ct);
            if (nextStart is { } n && n <= end)
            {
                end = n.AddDays(-1);
            }

            var year = new FiscalYear { CompanyId = company.Id, Name = FiscalCalendar.YearName(start, end), StartDate = start, EndDate = end };
            foreach (var (number, from, to) in FiscalCalendar.MonthlyPeriods(start, end))
            {
                year.Periods.Add(new FiscalPeriod { FiscalYearId = year.Id, CompanyId = company.Id, Number = number, StartDate = from, EndDate = to });
            }

            db.FiscalYears.Add(year);
            await db.SaveChangesAsync(ct);
            return (year, true);
        }, ct: ct);
    }
}

/// <summary>A validated entry: its company and the ledger lines to write (cost-center splits expanded, base amounts computed).</summary>
internal sealed record PreparedEntry(CompanyInfo Company, string CurrencyCode, decimal ExchangeRate, int BaseDecimals, IReadOnlyList<DraftLine> Lines);

/// <summary>
/// The posting engine (ADR 0006). Every entry is checked, balanced and written with its source document, in
/// the scope's transaction, so a document and its journal entry commit together (rule R4).
/// </summary>
public sealed class JournalPoster(
    AccountingDbContext db,
    TenantDatabase database,
    AccountingCache cache,
    FiscalCalendarService calendar,
    IPermissionChecker permissions,
    ICurrentUser user,
    TimeProvider time) : IJournalPoster
{
    public const int MaxLines = 10_000;

    public Task<PostedJournal> PostAsync(JournalRequest request, CancellationToken ct = default) => PostAsync(request, allowClosedPeriod: false, ct);

    public Task<IReadOnlyList<PostedJournal>> ReverseAsync(JournalReversalRequest request, CancellationToken ct = default) =>
        ReverseAsync(request, allowClosedPeriod: false, ct);

    /// <summary><paramref name="allowClosedPeriod"/> is for the period-end tasks themselves (year-end close, revaluation cancel).</summary>
    internal Task<PostedJournal> PostAsync(JournalRequest request, bool allowClosedPeriod, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var prepared = await PrepareAsync(request, ct);
            var step = request.Step?.Trim() ?? "";
            if (await db.JournalEntries.AnyAsync(e => e.SourceType == request.SourceType && e.SourceId == request.SourceId
                                                      && e.Step == step && e.ReversalOfEntryId == null, ct))
            {
                throw ApiException.Conflict(AccountingErrorCodes.AlreadyPosted, details: new { request.SourceType, request.SourceId, step });
            }

            var period = await PeriodAsync(prepared.Company, request.Date, allowClosedPeriod, ct);
            var entry = new JournalEntry
            {
                CompanyId = request.CompanyId,
                Date = request.Date,
                FiscalPeriodId = period.Id,
                Kind = request.Kind,
                Origin = request.Origin,
                SourceType = request.SourceType,
                SourceId = request.SourceId,
                SourceNumber = request.SourceNumber,
                Step = step,
                Description = Trim(request.Description, 500),
                Reference = Trim(request.Reference, 100),
                CurrencyCode = prepared.CurrencyCode,
                ExchangeRate = prepared.ExchangeRate,
            };
            AddLines(entry, prepared.Lines);
            await SaveAsync(entry, ct);
            return ToPosted(entry);
        }, ct: ct);

    internal Task<IReadOnlyList<PostedJournal>> ReverseAsync(JournalReversalRequest request, bool allowClosedPeriod, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var ofSource = await db.JournalEntries.AsNoTracking().Include(e => e.Lines)
                .Where(e => e.SourceType == request.SourceType && e.SourceId == request.SourceId && (request.Step == null || e.Step == request.Step))
                .ToListAsync(ct);
            if (ofSource.Count == 0)
            {
                throw ApiException.NotFound(AccountingErrorCodes.EntryNotFound);
            }

            // Entries that are themselves reversals of this source's entries are not reversed again.
            var ids = ofSource.Select(e => e.Id).ToHashSet();
            var candidates = ofSource.Where(e => e.ReversalOfEntryId is null || !ids.Contains(e.ReversalOfEntryId.Value)).ToList();
            var candidateIds = candidates.Select(e => e.Id).ToList();
            var reversed = (await db.JournalEntries.AsNoTracking()
                    .Where(e => e.ReversalOfEntryId != null && candidateIds.Contains(e.ReversalOfEntryId.Value))
                    .Select(e => e.ReversalOfEntryId!.Value).ToListAsync(ct))
                .ToHashSet();
            var pending = candidates.Where(e => !reversed.Contains(e.Id)).OrderBy(e => e.EntryNumber).ToList();
            if (pending.Count == 0)
            {
                throw ApiException.Conflict(AccountingErrorCodes.AlreadyReversed);
            }

            var results = new List<PostedJournal>();
            foreach (var original in pending)
            {
                results.Add(await MirrorAsync(original, request.Date, request.ReversalSourceType ?? original.SourceType,
                    request.ReversalSourceId ?? original.SourceId, request.ReversalSourceNumber ?? original.SourceNumber,
                    request.Description ?? original.Description, allowClosedPeriod, ct));
            }

            return (IReadOnlyList<PostedJournal>)results;
        }, ct: ct);

    /// <summary>Posts the mirror of one entry, without checking whether it was reversed before (period-end cancellations).</summary>
    internal async Task<PostedJournal> ReverseEntryAsync(Guid entryId, DateOnly date, string sourceType, Guid sourceId, bool allowClosedPeriod, CancellationToken ct)
    {
        var original = await db.JournalEntries.AsNoTracking().Include(e => e.Lines).FirstOrDefaultAsync(e => e.Id == entryId, ct)
                       ?? throw ApiException.NotFound(AccountingErrorCodes.EntryNotFound);
        return await database.InTransactionAsync(() => MirrorAsync(original, date, sourceType, sourceId, original.SourceNumber, original.Description, allowClosedPeriod, ct), ct: ct);
    }

    private async Task<PostedJournal> MirrorAsync(JournalEntry original, DateOnly date, string sourceType, Guid sourceId, string? sourceNumber,
        string? description, bool allowClosedPeriod, CancellationToken ct)
    {
        var company = await cache.CompanyAsync(original.CompanyId, ct);
        var period = await PeriodAsync(company, date, allowClosedPeriod, ct);
        var entry = new JournalEntry
        {
            CompanyId = original.CompanyId,
            Date = date,
            FiscalPeriodId = period.Id,
            Kind = original.Kind,
            Origin = original.Origin,
            SourceType = sourceType,
            SourceId = sourceId,
            SourceNumber = sourceNumber,
            Step = original.Step,
            Description = Trim(description, 500),
            Reference = original.Reference,
            CurrencyCode = original.CurrencyCode,
            ExchangeRate = original.ExchangeRate,
            ReversalOfEntryId = original.Id,
        };
        AddLines(entry, original.Lines.OrderBy(l => l.LineNo).Select(l => new DraftLine
        {
            SourceLineNo = l.SourceLineNo,
            AccountId = l.AccountId,
            BranchId = l.BranchId,
            CostCenterId = l.CostCenterId,
            ProjectId = l.ProjectId,
            SalesRepId = l.SalesRepId,
            PartnerId = l.PartnerId,
            CurrencyCode = l.CurrencyCode,
            ExchangeRate = l.ExchangeRate,
            Debit = l.Credit,
            Credit = l.Debit,
            DebitBase = l.CreditBase,
            CreditBase = l.DebitBase,
            Description = l.Description,
            Reference = l.Reference,
        }).ToList());
        await SaveAsync(entry, ct);
        return ToPosted(entry);
    }

    /// <summary>
    /// Checks the request and builds its ledger lines (rules R4, R6, R7 and the chart's rules). It reads but
    /// writes nothing, so draft journals use it too.
    /// </summary>
    internal async Task<PreparedEntry> PrepareAsync(JournalRequest request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.SourceType) || request.SourceId == Guid.Empty)
        {
            throw ApiException.Validation("sourceType", "REQUIRED");
        }

        var company = await cache.CompanyAsync(request.CompanyId, ct);
        if (request.Lines is not { Count: > 0 })
        {
            throw ApiException.BadRequest(AccountingErrorCodes.EmptyEntry, "An entry needs at least one debit and one credit line.");
        }

        if (request.Lines.Count > MaxLines)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.TooManyLines, details: new { max = MaxLines });
        }

        var currencies = await cache.CurrenciesAsync(ct);
        var baseCurrency = company.BaseCurrency;
        var baseDecimals = currencies.TryGetValue(baseCurrency, out var b) ? b.Decimals : 2;
        var headerCurrency = request.CurrencyCode?.Trim().ToUpperInvariant();
        if (string.IsNullOrEmpty(headerCurrency))
        {
            throw ApiException.BadRequest(AccountingErrorCodes.CurrencyRequired, "Every entry carries its currency (rule R7).");
        }

        var headerRate = RateFor(headerCurrency, request.ExchangeRate, baseCurrency, currencies, line: null);

        var accountIds = request.Lines.Select(l => l.AccountId).Distinct().ToList();
        var accounts = await db.Accounts.AsNoTracking().Where(a => accountIds.Contains(a.Id)).ToDictionaryAsync(a => a.Id, ct);
        var branches = await cache.BranchesAsync(ct);
        var dimensionIds = request.Lines
            .SelectMany(l => new[] { l.CostCenterId, l.ProjectId, l.SalesRepId }.Concat((l.CostCenterSplit ?? []).Select(s => (Guid?)s.CostCenterId)))
            .Where(id => id is not null).Select(id => id!.Value).Distinct().ToList();
        var dimensions = dimensionIds.Count == 0
            ? new Dictionary<Guid, DimensionValue>()
            : await db.DimensionValues.AsNoTracking().Where(v => dimensionIds.Contains(v.Id)).ToDictionaryAsync(v => v.Id, ct);

        var lines = new List<DraftLine>(request.Lines.Count);
        for (var i = 0; i < request.Lines.Count; i++)
        {
            var l = request.Lines[i];
            var no = i + 1;
            if (l.Debit < 0 || l.Credit < 0 || l.DebitBase < 0 || l.CreditBase < 0 || (l.Debit > 0 && l.Credit > 0)
                || (l.DebitBase > 0 && l.CreditBase > 0) || (l.Debit > 0 && l.CreditBase > 0) || (l.Credit > 0 && l.DebitBase > 0))
            {
                throw LineError(AccountingErrorCodes.InvalidLine, no, "A line is either a debit or a credit, never negative.");
            }

            if (l.Debit == 0 && l.Credit == 0 && (l.DebitBase ?? 0) == 0 && (l.CreditBase ?? 0) == 0)
            {
                continue; // A zero line (for example a zero tax) adds nothing.
            }

            if (!accounts.TryGetValue(l.AccountId, out var account) || account.CompanyId != request.CompanyId || account.DeletedAt is not null)
            {
                throw LineError(AccountingErrorCodes.AccountNotFound, no);
            }

            if (account.IsGroup)
            {
                throw LineError(AccountingErrorCodes.AccountNotPostable, no, "Entries post only to leaf accounts.", account.Code);
            }

            if (!account.IsActive)
            {
                throw LineError(AccountingErrorCodes.AccountInactive, no, account: account.Code);
            }

            if (account.IsControl && request.Origin == JournalOrigin.Manual)
            {
                throw LineError(AccountingErrorCodes.ControlAccount, no, "Control accounts take postings from their documents only.", account.Code);
            }

            if (l.BranchId == Guid.Empty)
            {
                throw LineError(AccountingErrorCodes.BranchRequired, no, "Every journal line carries a branch (rule R6).");
            }

            if (!branches.TryGetValue(l.BranchId, out var branch) || branch.CompanyId != request.CompanyId)
            {
                throw LineError(AccountingErrorCodes.UnknownBranch, no);
            }

            var currency = l.CurrencyCode?.Trim().ToUpperInvariant() ?? headerCurrency;
            var rate = currency == headerCurrency && l.ExchangeRate is null
                ? headerRate
                : RateFor(currency, l.ExchangeRate, baseCurrency, currencies, no);
            var baseOnly = l.Debit == 0 && l.Credit == 0;
            if (account.CurrencyCode is { } fixedCurrency && !string.Equals(fixedCurrency, currency, StringComparison.OrdinalIgnoreCase)
                && !(baseOnly && request.Kind is JournalEntryKind.Closing or JournalEntryKind.Revaluation))
            {
                throw LineError(AccountingErrorCodes.AccountCurrencyMismatch, no, account: account.Code, details: new { line = no, account = account.Code, currency = fixedCurrency });
            }

            CheckDimension(dimensions, l.CostCenterId, DimensionKind.CostCenter, request.CompanyId, no);
            CheckDimension(dimensions, l.ProjectId, DimensionKind.Project, request.CompanyId, no);
            CheckDimension(dimensions, l.SalesRepId, DimensionKind.SalesRep, request.CompanyId, no);

            var debitBase = l.DebitBase ?? LedgerMath.Round(l.Debit * rate, baseDecimals);
            var creditBase = l.CreditBase ?? LedgerMath.Round(l.Credit * rate, baseDecimals);
            var draft = new DraftLine
            {
                SourceLineNo = no,
                AccountId = account.Id,
                BranchId = l.BranchId,
                CostCenterId = l.CostCenterId,
                ProjectId = l.ProjectId,
                SalesRepId = l.SalesRepId,
                PartnerId = l.PartnerId,
                CurrencyCode = currency,
                ExchangeRate = rate,
                Debit = l.Debit,
                Credit = l.Credit,
                DebitBase = debitBase,
                CreditBase = creditBase,
                ExplicitBase = l.DebitBase is not null || l.CreditBase is not null,
                Description = Trim(l.Description, 300),
                Reference = Trim(l.Reference, 100),
            };

            if (l.CostCenterSplit is { Count: > 0 } split)
            {
                foreach (var share in split)
                {
                    CheckDimension(dimensions, share.CostCenterId, DimensionKind.CostCenter, request.CompanyId, no);
                }

                var decimals = currencies.TryGetValue(currency, out var c) ? c.Decimals : 2;
                foreach (var part in CostCenterSplitter.Split(draft.Debit, draft.Credit, draft.DebitBase, draft.CreditBase, split, decimals, baseDecimals))
                {
                    lines.Add(new DraftLine
                    {
                        SourceLineNo = no, AccountId = draft.AccountId, BranchId = draft.BranchId, CostCenterId = part.CostCenterId, ProjectId = draft.ProjectId,
                        SalesRepId = draft.SalesRepId, PartnerId = draft.PartnerId, CurrencyCode = currency, ExchangeRate = rate,
                        Debit = part.Debit, Credit = part.Credit, DebitBase = part.DebitBase, CreditBase = part.CreditBase, ExplicitBase = draft.ExplicitBase,
                        Description = draft.Description, Reference = draft.Reference,
                    });
                }
            }
            else
            {
                lines.Add(draft);
            }
        }

        if (lines.Count < 2)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.EmptyEntry, "An entry needs at least one debit and one credit line.");
        }

        Balancing.Balance(lines, baseDecimals);
        return new PreparedEntry(company, headerCurrency, headerRate, baseDecimals, lines);
    }

    private async Task<FiscalPeriod> PeriodAsync(CompanyInfo company, DateOnly date, bool allowClosedPeriod, CancellationToken ct)
    {
        var period = await calendar.PeriodForPostingAsync(company, date, ct);
        if (period.Status == PeriodStatus.Closed && !allowClosedPeriod && !await permissions.HasAsync(Permissions.Sensitive.PostClosedPeriod, ct))
        {
            throw ApiException.Conflict(AccountingErrorCodes.PeriodClosed, "The period is closed.",
                details: new { periodId = period.Id, start = period.StartDate, end = period.EndDate, permission = Permissions.Sensitive.PostClosedPeriod });
        }

        return period;
    }

    private static decimal RateFor(string currency, decimal? given, string baseCurrency, IReadOnlyDictionary<string, Currency> currencies, int? line)
    {
        if (!currencies.TryGetValue(currency, out var known) || !known.IsActive)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.UnknownCurrency, details: new { currency, line });
        }

        if (string.Equals(currency, baseCurrency, StringComparison.OrdinalIgnoreCase))
        {
            return 1m;
        }

        if (given is not > 0)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.RateRequired, "A foreign-currency entry carries its rate (rule R7).", new { currency, line });
        }

        return given.Value;
    }

    private static void CheckDimension(IReadOnlyDictionary<Guid, DimensionValue> values, Guid? id, DimensionKind kind, Guid companyId, int line)
    {
        if (id is { } value && (!values.TryGetValue(value, out var v) || v.Kind != kind || v.DeletedAt is not null
                                || (v.CompanyId is not null && v.CompanyId != companyId)))
        {
            throw ApiException.BadRequest(AccountingErrorCodes.UnknownDimension, details: new { line, dimension = kind.ToString(), id = value });
        }
    }

    private void AddLines(JournalEntry entry, IReadOnlyList<DraftLine> lines)
    {
        var no = 0;
        foreach (var l in lines)
        {
            entry.Lines.Add(new JournalLine
            {
                EntryId = entry.Id,
                LineNo = ++no,
                SourceLineNo = l.SourceLineNo,
                CompanyId = entry.CompanyId,
                Date = entry.Date,
                Kind = entry.Kind,
                AccountId = l.AccountId,
                BranchId = l.BranchId,
                CostCenterId = l.CostCenterId,
                ProjectId = l.ProjectId,
                SalesRepId = l.SalesRepId,
                PartnerId = l.PartnerId,
                CurrencyCode = l.CurrencyCode,
                ExchangeRate = l.ExchangeRate,
                Debit = l.Debit,
                Credit = l.Credit,
                DebitBase = l.DebitBase,
                CreditBase = l.CreditBase,
                Description = l.Description,
                Reference = l.Reference,
            });
        }

        entry.LineCount = entry.Lines.Count;
        entry.TotalDebitBase = entry.Lines.Sum(l => l.DebitBase);
        entry.TotalCreditBase = entry.Lines.Sum(l => l.CreditBase);
        entry.PostedAt = time.GetUtcNow();
        entry.PostedBy = user.UserId;
    }

    private async Task SaveAsync(JournalEntry entry, CancellationToken ct)
    {
        entry.EntryNumber = (await db.Database.SqlQuery<long>($"SELECT NEXT VALUE FOR [gl].[EntryNumbers] AS [Value]").ToListAsync(ct))[0];
        db.JournalEntries.Add(entry);
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException e) when (e.InnerException is SqlException { Number: 2601 or 2627 })
        {
            throw ApiException.Conflict(AccountingErrorCodes.AlreadyPosted, details: new { entry.SourceType, entry.SourceId, entry.Step });
        }
        finally
        {
            // The ledger is append-only: nothing in this scope may change these rows later.
            db.Entry(entry).State = EntityState.Detached;
            foreach (var line in entry.Lines)
            {
                db.Entry(line).State = EntityState.Detached;
            }
        }
    }

    private static PostedJournal ToPosted(JournalEntry e) => new(e.Id, e.EntryNumber, e.Date, e.TotalDebitBase, e.TotalCreditBase, e.LineCount);

    private static ApiException LineError(string code, int line, string? message = null, string? account = null, object? details = null) =>
        ApiException.BadRequest(code, message, details ?? new { line, account });

    private static string? Trim(string? value, int max) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim() is var t && t.Length > max ? t[..max] : value.Trim();
}

/// <summary>Rule R2 for the ledger: entries and lines are written once and never change (a trigger enforces it in SQL too).</summary>
internal sealed class LedgerGuard : ISaveChangesGuard
{
    public void Check(EntityEntry entry)
    {
        if (entry.Entity is JournalEntry or JournalLine && entry.State is EntityState.Modified or EntityState.Deleted)
        {
            throw ApiException.Conflict(AccountingErrorCodes.LedgerImmutable);
        }
    }
}

public sealed class PostingSetupService(AccountingDbContext db) : IPostingSetup
{
    private readonly Dictionary<Guid, List<PostingSetupRule>> _rules = [];

    public async Task<Guid> ResolveAsync(Guid companyId, string purpose, Guid? itemGroupId = null, Guid? partnerGroupId = null, CancellationToken ct = default) =>
        await TryResolveAsync(companyId, purpose, itemGroupId, partnerGroupId, ct)
        ?? throw ApiException.Conflict(AccountingErrorCodes.PostingSetupMissing, $"No account is set up for {purpose}.",
            new { companyId, purpose, itemGroupId, partnerGroupId });

    public async Task<Guid?> TryResolveAsync(Guid companyId, string purpose, Guid? itemGroupId = null, Guid? partnerGroupId = null, CancellationToken ct = default)
    {
        if (!_rules.TryGetValue(companyId, out var rules))
        {
            rules = await db.PostingSetupRules.AsNoTracking().Where(r => r.CompanyId == companyId).ToListAsync(ct);
            _rules[companyId] = rules;
        }

        return PostingSetupResolver.Resolve(rules, purpose, itemGroupId, partnerGroupId)?.AccountId;
    }

    public void Forget(Guid companyId) => _rules.Remove(companyId);
}

internal sealed class ExchangeRateService(AccountingDbContext db, AccountingCache cache, IPostingSetup setup) : IExchangeRates
{
    public async Task<string> BaseCurrencyAsync(Guid companyId, CancellationToken ct = default) => (await cache.CompanyAsync(companyId, ct)).BaseCurrency;

    public async Task<decimal?> FindRateAsync(Guid companyId, string currencyCode, DateOnly date, CancellationToken ct = default)
    {
        var code = currencyCode.Trim().ToUpperInvariant();
        if (string.Equals(code, await BaseCurrencyAsync(companyId, ct), StringComparison.OrdinalIgnoreCase))
        {
            return 1m;
        }

        return await db.ExchangeRates.AsNoTracking()
            .Where(r => r.CompanyId == companyId && r.CurrencyCode == code && r.Date <= date)
            .OrderByDescending(r => r.Date).Select(r => (decimal?)r.Rate).FirstOrDefaultAsync(ct);
    }

    public async Task<decimal> GetRateAsync(Guid companyId, string currencyCode, DateOnly date, CancellationToken ct = default) =>
        await FindRateAsync(companyId, currencyCode, date, ct)
        ?? throw ApiException.Conflict(AccountingErrorCodes.RateMissing, $"No {currencyCode} rate on or before {date:yyyy-MM-dd}.",
            new { currency = currencyCode, date });

    public Task<int> DecimalsAsync(string currencyCode, CancellationToken ct = default) => cache.DecimalsAsync(currencyCode, ct);

    public async Task<JournalLineRequest?> RealizedDifferenceLineAsync(Guid companyId, Guid branchId, decimal difference, CancellationToken ct = default)
    {
        if (difference == 0)
        {
            return null;
        }

        var account = await setup.ResolveAsync(companyId, difference > 0 ? PostingPurposes.FxRealizedGain : PostingPurposes.FxRealizedLoss, ct: ct);
        return difference > 0
            ? new JournalLineRequest { AccountId = account, BranchId = branchId, CreditBase = difference, Description = "Realized FX difference" }
            : new JournalLineRequest { AccountId = account, BranchId = branchId, DebitBase = -difference, Description = "Realized FX difference" };
    }
}

internal sealed class GeneralLedgerService(AccountingDbContext db) : IGeneralLedger
{
    public async Task<AccountInfo?> FindAccountAsync(Guid accountId, CancellationToken ct = default) =>
        (await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.Id == accountId, ct))?.ToInfo();

    public async Task<AccountInfo?> FindAccountByCodeAsync(Guid companyId, string code, CancellationToken ct = default) =>
        (await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.CompanyId == companyId && a.Code == code, ct))?.ToInfo();

    public async Task<LedgerBalance> BalanceAsync(Guid companyId, Guid accountId, DateOnly asOf, Guid? branchId = null, string? currencyCode = null, CancellationToken ct = default)
    {
        var lines = db.JournalLines.AsNoTracking().Where(l => l.CompanyId == companyId && l.AccountId == accountId && l.Date <= asOf);
        if (branchId is { } branch)
        {
            lines = lines.Where(l => l.BranchId == branch);
        }

        if (currencyCode is { } currency)
        {
            lines = lines.Where(l => l.CurrencyCode == currency);
        }

        var sums = await lines.GroupBy(_ => 1)
            .Select(g => new LedgerBalance(g.Sum(l => l.DebitBase), g.Sum(l => l.CreditBase), g.Sum(l => l.Debit), g.Sum(l => l.Credit)))
            .FirstOrDefaultAsync(ct);
        return sums ?? new LedgerBalance(0, 0, 0, 0);
    }

    public async Task<IReadOnlyList<LedgerEntryInfo>> EntriesForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default) =>
        (await db.JournalEntries.AsNoTracking().Where(e => e.SourceType == sourceType && e.SourceId == sourceId).OrderBy(e => e.EntryNumber).ToListAsync(ct))
        .Select(e => e.ToInfo()).ToList();

    public async Task<IReadOnlyList<PartnerAccountBalance>> PartnerBalancesAsync(Guid companyId, Guid accountId, DateOnly asOf, CancellationToken ct = default)
    {
        var sums = await db.JournalLines.AsNoTracking()
            .Where(l => l.CompanyId == companyId && l.AccountId == accountId && l.Date <= asOf)
            .GroupBy(l => new { l.PartnerId, Revaluation = l.Kind == JournalEntryKind.Revaluation })
            .Select(g => new { g.Key.PartnerId, g.Key.Revaluation, Base = g.Sum(l => l.DebitBase) - g.Sum(l => l.CreditBase) })
            .ToListAsync(ct);
        return sums.GroupBy(s => s.PartnerId)
            .Select(g => new PartnerAccountBalance(g.Key, g.Where(s => !s.Revaluation).Sum(s => s.Base), g.Where(s => s.Revaluation).Sum(s => s.Base)))
            .ToList();
    }

    public async Task<IReadOnlyList<SourcePartnerTotal>> SourcePartnerTotalsAsync(string sourceType, Guid sourceId, string step, CancellationToken ct = default) =>
        await (from e in db.JournalEntries.AsNoTracking()
               join l in db.JournalLines.AsNoTracking() on e.Id equals l.EntryId
               where e.SourceType == sourceType && e.SourceId == sourceId && e.Step == step && l.PartnerId != null
               group l by new { l.AccountId, PartnerId = l.PartnerId!.Value, l.CurrencyCode } into g
               select new SourcePartnerTotal(g.Key.AccountId, g.Key.PartnerId, g.Key.CurrencyCode,
                   g.Sum(x => x.Debit) - g.Sum(x => x.Credit), g.Sum(x => x.DebitBase) - g.Sum(x => x.CreditBase)))
            .ToListAsync(ct);

    public async Task<IReadOnlyList<SourceAccountTotal>> SourceAccountTotalsAsync(string sourceType, Guid sourceId, string step, CancellationToken ct = default) =>
        await (from e in db.JournalEntries.AsNoTracking()
               join l in db.JournalLines.AsNoTracking() on e.Id equals l.EntryId
               where e.SourceType == sourceType && e.SourceId == sourceId && e.Step == step
               group l by l.AccountId into g
               select new SourceAccountTotal(g.Key, g.Sum(x => x.DebitBase) - g.Sum(x => x.CreditBase)))
            .ToListAsync(ct);

    public async Task<IReadOnlyList<AccountLineInfo>> AccountLinesAsync(Guid companyId, Guid accountId, DateOnly from, DateOnly to, Guid? branchId = null,
        int maxLines = 50_000, CancellationToken ct = default)
    {
        var lines = db.JournalLines.AsNoTracking().Where(l => l.CompanyId == companyId && l.AccountId == accountId && l.Date >= from && l.Date <= to);
        if (branchId is { } branch)
        {
            lines = lines.Where(l => l.BranchId == branch);
        }

        var rows = await (from l in lines
                          join e in db.JournalEntries.AsNoTracking() on l.EntryId equals e.Id
                          orderby l.Date, e.EntryNumber, l.LineNo
                          select new AccountLineInfo(l.Id, e.Id, e.EntryNumber, l.Date, l.Kind, e.SourceType, e.SourceId, e.SourceNumber, e.Step, l.BranchId,
                              l.PartnerId, l.CurrencyCode, l.ExchangeRate, l.Debit, l.Credit, l.DebitBase, l.CreditBase, l.Description ?? e.Description,
                              l.Reference ?? e.Reference))
            .Take(maxLines + 1).ToListAsync(ct);
        if (rows.Count > maxLines)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.ReportTooLarge, details: new { max = maxLines });
        }

        return rows;
    }
}

internal sealed class DimensionDirectory(AccountingDbContext db) : IDimensionDirectory
{
    public async Task<Guid> EnsureValueAsync(DimensionKind kind, Guid externalId, string code, string nameAr, string nameEn, CancellationToken ct = default)
    {
        var value = await db.DimensionValues.IgnoreQueryFilters([QueryFilters.SoftDelete])
            .FirstOrDefaultAsync(v => v.Kind == kind && v.ExternalId == externalId, ct);
        if (value is null)
        {
            var taken = await db.DimensionValues.AnyAsync(v => v.Kind == kind && v.Code == code, ct);
            value = new DimensionValue { Kind = kind, ExternalId = externalId, Code = taken ? $"{code}-{externalId:N}"[..Math.Min(30, code.Length + 9)] : code };
            db.DimensionValues.Add(value);
        }

        value.NameAr = nameAr;
        value.NameEn = nameEn;
        value.DeletedAt = null;
        value.DeletedBy = null;
        await db.SaveChangesAsync(ct);
        return value.Id;
    }
}
