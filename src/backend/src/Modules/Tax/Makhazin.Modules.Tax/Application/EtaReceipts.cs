using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.Modules.Tax.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Tax.Application;

public sealed record SaveEtaReceiptSettingsRequest(bool Enabled, DateOnly? EnabledFrom = null, EtaEnvironment Environment = EtaEnvironment.Production, string? PortalUrl = null,
    string? Rin = null, string? ActivityCode = null, decimal BuyerIdThreshold = 150_000m, string? RowVersion = null);

/// <summary>The ERP-channel credentials of the company's ETA account (P44 exchanges them for a token). Stored encrypted, never returned.</summary>
public sealed record SaveEtaCredentialsRequest(string ClientId, string ClientSecret);

/// <summary>A branch's readiness for e-receipts: its ETA branch code, its activity code and what the ETA's seller needs that it misses.</summary>
public sealed record EtaBranchReadinessDto(Guid BranchId, string Code, string NameAr, string NameEn, string? TaxBranchCode, string? ActivityCode, IReadOnlyList<EtaReceiptIssue> Issues);

/// <param name="Applies">Egypt and enabled.</param>
/// <param name="EffectivePortalUrl">The portal of the QR codes (the setting, else the environment's).</param>
/// <param name="ClientIdHint">The client id's first and last characters; the secret is never returned.</param>
public sealed record EtaReceiptSettingsDto(Guid CompanyId, string Country, bool Applies, bool Enabled, DateOnly? EnabledFrom, EtaEnvironment Environment, string? PortalUrl,
    string EffectivePortalUrl, string? Rin, string? ActivityCode, decimal BuyerIdThreshold, bool HasCredentials, string? ClientIdHint, DateTimeOffset? CredentialsUpdatedAt,
    IReadOnlyList<EtaBranchReadinessDto> Branches, string? RowVersion);

/// <summary>The ERP-channel credentials, decrypted: for P44's token exchange only.</summary>
internal sealed record EtaCredentials(string ClientId, string ClientSecret);

/// <summary>
/// The e-receipt settings of a company and what its branches' tills put on their receipts (D11, ADR 0015 §14): the RIN (the setting, the branch's
/// registration, the company's tax number), the trade name, the ETA branch code and address (P1), the activity code (the branch's, else the
/// setting), the portal and the buyer-id threshold. Applies to Egyptian companies only.
/// </summary>
public sealed class EtaReceiptSettingsService(
    TaxDbContext db,
    IOrganizationDirectory organization,
    IDataProtectionProvider protection,
    ICurrentUser user,
    TimeProvider time) : IEtaReceiptSettings
{
    private const string Purpose = "Makhazin.Tax.EtaCredentials";

    public async Task<EtaReceiptProfile> ProfileAsync(Guid companyId, Guid branchId, CancellationToken ct = default)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var branch = await organization.TaxProfileAsync(branchId, ct);
        if (branch is null || branch.CompanyId != companyId)
        {
            throw ApiException.NotFound(OrganizationErrorCodes.BranchNotFound);
        }

        var settings = await db.EReceiptSettings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == companyId, ct);
        return Profile(company, branch, settings);
    }

    /// <summary>The profile of a branch from its company's settings (pure: the rules the settings screen and the tills see).</summary>
    public static EtaReceiptProfile Profile(CompanyInfo company, BranchTaxProfile branch, EtaReceiptSettings? s)
    {
        var egypt = string.Equals(company.Country, "EG", StringComparison.OrdinalIgnoreCase);
        var environment = s?.Environment ?? EtaEnvironment.Production;
        var seller = new EtaReceiptSeller
        {
            Rin = Clean(s?.Rin) ?? Clean(branch.RegistrationNumber), CompanyTradeName = Clean(branch.CompanyNameAr), BranchCode = Clean(branch.TaxBranchCode),
            ActivityCode = Clean(branch.ActivityCode) ?? Clean(s?.ActivityCode),
            BranchAddress = new EtaBranchAddress
            {
                Country = "EG", Governate = Clean(branch.Region), RegionCity = Clean(branch.City), Street = Clean(branch.Street), BuildingNumber = Clean(branch.BuildingNumber),
                PostalCode = Clean(branch.PostalCode),
            },
        };
        var issues = new List<EtaReceiptIssue>();
        if (seller.Rin is not { Length: 9 } rin || !rin.All(char.IsAsciiDigit))
        {
            issues.Add(new EtaReceiptIssue("seller.rin", seller.Rin is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid));
        }

        foreach (var (field, value) in new[]
                 {
                     ("seller.companyTradeName", seller.CompanyTradeName), ("seller.branchCode", seller.BranchCode), ("seller.activityCode", seller.ActivityCode),
                     ("seller.branchAddress.governate", seller.BranchAddress.Governate), ("seller.branchAddress.regionCity", seller.BranchAddress.RegionCity),
                     ("seller.branchAddress.street", seller.BranchAddress.Street), ("seller.branchAddress.buildingNumber", seller.BranchAddress.BuildingNumber),
                 })
        {
            if (value is null)
            {
                issues.Add(new EtaReceiptIssue(field, TaxErrorCodes.EtaRequired));
            }
        }

        if (seller.ActivityCode is { Length: > 10 })
        {
            issues.Add(new EtaReceiptIssue("seller.activityCode", TaxErrorCodes.EtaTooLong, "10"));
        }

        return new EtaReceiptProfile(company.Id, branch.BranchId, company.Country, egypt && s is { Enabled: true }, s?.EnabledFrom, environment,
            Clean(s?.PortalUrl)?.TrimEnd('/') ?? EtaReceiptQr.Portal(environment), s?.BuyerIdThreshold ?? 150_000m, company.BaseCurrency, seller, issues);
    }

    public async Task<EtaReceiptSettingsDto> GetAsync(Guid companyId, CancellationToken ct)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        return await ToDtoAsync(company, await db.EReceiptSettings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == companyId, ct), ct);
    }

    public async Task<EtaReceiptSettingsDto> SaveAsync(Guid companyId, SaveEtaReceiptSettingsRequest r, CancellationToken ct)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        if (r.Enabled && !string.Equals(company.Country, "EG", StringComparison.OrdinalIgnoreCase))
        {
            // D11 is the ETA's: a Saudi company's offline simplified invoices are ZATCA's (P45).
            throw ApiException.Conflict(TaxErrorCodes.EtaNotEgypt, details: new { country = company.Country });
        }

        var row = await RowAsync(companyId, ct);
        if (!string.IsNullOrEmpty(r.RowVersion) && row.RowVersion.Length > 0)
        {
            db.Entry(row).Property(x => x.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
        }

        row.Enabled = r.Enabled;
        row.EnabledFrom = r.EnabledFrom;
        row.Environment = r.Environment;
        row.PortalUrl = Clean(r.PortalUrl)?.TrimEnd('/');
        row.Rin = Clean(r.Rin);
        row.ActivityCode = Clean(r.ActivityCode);
        row.BuyerIdThreshold = r.BuyerIdThreshold;
        await db.SaveChangesAsync(ct);
        return await ToDtoAsync(company, row, ct);
    }

    public async Task SaveCredentialsAsync(Guid companyId, SaveEtaCredentialsRequest r, CancellationToken ct)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        if (!string.Equals(company.Country, "EG", StringComparison.OrdinalIgnoreCase))
        {
            throw ApiException.Conflict(TaxErrorCodes.EtaNotEgypt, details: new { country = company.Country });
        }

        var row = await RowAsync(companyId, ct);
        var protector = Protector(companyId);
        var clientId = r.ClientId.Trim();
        row.ClientIdProtected = protector.Protect(clientId);
        row.ClientSecretProtected = protector.Protect(r.ClientSecret.Trim());
        row.ClientIdHint = clientId.Length <= 6 ? new string('•', clientId.Length) : $"{clientId[..3]}…{clientId[^2..]}";
        row.CredentialsUpdatedAt = time.GetUtcNow();
        row.CredentialsUpdatedBy = user.UserId;
        await db.SaveChangesAsync(ct);
    }

    public async Task ClearCredentialsAsync(Guid companyId, CancellationToken ct)
    {
        _ = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var row = await db.EReceiptSettings.FirstOrDefaultAsync(s => s.CompanyId == companyId, ct);
        if (row is null)
        {
            return;
        }

        row.ClientIdProtected = row.ClientSecretProtected = row.ClientIdHint = null;
        row.CredentialsUpdatedAt = time.GetUtcNow();
        row.CredentialsUpdatedBy = user.UserId;
        await db.SaveChangesAsync(ct);
    }

    /// <summary>The decrypted credentials (P44's token exchange: <c>POST /connect/token</c>, client credentials); null when none are stored.</summary>
    internal async Task<EtaCredentials?> CredentialsAsync(Guid companyId, CancellationToken ct)
    {
        var row = await db.EReceiptSettings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == companyId, ct);
        if (row is not { ClientIdProtected: { } id, ClientSecretProtected: { } secret })
        {
            return null;
        }

        var protector = Protector(companyId);
        return new EtaCredentials(protector.Unprotect(id), protector.Unprotect(secret));
    }

    /// <summary>Bound to the company: a value copied to another company (or tenant database) does not decrypt.</summary>
    private IDataProtector Protector(Guid companyId) => protection.CreateProtector(Purpose, companyId.ToString("N"));

    private async Task<EtaReceiptSettings> RowAsync(Guid companyId, CancellationToken ct)
    {
        var row = await db.EReceiptSettings.FirstOrDefaultAsync(s => s.CompanyId == companyId, ct);
        if (row is null)
        {
            row = new EtaReceiptSettings { CompanyId = companyId };
            db.EReceiptSettings.Add(row);
        }

        return row;
    }

    private async Task<EtaReceiptSettingsDto> ToDtoAsync(CompanyInfo company, EtaReceiptSettings? s, CancellationToken ct)
    {
        var branches = new List<EtaBranchReadinessDto>();
        foreach (var branch in (await organization.ListBranchesAsync(ct)).Where(b => b.CompanyId == company.Id && b.IsActive).OrderBy(b => b.Code, StringComparer.Ordinal))
        {
            if (await organization.TaxProfileAsync(branch.Id, ct) is { } tax)
            {
                var profile = Profile(company, tax, s);
                branches.Add(new EtaBranchReadinessDto(branch.Id, branch.Code, branch.NameAr, branch.NameEn, tax.TaxBranchCode, profile.Seller.ActivityCode, profile.Issues));
            }
        }

        var environment = s?.Environment ?? EtaEnvironment.Production;
        return new EtaReceiptSettingsDto(company.Id, company.Country, string.Equals(company.Country, "EG", StringComparison.OrdinalIgnoreCase) && s is { Enabled: true },
            s?.Enabled ?? false, s?.EnabledFrom, environment, s?.PortalUrl, Clean(s?.PortalUrl) ?? EtaReceiptQr.Portal(environment), s?.Rin, s?.ActivityCode,
            s?.BuyerIdThreshold ?? 150_000m, s?.ClientSecretProtected is not null, s?.ClientIdHint, s?.CredentialsUpdatedAt, branches,
            s is null || s.RowVersion.Length == 0 ? null : Convert.ToBase64String(s.RowVersion));
    }

    private static string? Clean(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
