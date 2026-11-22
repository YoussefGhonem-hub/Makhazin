using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Domain;
using Makhazin.Modules.Organization.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Organization.Application;

public sealed class CompanyRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string? TaxNumber { get; set; }
    public string Country { get; set; } = "";
    public string BaseCurrency { get; set; } = "";
    public bool IsActive { get; set; }
}

internal sealed class CompaniesList : ListSource<CompanyRow>
{
    public override string Key => "org.companies";
    public override string ModuleKey => ModuleKeys.Organization;
    public override string ViewPermission => Permissions.Key(OrganizationModule.Companies, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(OrganizationModule.Companies, PermissionAction.Export);
    public override string? CustomFieldEntityType => OrganizationModule.CompanyEntity;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم بالعربي", "Arabic name", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزي", "English name", ListFieldType.Text, Searchable: true),
        new("taxNumber", "الرقم الضريبي", "Tax number", ListFieldType.Text, Searchable: true),
        new("country", "الدولة", "Country", ListFieldType.Enum, Groupable: true, Options: [new("EG", "مصر", "Egypt"), new("SA", "السعودية", "Saudi Arabia")]),
        new("baseCurrency", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("isActive", "نشطة", "Active", ListFieldType.Boolean, Groupable: true),
    ];

    public override Task<IQueryable<CompanyRow>> QueryAsync(IServiceProvider services, CancellationToken ct) =>
        Task.FromResult(services.GetRequiredService<OrganizationDbContext>().Companies.Select(c => new CompanyRow
        {
            Id = c.Id, Code = c.Code, NameAr = c.NameAr, NameEn = c.NameEn, TaxNumber = c.TaxNumber, Country = c.Country, BaseCurrency = c.BaseCurrency, IsActive = c.IsActive,
        }));
}

public sealed class BranchRow
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string? City { get; set; }
    public string? Region { get; set; }
    public string? Phone { get; set; }
    public bool IsActive { get; set; }
}

internal sealed class BranchesList : ListSource<BranchRow>
{
    public override string Key => "org.branches";
    public override string ModuleKey => ModuleKeys.Organization;
    public override string ViewPermission => Permissions.Key(OrganizationModule.Branches, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(OrganizationModule.Branches, PermissionAction.Export);
    public override string? CustomFieldEntityType => OrganizationModule.BranchEntity;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم بالعربي", "Arabic name", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزي", "English name", ListFieldType.Text, Searchable: true),
        new("city", "المدينة", "City", ListFieldType.Text, Groupable: true, Searchable: true),
        new("region", "المنطقة", "Region", ListFieldType.Text, Groupable: true),
        new("phone", "الهاتف", "Phone", ListFieldType.Text),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
    ];

    public override async Task<IQueryable<BranchRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var scope = await services.GetRequiredService<IDataScopeProvider>().GetAsync(ct);
        var query = services.GetRequiredService<OrganizationDbContext>().Branches.AsQueryable();
        if (!scope.AllBranches)
        {
            var allowed = scope.BranchIds.ToList();
            query = query.Where(b => allowed.Contains(b.Id));
        }

        return query.Select(b => new BranchRow
        {
            Id = b.Id, CompanyId = b.CompanyId, Code = b.Code, NameAr = b.NameAr, NameEn = b.NameEn, City = b.City, Region = b.Region, Phone = b.Phone, IsActive = b.IsActive,
        });
    }
}

/// <summary>Branches from Excel (P4 import framework; also used by onboarding, P15).</summary>
internal sealed class BranchesImport : IImportDefinition
{
    public string Key => "org.branches";
    public string ModuleKey => ModuleKeys.Organization;
    public string NameAr => "الفروع";
    public string NameEn => "Branches";
    public string Permission => Permissions.Key(OrganizationModule.Branches, PermissionAction.Create);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("companyCode", "كود الشركة", "Company code", ImportColumnType.Text, true, "C1", ["company"]),
        new("code", "كود الفرع", "Branch code", ImportColumnType.Text, true, "ALX", MaxLength: 20),
        new("nameAr", "الاسم بالعربي", "Arabic name", ImportColumnType.Text, true, "فرع الإسكندرية"),
        new("nameEn", "الاسم بالإنجليزي", "English name", ImportColumnType.Text, true, "Alexandria branch"),
        new("city", "المدينة", "City", ImportColumnType.Text, false, "Alexandria", MaxLength: 100),
        new("phone", "الهاتف", "Phone", ImportColumnType.Text, false, "+2031234567", MaxLength: 30),
    ];

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<OrganizationDbContext>();
        var companies = await db.Companies.AsNoTracking().ToDictionaryAsync(c => c.Code, c => c.Id, StringComparer.OrdinalIgnoreCase, ct);
        var existing = (await db.Branches.AsNoTracking().Select(b => new { b.CompanyId, b.Code }).ToListAsync(ct))
            .Select(b => (b.CompanyId, b.Code.ToUpperInvariant())).ToHashSet();
        var errors = new List<ImportRowError>();
        var seen = new HashSet<(Guid, string)>();
        foreach (var row in rows)
        {
            if (!companies.TryGetValue(row.Text("companyCode")!, out var companyId))
            {
                errors.Add(new ImportRowError(row.RowNumber, "companyCode", "UNKNOWN_COMPANY"));
                continue;
            }

            var key = (companyId, row.Text("code")!.ToUpperInvariant());
            if (existing.Contains(key) || !seen.Add(key))
            {
                errors.Add(new ImportRowError(row.RowNumber, "code", "DUPLICATE_CODE"));
            }
        }

        return errors;
    }

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<OrganizationDbContext>();
        var companies = await db.Companies.AsNoTracking().ToDictionaryAsync(c => c.Code, c => c.Id, StringComparer.OrdinalIgnoreCase, ct);
        foreach (var row in rows)
        {
            db.Branches.Add(new Branch
            {
                CompanyId = companies[row.Text("companyCode")!],
                Code = row.Text("code")!,
                NameAr = row.Text("nameAr")!,
                NameEn = row.Text("nameEn")!,
                City = row.Text("city"),
                Phone = row.Text("phone"),
            });
        }

        await db.SaveChangesAsync(ct);
        return rows.Count;
    }
}

internal sealed class OrganizationSearch(OrganizationDbContext db, IDataScopeProvider scopes) : ISearchProvider
{
    public string Key => "org";
    public string ModuleKey => ModuleKeys.Organization;
    public string GroupAr => "الفروع";
    public string GroupEn => "Branches";
    public string Permission => Permissions.Key(OrganizationModule.Branches, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        var allowed = scope.BranchIds.ToList();
        return await db.Branches.AsNoTracking()
            .Where(b => scope.AllBranches || allowed.Contains(b.Id))
            .Where(b => b.Code.Contains(term) || EF.Functions.Collate(b.NameAr, "Arabic_CI_AI").Contains(term) || b.NameEn.Contains(term))
            .OrderBy(b => b.Code).Take(take)
            .Select(b => new SearchHit(b.Id, b.NameAr + " / " + b.NameEn, b.Code, "/settings/branches/" + b.Id))
            .ToListAsync(ct);
    }
}

internal sealed class CompanyRecyclable(OrganizationDbContext db) : SoftDeleteRecyclable<OrganizationDbContext, Company>(db)
{
    public override string EntityType => OrganizationModule.CompanyEntity;
    public override string ModuleKey => ModuleKeys.Organization;
    public override string NameAr => "شركة";
    public override string NameEn => "Company";
    public override string Permission => Permissions.Key(OrganizationModule.Companies, PermissionAction.Edit);

    protected override string TitleOf(Company entity) => $"{entity.Code} · {entity.NameAr} / {entity.NameEn}";
}

internal sealed class BranchRecyclable(OrganizationDbContext db) : SoftDeleteRecyclable<OrganizationDbContext, Branch>(db)
{
    public override string EntityType => OrganizationModule.BranchEntity;
    public override string ModuleKey => ModuleKeys.Organization;
    public override string NameAr => "فرع";
    public override string NameEn => "Branch";
    public override string Permission => Permissions.Key(OrganizationModule.Branches, PermissionAction.Edit);

    protected override string TitleOf(Branch entity) => $"{entity.Code} · {entity.NameAr} / {entity.NameEn}";
}
