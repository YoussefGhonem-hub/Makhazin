namespace Makhazin.Modules.Organization.Contracts;

/// <param name="FiscalYearStartMonth">1 = January. The general ledger (P5) builds fiscal years from it.</param>
public sealed record CompanyInfo(Guid Id, string Code, string NameAr, string NameEn, string Country, string BaseCurrency, string TimeZone, bool IsActive,
    int FiscalYearStartMonth = 1);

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

    /// <summary>The seller data of a branch for tax registers and e-invoices (P8), or null for an unknown branch.</summary>
    Task<BranchTaxProfile?> TaxProfileAsync(Guid branchId, CancellationToken ct = default);
}

/// <summary>
/// The seller as tax documents show it: the company's names and tax number, and the branch's tax registration, activity code and
/// address (ETA issuer: governorate = <see cref="Region"/>, regionCity = <see cref="City"/>, street, buildingNumber, branchID =
/// <see cref="TaxBranchCode"/>; ZATCA seller: street, building number, district, city, postal code).
/// </summary>
public sealed record BranchTaxProfile(
    Guid BranchId,
    Guid CompanyId,
    string Country,
    string CompanyNameAr,
    string CompanyNameEn,
    string? CompanyTaxNumber,
    string? CommercialRegistration,
    string BranchCode,
    string BranchNameAr,
    string BranchNameEn,
    string? TaxRegistrationNumber,
    string? ActivityCode,
    string? TaxBranchCode,
    string? Street,
    string? BuildingNumber,
    string? District,
    string? City,
    string? Region,
    string? PostalCode)
{
    /// <summary>The registration that goes on the branch's tax documents: its own, else the company's tax number.</summary>
    public string? RegistrationNumber => string.IsNullOrWhiteSpace(TaxRegistrationNumber) ? CompanyTaxNumber : TaxRegistrationNumber;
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
