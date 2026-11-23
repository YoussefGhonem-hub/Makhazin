using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Accounting.Application;

/// <summary>The chart of accounts: templates, the tree rules, and the company defaults of the posting setup.</summary>
public sealed class ChartService(AccountingDbContext db, AccountingCache cache, PostingSetupService setup)
{
    /// <summary>
    /// Creates a company's chart from a template and fills the company default of every posting purpose from
    /// the accounts' system roles. Only on a company that has no accounts yet.
    /// </summary>
    public async Task<int> ApplyTemplateAsync(Guid companyId, string templateKey, CancellationToken ct)
    {
        var company = await cache.CompanyAsync(companyId, ct);
        var template = ChartTemplates.Find(templateKey) ?? throw ApiException.BadRequest(AccountingErrorCodes.UnknownTemplate, details: new { templateKey });
        if (await db.Accounts.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(a => a.CompanyId == company.Id, ct))
        {
            throw ApiException.Conflict(AccountingErrorCodes.ChartNotEmpty);
        }

        var byCode = new Dictionary<string, Account>(StringComparer.Ordinal);
        foreach (var t in template.Accounts)
        {
            var account = new Account
            {
                CompanyId = company.Id,
                Code = t.Code,
                NameAr = t.NameAr,
                NameEn = t.NameEn,
                ParentId = t.ParentCode is { } parent ? byCode[parent].Id : null,
                Level = t.Level,
                Type = t.Type,
                NormalBalance = t.Normal ?? AccountRules.DefaultNormalBalance(t.Type),
                Category = t.Category,
                CashFlow = t.CashFlow ?? AccountRules.DefaultCashFlow(t.Category),
                IsGroup = t.IsGroup,
                IsControl = t.IsControl,
                SystemRole = t.Role,
            };
            byCode[t.Code] = account;
            db.Accounts.Add(account);
        }

        await FillDefaultsAsync(company.Id, byCode.Values, ct);
        await db.SaveChangesAsync(ct);
        return byCode.Count;
    }

    /// <summary>
    /// Adds a company default for every purpose that has none and whose role an account carries (purposes added
    /// by later phases get their default on the next start-up).
    /// </summary>
    public async Task FillDefaultsAsync(Guid companyId, IEnumerable<Account>? pending, CancellationToken ct)
    {
        var accounts = pending?.ToList() ?? await db.Accounts.Where(a => a.CompanyId == companyId && a.SystemRole != null && !a.IsGroup).ToListAsync(ct);
        var defaults = await db.PostingSetupRules.Where(r => r.CompanyId == companyId && r.ItemGroupId == null && r.PartnerGroupId == null)
            .Select(r => r.Purpose).ToListAsync(ct);
        foreach (var account in accounts.Where(a => a.SystemRole is not null && !a.IsGroup && !defaults.Contains(a.SystemRole)))
        {
            db.PostingSetupRules.Add(new PostingSetupRule { CompanyId = companyId, Purpose = account.SystemRole!, AccountId = account.Id });
            defaults.Add(account.SystemRole!);
        }

        setup.Forget(companyId);
    }

    /// <summary>Checks a new or moved account's parent and returns its level. A leaf without entries becomes a group when it gets its first child.</summary>
    public async Task<int> PlaceUnderAsync(Account account, Guid? parentId, CancellationToken ct)
    {
        if (parentId is null)
        {
            return 1;
        }

        var parent = await db.Accounts.FirstOrDefaultAsync(a => a.Id == parentId && a.CompanyId == account.CompanyId, ct)
                     ?? throw ApiException.Validation("parentId", AccountingErrorCodes.InvalidParent);
        if (parent.Id == account.Id || parent.Type != account.Type || await IsDescendantAsync(parent.Id, account.Id, ct))
        {
            throw ApiException.Validation("parentId", AccountingErrorCodes.InvalidParent);
        }

        if (!parent.IsGroup)
        {
            if (await db.JournalLines.AnyAsync(l => l.AccountId == parent.Id, ct) || await db.ManualJournalLines.AnyAsync(l => l.AccountId == parent.Id, ct))
            {
                throw ApiException.Conflict(AccountingErrorCodes.AccountHasEntries, details: new { account = parent.Code });
            }

            if (await db.PostingSetupRules.AnyAsync(r => r.AccountId == parent.Id, ct))
            {
                throw ApiException.Conflict(AccountingErrorCodes.AccountInUse, details: new { account = parent.Code });
            }

            parent.IsGroup = true;
        }

        return parent.Level + 1;
    }

    public async Task<bool> HasEntriesAsync(Guid accountId, CancellationToken ct) =>
        await db.JournalLines.AnyAsync(l => l.AccountId == accountId, ct);

    /// <summary>After a move, the levels of the account's descendants follow it.</summary>
    public async Task RelevelChildrenAsync(Account account, CancellationToken ct)
    {
        var all = await db.Accounts.Where(a => a.CompanyId == account.CompanyId && a.ParentId != null).ToListAsync(ct);
        var children = all.ToLookup(a => a.ParentId!.Value);
        var queue = new Queue<Account>([account]);
        while (queue.Count > 0)
        {
            var parent = queue.Dequeue();
            foreach (var child in children[parent.Id])
            {
                child.Level = parent.Level + 1;
                queue.Enqueue(child);
            }
        }
    }

    private async Task<bool> IsDescendantAsync(Guid candidateId, Guid ancestorId, CancellationToken ct)
    {
        var current = await db.Accounts.AsNoTracking().Where(a => a.Id == candidateId).Select(a => a.ParentId).FirstOrDefaultAsync(ct);
        for (var depth = 0; current is not null && depth < 20; depth++)
        {
            if (current == ancestorId)
            {
                return true;
            }

            var id = current;
            current = await db.Accounts.AsNoTracking().Where(a => a.Id == id).Select(a => a.ParentId).FirstOrDefaultAsync(ct);
        }

        return false;
    }
}

/// <summary>
/// The general ledger of a new tenant (and, idempotently, of every tenant at start-up): currencies, the three
/// dimensions, the country's chart for every company that has none, the posting-setup defaults and the
/// current fiscal year. It runs whatever the plan, because the posting engine always works (rule R5).
/// </summary>
internal sealed class AccountingSeeder(TimeProvider time) : ITenantSeeder
{
    public int Order => 50;

    internal static readonly (string Code, string Ar, string En, string Symbol, int Decimals)[] Currencies =
    [
        ("EGP", "جنيه مصري", "Egyptian pound", "ج.م", 2),
        ("SAR", "ريال سعودي", "Saudi riyal", "ر.س", 2),
        ("USD", "دولار أمريكي", "US dollar", "$", 2),
        ("EUR", "يورو", "Euro", "€", 2),
        ("GBP", "جنيه إسترليني", "Pound sterling", "£", 2),
        ("AED", "درهم إماراتي", "UAE dirham", "د.إ", 2),
        ("KWD", "دينار كويتي", "Kuwaiti dinar", "د.ك", 3),
        ("QAR", "ريال قطري", "Qatari riyal", "ر.ق", 2),
        ("BHD", "دينار بحريني", "Bahraini dinar", "د.ب", 3),
        ("OMR", "ريال عماني", "Omani rial", "ر.ع", 3),
        ("JOD", "دينار أردني", "Jordanian dinar", "د.أ", 3),
        ("CNY", "يوان صيني", "Chinese yuan", "¥", 2),
    ];

    private static readonly (DimensionKind Kind, string Ar, string En)[] DimensionNames =
    [
        (DimensionKind.CostCenter, "مركز التكلفة", "Cost center"),
        (DimensionKind.Project, "المشروع", "Project"),
        (DimensionKind.SalesRep, "المندوب", "Sales rep"),
    ];

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<AccountingDbContext>();
        var known = await db.Currencies.Select(c => c.Code).ToListAsync(ct);
        foreach (var c in Currencies.Where(c => !known.Contains(c.Code)))
        {
            db.Currencies.Add(new Currency { Code = c.Code, NameAr = c.Ar, NameEn = c.En, Symbol = c.Symbol, Decimals = c.Decimals });
        }

        var dimensions = await db.Dimensions.Select(d => d.Kind).ToListAsync(ct);
        foreach (var d in DimensionNames.Where(d => !dimensions.Contains(d.Kind)))
        {
            db.Dimensions.Add(new Dimension { Kind = d.Kind, NameAr = d.Ar, NameEn = d.En });
        }

        await db.SaveChangesAsync(ct);

        var chart = services.GetRequiredService<ChartService>();
        var calendar = services.GetRequiredService<FiscalCalendarService>();
        var companies = await services.GetRequiredService<IOrganizationDirectory>().ListCompaniesAsync(ct);
        services.GetRequiredService<AccountingCache>().Forget();
        foreach (var company in companies)
        {
            if (!await db.Accounts.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(a => a.CompanyId == company.Id, ct))
            {
                await chart.ApplyTemplateAsync(company.Id, ChartTemplates.ForCountry(company.Country).Key, ct);
            }
            else
            {
                await chart.FillDefaultsAsync(company.Id, null, ct);
                await db.SaveChangesAsync(ct);
            }

            await calendar.EnsureYearAsync(company, LocalToday(company.TimeZone), ct);
        }
    }

    private DateOnly LocalToday(string timeZone) => AccountingClock.Today(time, timeZone);
}

/// <summary>Dates in a company's own time zone (document dates are date-only, PHASES §3.3).</summary>
internal static class AccountingClock
{
    public static DateOnly Today(TimeProvider time, string? timeZone)
    {
        var now = time.GetUtcNow();
        try
        {
            if (!string.IsNullOrWhiteSpace(timeZone))
            {
                now = TimeZoneInfo.ConvertTime(now, TimeZoneInfo.FindSystemTimeZoneById(timeZone));
            }
        }
        catch (Exception e) when (e is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            // An unknown zone falls back to UTC.
        }

        return DateOnly.FromDateTime(now.DateTime);
    }
}
