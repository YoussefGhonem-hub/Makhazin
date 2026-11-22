namespace Makhazin.Modules.Organization.Contracts;

public sealed record CompanyInfo(Guid Id, string Code, string NameAr, string NameEn, string Country, string BaseCurrency, string TimeZone, bool IsActive);

public sealed record BranchInfo(Guid Id, Guid CompanyId, string Code, string NameAr, string NameEn, bool IsActive);

/// <summary>Companies and branches of the current tenant, for other modules (documents carry a branch, rule R6).</summary>
public interface IOrganizationDirectory
{
    Task<CompanyInfo?> FindCompanyAsync(Guid id, CancellationToken ct = default);

    Task<IReadOnlyList<CompanyInfo>> ListCompaniesAsync(CancellationToken ct = default);

    Task<BranchInfo?> FindBranchAsync(Guid id, CancellationToken ct = default);

    Task<IReadOnlyList<BranchInfo>> ListBranchesAsync(CancellationToken ct = default);

    /// <summary>The storage key of the company logo (for printed documents), or null.</summary>
    Task<string?> LogoKeyAsync(Guid companyId, CancellationToken ct = default);
}

public static class OrganizationErrorCodes
{
    public const string LastCompany = "LAST_COMPANY";
    public const string LastBranch = "LAST_BRANCH";
    public const string CompanyHasBranches = "COMPANY_HAS_BRANCHES";
    public const string BranchNotFound = "BRANCH_NOT_FOUND";
    public const string CompanyNotFound = "COMPANY_NOT_FOUND";
    public const string BranchOutOfScope = "BRANCH_OUT_OF_SCOPE";
    public const string InvalidImage = "INVALID_IMAGE";
}
