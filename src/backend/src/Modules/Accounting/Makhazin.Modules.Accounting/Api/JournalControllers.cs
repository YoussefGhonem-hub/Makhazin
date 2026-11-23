using FluentValidation;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Application;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Accounting.Api;

public sealed record SaveJournalLine(
    Guid AccountId,
    Guid? BranchId,
    string? Description,
    decimal Debit,
    decimal Credit,
    string? CurrencyCode = null,
    decimal? ExchangeRate = null,
    Guid? CostCenterId = null,
    Guid? ProjectId = null,
    Guid? SalesRepId = null,
    IReadOnlyList<CostCenterShare>? CostCenterSplit = null);

/// <summary>A manual journal draft. Lines without a branch take the journal's; lines without a currency take the journal's.</summary>
public sealed record SaveJournalRequest(
    DateOnly DocumentDate,
    Guid BranchId,
    string? Description,
    IReadOnlyList<SaveJournalLine> Lines,
    string? Reference = null,
    string? Notes = null,
    string? CurrencyCode = null,
    decimal? ExchangeRate = null,
    JournalEntryKind Kind = JournalEntryKind.Standard,
    bool AutoReverse = false,
    DateOnly? ReverseOn = null,
    string? RowVersion = null);

public sealed class SaveJournalRequestValidator : AbstractValidator<SaveJournalRequest>
{
    public SaveJournalRequestValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.Description).MaximumLength(500);
        RuleFor(x => x.Reference).MaximumLength(100);
        RuleFor(x => x.Notes).MaximumLength(2000);
        RuleFor(x => x.CurrencyCode).Length(3).When(x => x.CurrencyCode is not null);
        RuleFor(x => x.ExchangeRate).GreaterThan(0).When(x => x.ExchangeRate is not null);
        RuleFor(x => x.Kind).Must(k => k is JournalEntryKind.Standard or JournalEntryKind.Opening).WithErrorCode("INVALID_OPTION");
        // An entry needs a debit and a credit; the balance itself is checked like a posting when the draft is saved.
        RuleFor(x => x.Lines).NotNull().Must(l => l is { Count: >= 2 and <= 5000 }).WithErrorCode(AccountingErrorCodes.EmptyEntry);
        RuleForEach(x => x.Lines).ChildRules(l =>
        {
            l.RuleFor(x => x.AccountId).NotEmpty();
            l.RuleFor(x => x).Must(x => x.Debit >= 0 && x.Credit >= 0 && (x.Debit > 0) != (x.Credit > 0)).WithErrorCode(AccountingErrorCodes.InvalidLine)
                .OverridePropertyName("amount");
            l.RuleFor(x => x.Description).MaximumLength(300);
            l.RuleFor(x => x.CurrencyCode).Length(3).When(x => x.CurrencyCode is not null);
            l.RuleFor(x => x.ExchangeRate).GreaterThan(0).When(x => x.ExchangeRate is not null);
        });
    }
}

public sealed record JournalLineDto(Guid Id, int LineNo, Guid AccountId, string AccountCode, string AccountNameAr, string AccountNameEn, Guid BranchId,
    string? Description, string CurrencyCode, decimal ExchangeRate, decimal Debit, decimal Credit, decimal DebitBase, decimal CreditBase,
    Guid? CostCenterId, Guid? ProjectId, Guid? SalesRepId, IReadOnlyList<CostCenterShare> CostCenterSplit);

public sealed record JournalDto(
    Guid Id,
    string TypeKey,
    string? Number,
    string DraftReference,
    DocumentStatus Status,
    DateOnly DocumentDate,
    Guid CompanyId,
    Guid BranchId,
    string CurrencyCode,
    decimal ExchangeRate,
    JournalEntryKind Kind,
    string? Description,
    string? Reference,
    string? Notes,
    bool AutoReverse,
    DateOnly? ReverseOn,
    Guid? RecurringEntryId,
    Guid? AutoReversalOfId,
    Guid? ReversalOfId,
    Guid? ReversedById,
    string? CancellationReason,
    decimal TotalDebit,
    decimal TotalCredit,
    IReadOnlyList<JournalLineDto> Lines,
    IReadOnlyList<LedgerEntryInfo> LedgerEntries,
    string RowVersion);

public sealed record JournalListItem(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId,
    JournalEntryKind Kind, string? Description, decimal TotalDebit);

/// <summary>
/// Manual journals (<c>gl.journal</c>, SPEC §8.2): adjustments, opening balances and accruals. The lifecycle runs on
/// <c>/api/documents/gl.journal/{id}/submit|approve|reject|post|cancel</c>; printing on <c>/api/print/gl.journal/{id}</c>.
/// </summary>
[ApiController]
[Route("api/accounting/journals")]
public sealed class JournalsController(
    AccountingDbContext db,
    ManualJournalService journals,
    IDocumentNumbering numbering,
    IOrganizationDirectory organization,
    IDataScopeProvider scopes,
    IGeneralLedger ledger) : ControllerBase
{
    [HttpGet]
    [HasPermission(AccountingModule.Journals, PermissionAction.View)]
    public async Task<IReadOnlyList<JournalListItem>> List([FromQuery] DocumentStatus? status, [FromQuery] Guid? companyId, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        var query = db.ManualJournals.AsNoTracking();
        if (!scope.AllBranches)
        {
            var allowed = scope.BranchIds.ToList();
            query = query.Where(j => allowed.Contains(j.BranchId));
        }

        if (status is not null)
        {
            query = query.Where(j => j.Status == status);
        }

        if (companyId is not null)
        {
            query = query.Where(j => j.CompanyId == companyId);
        }

        return await query.OrderByDescending(j => j.DocumentDate).ThenByDescending(j => j.CreatedAt).Take(500)
            .Select(j => new JournalListItem(j.Id, j.Number, j.DraftReference, j.Status, j.DocumentDate, j.CompanyId, j.BranchId, j.Kind, j.Description, j.TotalDebit))
            .ToListAsync(ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(AccountingModule.Journals, PermissionAction.View)]
    public async Task<JournalDto> Get(Guid id, CancellationToken ct) => await ToDtoAsync(await FindAsync(id, tracking: false, ct), ct);

    [HttpPost]
    [HasPermission(AccountingModule.Journals, PermissionAction.Create)]
    public async Task<JournalDto> Create(SaveJournalRequest request, CancellationToken ct)
    {
        var branch = await RequireBranchesAsync(request, ct);
        var journal = new ManualJournal
        {
            TypeKey = ManualJournal.Type,
            CompanyId = branch.CompanyId,
            DraftReference = await numbering.NextDraftReferenceAsync(ManualJournal.Type, ct),
        };
        await journals.ApplyAsync(journal, ToDraft(request), ct);
        db.ManualJournals.Add(journal);
        await db.SaveChangesAsync(ct);
        return await ToDtoAsync(journal, ct);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(AccountingModule.Journals, PermissionAction.Edit)]
    public async Task<JournalDto> Update(Guid id, SaveJournalRequest request, CancellationToken ct)
    {
        var journal = await FindAsync(id, tracking: true, ct);
        journal.EnsureEditable();
        var branch = await RequireBranchesAsync(request, ct);
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(journal).Property(j => j.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        journal.CompanyId = branch.CompanyId;
        await journals.ApplyAsync(journal, ToDraft(request), ct);
        await db.SaveChangesAsync(ct);
        return await ToDtoAsync(journal, ct);
    }

    private static JournalDraft ToDraft(SaveJournalRequest r) => new(r.DocumentDate, r.BranchId, r.Description, r.Reference, r.Notes, r.CurrencyCode, r.ExchangeRate,
        r.Kind, r.AutoReverse, r.ReverseOn,
        r.Lines.Select(l => new JournalDraftLine(l.AccountId, l.BranchId, l.Description, l.Debit, l.Credit, l.CurrencyCode, l.ExchangeRate, l.CostCenterId,
            l.ProjectId, l.SalesRepId, l.CostCenterSplit)).ToList());

    /// <summary>The header branch and every line's branch must be in the user's data scope.</summary>
    private async Task<BranchInfo> RequireBranchesAsync(SaveJournalRequest request, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        var branch = await organization.FindBranchAsync(request.BranchId, ct);
        if (branch is null || !scope.Allows(branch.Id))
        {
            throw ApiException.Validation("branchId", "UNKNOWN_BRANCH");
        }

        if (request.Lines.Any(l => l.BranchId is { } b && !scope.Allows(b)))
        {
            throw ApiException.Validation("lines", "UNKNOWN_BRANCH");
        }

        return branch;
    }

    private async Task<ManualJournal> FindAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var query = tracking ? db.ManualJournals : db.ManualJournals.AsNoTracking();
        var journal = await query.Include(j => j.Lines).FirstOrDefaultAsync(j => j.Id == id, ct) ?? throw ApiException.NotFound();
        if (!(await scopes.GetAsync(ct)).Allows(journal.BranchId))
        {
            throw ApiException.NotFound();
        }

        return journal;
    }

    private async Task<JournalDto> ToDtoAsync(ManualJournal j, CancellationToken ct)
    {
        var ids = j.Lines.Select(l => l.AccountId).Distinct().ToList();
        var accounts = await db.Accounts.AsNoTracking().IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete])
            .Where(a => ids.Contains(a.Id)).ToDictionaryAsync(a => a.Id, ct);
        var entries = j.Status is DocumentStatus.Posted or DocumentStatus.Cancelled ? await ledger.EntriesForSourceAsync(ManualJournal.Type, j.Id, ct) : [];
        return new JournalDto(j.Id, j.TypeKey, j.Number, j.DraftReference, j.Status, j.DocumentDate, j.CompanyId, j.BranchId, j.CurrencyCode, j.ExchangeRate, j.Kind,
            j.Description, j.Reference, j.Notes, j.AutoReverse, j.ReverseOn, j.RecurringEntryId, j.AutoReversalOfId, j.ReversalOfId, j.ReversedById,
            j.CancellationReason, j.TotalDebit, j.TotalCredit,
            j.Lines.OrderBy(l => l.LineNo).Select(l => new JournalLineDto(l.Id, l.LineNo, l.AccountId, accounts.GetValueOrDefault(l.AccountId)?.Code ?? "",
                accounts.GetValueOrDefault(l.AccountId)?.NameAr ?? "", accounts.GetValueOrDefault(l.AccountId)?.NameEn ?? "", l.BranchId, l.Description, l.CurrencyCode,
                l.ExchangeRate, l.Debit, l.Credit, l.DebitBase, l.CreditBase, l.CostCenterId, l.ProjectId, l.SalesRepId,
                l.CostCenterSplit.Select(s => new CostCenterShare(s.CostCenterId, s.Percent)).ToList())).ToList(),
            entries, Convert.ToBase64String(j.RowVersion));
    }
}

// ------------------------------------------------------------------------------------------------
// Recurring entries
// ------------------------------------------------------------------------------------------------

public sealed record SaveRecurringLine(Guid AccountId, Guid? BranchId, string? Description, decimal Debit, decimal Credit, Guid? CostCenterId = null,
    Guid? ProjectId = null, Guid? SalesRepId = null);

public sealed record SaveRecurringEntryRequest(
    Guid BranchId,
    string NameAr,
    string NameEn,
    RecurrenceFrequency Frequency,
    DateOnly StartDate,
    IReadOnlyList<SaveRecurringLine> Lines,
    int? DayOfMonth = null,
    DateOnly? EndDate = null,
    string? Description = null,
    bool AutoPost = true,
    string? CurrencyCode = null,
    decimal? ExchangeRate = null,
    bool IsActive = true,
    string? RowVersion = null);

public sealed class SaveRecurringEntryRequestValidator : AbstractValidator<SaveRecurringEntryRequest>
{
    public SaveRecurringEntryRequestValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(200);
        RuleFor(x => x.Description).MaximumLength(500);
        RuleFor(x => x.Frequency).IsInEnum();
        RuleFor(x => x.DayOfMonth).InclusiveBetween(1, 31).When(x => x.DayOfMonth is not null);
        RuleFor(x => x.EndDate).GreaterThanOrEqualTo(x => x.StartDate).When(x => x.EndDate is not null);
        RuleFor(x => x.CurrencyCode).Length(3).When(x => x.CurrencyCode is not null);
        RuleFor(x => x.ExchangeRate).GreaterThan(0).When(x => x.ExchangeRate is not null);
        RuleFor(x => x.Lines).NotNull().Must(l => l is { Count: >= 2 and <= 500 }).WithErrorCode(AccountingErrorCodes.EmptyEntry);
        RuleForEach(x => x.Lines).ChildRules(l =>
        {
            l.RuleFor(x => x.AccountId).NotEmpty();
            l.RuleFor(x => x).Must(x => x.Debit >= 0 && x.Credit >= 0 && (x.Debit > 0) != (x.Credit > 0)).WithErrorCode(AccountingErrorCodes.InvalidLine)
                .OverridePropertyName("amount");
            l.RuleFor(x => x.Description).MaximumLength(300);
        });
    }
}

public sealed record RecurringLineDto(Guid Id, int LineNo, Guid AccountId, Guid? BranchId, string? Description, decimal Debit, decimal Credit, Guid? CostCenterId,
    Guid? ProjectId, Guid? SalesRepId);

public sealed record RecurringEntryDto(Guid Id, Guid CompanyId, Guid BranchId, string NameAr, string NameEn, string? Description, RecurrenceFrequency Frequency,
    int DayOfMonth, DateOnly StartDate, DateOnly? EndDate, DateOnly? NextRunDate, DateOnly? LastRunDate, int RunCount, bool AutoPost, string CurrencyCode,
    decimal? ExchangeRate, Guid RunAsUserId, bool IsActive, string? LastError, IReadOnlyList<RecurringLineDto> Lines, string RowVersion);

/// <summary>Recurring entries (SPEC §8.2, for example monthly rent): a job posts a journal on every due date.</summary>
[ApiController]
[Route("api/accounting/recurring-entries")]
public sealed class RecurringEntriesController(
    AccountingDbContext db,
    JournalPoster poster,
    IOrganizationDirectory organization,
    IDataScopeProvider scopes,
    ICurrentUser user) : ControllerBase
{
    [HttpGet]
    [HasPermission(AccountingModule.Journals, PermissionAction.View)]
    public async Task<IReadOnlyList<RecurringEntryDto>> List(CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        var entries = await db.RecurringEntries.AsNoTracking().Include(r => r.Lines).OrderBy(r => r.NameAr).ToListAsync(ct);
        return entries.Where(r => scope.Allows(r.BranchId)).Select(ToDto).ToList();
    }

    [HttpGet("{id:guid}")]
    [HasPermission(AccountingModule.Journals, PermissionAction.View)]
    public async Task<RecurringEntryDto> Get(Guid id, CancellationToken ct) => ToDto(await FindAsync(id, tracking: false, ct));

    [HttpPost]
    [HasPermission(AccountingModule.Journals, PermissionAction.Create)]
    public async Task<RecurringEntryDto> Create(SaveRecurringEntryRequest request, CancellationToken ct)
    {
        var entry = new RecurringEntry { RunAsUserId = user.RequireUserId() };
        await ApplyAsync(entry, request, ct);
        db.RecurringEntries.Add(entry);
        await db.SaveChangesAsync(ct);
        return ToDto(entry);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(AccountingModule.Journals, PermissionAction.Edit)]
    public async Task<RecurringEntryDto> Update(Guid id, SaveRecurringEntryRequest request, CancellationToken ct)
    {
        var entry = await FindAsync(id, tracking: true, ct);
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(entry).Property(r => r.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        entry.RunAsUserId = user.RequireUserId();
        await ApplyAsync(entry, request, ct);
        await db.SaveChangesAsync(ct);
        return ToDto(entry);
    }

    [HttpDelete("{id:guid}")]
    [HasPermission(AccountingModule.Journals, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        db.RecurringEntries.Remove(await FindAsync(id, tracking: true, ct));
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>Validates the lines like a posting (balanced, leaf accounts, no control accounts) and recomputes the next run.</summary>
    private async Task ApplyAsync(RecurringEntry entry, SaveRecurringEntryRequest r, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        var branch = await organization.FindBranchAsync(r.BranchId, ct);
        if (branch is null || !scope.Allows(branch.Id) || r.Lines.Any(l => l.BranchId is { } b && !scope.Allows(b)))
        {
            throw ApiException.Validation("branchId", "UNKNOWN_BRANCH");
        }

        var company = (await organization.FindCompanyAsync(branch.CompanyId, ct))!;
        var currency = (r.CurrencyCode ?? company.BaseCurrency).ToUpperInvariant();
        await poster.PrepareAsync(new JournalRequest
        {
            CompanyId = company.Id,
            Date = r.StartDate,
            SourceType = "gl.recurring",
            SourceId = entry.Id,
            CurrencyCode = currency,
            // The rate is looked up at each run when none is fixed; any positive rate validates the lines.
            ExchangeRate = currency == company.BaseCurrency ? 1m : r.ExchangeRate ?? 1m,
            Origin = JournalOrigin.Manual,
            Lines = r.Lines.Select(l => new JournalLineRequest
            {
                AccountId = l.AccountId, BranchId = l.BranchId ?? r.BranchId, Debit = l.Debit, Credit = l.Credit, CostCenterId = l.CostCenterId,
                ProjectId = l.ProjectId, SalesRepId = l.SalesRepId,
            }).ToList(),
        }, ct);

        var dayOfMonth = r.DayOfMonth ?? r.StartDate.Day;
        var scheduleChanged = entry.StartDate != r.StartDate || entry.DayOfMonth != dayOfMonth || entry.Frequency != r.Frequency || entry.EndDate != r.EndDate;
        entry.CompanyId = company.Id;
        entry.BranchId = r.BranchId;
        entry.NameAr = r.NameAr.Trim();
        entry.NameEn = r.NameEn.Trim();
        entry.Description = r.Description;
        entry.Frequency = r.Frequency;
        entry.DayOfMonth = dayOfMonth;
        entry.StartDate = r.StartDate;
        entry.EndDate = r.EndDate;
        entry.AutoPost = r.AutoPost;
        entry.CurrencyCode = currency;
        entry.ExchangeRate = currency == company.BaseCurrency ? null : r.ExchangeRate;
        entry.IsActive = r.IsActive;
        entry.LastError = null;
        if (scheduleChanged || entry.NextRunDate is null && entry.LastRunDate is null)
        {
            var next = Recurrence.First(entry.LastRunDate is { } last && last >= r.StartDate ? last.AddDays(1) : r.StartDate, dayOfMonth);
            entry.NextRunDate = r.EndDate is { } end && next > end ? null : next;
        }

        db.RecurringEntryLines.RemoveRange(entry.Lines);
        entry.Lines.Clear();
        foreach (var l in r.Lines)
        {
            var line = new RecurringEntryLine
            {
                RecurringEntryId = entry.Id, LineNo = entry.Lines.Count + 1, AccountId = l.AccountId, BranchId = l.BranchId, Description = l.Description,
                Debit = l.Debit, Credit = l.Credit, CostCenterId = l.CostCenterId, ProjectId = l.ProjectId, SalesRepId = l.SalesRepId,
            };
            entry.Lines.Add(line);
            db.RecurringEntryLines.Add(line);
        }
    }

    private async Task<RecurringEntry> FindAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var query = tracking ? db.RecurringEntries : db.RecurringEntries.AsNoTracking();
        var entry = await query.Include(r => r.Lines).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        if (!(await scopes.GetAsync(ct)).Allows(entry.BranchId))
        {
            throw ApiException.NotFound();
        }

        return entry;
    }

    private static RecurringEntryDto ToDto(RecurringEntry r) => new(r.Id, r.CompanyId, r.BranchId, r.NameAr, r.NameEn, r.Description, r.Frequency, r.DayOfMonth,
        r.StartDate, r.EndDate, r.NextRunDate, r.LastRunDate, r.RunCount, r.AutoPost, r.CurrencyCode, r.ExchangeRate, r.RunAsUserId, r.IsActive, r.LastError,
        r.Lines.OrderBy(l => l.LineNo).Select(l => new RecurringLineDto(l.Id, l.LineNo, l.AccountId, l.BranchId, l.Description, l.Debit, l.Credit, l.CostCenterId,
            l.ProjectId, l.SalesRepId)).ToList(),
        Convert.ToBase64String(r.RowVersion));
}

// ------------------------------------------------------------------------------------------------
// Ledger entries (read-only)
// ------------------------------------------------------------------------------------------------

public sealed record LedgerEntryLineDto(int LineNo, Guid AccountId, string AccountCode, string AccountNameAr, string AccountNameEn, Guid BranchId, Guid? CostCenterId,
    Guid? ProjectId, Guid? SalesRepId, Guid? PartnerId, string CurrencyCode, decimal ExchangeRate, decimal Debit, decimal Credit, decimal DebitBase, decimal CreditBase,
    string? Description, string? Reference);

public sealed record LedgerEntryDto(Guid Id, long EntryNumber, Guid CompanyId, DateOnly Date, JournalEntryKind Kind, JournalOrigin Origin, string SourceType,
    Guid SourceId, string? SourceNumber, string Step, string? Description, string? Reference, string CurrencyCode, decimal ExchangeRate, decimal TotalDebitBase,
    decimal TotalCreditBase, Guid? ReversalOfEntryId, DateTimeOffset PostedAt, Guid? PostedBy, IReadOnlyList<LedgerEntryLineDto> Lines);

/// <summary>The posted ledger: one entry with its lines, or the entries of a document (the "journal entry" smart button).</summary>
[ApiController]
[Route("api/accounting/entries")]
public sealed class LedgerEntriesController(AccountingDbContext db, IDataScopeProvider scopes) : ControllerBase
{
    [HttpGet("{id:guid}")]
    [HasPermission(AccountingModule.Reports, PermissionAction.View)]
    public async Task<LedgerEntryDto> Get(Guid id, CancellationToken ct)
    {
        var entry = await db.JournalEntries.AsNoTracking().Include(e => e.Lines).FirstOrDefaultAsync(e => e.Id == id, ct) ?? throw ApiException.NotFound();
        return (await ToDtosAsync([entry], ct)).FirstOrDefault() ?? throw ApiException.NotFound();
    }

    [HttpGet]
    [HasPermission(AccountingModule.Reports, PermissionAction.View)]
    public async Task<IReadOnlyList<LedgerEntryDto>> BySource([FromQuery] string sourceType, [FromQuery] Guid sourceId, CancellationToken ct)
    {
        var entries = await db.JournalEntries.AsNoTracking().Include(e => e.Lines).Where(e => e.SourceType == sourceType && e.SourceId == sourceId)
            .OrderBy(e => e.EntryNumber).ToListAsync(ct);
        return await ToDtosAsync(entries, ct);
    }

    /// <summary>Entries whose lines are all outside the user's branches are hidden; lines of other branches are left out.</summary>
    private async Task<IReadOnlyList<LedgerEntryDto>> ToDtosAsync(IReadOnlyList<JournalEntry> entries, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        var ids = entries.SelectMany(e => e.Lines).Select(l => l.AccountId).Distinct().ToList();
        var accounts = await db.Accounts.AsNoTracking().IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete])
            .Where(a => ids.Contains(a.Id)).ToDictionaryAsync(a => a.Id, ct);
        return entries.Select(e => (Entry: e, Lines: e.Lines.Where(l => scope.Allows(l.BranchId)).OrderBy(l => l.LineNo).ToList()))
            .Where(x => x.Lines.Count > 0)
            .Select(x => new LedgerEntryDto(x.Entry.Id, x.Entry.EntryNumber, x.Entry.CompanyId, x.Entry.Date, x.Entry.Kind, x.Entry.Origin, x.Entry.SourceType,
                x.Entry.SourceId, x.Entry.SourceNumber, x.Entry.Step, x.Entry.Description, x.Entry.Reference, x.Entry.CurrencyCode, x.Entry.ExchangeRate,
                x.Entry.TotalDebitBase, x.Entry.TotalCreditBase, x.Entry.ReversalOfEntryId, x.Entry.PostedAt, x.Entry.PostedBy,
                x.Lines.Select(l => new LedgerEntryLineDto(l.LineNo, l.AccountId, accounts.GetValueOrDefault(l.AccountId)?.Code ?? "",
                    accounts.GetValueOrDefault(l.AccountId)?.NameAr ?? "", accounts.GetValueOrDefault(l.AccountId)?.NameEn ?? "", l.BranchId, l.CostCenterId,
                    l.ProjectId, l.SalesRepId, l.PartnerId, l.CurrencyCode, l.ExchangeRate, l.Debit, l.Credit, l.DebitBase, l.CreditBase, l.Description,
                    l.Reference)).ToList()))
            .ToList();
    }
}
