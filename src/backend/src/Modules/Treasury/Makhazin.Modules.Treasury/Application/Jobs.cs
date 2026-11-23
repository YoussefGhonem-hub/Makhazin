using System.Globalization;
using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Treasury.Application;

/// <summary>
/// The cheque-due alert (SPEC §4.5 "شيك ميعاده قرب"), daily over every tenant (Hangfire): cheques in the safe that should go to
/// the bank, and issued cheques the bank account must cover, due within the company's alert days. Each cheque alerts once; the
/// notification goes per direction, currency and branch to the users who may see cheques and that branch.
/// </summary>
public sealed class ChequeDueJob(ITenantStore tenants, ITenantScopeFactory scopes, ILogger<ChequeDueJob> logger)
{
    public const string Alert = "tr.chequeDue";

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
                logger.LogError(ex, "Cheque-due alerts failed in tenant {TenantId}", tenant.Id);
            }
        }
    }

    /// <param name="today">The run date for every company; null means each company's own today.</param>
    /// <returns>How many cheques were alerted.</returns>
    public async Task<int> RunForTenantAsync(Guid tenantId, DateOnly? today, CancellationToken ct)
    {
        await using var scope = await scopes.CreateAsync(tenantId, null, ct);
        return await scope.ServiceProvider.GetRequiredService<ChequeDueAlerts>().RunAsync(today, ct);
    }
}

internal sealed class ChequeDueAlerts(
    TreasuryDbContext db,
    IFeatureChecker features,
    IOrganizationDirectory organization,
    ITenantUserDirectory users,
    INotificationSender notifications,
    TimeProvider time)
{
    private sealed record Due(Guid Id, TreasuryDirection Direction, Guid BranchId, string Number, DateOnly DueDate, decimal Amount, string CurrencyCode, string? Party);

    public async Task<int> RunAsync(DateOnly? today, CancellationToken ct)
    {
        if (!await features.IsEnabledAsync(ModuleKeys.Treasury, ct))
        {
            return 0;
        }

        var recipients = await users.UsersWithPermissionAsync(Permissions.Key(TreasuryModule.Cheques, PermissionAction.View), ct);
        var branchAccess = new Dictionary<(Guid User, Guid Branch), bool>();
        var alerted = 0;
        foreach (var company in await organization.ListCompaniesAsync(ct))
        {
            var date = today ?? TreasuryClock.Today(time, company.TimeZone);
            var days = (await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == company.Id, ct))?.ChequeDueAlertDays ?? 3;
            var until = date.AddDays(days);
            var incoming = await db.IncomingCheques
                .Where(c => c.CompanyId == company.Id && c.Status == IncomingChequeStatus.InSafe && c.DueDate <= until && c.DueNotifiedOn == null)
                .OrderBy(c => c.DueDate).Take(2000).ToListAsync(ct);
            var outgoing = await db.OutgoingCheques
                .Where(c => c.CompanyId == company.Id && c.Status == OutgoingChequeStatus.Issued && c.DueDate <= until && c.DueNotifiedOn == null)
                .OrderBy(c => c.DueDate).Take(2000).ToListAsync(ct);
            var due = incoming.Select(c => new Due(c.Id, TreasuryDirection.Receipt, c.BranchId, c.Number, c.DueDate, c.Amount, c.CurrencyCode, c.Drawer))
                .Concat(outgoing.Select(c => new Due(c.Id, TreasuryDirection.Payment, c.BranchId, c.Number, c.DueDate, c.Amount, c.CurrencyCode, c.Payee)))
                .ToList();
            foreach (var group in due.GroupBy(d => (d.Direction, d.CurrencyCode, d.BranchId)))
            {
                var to = new List<Guid>();
                foreach (var user in recipients)
                {
                    if (!branchAccess.TryGetValue((user, group.Key.BranchId), out var can))
                    {
                        can = await users.CanAccessBranchAsync(user, group.Key.BranchId, ct);
                        branchAccess[(user, group.Key.BranchId)] = can;
                    }

                    if (can)
                    {
                        to.Add(user);
                    }
                }

                var items = group.OrderBy(d => d.DueDate).ToList();
                var direction = group.Key.Direction == TreasuryDirection.Receipt ? "incoming" : "outgoing";
                await notifications.SendAsync(new NotificationRequest(to, ChequeDueJob.Alert, new Dictionary<string, string>
                {
                    ["direction"] = direction,
                    ["count"] = items.Count.ToString(CultureInfo.InvariantCulture),
                    ["amount"] = items.Sum(i => i.Amount).ToString("0.00", CultureInfo.InvariantCulture),
                    ["currency"] = group.Key.CurrencyCode,
                    ["firstDueDate"] = items[0].DueDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    ["overdue"] = items.Count(i => i.DueDate < date).ToString(CultureInfo.InvariantCulture),
                    ["days"] = days.ToString(CultureInfo.InvariantCulture),
                    ["cheques"] = string.Join(", ", items.Take(10).Select(i => i.Number)),
                }, $"/treasury/cheques/{direction}?due={until:yyyy-MM-dd}", group.Key.Direction == TreasuryDirection.Receipt ? "tr.incomingCheque" : "tr.outgoingCheque",
                    items.Count == 1 ? items[0].Id.ToString() : null), ct);
                alerted += items.Count;
            }

            foreach (var c in incoming)
            {
                c.DueNotifiedOn = date;
            }

            foreach (var c in outgoing)
            {
                c.DueNotifiedOn = date;
            }

            await db.SaveChangesAsync(ct);
        }

        return alerted;
    }
}

/// <summary>
/// The starting treasury of every company (added when it has none): a main cash box and a main bank account on the chart's cash
/// and bank accounts, and the usual expense categories on the template's expense accounts. It runs after the general ledger's seeder.
/// </summary>
internal sealed class TreasurySeeder : ITenantSeeder
{
    public int Order => 70;

    private static readonly (string Code, string Ar, string En, string Account)[] Categories =
    [
        ("RENT", "إيجار", "Rent", "520201"),
        ("UTILITIES", "كهرباء ومياه", "Electricity and water", "520202"),
        ("PHONE", "اتصالات وإنترنت", "Telephone and internet", "520203"),
        ("STATIONERY", "أدوات مكتبية ومطبوعات", "Stationery and printing", "520204"),
        ("MAINTENANCE", "صيانة وإصلاح", "Repairs and maintenance", "520205"),
        ("TRANSPORT", "نقل وتوصيل", "Delivery and transport", "530103"),
        ("MISC", "مصروفات متنوعة", "Miscellaneous expenses", "520209"),
    ];

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TreasuryDbContext>();
        var setup = services.GetRequiredService<IPostingSetup>();
        var ledger = services.GetRequiredService<IGeneralLedger>();
        var organization = services.GetRequiredService<IOrganizationDirectory>();
        var branches = await organization.ListBranchesAsync(ct);
        foreach (var company in await organization.ListCompaniesAsync(ct))
        {
            var branch = branches.Where(b => b.CompanyId == company.Id && b.IsActive).OrderBy(b => b.Code).FirstOrDefault();
            if (branch is null)
            {
                continue;
            }

            if (!await db.Accounts.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(a => a.CompanyId == company.Id, ct))
            {
                var seq = 0;
                foreach (var (kind, purpose, ar, en) in new[]
                         {
                             (TreasuryAccountKind.CashBox, PostingPurposes.Cash, "الخزينة الرئيسية", "Main cash box"),
                             (TreasuryAccountKind.BankAccount, PostingPurposes.Bank, "البنك الرئيسي", "Main bank account"),
                         })
                {
                    seq++;
                    if (await setup.TryResolveAsync(company.Id, purpose, ct: ct) is not { } gl || await ledger.FindAccountAsync(gl, ct) is not { IsGroup: false, CurrencyCode: null })
                    {
                        continue;
                    }

                    var code = $"{(kind == TreasuryAccountKind.CashBox ? "CB" : "BK")}-{company.Code}-{seq:00}";
                    db.Accounts.Add(new TreasuryAccount
                    {
                        Kind = kind, Code = code.Length > 30 ? code[..30] : code, NameAr = ar, NameEn = en, CompanyId = company.Id, BranchId = branch.Id,
                        CurrencyCode = company.BaseCurrency, GlAccountId = gl, AllowNegativeBalance = kind == TreasuryAccountKind.BankAccount,
                    });
                }
            }

            if (!await db.ExpenseCategories.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(c => c.CompanyId == company.Id, ct))
            {
                foreach (var c in Categories)
                {
                    if (await ledger.FindAccountByCodeAsync(company.Id, c.Account, ct) is { IsGroup: false, IsActive: true, Type: AccountType.Expense } account)
                    {
                        db.ExpenseCategories.Add(new ExpenseCategory { CompanyId = company.Id, Code = c.Code, NameAr = c.Ar, NameEn = c.En, AccountId = account.Id });
                    }
                }
            }
        }

        await db.SaveChangesAsync(ct);
    }
}
