using System.Globalization;
using Hangfire;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Purchasing.Application;

/// <summary>
/// The purchasing alerts (SPEC §4.5), daily over every tenant: order lines that became late (their expected date plus the grace days passed
/// yesterday, so each line alerts once) to the users who see orders, and bills that fall due in the company's alert days (once, on that day) to
/// the users who see bills. A bill put on hold alerts at once from its posting (<see cref="HoldAlert"/>).
/// </summary>
public sealed class PurchasingAlertsJob(ITenantStore tenants, ITenantScopeFactory scopes, ILogger<PurchasingAlertsJob> logger)
{
    public const string LateOrderAlert = "pu.lateOrder";
    public const string BillDueAlert = "pu.billDue";
    public const string HoldAlert = "pu.billOnHold";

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
                logger.LogError(ex, "Purchasing alerts failed in tenant {TenantId}", tenant.Id);
            }
        }
    }

    public async Task<(int LateLines, int BillsDue)> RunForTenantAsync(Guid tenantId, DateOnly? today, CancellationToken ct)
    {
        await using var scope = await scopes.CreateAsync(tenantId, null, ct);
        return await scope.ServiceProvider.GetRequiredService<PurchasingAlerts>().RunAsync(today, ct);
    }
}

public sealed class PurchasingAlerts(
    PurchasingDbContext db,
    PurchasingProgress progress,
    PurchasingSettingsService settings,
    IFeatureChecker features,
    IOrganizationDirectory organization,
    ITenantUserDirectory users,
    INotificationSender notifications,
    TimeProvider time)
{
    public async Task<(int LateLines, int BillsDue)> RunAsync(DateOnly? today, CancellationToken ct)
    {
        if (!await features.IsEnabledAsync(PurchasingModule.Key, ct))
        {
            return (0, 0);
        }

        var orderUsers = await users.UsersWithPermissionAsync(Permissions.Key(PurchasingModule.Orders, PermissionAction.View), ct);
        var billUsers = await users.UsersWithPermissionAsync(Permissions.Key(PurchasingModule.Bills, PermissionAction.View), ct);
        var late = 0;
        var due = 0;
        foreach (var company in await organization.ListCompaniesAsync(ct))
        {
            var date = today ?? PurchasingText.Today(time, company.TimeZone);
            var s = await settings.GetAsync(company.Id, ct);
            var lateSince = date.AddDays(-1 - s.LateOrderGraceDays);
            var orders = await db.Orders.AsNoTracking().Include(o => o.Lines)
                .Where(o => o.CompanyId == company.Id && o.Status == DocumentStatus.Posted && o.ReversalOfId == null
                            && o.Lines.Any(l => (l.ExpectedDate ?? o.ExpectedDate) == lateSince)).ToListAsync(ct);
            var state = await progress.OrderLinesAsync(orders.SelectMany(o => o.Lines).Select(l => l.RootLineId).ToList(), ct: ct);
            foreach (var order in orders)
            {
                var lines = order.Lines.Where(l => (l.ExpectedDate ?? order.ExpectedDate) == lateSince
                                                   && QuantityChain.Remaining(l.BaseQuantity, (state.GetValueOrDefault(l.RootLineId) ?? LineProgress.None).NetReceived,
                                                       (state.GetValueOrDefault(l.RootLineId) ?? LineProgress.None).Closed) > 0).ToList();
                if (lines.Count == 0)
                {
                    continue;
                }

                await notifications.SendAsync(new NotificationRequest(await InBranchAsync(orderUsers, order.BranchId, ct), PurchasingAlertsJob.LateOrderAlert,
                    new Dictionary<string, string>
                    {
                        ["order"] = order.DisplayNumber, ["lines"] = lines.Count.ToString(CultureInfo.InvariantCulture),
                        ["expected"] = lateSince.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    }, $"/purchasing/orders/{order.Id}", PurchasingDocumentTypes.Order, order.Id.ToString()), ct);
                late += lines.Count;
            }

            var dueOn = date.AddDays(s.BillDueAlertDays);
            var bills = await db.Bills.AsNoTracking()
                .Where(b => b.CompanyId == company.Id && b.Status == DocumentStatus.Posted && b.ReversalOfId == null && b.DueDate == dueOn).ToListAsync(ct);
            foreach (var group in bills.GroupBy(b => (b.BranchId, b.CurrencyCode)))
            {
                await notifications.SendAsync(new NotificationRequest(await InBranchAsync(billUsers, group.Key.BranchId, ct), PurchasingAlertsJob.BillDueAlert,
                    new Dictionary<string, string>
                    {
                        ["count"] = group.Count().ToString(CultureInfo.InvariantCulture), ["amount"] = group.Sum(b => b.Payable).ToString("0.00", CultureInfo.InvariantCulture),
                        ["currency"] = group.Key.CurrencyCode, ["dueDate"] = dueOn.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                        ["bills"] = string.Join(", ", group.Take(10).Select(b => b.DisplayNumber)),
                    }, $"/purchasing/bills?due={dueOn:yyyy-MM-dd}"), ct);
                due += group.Count();
            }
        }

        return (late, due);
    }

    /// <summary>A bill put on hold: the users who may release it hear of it at once.</summary>
    public async Task HoldPlacedAsync(VendorBill bill, string reason, CancellationToken ct)
    {
        var to = await InBranchAsync(await users.UsersWithPermissionAsync(PurchasingPermissions.ReleaseHold, ct), bill.BranchId, ct);
        await notifications.SendAsync(new NotificationRequest(to, PurchasingAlertsJob.HoldAlert,
            new Dictionary<string, string> { ["bill"] = bill.DisplayNumber, ["vendorInvoice"] = bill.VendorInvoiceNumber, ["reason"] = reason },
            $"/purchasing/bills/{bill.Id}", PurchasingDocumentTypes.Bill, bill.Id.ToString()), ct);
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
