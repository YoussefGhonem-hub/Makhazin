using System.Globalization;
using Hangfire;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Partners.Domain;
using Makhazin.Modules.Partners.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Partners.Application;

/// <summary>
/// The overdue-invoice alert (SPEC §4.5), daily over every tenant (Hangfire): customer invoices and debit notes, and
/// vendor bills, whose due date has passed while something is still open. Each item alerts once; the notification
/// goes per partner to the users who may see the subledger and the item's branch.
/// </summary>
public sealed class OverdueInvoiceJob(ITenantStore tenants, ITenantScopeFactory scopes, ILogger<OverdueInvoiceJob> logger)
{
    public const string Alert = "bp.overdueInvoice";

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
                logger.LogError(ex, "Overdue-invoice alerts failed in tenant {TenantId}", tenant.Id);
            }
        }
    }

    /// <param name="today">The run date for every company; null means each company's own today.</param>
    /// <returns>How many items were alerted.</returns>
    public async Task<int> RunForTenantAsync(Guid tenantId, DateOnly? today, CancellationToken ct)
    {
        await using var scope = await scopes.CreateAsync(tenantId, null, ct);
        return await scope.ServiceProvider.GetRequiredService<OverdueAlerts>().RunAsync(today, ct);
    }
}

internal sealed class OverdueAlerts(
    PartnersDbContext db,
    IFeatureChecker features,
    IOrganizationDirectory organization,
    ITenantUserDirectory users,
    INotificationSender notifications,
    TimeProvider time)
{
    public async Task<int> RunAsync(DateOnly? today, CancellationToken ct)
    {
        if (!await features.IsEnabledAsync(ModuleKeys.Partners, ct))
        {
            return 0;
        }

        var recipients = await users.UsersWithPermissionAsync(Permissions.Key(PartnersModule.Ledger, PermissionAction.View), ct);
        var branchAccess = new Dictionary<(Guid User, Guid Branch), bool>();
        var alerted = 0;
        foreach (var company in await organization.ListCompaniesAsync(ct))
        {
            var date = today ?? PartnerClock.Today(time, company.TimeZone);
            var due = await db.LedgerEntries
                .Where(e => e.CompanyId == company.Id && e.IsOpen && e.DueDate < date && e.OverdueNotifiedOn == null && e.ReversalOfEntryId == null
                            && ((e.Role == PartnerRole.Customer && e.Remaining > 0 && (e.Kind == PartnerEntryKind.Invoice || e.Kind == PartnerEntryKind.DebitNote))
                                || (e.Role == PartnerRole.Vendor && e.Remaining < 0 && e.Kind == PartnerEntryKind.Invoice)))
                .OrderBy(e => e.DueDate).Take(5000).ToListAsync(ct);
            if (due.Count == 0)
            {
                continue;
            }

            var partnerIds = due.Select(e => e.PartnerId).Distinct().ToList();
            var partners = await db.Partners.AsNoTracking().IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete])
                .Where(p => partnerIds.Contains(p.Id)).ToDictionaryAsync(p => p.Id, ct);
            foreach (var group in due.GroupBy(e => (e.PartnerId, e.Role, e.CurrencyCode)))
            {
                var items = group.ToList();
                var to = new List<Guid>();
                foreach (var user in recipients)
                {
                    var allowed = true;
                    foreach (var branch in items.Select(i => i.BranchId).Distinct())
                    {
                        if (!branchAccess.TryGetValue((user, branch), out var can))
                        {
                            can = await users.CanAccessBranchAsync(user, branch, ct);
                            branchAccess[(user, branch)] = can;
                        }

                        allowed &= can;
                    }

                    if (allowed)
                    {
                        to.Add(user);
                    }
                }

                var partner = partners.GetValueOrDefault(group.Key.PartnerId);
                var amount = Math.Abs(items.Sum(i => i.Remaining));
                var oldest = items.Min(i => i.DueDate);
                await notifications.SendAsync(new NotificationRequest(to, OverdueInvoiceJob.Alert, new Dictionary<string, string>
                {
                    ["partner"] = partner?.NameAr ?? "",
                    ["partnerEn"] = partner?.NameEn ?? "",
                    ["partnerCode"] = partner?.Code ?? "",
                    ["role"] = group.Key.Role.ToString(),
                    ["count"] = items.Count.ToString(CultureInfo.InvariantCulture),
                    ["amount"] = amount.ToString("0.00", CultureInfo.InvariantCulture),
                    ["currency"] = group.Key.CurrencyCode,
                    ["oldestDueDate"] = oldest.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    ["days"] = Aging.DaysOverdue(oldest, date).ToString(CultureInfo.InvariantCulture),
                    ["documents"] = string.Join(", ", items.Select(i => i.SourceNumber).Where(n => n is not null).Distinct().Take(10)),
                }, $"/partners/{group.Key.PartnerId}?tab=ledger", Partner.EntityType, group.Key.PartnerId.ToString()), ct);

                foreach (var item in items)
                {
                    item.OverdueNotifiedOn = date;
                }

                alerted += items.Count;
            }

            await db.SaveChangesAsync(ct);
        }

        return alerted;
    }
}

/// <summary>Starting payment terms and a general partner group for every tenant (added when missing).</summary>
internal sealed class PartnersSeeder : ITenantSeeder
{
    public int Order => 60;

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PartnersDbContext>();
        var terms = await db.PaymentTerms.Select(t => t.Code).ToListAsync(ct);
        foreach (var term in DefaultTerms().Where(t => !terms.Contains(t.Code)))
        {
            db.PaymentTerms.Add(term);
        }

        if (!await db.PartnerGroups.AnyAsync(ct))
        {
            db.PartnerGroups.Add(new PartnerGroup { Code = "GENERAL", NameAr = "عام", NameEn = "General" });
        }

        await db.SaveChangesAsync(ct);
    }

    private static IEnumerable<PaymentTerm> DefaultTerms()
    {
        yield return new PaymentTerm { Code = "CASH", NameAr = "نقدي", NameEn = "Cash", Kind = PaymentTermKind.Net, Days = 0 };
        yield return new PaymentTerm { Code = "NET15", NameAr = "15 يوم", NameEn = "Net 15 days", Kind = PaymentTermKind.Net, Days = 15 };
        yield return new PaymentTerm { Code = "NET30", NameAr = "30 يوم", NameEn = "Net 30 days", Kind = PaymentTermKind.Net, Days = 30 };
        yield return new PaymentTerm { Code = "NET60", NameAr = "60 يوم", NameEn = "Net 60 days", Kind = PaymentTermKind.Net, Days = 60 };
        yield return new PaymentTerm { Code = "EOM30", NameAr = "نهاية الشهر + 30 يوم", NameEn = "End of month + 30 days", Kind = PaymentTermKind.EndOfMonth, Days = 30 };
        var installments = new PaymentTerm { Code = "3X30", NameAr = "3 دفعات شهرية", NameEn = "3 monthly installments", Kind = PaymentTermKind.Installments };
        installments.Installments.AddRange([
            new PaymentTermInstallment { PaymentTermId = installments.Id, Sequence = 1, Percent = 34m, Days = 30 },
            new PaymentTermInstallment { PaymentTermId = installments.Id, Sequence = 2, Percent = 33m, Days = 60 },
            new PaymentTermInstallment { PaymentTermId = installments.Id, Sequence = 3, Percent = 33m, Days = 90 },
        ]);
        yield return installments;
    }
}
