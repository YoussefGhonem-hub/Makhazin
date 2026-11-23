using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.Modules.Core.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Accounting.Application;

public sealed record JournalDraftLine(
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

public sealed record JournalDraft(
    DateOnly DocumentDate,
    Guid BranchId,
    string? Description,
    string? Reference,
    string? Notes,
    string? CurrencyCode,
    decimal? ExchangeRate,
    JournalEntryKind Kind,
    bool AutoReverse,
    DateOnly? ReverseOn,
    IReadOnlyList<JournalDraftLine> Lines);

/// <summary>Builds manual journal drafts and turns them into posting requests.</summary>
public sealed class ManualJournalService(AccountingDbContext db, JournalPoster poster, IExchangeRates rates, AccountingCache cache)
{
    /// <summary>
    /// Fills a draft, takes the missing rates from the rate table (rule R7: the rate is stored on the document),
    /// and validates it like the posting engine does, except for the period: an unbalanced journal is never saved.
    /// </summary>
    public async Task ApplyAsync(ManualJournal journal, JournalDraft draft, CancellationToken ct)
    {
        var company = await cache.CompanyAsync(journal.CompanyId, ct);
        if (draft.Kind is not (JournalEntryKind.Standard or JournalEntryKind.Opening))
        {
            throw ApiException.Validation("kind", "INVALID_OPTION");
        }

        if (draft.AutoReverse && draft.ReverseOn is { } reverseOn && reverseOn <= draft.DocumentDate)
        {
            throw ApiException.Validation("reverseOn", "MUST_BE_AFTER_DATE");
        }

        journal.DocumentDate = draft.DocumentDate;
        journal.BranchId = draft.BranchId;
        journal.Description = draft.Description?.Trim();
        journal.Reference = draft.Reference;
        journal.Notes = draft.Notes;
        journal.Kind = draft.Kind;
        journal.AutoReverse = draft.AutoReverse;
        journal.ReverseOn = draft.AutoReverse ? draft.ReverseOn : null;

        var currency = (draft.CurrencyCode ?? company.BaseCurrency).Trim().ToUpperInvariant();
        journal.CurrencyCode = currency;
        journal.ExchangeRate = await RateAsync(company, currency, draft.ExchangeRate, draft.DocumentDate, ct);

        db.ManualJournalLines.RemoveRange(journal.Lines);
        journal.Lines.Clear();
        foreach (var input in draft.Lines)
        {
            var lineCurrency = (input.CurrencyCode ?? currency).Trim().ToUpperInvariant();
            var line = new ManualJournalLine
            {
                DocumentId = journal.Id,
                LineNo = journal.Lines.Count + 1,
                AccountId = input.AccountId,
                BranchId = input.BranchId ?? draft.BranchId,
                Description = input.Description?.Trim(),
                CurrencyCode = lineCurrency,
                ExchangeRate = lineCurrency == currency && input.ExchangeRate is null
                    ? journal.ExchangeRate
                    : await RateAsync(company, lineCurrency, input.ExchangeRate, draft.DocumentDate, ct),
                Debit = input.Debit,
                Credit = input.Credit,
                CostCenterId = input.CostCenterSplit is { Count: > 0 } ? null : input.CostCenterId,
                ProjectId = input.ProjectId,
                SalesRepId = input.SalesRepId,
                CostCenterSplit = (input.CostCenterSplit ?? []).Select(s => new CostCenterPart { CostCenterId = s.CostCenterId, Percent = s.Percent }).ToList(),
            };
            journal.Lines.Add(line);
            db.ManualJournalLines.Add(line);
        }

        var prepared = await poster.PrepareAsync(ToRequest(journal), ct);
        var bySource = prepared.Lines.GroupBy(l => l.SourceLineNo).ToDictionary(g => g.Key, g => (Debit: g.Sum(l => l.DebitBase), Credit: g.Sum(l => l.CreditBase)));
        foreach (var line in journal.Lines)
        {
            var (debit, credit) = bySource.GetValueOrDefault(line.LineNo);
            line.DebitBase = debit;
            line.CreditBase = credit;
        }

        journal.Renumber();
    }

    public JournalRequest ToRequest(ManualJournal journal) => new()
    {
        CompanyId = journal.CompanyId,
        Date = journal.DocumentDate,
        SourceType = ManualJournal.Type,
        SourceId = journal.Id,
        SourceNumber = journal.Number ?? journal.DraftReference,
        Description = journal.Description,
        Reference = journal.Reference,
        CurrencyCode = journal.CurrencyCode,
        ExchangeRate = journal.ExchangeRate,
        Origin = JournalOrigin.Manual,
        Kind = journal.Kind,
        Lines = journal.Lines.OrderBy(l => l.LineNo).Select(l => new JournalLineRequest
        {
            AccountId = l.AccountId,
            BranchId = l.BranchId,
            Debit = l.Debit,
            Credit = l.Credit,
            CurrencyCode = l.CurrencyCode,
            ExchangeRate = l.ExchangeRate,
            Description = l.Description ?? journal.Description,
            CostCenterId = l.CostCenterId,
            CostCenterSplit = l.CostCenterSplit.Count > 0 ? l.CostCenterSplit.Select(s => new CostCenterShare(s.CostCenterId, s.Percent)).ToList() : null,
            ProjectId = l.ProjectId,
            SalesRepId = l.SalesRepId,
        }).ToList(),
    };

    /// <summary>The first day after the period of <paramref name="date"/>: when an accrual is reversed by default.</summary>
    public async Task<DateOnly> NextPeriodStartAsync(Guid companyId, DateOnly date, CancellationToken ct)
    {
        var end = await db.FiscalPeriods.AsNoTracking().Where(p => p.CompanyId == companyId && p.StartDate <= date && p.EndDate >= date)
            .Select(p => (DateOnly?)p.EndDate).FirstOrDefaultAsync(ct);
        return (end ?? FiscalCalendar.LastDayOfMonth(date)).AddDays(1);
    }

    private async Task<decimal> RateAsync(Organization.Contracts.CompanyInfo company, string currency, decimal? given, DateOnly date, CancellationToken ct)
    {
        if (string.Equals(currency, company.BaseCurrency, StringComparison.OrdinalIgnoreCase))
        {
            return 1m;
        }

        if (given is > 0)
        {
            return given.Value;
        }

        return await rates.GetRateAsync(company.Id, currency, date, ct);
    }
}

/// <summary>The P3 store of <c>gl.journal</c>: posting writes the ledger entry; cancelling posts its mirror (rule R2).</summary>
internal sealed class ManualJournalStore(AccountingDbContext db, JournalPoster poster, ManualJournalService journals) : IDocumentStore
{
    public string TypeKey => ManualJournal.Type;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var journal = await db.FindForUpdateAsync<ManualJournal>(id, ct);
        if (journal is not null)
        {
            await db.Entry(journal).Collection(j => j.Lines).LoadAsync(ct);
        }

        return journal;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.ManualJournals.AsNoTracking().Where(j => ids.Contains(j.Id))
            .Select(j => new DocumentSummary(j.Id, j.TypeKey, j.Number, j.DraftReference, j.Status, j.DocumentDate, j.BranchId, j.TotalDebit))
            .ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var journal = (ManualJournal)document;
        return new Dictionary<string, decimal> { ["amount"] = journal.TotalDebit, ["lines"] = journal.Lines.Count };
    }

    /// <remarks>
    /// The engine saves this context, so every change to the journal itself must be made before it is called:
    /// once saved as posted, the document can only change to become cancelled (PostedDocumentGuard).
    /// </remarks>
    public async Task OnPostingAsync(Document document, CancellationToken ct)
    {
        var journal = (ManualJournal)document;

        // A cancellation, or the automatic reversal of an accrual: the exact mirror of the original ledger entry.
        if ((journal.ReversalOfId ?? journal.AutoReversalOfId) is { } originalId)
        {
            await poster.ReverseAsync(new JournalReversalRequest
            {
                SourceType = ManualJournal.Type,
                SourceId = originalId,
                Date = journal.DocumentDate,
                ReversalSourceType = ManualJournal.Type,
                ReversalSourceId = journal.Id,
                ReversalSourceNumber = journal.Number,
                Description = journal.Description,
            }, ct);
            if (journal.AutoReversalOfId is not null
                && await db.ScheduledReversals.FirstOrDefaultAsync(s => s.JournalId == originalId, ct) is { } scheduled)
            {
                scheduled.Status = ScheduledReversalStatus.Done;
                scheduled.ReversalJournalId = journal.Id;
                scheduled.LastError = null;
            }

            return;
        }

        await poster.PostAsync(journals.ToRequest(journal), ct);
        if (journal.AutoReverse)
        {
            db.ScheduledReversals.Add(new ScheduledReversal
            {
                JournalId = journal.Id,
                CompanyId = journal.CompanyId,
                ReverseOn = journal.ReverseOn ?? await journals.NextPeriodStartAsync(journal.CompanyId, journal.DocumentDate, ct),
            });
        }
    }

    public async Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (ManualJournal)original;

        // An accrual whose automatic reversal is already posted was reversed once: cancel that reversal first.
        if (await db.ScheduledReversals.FirstOrDefaultAsync(s => s.JournalId == source.Id, ct) is { } scheduled)
        {
            if (scheduled is { Status: ScheduledReversalStatus.Done, ReversalJournalId: { } reversalId }
                && await db.ManualJournals.AnyAsync(j => j.Id == reversalId && j.Status == DocumentStatus.Posted, ct))
            {
                throw ApiException.Conflict(AccountingErrorCodes.AutoReversalPosted, details: new { reversalJournalId = reversalId });
            }

            if (scheduled.Status is ScheduledReversalStatus.Pending or ScheduledReversalStatus.Failed)
            {
                scheduled.Status = ScheduledReversalStatus.Cancelled;
            }
        }

        var reversal = Mirror(source);
        reversal.Description = $"إلغاء {source.Number} | Reversal of {source.Number}";
        db.ManualJournals.Add(reversal);
        db.ManualJournalLines.AddRange(reversal.Lines);
        return reversal;
    }

    /// <summary>A journal with the same lines, debit and credit swapped (cancellations and automatic reversals).</summary>
    internal static ManualJournal Mirror(ManualJournal source)
    {
        var mirror = new ManualJournal
        {
            TypeKey = ManualJournal.Type,
            CompanyId = source.CompanyId,
            BranchId = source.BranchId,
            CurrencyCode = source.CurrencyCode,
            ExchangeRate = source.ExchangeRate,
            Kind = source.Kind,
            Reference = source.Number,
        };
        mirror.Lines = source.Lines.OrderBy(l => l.LineNo).Select(l => new ManualJournalLine
        {
            DocumentId = mirror.Id,
            LineNo = l.LineNo,
            AccountId = l.AccountId,
            BranchId = l.BranchId,
            Description = l.Description,
            CurrencyCode = l.CurrencyCode,
            ExchangeRate = l.ExchangeRate,
            Debit = l.Credit,
            Credit = l.Debit,
            DebitBase = l.CreditBase,
            CreditBase = l.DebitBase,
            CostCenterId = l.CostCenterId,
            ProjectId = l.ProjectId,
            SalesRepId = l.SalesRepId,
            CostCenterSplit = l.CostCenterSplit.Select(s => new CostCenterPart { CostCenterId = s.CostCenterId, Percent = s.Percent }).ToList(),
        }).ToList();
        mirror.Renumber();
        return mirror;
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.ManualJournals.Remove((ManualJournal)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}
