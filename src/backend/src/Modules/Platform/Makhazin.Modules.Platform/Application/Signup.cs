using System.Text.Json;
using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Platform.Contracts;
using Makhazin.Modules.Platform.Domain;
using Makhazin.Modules.Platform.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;

namespace Makhazin.Modules.Platform.Application;

public sealed record SignupRequest(
    string CompanyNameAr,
    string CompanyNameEn,
    string Country,
    string OwnerName,
    string Email,
    string Password,
    string? Phone = null,
    string? Slug = null,
    string? PlanKey = null,
    string Locale = "ar",
    string? DeviceName = null);

public sealed record SignupResult(Guid TenantId, string Slug, AuthTokens Tokens);

public sealed class SignupRequestValidator : AbstractValidator<SignupRequest>
{
    public SignupRequestValidator()
    {
        RuleFor(x => x.CompanyNameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.CompanyNameEn).NotEmpty().MaximumLength(200);
        RuleFor(x => x.Country).Must(c => c is "EG" or "SA").WithErrorCode("UNSUPPORTED_COUNTRY");
        RuleFor(x => x.OwnerName).NotEmpty().MaximumLength(120);
        RuleFor(x => x.Email).NotEmpty().EmailAddress().MaximumLength(256);
        RuleFor(x => x.Password).NotEmpty().MinimumLength(10).WithErrorCode("PASSWORD_TOO_SHORT");
        RuleFor(x => x.Phone).Matches(@"^\+?[0-9]{8,15}$").When(x => !string.IsNullOrWhiteSpace(x.Phone)).WithErrorCode("INVALID_PHONE");
        RuleFor(x => x.Slug!).Must(s => Slugs.Valid().IsMatch(s) && !Slugs.Reserved.Contains(s))
            .When(x => !string.IsNullOrWhiteSpace(x.Slug)).WithErrorCode("INVALID_SLUG");
        RuleFor(x => x.Locale).Must(l => l is "ar" or "en");
    }
}

/// <summary>
/// Self-service sign-up (P1): creates the tenant, its trial subscription, the owner's account and
/// membership in one catalog transaction, provisions the tenant database, and signs the owner in.
/// </summary>
public sealed class SignupService(
    PlatformDbContext db,
    CatalogDatabase catalog,
    IUserAccounts users,
    ITenantMemberships memberships,
    ITokenIssuer tokens,
    TenantProvisioner provisioner,
    IConfiguration configuration,
    TimeProvider time)
{
    public async Task<SignupResult> SignupAsync(SignupRequest request, CancellationToken ct)
    {
        var planKey = request.PlanKey ?? configuration["Platform:DefaultPlanKey"] ?? "standard";
        var plan = await db.Plans.FirstOrDefaultAsync(p => p.Key == planKey && p.IsActive, ct)
                   ?? throw ApiException.BadRequest(PlatformErrorCodes.PlanNotFound);
        if (!plan.IsPublic && request.PlanKey is not null)
        {
            throw ApiException.BadRequest(PlatformErrorCodes.PlanNotFound);
        }

        // ADR 0002: the tenant is pinned to its company country's region; another region's stamp refuses with that stamp's URL.
        var region = TenantRegions.RequireForCountry(configuration, request.Country);
        if (!TenantRegions.Serves(configuration, region))
        {
            throw TenantRegions.OtherRegion(configuration, region, PlatformErrorCodes.SignupInOtherRegion);
        }

        var slug = await ChooseSlugAsync(request, ct);
        var now = time.GetUtcNow();
        var tenant = new Tenant
        {
            Slug = slug,
            Name = request.CompanyNameEn.Trim(),
            Country = request.Country,
            Region = region,
            Status = Makhazin.BuildingBlocks.Tenancy.TenantStatus.Provisioning,
        };
        tenant.DatabaseName = $"{configuration["Tenancy:DatabasePrefix"] ?? "Makhazin_T_"}{tenant.Id:N}";

        await catalog.InTransactionAsync(async () =>
        {
            var ownerId = await users.CreateAsync(new NewUser(request.OwnerName.Trim(), request.Email.Trim(), request.Phone, request.Password, request.Locale), ct);
            tenant.SeedData = JsonSerializer.Serialize(new TenantSeedData(
                ownerId, request.OwnerName.Trim(), request.Email.Trim(), request.CompanyNameAr.Trim(), request.CompanyNameEn.Trim(),
                request.Country, request.Country == "SA" ? "SAR" : "EGP"), OutboxExtensions.Json);
            db.Tenants.Add(tenant);
            db.Subscriptions.Add(new Subscription
            {
                TenantId = tenant.Id,
                PlanId = plan.Id,
                Status = SubscriptionStatus.Trial,
                TrialEndsAt = now.AddDays(plan.TrialDays),
            });
            await db.SaveChangesAsync(ct);
            await memberships.AddOwnerAsync(tenant.Id, ownerId, ct);
        }, ct);

        await provisioner.ProvisionAsync(tenant.Id, ct);

        var seed = JsonSerializer.Deserialize<TenantSeedData>(tenant.SeedData!, OutboxExtensions.Json)!;
        var issued = await tokens.IssueAsync(seed.OwnerUserId, tenant.Id, new SessionRequest(request.DeviceName), ct);
        return new SignupResult(tenant.Id, slug, issued);
    }

    public async Task<bool> IsSlugAvailableAsync(string slug, CancellationToken ct) =>
        Slugs.Valid().IsMatch(slug) && !Slugs.Reserved.Contains(slug) && !await db.Tenants.AnyAsync(t => t.Slug == slug, ct);

    private async Task<string> ChooseSlugAsync(SignupRequest request, CancellationToken ct)
    {
        if (!string.IsNullOrWhiteSpace(request.Slug))
        {
            var wanted = request.Slug.Trim().ToLowerInvariant();
            if (await db.Tenants.AnyAsync(t => t.Slug == wanted, ct))
            {
                throw ApiException.Conflict(PlatformErrorCodes.SlugTaken);
            }

            return wanted;
        }

        var baseSlug = Slugs.From(request.CompanyNameEn);
        var candidate = baseSlug;
        for (var i = 2; Slugs.Reserved.Contains(candidate) || await db.Tenants.AnyAsync(t => t.Slug == candidate, ct); i++)
        {
            candidate = $"{baseSlug}-{i}";
        }

        return candidate;
    }
}
