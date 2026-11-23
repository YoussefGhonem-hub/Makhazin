using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Accounting.Application;

/// <summary>
/// Generates the journals of recurring entries that are due, in every tenant (Hangfire, hourly). Each run acts as
/// the entry's <see cref="RecurringEntry.RunAsUserId"/>: their permissions and data scope apply. Missed dates are
/// caught up, up to three years.
/// </summary>
public sealed class RecurringJournalJob(ITenantStore tenants, ITenantScopeFactory scopes, TimeProvider time, ILogger<RecurringJournalJob> logger)
{
    [DisableConcurrentExecution(timeoutInSeconds: 600)]
    public async Task RunAsync(CancellationToken ct)
    {
        foreach (var tenant in await tenants.ListActiveAsync(ct))
        {
            try
            {
                await RunForTenantAsync(tenant.Id, null, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogError(ex, "Recurring journals failed in tenant {TenantId}", tenant.Id);
            }
        }
    }

    /// <param name="today">The run date for every company; null means each company's own today.</param>
    /// <returns>How many journals were generated.</returns>
    public async Task<int> RunForTenantAsync(Guid tenantId, DateOnly? today, CancellationToken ct)
    {
        List<(Guid Id, Guid RunAs)> due;
        await using (var scope = await scopes.CreateAsync(tenantId, null, ct))
        {
            var db = scope.ServiceProvider.GetRequiredService<AccountingDbContext>();
            // One day of slack for time zones ahead of UTC; each run re-checks against the company's own date.
            var limit = today ?? DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime).AddDays(1);
            due = (await db.RecurringEntries.AsNoTracking()
                    .Where(r => r.IsActive && r.NextRunDate != null && r.NextRunDate <= limit)
                    .Select(r => new { r.Id, r.RunAsUserId }).ToListAsync(ct))
                .Select(r => (r.Id, r.RunAsUserId)).ToList();
        }

        var generated = 0;
        foreach (var (id, runAs) in due)
        {
            await using var scope = await scopes.CreateAsync(tenantId, runAs, ct);
            generated += await scope.ServiceProvider.GetRequiredService<RecurringEntryRunner>().RunAsync(id, today, ct);
        }

        return generated;
    }
}

internal sealed class RecurringEntryRunner(
    AccountingDbContext db,
    TenantDatabase database,
    ManualJournalService journals,
    IDocumentNumbering numbering,
    IDocumentLifecycle lifecycle,
    IOrganizationDirectory organization,
    TimeProvider time,
    ILogger<RecurringEntryRunner> logger)
{
    private const int MaxCatchUp = 36;

    public async Task<int> RunAsync(Guid recurringId, DateOnly? today, CancellationToken ct)
    {
        var generated = 0;
        for (var i = 0; i < MaxCatchUp; i++)
        {
            var entry = await db.RecurringEntries.AsNoTracking().FirstOrDefaultAsync(r => r.Id == recurringId, ct);
            if (entry is not { IsActive: true, NextRunDate: { } runDate })
            {
                break;
            }

            var company = await organization.FindCompanyAsync(entry.CompanyId, ct);
            if (company is null || runDate > (today ?? AccountingClock.Today(time, company.TimeZone)))
            {
                break;
            }

            Guid? journalId;
            try
            {
                journalId = await GenerateAsync(recurringId, runDate, ct);
            }
            catch (ApiException ex)
            {
                await RecordErrorAsync(recurringId, ex.Code, ct);
                logger.LogWarning("Recurring entry {Id} could not generate {Date}: {Code}", recurringId, runDate, ex.Code);
                break;
            }

            if (journalId is null)
            {
                continue; // Another run took this date.
            }

            generated++;
            if (entry.AutoPost)
            {
                await PostAsync(recurringId, journalId.Value, runDate, ct);
            }
        }

        return generated;
    }

    /// <summary>Creates the draft and moves the schedule on, in one transaction with the entry row locked.</summary>
    private Task<Guid?> GenerateAsync(Guid recurringId, DateOnly runDate, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var next = await db.Database.SqlQuery<DateOnly?>(
                $"SELECT [NextRunDate] AS [Value] FROM [gl].[RecurringEntries] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {recurringId}").ToListAsync(ct);
            if (next.Count == 0 || next[0] != runDate)
            {
                return (Guid?)null;
            }

            var entry = await db.RecurringEntries.Include(r => r.Lines).FirstAsync(r => r.Id == recurringId, ct);
            var journal = new ManualJournal
            {
                TypeKey = ManualJournal.Type,
                CompanyId = entry.CompanyId,
                RecurringEntryId = entry.Id,
                DraftReference = await numbering.NextDraftReferenceAsync(ManualJournal.Type, ct),
            };
            await journals.ApplyAsync(journal, new JournalDraft(runDate, entry.BranchId, entry.Description ?? entry.NameAr, entry.NameEn, null,
                entry.CurrencyCode, entry.ExchangeRate, Contracts.JournalEntryKind.Standard, false, null,
                entry.Lines.OrderBy(l => l.LineNo).Select(l => new JournalDraftLine(l.AccountId, l.BranchId, l.Description, l.Debit, l.Credit,
                    CostCenterId: l.CostCenterId, ProjectId: l.ProjectId, SalesRepId: l.SalesRepId)).ToList()), ct);
            db.ManualJournals.Add(journal);

            entry.LastRunDate = runDate;
            entry.RunCount++;
            entry.LastError = null;
            entry.NextRunDate = Recurrence.Next(runDate, entry.Frequency, entry.DayOfMonth, entry.EndDate);
            await db.SaveChangesAsync(ct);
            return (Guid?)journal.Id;
        }, ct: ct);

    /// <summary>Posts the generated draft; when an approval rule applies it is submitted instead. A failure leaves the draft for the accountant.</summary>
    private async Task PostAsync(Guid recurringId, Guid journalId, DateOnly runDate, CancellationToken ct)
    {
        try
        {
            await lifecycle.PostAsync(ManualJournal.Type, journalId, $"recurring:{recurringId:N}:{runDate:yyyyMMdd}", ct);
        }
        catch (ApiException ex) when (ex.Code == CoreErrorCodes.ApprovalRequired)
        {
            await lifecycle.SubmitAsync(ManualJournal.Type, journalId, ct);
        }
        catch (ApiException ex)
        {
            await RecordErrorAsync(recurringId, ex.Code, ct);
            logger.LogWarning("Recurring journal {Journal} was generated but not posted: {Code}", journalId, ex.Code);
        }
    }

    private async Task RecordErrorAsync(Guid recurringId, string code, CancellationToken ct)
    {
        db.ChangeTracker.Clear();
        var entry = await db.RecurringEntries.FirstAsync(r => r.Id == recurringId, ct);
        entry.LastError = code;
        await db.SaveChangesAsync(ct);
    }
}

/// <summary>
/// Reverses auto-reversing journals (accruals) on their reversal date, in every tenant (Hangfire, hourly). The
/// reversal is a new posted <c>gl.journal</c> linked to the original, which never changes (rule R2). It acts as
/// the user who posted the original, or the owner.
/// </summary>
public sealed class AutoReversalJob(ITenantStore tenants, ITenantScopeFactory scopes, TimeProvider time, ILogger<AutoReversalJob> logger)
{
    [DisableConcurrentExecution(timeoutInSeconds: 600)]
    public async Task RunAsync(CancellationToken ct)
    {
        foreach (var tenant in await tenants.ListActiveAsync(ct))
        {
            try
            {
                await RunForTenantAsync(tenant.Id, null, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogError(ex, "Automatic reversals failed in tenant {TenantId}", tenant.Id);
            }
        }
    }

    /// <returns>How many journals were reversed.</returns>
    public async Task<int> RunForTenantAsync(Guid tenantId, DateOnly? today, CancellationToken ct)
    {
        List<(Guid Id, Guid? PostedBy)> due;
        Guid? owner;
        await using (var scope = await scopes.CreateAsync(tenantId, null, ct))
        {
            var db = scope.ServiceProvider.GetRequiredService<AccountingDbContext>();
            var limit = today ?? DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime).AddDays(1);
            due = (await (from s in db.ScheduledReversals.AsNoTracking()
                          join j in db.ManualJournals.AsNoTracking() on s.JournalId equals j.Id
                          where s.Status == ScheduledReversalStatus.Pending && s.ReverseOn <= limit
                          orderby s.ReverseOn
                          select new { s.Id, j.PostedBy }).ToListAsync(ct))
                .Select(x => (x.Id, x.PostedBy)).ToList();
            owner = due.Count == 0 ? null : await scope.ServiceProvider.GetRequiredService<ITenantUserDirectory>().OwnerIdAsync(ct);
        }

        var reversed = 0;
        foreach (var (id, postedBy) in due)
        {
            await using var scope = await scopes.CreateAsync(tenantId, postedBy ?? owner, ct);
            reversed += await scope.ServiceProvider.GetRequiredService<AutoReversalRunner>().RunAsync(id, today, ct) ? 1 : 0;
        }

        return reversed;
    }
}

internal sealed class AutoReversalRunner(
    AccountingDbContext db,
    TenantDatabase database,
    IDocumentNumbering numbering,
    IDocumentLifecycle lifecycle,
    IDocumentLinks links,
    IOrganizationDirectory organization,
    ICurrentUser actor,
    TimeProvider time,
    ILogger<AutoReversalRunner> logger)
{
    private const int MaxAttempts = 10;

    public async Task<bool> RunAsync(Guid scheduledId, DateOnly? today, CancellationToken ct)
    {
        var scheduled = await db.ScheduledReversals.AsNoTracking().FirstOrDefaultAsync(s => s.Id == scheduledId, ct);
        var company = scheduled is null ? null : await organization.FindCompanyAsync(scheduled.CompanyId, ct);
        if (scheduled is not { Status: ScheduledReversalStatus.Pending } || company is null
            || scheduled.ReverseOn > (today ?? AccountingClock.Today(time, company.TimeZone)))
        {
            return false;
        }

        Guid? reversalId;
        try
        {
            reversalId = await PrepareAsync(scheduledId, ct);
            if (reversalId is null)
            {
                return false;
            }

            await lifecycle.PostAsync(ManualJournal.Type, reversalId.Value, $"autoreversal:{scheduledId:N}", ct);
            return true;
        }
        catch (ApiException ex)
        {
            db.ChangeTracker.Clear();
            var row = await db.ScheduledReversals.FirstAsync(s => s.Id == scheduledId, ct);
            row.Attempts++;
            row.LastError = ex.Code;
            if (row.Attempts >= MaxAttempts)
            {
                row.Status = ScheduledReversalStatus.Failed;
            }

            await db.SaveChangesAsync(ct);
            logger.LogWarning("Automatic reversal {Id} failed: {Code}", scheduledId, ex.Code);
            return false;
        }
    }

    /// <summary>The reversal draft (approved: the original was), created once and reused when an earlier attempt failed to post.</summary>
    private Task<Guid?> PrepareAsync(Guid scheduledId, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var scheduled = await db.ScheduledReversals
                .FromSqlInterpolated($"SELECT * FROM [gl].[ScheduledReversals] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {scheduledId}")
                .FirstOrDefaultAsync(ct);
            if (scheduled is not { Status: ScheduledReversalStatus.Pending })
            {
                return (Guid?)null;
            }

            var original = await db.ManualJournals.Include(j => j.Lines).FirstOrDefaultAsync(j => j.Id == scheduled.JournalId, ct);
            if (original is not { Status: DocumentStatus.Posted })
            {
                scheduled.Status = ScheduledReversalStatus.Cancelled;
                await db.SaveChangesAsync(ct);
                return null;
            }

            if (scheduled.ReversalJournalId is { } existing
                && await db.ManualJournals.AnyAsync(j => j.Id == existing && j.Status == DocumentStatus.Approved, ct))
            {
                return existing;
            }

            var now = time.GetUtcNow();
            var reversal = ManualJournalStore.Mirror(original);
            reversal.AutoReversalOfId = original.Id;
            reversal.DocumentDate = scheduled.ReverseOn;
            reversal.Description = $"عكس تلقائي لـ {original.Number} | Automatic reversal of {original.Number}";
            reversal.DraftReference = await numbering.NextDraftReferenceAsync(ManualJournal.Type, ct);
            reversal.Status = DocumentStatus.Approved;
            reversal.SubmittedBy = reversal.ApprovedBy = actor.UserId;
            reversal.SubmittedAt = reversal.ApprovedAt = now;
            db.ManualJournals.Add(reversal);
            db.ManualJournalLines.AddRange(reversal.Lines);
            scheduled.ReversalJournalId = reversal.Id;
            links.Link(ManualJournal.Type, original.Id, ManualJournal.Type, reversal.Id, DocumentLinkKind.Related);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return (Guid?)reversal.Id;
        }, ct: ct);
}
