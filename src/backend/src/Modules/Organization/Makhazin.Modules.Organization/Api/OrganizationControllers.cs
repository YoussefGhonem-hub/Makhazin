using FluentValidation;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Organization.Domain;
using Makhazin.Modules.Organization.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Organization.Api;

public sealed record CompanyDto(
    Guid Id,
    string Code,
    string NameAr,
    string NameEn,
    string? TaxNumber,
    string? CommercialRegistration,
    string Country,
    string BaseCurrency,
    int FiscalYearStartMonth,
    string TimeZone,
    string? Phone,
    string? Email,
    string? Address,
    bool HasLogo,
    bool IsActive,
    string RowVersion);

public sealed record SaveCompanyRequest(
    string Code,
    string NameAr,
    string NameEn,
    string? TaxNumber,
    string? CommercialRegistration,
    string Country,
    string BaseCurrency,
    int FiscalYearStartMonth,
    string? Phone,
    string? Email,
    string? Address,
    bool IsActive = true,
    string? RowVersion = null);

public sealed class SaveCompanyRequestValidator : AbstractValidator<SaveCompanyRequest>
{
    public SaveCompanyRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(20).Matches("^[A-Za-z0-9_-]+$").WithErrorCode("INVALID_CODE");
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(200);
        RuleFor(x => x.TaxNumber).MaximumLength(30);
        RuleFor(x => x.CommercialRegistration).MaximumLength(30);
        RuleFor(x => x.Country).Must(c => c is "EG" or "SA").WithErrorCode("UNSUPPORTED_COUNTRY");
        RuleFor(x => x.BaseCurrency).NotEmpty().Length(3).Matches("^[A-Z]{3}$");
        RuleFor(x => x.FiscalYearStartMonth).InclusiveBetween(1, 12);
        RuleFor(x => x.Email).EmailAddress().When(x => !string.IsNullOrWhiteSpace(x.Email));
        RuleFor(x => x.Phone).MaximumLength(30);
        RuleFor(x => x.Address).MaximumLength(500);
    }
}

public sealed record BranchDto(
    Guid Id,
    Guid CompanyId,
    string Code,
    string NameAr,
    string NameEn,
    string? Address,
    string? City,
    string? Region,
    string? PostalCode,
    string? Phone,
    string? TaxRegistrationNumber,
    string? ActivityCode,
    bool IsActive,
    string RowVersion,
    string? BuildingNumber = null,
    string? District = null,
    string? TaxBranchCode = null);

public sealed record SaveBranchRequest(
    Guid CompanyId,
    string Code,
    string NameAr,
    string NameEn,
    string? Address,
    string? City,
    string? Region,
    string? PostalCode,
    string? Phone,
    string? TaxRegistrationNumber,
    string? ActivityCode,
    bool IsActive = true,
    string? RowVersion = null,
    string? BuildingNumber = null,
    string? District = null,
    string? TaxBranchCode = null);

public sealed class SaveBranchRequestValidator : AbstractValidator<SaveBranchRequest>
{
    public SaveBranchRequestValidator()
    {
        RuleFor(x => x.CompanyId).NotEmpty();
        RuleFor(x => x.Code).NotEmpty().MaximumLength(20).Matches("^[A-Za-z0-9_-]+$").WithErrorCode("INVALID_CODE");
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(200);
        RuleFor(x => x.Address).MaximumLength(500);
        RuleFor(x => x.City).MaximumLength(100);
        RuleFor(x => x.Region).MaximumLength(100);
        RuleFor(x => x.PostalCode).MaximumLength(20);
        RuleFor(x => x.Phone).MaximumLength(30);
        RuleFor(x => x.TaxRegistrationNumber).MaximumLength(30);
        RuleFor(x => x.ActivityCode).MaximumLength(20);
        RuleFor(x => x.BuildingNumber).MaximumLength(20);
        RuleFor(x => x.District).MaximumLength(100);
        RuleFor(x => x.TaxBranchCode).MaximumLength(20);
    }
}

internal static class RowVersions
{
    public static string Encode(byte[] value) => Convert.ToBase64String(value);

    /// <summary>Sets the original rowversion the client saw, so a stale save fails with 409.</summary>
    public static void Expect(DbContext db, object entity, string? rowVersion)
    {
        if (!string.IsNullOrEmpty(rowVersion))
        {
            db.Entry(entity).Property(nameof(IHasRowVersion.RowVersion)).OriginalValue = Convert.FromBase64String(rowVersion);
        }
    }
}

[ApiController]
[Route("api/companies")]
public sealed class CompaniesController(OrganizationDbContext db, IFileStorage files, ITenantContext tenant) : ControllerBase
{
    private const long MaxLogoBytes = 2 * 1024 * 1024;
    private static readonly Dictionary<string, string> LogoTypes = new() { ["image/png"] = ".png", ["image/jpeg"] = ".jpg", ["image/webp"] = ".webp" };

    [HttpGet]
    [HasPermission(OrganizationModule.Companies, PermissionAction.View)]
    public async Task<IReadOnlyList<CompanyDto>> List(CancellationToken ct) =>
        (await db.Companies.AsNoTracking().OrderBy(c => c.Code).ToListAsync(ct)).Select(ToDto).ToList();

    [HttpGet("{id:guid}")]
    [HasPermission(OrganizationModule.Companies, PermissionAction.View)]
    public async Task<CompanyDto> Get(Guid id, CancellationToken ct) => ToDto(await Find(id, ct));

    [HttpPost]
    [HasPermission(OrganizationModule.Companies, PermissionAction.Create)]
    public async Task<CompanyDto> Create(SaveCompanyRequest request, CancellationToken ct)
    {
        await EnsureUniqueCode(request.Code, null, ct);
        var company = new Company();
        Apply(company, request);
        db.Companies.Add(company);
        await db.SaveChangesAsync(ct);
        return ToDto(company);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(OrganizationModule.Companies, PermissionAction.Edit)]
    public async Task<CompanyDto> Update(Guid id, SaveCompanyRequest request, CancellationToken ct)
    {
        var company = await Find(id, ct, tracking: true);
        await EnsureUniqueCode(request.Code, id, ct);
        if (!request.IsActive && company.IsActive && !await db.Companies.AnyAsync(c => c.Id != id && c.IsActive, ct))
        {
            throw ApiException.Conflict(OrganizationErrorCodes.LastCompany);
        }

        RowVersions.Expect(db, company, request.RowVersion);
        Apply(company, request);
        await db.SaveChangesAsync(ct);
        return ToDto(company);
    }

    /// <summary>Moves the company to the recycle bin. Refused for the last company or one that still has branches.</summary>
    [HttpDelete("{id:guid}")]
    [HasPermission(OrganizationModule.Companies, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var company = await Find(id, ct, tracking: true);
        if (!await db.Companies.AnyAsync(c => c.Id != id, ct))
        {
            throw ApiException.Conflict(OrganizationErrorCodes.LastCompany);
        }

        if (await db.Branches.AnyAsync(b => b.CompanyId == id, ct))
        {
            throw ApiException.Conflict(OrganizationErrorCodes.CompanyHasBranches);
        }

        db.Companies.Remove(company);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpPut("{id:guid}/logo")]
    [HasPermission(OrganizationModule.Companies, PermissionAction.Edit)]
    [RequestSizeLimit(MaxLogoBytes + 64 * 1024)]
    public async Task<IActionResult> UploadLogo(Guid id, IFormFile file, CancellationToken ct)
    {
        var company = await Find(id, ct, tracking: true);
        if (file.Length is 0 or > MaxLogoBytes || !LogoTypes.TryGetValue(file.ContentType, out var extension))
        {
            throw ApiException.BadRequest(OrganizationErrorCodes.InvalidImage);
        }

        await using var stream = file.OpenReadStream();
        var key = await files.SaveAsync(tenant.TenantId, "logos", $"logo{extension}", stream, ct);
        var old = company.LogoFileKey;
        company.LogoFileKey = key;
        await db.SaveChangesAsync(ct);
        if (old is not null)
        {
            await files.DeleteAsync(old, ct);
        }

        return NoContent();
    }

    [HttpGet("{id:guid}/logo")]
    [HasPermission(OrganizationModule.Companies, PermissionAction.View)]
    public async Task<IActionResult> Logo(Guid id, CancellationToken ct)
    {
        var company = await Find(id, ct);
        if (company.LogoFileKey is null)
        {
            throw ApiException.NotFound();
        }

        var type = LogoTypes.FirstOrDefault(t => company.LogoFileKey.EndsWith(t.Value, StringComparison.OrdinalIgnoreCase)).Key ?? "application/octet-stream";
        return File(await files.OpenReadAsync(company.LogoFileKey, ct), type);
    }

    private async Task<Company> Find(Guid id, CancellationToken ct, bool tracking = false) =>
        await (tracking ? db.Companies : db.Companies.AsNoTracking()).FirstOrDefaultAsync(c => c.Id == id, ct)
        ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);

    private async Task EnsureUniqueCode(string code, Guid? id, CancellationToken ct)
    {
        if (await db.Companies.AnyAsync(c => c.Code == code && c.Id != id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "code" });
        }
    }

    private static void Apply(Company c, SaveCompanyRequest r)
    {
        c.Code = r.Code.Trim();
        c.NameAr = r.NameAr.Trim();
        c.NameEn = r.NameEn.Trim();
        c.TaxNumber = r.TaxNumber?.Trim();
        c.CommercialRegistration = r.CommercialRegistration?.Trim();
        c.Country = r.Country;
        c.BaseCurrency = r.BaseCurrency;
        c.FiscalYearStartMonth = r.FiscalYearStartMonth;
        c.TimeZone = Company.TimeZoneFor(r.Country);
        c.Phone = r.Phone;
        c.Email = r.Email;
        c.Address = r.Address;
        c.IsActive = r.IsActive;
    }

    internal static CompanyDto ToDto(Company c) => new(c.Id, c.Code, c.NameAr, c.NameEn, c.TaxNumber, c.CommercialRegistration, c.Country,
        c.BaseCurrency, c.FiscalYearStartMonth, c.TimeZone, c.Phone, c.Email, c.Address, c.LogoFileKey is not null, c.IsActive, RowVersions.Encode(c.RowVersion));
}

[ApiController]
[Route("api/branches")]
public sealed class BranchesController(OrganizationDbContext db, IDataScopeProvider scopes) : ControllerBase
{
    /// <summary>The branches the user may see (data scope, SPEC §4.1).</summary>
    [HttpGet]
    [HasPermission(OrganizationModule.Branches, PermissionAction.View)]
    public async Task<IReadOnlyList<BranchDto>> List([FromQuery] Guid? companyId, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        var query = db.Branches.AsNoTracking();
        if (companyId is not null)
        {
            query = query.Where(b => b.CompanyId == companyId);
        }

        if (!scope.AllBranches)
        {
            var allowed = scope.BranchIds.ToList();
            query = query.Where(b => allowed.Contains(b.Id));
        }

        return (await query.OrderBy(b => b.Code).ToListAsync(ct)).Select(ToDto).ToList();
    }

    [HttpGet("{id:guid}")]
    [HasPermission(OrganizationModule.Branches, PermissionAction.View)]
    public async Task<BranchDto> Get(Guid id, CancellationToken ct)
    {
        var branch = await Find(id, ct);
        await DemandScope(branch.Id, ct);
        return ToDto(branch);
    }

    [HttpPost]
    [HasPermission(OrganizationModule.Branches, PermissionAction.Create)]
    public async Task<BranchDto> Create(SaveBranchRequest request, CancellationToken ct)
    {
        await EnsureCompany(request.CompanyId, ct);
        await EnsureUniqueCode(request.CompanyId, request.Code, null, ct);
        var branch = new Branch();
        Apply(branch, request);
        db.Branches.Add(branch);
        await db.SaveChangesAsync(ct);
        return ToDto(branch);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(OrganizationModule.Branches, PermissionAction.Edit)]
    public async Task<BranchDto> Update(Guid id, SaveBranchRequest request, CancellationToken ct)
    {
        var branch = await Find(id, ct, tracking: true);
        await DemandScope(branch.Id, ct);
        await EnsureCompany(request.CompanyId, ct);
        await EnsureUniqueCode(request.CompanyId, request.Code, id, ct);
        if (!request.IsActive && branch.IsActive && !await db.Branches.AnyAsync(b => b.Id != id && b.CompanyId == branch.CompanyId && b.IsActive, ct))
        {
            throw ApiException.Conflict(OrganizationErrorCodes.LastBranch);
        }

        RowVersions.Expect(db, branch, request.RowVersion);
        Apply(branch, request);
        await db.SaveChangesAsync(ct);
        return ToDto(branch);
    }

    [HttpDelete("{id:guid}")]
    [HasPermission(OrganizationModule.Branches, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var branch = await Find(id, ct, tracking: true);
        await DemandScope(branch.Id, ct);
        if (!await db.Branches.AnyAsync(b => b.Id != id && b.CompanyId == branch.CompanyId, ct))
        {
            throw ApiException.Conflict(OrganizationErrorCodes.LastBranch);
        }

        db.Branches.Remove(branch);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    private async Task DemandScope(Guid branchId, CancellationToken ct)
    {
        if (!(await scopes.GetAsync(ct)).Allows(branchId))
        {
            throw ApiException.NotFound(OrganizationErrorCodes.BranchNotFound);
        }
    }

    private async Task<Branch> Find(Guid id, CancellationToken ct, bool tracking = false) =>
        await (tracking ? db.Branches : db.Branches.AsNoTracking()).FirstOrDefaultAsync(b => b.Id == id, ct)
        ?? throw ApiException.NotFound(OrganizationErrorCodes.BranchNotFound);

    private async Task EnsureCompany(Guid companyId, CancellationToken ct)
    {
        if (!await db.Companies.AnyAsync(c => c.Id == companyId, ct))
        {
            throw ApiException.BadRequest(OrganizationErrorCodes.CompanyNotFound);
        }
    }

    private async Task EnsureUniqueCode(Guid companyId, string code, Guid? id, CancellationToken ct)
    {
        if (await db.Branches.AnyAsync(b => b.CompanyId == companyId && b.Code == code && b.Id != id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "code" });
        }
    }

    private static void Apply(Branch b, SaveBranchRequest r)
    {
        b.CompanyId = r.CompanyId;
        b.Code = r.Code.Trim();
        b.NameAr = r.NameAr.Trim();
        b.NameEn = r.NameEn.Trim();
        b.Address = r.Address;
        b.City = r.City;
        b.Region = r.Region;
        b.PostalCode = r.PostalCode;
        b.Phone = r.Phone;
        b.TaxRegistrationNumber = r.TaxRegistrationNumber;
        b.ActivityCode = r.ActivityCode;
        // The e-invoice address fields (P8) are kept when a client that does not know them leaves them out; an empty string clears them.
        b.BuildingNumber = r.BuildingNumber is null ? b.BuildingNumber : r.BuildingNumber.Trim() is { Length: > 0 } building ? building : null;
        b.District = r.District is null ? b.District : r.District.Trim() is { Length: > 0 } district ? district : null;
        b.TaxBranchCode = r.TaxBranchCode is null ? b.TaxBranchCode : r.TaxBranchCode.Trim() is { Length: > 0 } code ? code : null;
        b.IsActive = r.IsActive;
    }

    internal static BranchDto ToDto(Branch b) => new(b.Id, b.CompanyId, b.Code, b.NameAr, b.NameEn, b.Address, b.City, b.Region, b.PostalCode,
        b.Phone, b.TaxRegistrationNumber, b.ActivityCode, b.IsActive, RowVersions.Encode(b.RowVersion), b.BuildingNumber, b.District, b.TaxBranchCode);
}
