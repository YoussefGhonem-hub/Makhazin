using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Organization.Application;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.Modules.Organization.Domain;
using Makhazin.Modules.Organization.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Organization;

/// <summary>P1: companies and branches of a tenant.</summary>
public sealed class OrganizationModule : IModule
{
    public const string Companies = "org.companies";
    public const string Branches = "org.branches";
    public const string CompanyEntity = "org.company";
    public const string BranchEntity = "org.branch";

    public ModuleInfo Info { get; } = new(ModuleKeys.Organization, "الهيكل التنظيمي", "Organization", IsSystem: true);

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<OrganizationDbContext>(OrganizationDbContext.SchemaName, order: 20);
        services.AddScoped<IOrganizationDirectory, OrganizationDirectory>();
        services.AddScoped<ITenantSeeder, OrganizationSeeder>();
        services.AddListSource<CompaniesList>();
        services.AddListSource<BranchesList>();
        services.AddImportDefinition<BranchesImport>();
        services.AddSearchProvider<OrganizationSearch>();
        services.AddRecyclable<CompanyRecyclable>();
        services.AddRecyclable<BranchRecyclable>();
        services.AddCustomizableEntity(new CustomizableEntity(CompanyEntity, ModuleKeys.Organization, "الشركات", "Companies",
            Permissions.Key(Companies, PermissionAction.View), Permissions.Key(Companies, PermissionAction.Edit)));
        services.AddCustomizableEntity(new CustomizableEntity(BranchEntity, ModuleKeys.Organization, "الفروع", "Branches",
            Permissions.Key(Branches, PermissionAction.View), Permissions.Key(Branches, PermissionAction.Edit)));
        services.AddTimelineEntity(CompanyEntity, Permissions.Key(Companies, PermissionAction.View), Permissions.Key(Companies, PermissionAction.Edit));
        services.AddTimelineEntity(BranchEntity, Permissions.Key(Branches, PermissionAction.View), Permissions.Key(Branches, PermissionAction.Edit));
        services.AddPermissions(
            new PermissionResource(Companies, ModuleKeys.Organization, "الإعدادات", "Settings", "الشركات", "Companies", Permissions.Crud),
            new PermissionResource(Branches, ModuleKeys.Organization, "الإعدادات", "Settings", "الفروع", "Branches", Permissions.Crud));

        // SPEC §4.1 matrix: companies and branches are settings. Managers and the auditor read them (to follow and review a branch).
        services.AddResourceAreas(ResourceArea.In(Companies, AccessArea.Settings), ResourceArea.In(Branches, AccessArea.Settings));
        foreach (var role in new[] { SystemRoles.BranchManager, SystemRoles.FinanceManager, SystemRoles.Auditor })
        {
            services.AddDefaultRoleGrants(role, Permissions.Key(Companies, PermissionAction.View), Permissions.Key(Branches, PermissionAction.View));
        }

        // The accountant picks the company on the ledger, tax and closing screens.
        services.AddDefaultRoleGrants(SystemRoles.Accountant, Permissions.Key(Companies, PermissionAction.View));
    }
}

internal sealed class OrganizationDirectory(OrganizationDbContext db) : IOrganizationDirectory
{
    public async Task<CompanyInfo?> FindCompanyAsync(Guid id, CancellationToken ct = default) =>
        await db.Companies.AsNoTracking().Where(c => c.Id == id).Select(ToInfo).FirstOrDefaultAsync(ct);

    public async Task<IReadOnlyList<CompanyInfo>> ListCompaniesAsync(CancellationToken ct = default) =>
        await db.Companies.AsNoTracking().OrderBy(c => c.Code).Select(ToInfo).ToListAsync(ct);

    public async Task<BranchInfo?> FindBranchAsync(Guid id, CancellationToken ct = default) =>
        await db.Branches.AsNoTracking().Where(b => b.Id == id)
            .Select(b => new BranchInfo(b.Id, b.CompanyId, b.Code, b.NameAr, b.NameEn, b.IsActive)).FirstOrDefaultAsync(ct);

    public async Task<IReadOnlyList<BranchInfo>> ListBranchesAsync(CancellationToken ct = default) =>
        await db.Branches.AsNoTracking().OrderBy(b => b.Code)
            .Select(b => new BranchInfo(b.Id, b.CompanyId, b.Code, b.NameAr, b.NameEn, b.IsActive)).ToListAsync(ct);

    public async Task<string?> LogoKeyAsync(Guid companyId, CancellationToken ct = default) =>
        await db.Companies.AsNoTracking().Where(c => c.Id == companyId).Select(c => c.LogoFileKey).FirstOrDefaultAsync(ct);

    public async Task<BranchTaxProfile?> TaxProfileAsync(Guid branchId, CancellationToken ct = default) =>
        await (from b in db.Branches.AsNoTracking()
               join c in db.Companies.AsNoTracking() on b.CompanyId equals c.Id
               where b.Id == branchId
               select new BranchTaxProfile(b.Id, c.Id, c.Country, c.NameAr, c.NameEn, c.TaxNumber, c.CommercialRegistration, b.Code, b.NameAr, b.NameEn,
                   b.TaxRegistrationNumber, b.ActivityCode, b.TaxBranchCode, b.Address, b.BuildingNumber, b.District, b.City, b.Region, b.PostalCode))
            .FirstOrDefaultAsync(ct);

    private static readonly System.Linq.Expressions.Expression<Func<Company, CompanyInfo>> ToInfo =
        c => new CompanyInfo(c.Id, c.Code, c.NameAr, c.NameEn, c.Country, c.BaseCurrency, c.TimeZone, c.IsActive, c.FiscalYearStartMonth);
}

/// <summary>The first company and its main branch, from the sign-up form.</summary>
internal sealed class OrganizationSeeder : ITenantSeeder
{
    public int Order => 10;

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<OrganizationDbContext>();
        if (await db.Companies.IgnoreQueryFilters().AnyAsync(ct))
        {
            return;
        }

        var company = new Company
        {
            Code = "C1",
            NameAr = context.CompanyNameAr,
            NameEn = context.CompanyNameEn,
            Country = context.Country,
            BaseCurrency = context.BaseCurrency,
            TimeZone = Company.TimeZoneFor(context.Country),
        };
        db.Companies.Add(company);
        db.Branches.Add(new Branch { CompanyId = company.Id, Code = "MAIN", NameAr = "الفرع الرئيسي", NameEn = "Main branch" });
        await db.SaveChangesAsync(ct);
    }
}
