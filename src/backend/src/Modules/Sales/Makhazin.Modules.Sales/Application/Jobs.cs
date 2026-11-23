using System.Globalization;
using Hangfire;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Sales.Application;

/// <summary>
/// The sales alerts (SPEC §4.5), daily over every tenant: quotations that expire in the company's alert days and are not answered (to the users
/// who see quotations in the branch and the rep), order lines not delivered by their date plus the grace days (once, the day after), and invoices
/// that fell due yesterday and are still open (to their rep; P6 alerts the accountants).
/// </summary>
public sealed class SalesAlertsJob(ITenantStore tenants, ITenantScopeFactory scopes, ILogger<SalesAlertsJob> logger)
{
    public const string QuotationExpiringAlert = "sa.quotationExpiring";
    public const string LateDeliveryAlert = "sa.lateDelivery";
    public const string OverdueInvoiceAlert = "sa.invoiceOverdue";
    public const string QuotationAnsweredAlert = "sa.quotationAnswered";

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
                logger.LogError(ex, "Sales alerts failed in tenant {TenantId}", tenant.Id);
            }
        }
    }

    public async Task<(int Quotations, int LateLines, int Overdue)> RunForTenantAsync(Guid tenantId, DateOnly? today, CancellationToken ct)
    {
        await using var scope = await scopes.CreateAsync(tenantId, null, ct);
        return await scope.ServiceProvider.GetRequiredService<SalesAlerts>().RunAsync(today, ct);
    }
}

public sealed class SalesAlerts(
    SalesDbContext db,
    SalesProgress progress,
    SalesSettingsService settings,
    SalesLookups lookups,
    IFeatureChecker features,
    ITenantUserDirectory users,
    INotificationSender notifications,
    IPartnerLedger ledger,
    TimeProvider time)
{
    public async Task<(int Quotations, int LateLines, int Overdue)> RunAsync(DateOnly? today, CancellationToken ct)
    {
        if (!await features.IsEnabledAsync(SalesModule.Key, ct))
        {
            return (0, 0, 0);
        }

        var quotationUsers = await users.UsersWithPermissionAsync(Permissions.Key(SalesModule.Quotations, PermissionAction.View), ct);
        var orderUsers = await users.UsersWithPermissionAsync(Permissions.Key(SalesModule.Orders, PermissionAction.View), ct);
        var reps = await db.Reps.AsNoTracking().Where(r => r.UserId != null).ToDictionaryAsync(r => r.Id, r => r.UserId!.Value, ct);
        var (quotations, late, overdue) = (0, 0, 0);
        foreach (var company in await lookups.CompaniesAsync(ct))
        {
            var date = today ?? SalesText.Today(time, company.TimeZone);
            var s = await settings.GetAsync(company.Id, ct);

            var expiresOn = date.AddDays(s.QuotationExpiryAlertDays);
            foreach (var q in await db.Quotations.AsNoTracking()
                         .Where(q => q.CompanyId == company.Id && q.Status == DocumentStatus.Posted && q.ReversalOfId == null && q.ValidUntil == expiresOn
                                     && !db.QuotationResponses.Any(r => r.QuotationId == q.Id))
                         .ToListAsync(ct))
            {
                var to = (await InBranchAsync(quotationUsers, q.BranchId, ct)).ToList();
                if (q.SalesRepId is { } rep && reps.TryGetValue(rep, out var repUser))
                {
                    to.Add(repUser);
                }

                await notifications.SendAsync(new NotificationRequest(to.Distinct().ToList(), SalesAlertsJob.QuotationExpiringAlert,
                    new Dictionary<string, string> { ["quotation"] = q.DisplayNumber, ["validUntil"] = q.ValidUntil.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) },
                    $"/sales/quotations/{q.Id}", q.TypeKey, q.Id.ToString()), ct);
                quotations++;
            }

            var lateSince = date.AddDays(-1 - s.LateDeliveryGraceDays);
            var orders = await db.Orders.AsNoTracking().Include(o => o.Lines)
                .Where(o => o.CompanyId == company.Id && o.Status == DocumentStatus.Posted && o.ReversalOfId == null
                            && o.Lines.Any(l => l.IsStock && (l.ExpectedDate ?? o.ExpectedDate) == lateSince)).ToListAsync(ct);
            var state = await progress.OrderLinesAsync(orders.SelectMany(o => o.Lines).Select(l => l.Id).ToList(), postedOnly: true, ct: ct);
            foreach (var order in orders)
            {
                var lines = order.Lines.Where(l => l.IsStock && (l.ExpectedDate ?? order.ExpectedDate) == lateSince
                                                   && l.BaseQuantity - (state.GetValueOrDefault(l.Id) ?? OrderLineProgress.None).Delivered
                                                   - (state.GetValueOrDefault(l.Id) ?? OrderLineProgress.None).Closed > 0).ToList();
                if (lines.Count == 0)
                {
                    continue;
                }

                await notifications.SendAsync(new NotificationRequest(await InBranchAsync(orderUsers, order.BranchId, ct), SalesAlertsJob.LateDeliveryAlert,
                    new Dictionary<string, string>
                    {
                        ["order"] = order.DisplayNumber, ["lines"] = lines.Count.ToString(CultureInfo.InvariantCulture),
                        ["expected"] = lateSince.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    }, $"/sales/orders/{order.Id}", order.TypeKey, order.Id.ToString()), ct);
                late += lines.Count;
            }

            var dueOn = date.AddDays(-1);
            foreach (var invoice in await db.Invoices.AsNoTracking()
                         .Where(i => i.CompanyId == company.Id && i.Status == DocumentStatus.Posted && i.ReversalOfId == null && i.DueDate == dueOn && i.SalesRepId != null)
                         .ToListAsync(ct))
            {
                if (!reps.TryGetValue(invoice.SalesRepId!.Value, out var repUser)
                    || !(await ledger.ItemsForSourceAsync(invoice.TypeKey, invoice.Id, ct)).Any(i => i.IsOpen && i.Remaining > 0 && i.ReversalOfEntryId == null))
                {
                    continue;
                }

                await notifications.SendAsync(new NotificationRequest([repUser], SalesAlertsJob.OverdueInvoiceAlert,
                    new Dictionary<string, string> { ["invoice"] = invoice.DisplayNumber, ["dueDate"] = dueOn.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) },
                    $"/sales/invoices/{invoice.Id}", invoice.TypeKey, invoice.Id.ToString()), ct);
                overdue++;
            }
        }

        return (quotations, late, overdue);
    }

    /// <summary>A customer answered a quotation: its creator and its rep hear of it at once.</summary>
    public async Task QuotationAnsweredAsync(SalesQuotation quotation, QuotationResponse response, CancellationToken ct)
    {
        var to = new List<Guid>();
        if (quotation.CreatedBy is { } creator)
        {
            to.Add(creator);
        }

        if (quotation.SalesRepId is { } repId && await db.Reps.AsNoTracking().Where(r => r.Id == repId).Select(r => r.UserId).FirstOrDefaultAsync(ct) is { } repUser)
        {
            to.Add(repUser);
        }

        if (to.Count > 0)
        {
            await notifications.SendAsync(new NotificationRequest(to.Distinct().ToList(), SalesAlertsJob.QuotationAnsweredAlert,
                new Dictionary<string, string> { ["quotation"] = quotation.DisplayNumber, ["decision"] = response.Accepted ? "accepted" : "rejected", ["by"] = response.Name },
                $"/sales/quotations/{quotation.Id}", quotation.TypeKey, quotation.Id.ToString()), ct);
        }
    }

    private async Task<IReadOnlyCollection<Guid>> InBranchAsync(IReadOnlyList<Guid> candidates, Guid branchId, CancellationToken ct)
    {
        var to = new List<Guid>();
        foreach (var user in candidates)
        {
            if (await users.CanAccessBranchAsync(user, branchId, ct))
            {
                to.Add(user);
            }
        }

        return to;
    }
}
