using FluentValidation;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.BuildingBlocks.Web;
using Makhazin.Modules.Identity.Application;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Identity.Api;

public sealed record MeUserDto(Guid Id, string DisplayName, string Email, string? Phone, string Locale, ThemeMode ThemeMode, DigitStyle DigitStyle,
    bool TwoFactorEnabled, bool MustChangePassword, bool IsPlatformAdmin);

public sealed record MeTenantDto(Guid Id, string Slug, string Name, string Country, TenantStatus Status, bool IsOwner);

public sealed record MeRoleDto(Guid Id, string? Key, string NameAr, string NameEn);

public sealed record MeDto(
    MeUserDto User,
    MeTenantDto? Tenant,
    IReadOnlyList<MeRoleDto> Roles,
    IReadOnlyList<MeTenantDto> Tenants,
    IReadOnlyList<string> Permissions,
    IReadOnlyList<string> Modules,
    ScopeDto Scope,
    bool IsSupport);

public sealed record UpdateProfileRequest(string DisplayName, string? Phone);

public sealed class UpdateProfileRequestValidator : AbstractValidator<UpdateProfileRequest>
{
    public UpdateProfileRequestValidator()
    {
        RuleFor(x => x.DisplayName).NotEmpty().MaximumLength(120);
        RuleFor(x => x.Phone).Matches(@"^\+?[0-9 ]{8,20}$").When(x => !string.IsNullOrWhiteSpace(x.Phone)).WithErrorCode("INVALID_PHONE");
    }
}

public sealed record UpdatePreferencesRequest(string Locale, ThemeMode ThemeMode, DigitStyle DigitStyle);

public sealed class UpdatePreferencesRequestValidator : AbstractValidator<UpdatePreferencesRequest>
{
    public UpdatePreferencesRequestValidator() => RuleFor(x => x.Locale).Must(l => l is "ar" or "en");
}

/// <summary>The signed-in user: profile, preferences, tenants, effective permissions, modules and scope.</summary>
[ApiController]
[Route("api/me")]
[AllowSuspendedTenant]
public sealed class MeController(IdentityDbContext db, ICurrentUser user, ITenantContext tenant, ITenantStore tenants) : ControllerBase
{
    [HttpGet]
    public async Task<MeDto> Get([FromServices] IPermissionChecker permissions, [FromServices] IFeatureChecker features,
        [FromServices] IDataScopeProvider scopes, [FromServices] AccessDbContext access, CancellationToken ct)
    {
        var userId = user.RequireUserId();
        var account = await db.Users.AsNoTracking().FirstAsync(u => u.Id == userId, ct);
        var memberships = await db.Memberships.AsNoTracking().Where(m => m.UserId == userId && m.Status == MembershipStatus.Active).ToListAsync(ct);
        var list = new List<MeTenantDto>();
        foreach (var m in memberships)
        {
            if (await tenants.FindByIdAsync(m.TenantId, ct) is { } info && info.Status is TenantStatus.Active or TenantStatus.Suspended)
            {
                list.Add(new MeTenantDto(info.Id, info.Slug, info.Name, info.Country, info.Status, m.IsOwner));
            }
        }

        MeTenantDto? current = null;
        if (tenant.HasTenant)
        {
            var info = tenant.Tenant;
            current = list.FirstOrDefault(t => t.Id == info.Id) ?? new MeTenantDto(info.Id, info.Slug, info.Name, info.Country, info.Status, false);
        }

        var roles = tenant.HasTenant
            ? await (from a in access.RoleAssignments.AsNoTracking()
                     join r in access.Roles.AsNoTracking() on a.RoleId equals r.Id
                     where a.UserId == userId
                     orderby r.NameEn
                     select new MeRoleDto(r.Id, r.Key, r.NameAr, r.NameEn)).ToListAsync(ct)
            : [];
        var scope = await scopes.GetAsync(ct);
        return new MeDto(
            new MeUserDto(account.Id, account.DisplayName, account.Email!, account.PhoneNumber, account.Locale, account.ThemeMode, account.DigitStyle,
                account.TwoFactorEnabled, account.MustChangePassword, account.IsPlatformAdmin),
            current,
            roles,
            list.OrderBy(t => t.Name).ToList(),
            (await permissions.GetAsync(ct)).OrderBy(p => p).ToList(),
            (await features.EnabledModulesAsync(ct)).OrderBy(m => m).ToList(),
            new ScopeDto(scope.AllBranches, scope.BranchIds.ToList(), scope.OwnCustomersOnly),
            user.IsSupport);
    }

    [HttpPut("profile")]
    public async Task<IActionResult> UpdateProfile(UpdateProfileRequest request, [FromServices] ITenantScopeFactory tenantScopes, CancellationToken ct)
    {
        var userId = user.RequireUserId();
        var account = await db.Users.FirstAsync(u => u.Id == userId, ct);
        var phone = Phones.Normalize(request.Phone);
        if (phone is not null && await db.Users.AnyAsync(u => u.PhoneNumber == phone && u.Id != userId, ct))
        {
            throw ApiException.Conflict(IdentityErrorCodes.PhoneTaken);
        }

        account.DisplayName = request.DisplayName.Trim();
        account.PhoneNumber = phone;
        await db.SaveChangesAsync(ct);

        // Keep every tenant's copy of the name in step.
        foreach (var tenantId in await db.Memberships.Where(m => m.UserId == userId).Select(m => m.TenantId).ToListAsync(ct))
        {
            if ((await tenants.FindByIdAsync(tenantId, ct))?.Status != TenantStatus.Active)
            {
                continue;
            }

            await using var scope = await tenantScopes.CreateAsync(tenantId, userId, ct);
            var access = scope.ServiceProvider.GetRequiredService<AccessDbContext>();
            await access.Users.Where(u => u.UserId == userId)
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.DisplayName, account.DisplayName).SetProperty(u => u.Phone, phone), ct);
        }

        return NoContent();
    }

    [HttpPut("preferences")]
    public async Task<IActionResult> UpdatePreferences(UpdatePreferencesRequest request, CancellationToken ct)
    {
        var userId = user.RequireUserId();
        var account = await db.Users.FirstAsync(u => u.Id == userId, ct);
        account.Locale = request.Locale;
        account.ThemeMode = request.ThemeMode;
        account.DigitStyle = request.DigitStyle;
        await db.SaveChangesAsync(ct);
        return NoContent();
    }
}

public sealed class InviteRequestValidator : AbstractValidator<InviteRequest>
{
    public InviteRequestValidator()
    {
        RuleFor(x => x.Email).NotEmpty().EmailAddress().MaximumLength(256);
        RuleFor(x => x.DisplayName).MaximumLength(120);
        RuleFor(x => x.RoleIds).NotNull();
    }
}

public sealed record SetRolesRequest(IReadOnlyList<Guid> RoleIds);

[ApiController]
[Route("api/users")]
public sealed class UsersController(MemberService members) : ControllerBase
{
    [HttpGet]
    [HasPermission(IdentityModule.Users, PermissionAction.View)]
    public Task<IReadOnlyList<MemberDto>> List(CancellationToken ct) => members.ListAsync(ct);

    /// <summary>Active members for pickers (approvers, mentions). Any member may use it.</summary>
    [HttpGet("lookup")]
    [TenantMember]
    public Task<IReadOnlyList<UserLookup>> Lookup([FromQuery] string? q, [FromServices] ITenantUserDirectory directory, CancellationToken ct) =>
        directory.SearchAsync(q, 20, ct);

    [HttpGet("{id:guid}")]
    [HasPermission(IdentityModule.Users, PermissionAction.View)]
    public Task<MemberDto> Get(Guid id, CancellationToken ct) => members.GetAsync(id, ct);

    [HttpPut("{id:guid}/roles")]
    [HasPermission(IdentityModule.Users, PermissionAction.Edit)]
    public async Task<IActionResult> SetRoles(Guid id, SetRolesRequest request, CancellationToken ct)
    {
        await members.SetRolesAsync(id, request.RoleIds, ct);
        return NoContent();
    }

    [HttpPut("{id:guid}/scope")]
    [HasPermission(IdentityModule.Users, PermissionAction.Edit)]
    public async Task<IActionResult> SetScope(Guid id, ScopeDto request, CancellationToken ct)
    {
        await members.SetScopeAsync(id, request, ct);
        return NoContent();
    }

    [HttpPost("{id:guid}/disable")]
    [HasPermission(IdentityModule.Users, PermissionAction.Edit)]
    public async Task<IActionResult> Disable(Guid id, CancellationToken ct)
    {
        await members.SetActiveAsync(id, false, ct);
        return NoContent();
    }

    [HttpPost("{id:guid}/enable")]
    [HasPermission(IdentityModule.Users, PermissionAction.Edit)]
    public async Task<IActionResult> Enable(Guid id, CancellationToken ct)
    {
        await members.SetActiveAsync(id, true, ct);
        return NoContent();
    }

    [HttpGet("invitations")]
    [HasPermission(IdentityModule.Users, PermissionAction.View)]
    public Task<IReadOnlyList<InvitationDto>> Invitations(CancellationToken ct) => members.PendingAsync(ct);

    [HttpPost("invitations")]
    [HasPermission(IdentityModule.Users, PermissionAction.Create)]
    public Task<InvitationDto> Invite(InviteRequest request, CancellationToken ct) => members.InviteAsync(request, ct);

    [HttpPost("invitations/{id:guid}/resend")]
    [HasPermission(IdentityModule.Users, PermissionAction.Create)]
    public async Task<IActionResult> Resend(Guid id, CancellationToken ct)
    {
        await members.ResendAsync(id, ct);
        return NoContent();
    }

    [HttpDelete("invitations/{id:guid}")]
    [HasPermission(IdentityModule.Users, PermissionAction.Edit)]
    public async Task<IActionResult> Revoke(Guid id, CancellationToken ct)
    {
        await members.RevokeAsync(id, ct);
        return NoContent();
    }
}

/// <summary>The public side of an invitation link.</summary>
[ApiController]
[Route("api/invitations")]
[AllowAnonymous]
public sealed class InvitationsController(MemberService members) : ControllerBase
{
    [HttpGet("{token}")]
    public Task<PublicInvitationDto> Get(string token, CancellationToken ct) => members.GetPublicAsync(token, ct);

    [HttpPost("{token}/accept")]
    [EnableRateLimiting("auth")]
    public async Task<IActionResult> Accept(string token, AcceptInvitationRequest request, CancellationToken ct)
    {
        await members.AcceptAsync(token, request, ct);
        return NoContent();
    }
}

public sealed class SaveRoleRequestValidator : AbstractValidator<SaveRoleRequest>
{
    public SaveRoleRequestValidator()
    {
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(100);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(100);
        RuleFor(x => x.MaxDiscountPercent).InclusiveBetween(0, 100).When(x => x.MaxDiscountPercent is not null);
        RuleFor(x => x.Permissions).NotNull();
    }
}

[ApiController]
[Route("api")]
public sealed class RolesController(RoleService roles) : ControllerBase
{
    [HttpGet("permissions/catalog")]
    [HasPermission(IdentityModule.Roles, PermissionAction.View)]
    public Task<PermissionCatalogDto> Catalog(CancellationToken ct) => roles.CatalogAsync(ct);

    [HttpGet("roles")]
    [HasPermission(IdentityModule.Roles, PermissionAction.View)]
    public Task<IReadOnlyList<RoleDto>> List(CancellationToken ct) => roles.ListAsync(ct);

    [HttpGet("roles/{id:guid}")]
    [HasPermission(IdentityModule.Roles, PermissionAction.View)]
    public Task<RoleDto> Get(Guid id, CancellationToken ct) => roles.GetAsync(id, ct);

    [HttpPost("roles")]
    [HasPermission(IdentityModule.Roles, PermissionAction.Create)]
    public Task<RoleDto> Create(SaveRoleRequest request, CancellationToken ct) => roles.CreateAsync(request, ct);

    [HttpPut("roles/{id:guid}")]
    [HasPermission(IdentityModule.Roles, PermissionAction.Edit)]
    public Task<RoleDto> Update(Guid id, SaveRoleRequest request, CancellationToken ct) => roles.UpdateAsync(id, request, ct);

    [HttpDelete("roles/{id:guid}")]
    [HasPermission(IdentityModule.Roles, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await roles.DeleteAsync(id, ct);
        return NoContent();
    }
}
