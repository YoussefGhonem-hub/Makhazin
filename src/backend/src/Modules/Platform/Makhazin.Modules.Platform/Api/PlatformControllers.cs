using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.BuildingBlocks.Web;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Platform.Application;
using Makhazin.Modules.Platform.Contracts;
using Makhazin.Modules.Platform.Domain;
using Makhazin.Modules.Platform.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Platform.Api;

public sealed record SlugAvailability(bool Available);

public sealed record PublicPlanDto(string Key, string NameAr, string NameEn, string? DescriptionAr, string? DescriptionEn, int MaxUsers, int TrialDays, IReadOnlyList<string> Modules);

[ApiController]
[Route("api/signup")]
[AllowAnonymous]
public sealed class SignupController : ControllerBase
{
    /// <summary>Self-service sign-up: creates the account, its database and signs the owner in.</summary>
    [HttpPost]
    [EnableRateLimiting("signup")]
    public async Task<ActionResult<SignupResult>> Signup(SignupRequest request, [FromServices] SignupService signup, CancellationToken ct) =>
        Ok(await signup.SignupAsync(request, ct));

    [HttpGet("plans")]
    public async Task<IReadOnlyList<PublicPlanDto>> Plans([FromServices] PlatformDbContext db, CancellationToken ct) =>
        await db.Plans.AsNoTracking().Where(p => p.IsPublic && p.IsActive).OrderBy(p => p.SortOrder)
            .Select(p => new PublicPlanDto(p.Key, p.NameAr, p.NameEn, p.DescriptionAr, p.DescriptionEn, p.MaxUsers, p.TrialDays, p.Modules.Select(m => m.ModuleKey).ToList()))
            .ToListAsync(ct);

    [HttpGet("slug-available")]
    public async Task<SlugAvailability> SlugAvailable([FromQuery] string slug, [FromServices] SignupService signup, CancellationToken ct) =>
        new(await signup.IsSlugAvailableAsync(slug.Trim().ToLowerInvariant(), ct));
}

public sealed record SubscriptionDto(
    string PlanKey,
    string PlanNameAr,
    string PlanNameEn,
    SubscriptionStatus Status,
    DateTimeOffset? TrialEndsAt,
    DateTimeOffset? CurrentPeriodEnd,
    int MaxUsers,
    int UsersUsed,
    int MaxAttachmentMb,
    long StorageQuotaMb,
    IReadOnlyList<string> PlanModules,
    IReadOnlyList<string> AddOnModules,
    IReadOnlyList<string> EnabledModules);

public sealed record SupportGrantDto(Guid Id, DateTimeOffset GrantedAt, DateTimeOffset ExpiresAt, DateTimeOffset? RevokedAt, string? Reason, bool IsActive,
    bool AllowChanges = false);

/// <param name="AllowChanges">Support may also change data; without it (the default) support sessions are read-only.</param>
public sealed record GrantSupportRequest(int Hours, string? Reason, bool AllowChanges = false);

public sealed class GrantSupportRequestValidator : AbstractValidator<GrantSupportRequest>
{
    public GrantSupportRequestValidator()
    {
        RuleFor(x => x.Hours).InclusiveBetween(1, 168);
        RuleFor(x => x.Reason).MaximumLength(500);
    }
}

/// <summary>The tenant's own view of its subscription, and support-access consent (owner only).</summary>
[ApiController]
[Route("api/subscription")]
[AllowSuspendedTenant]
public sealed class SubscriptionController(
    PlatformDbContext db,
    ITenantContext tenant,
    ICurrentUser user,
    ITenantMemberships memberships,
    IFeatureChecker features,
    TimeProvider time) : ControllerBase
{
    [HttpGet]
    [HasPermission(PlatformModule.SubscriptionResource, PermissionAction.View)]
    public async Task<SubscriptionDto> Get(CancellationToken ct)
    {
        var s = await db.Subscriptions.AsNoTracking().Include(x => x.Plan).ThenInclude(p => p!.Modules)
            .FirstAsync(x => x.TenantId == tenant.TenantId, ct);
        var enabled = await features.EnabledModulesAsync(ct);
        return new SubscriptionDto(s.Plan!.Key, s.Plan.NameAr, s.Plan.NameEn, s.Status, s.TrialEndsAt, s.CurrentPeriodEnd,
            s.UserLimitOverride ?? s.Plan.MaxUsers, await memberships.CountBillableAsync(tenant.TenantId, ct),
            s.Plan.MaxAttachmentMb, s.Plan.StorageQuotaMb, s.Plan.Modules.Select(m => m.ModuleKey).ToList(), s.AddOnModules, enabled.ToList());
    }

    [HttpGet("support-access")]
    [HasPermission(PlatformModule.SupportAccessResource, PermissionAction.View)]
    public async Task<IReadOnlyList<SupportGrantDto>> SupportGrants(CancellationToken ct)
    {
        await DemandOwnerAsync(ct);
        var now = time.GetUtcNow();
        var grants = await db.SupportAccessGrants.AsNoTracking().Where(g => g.TenantId == tenant.TenantId)
            .OrderByDescending(g => g.GrantedAt).Take(20).ToListAsync(ct);
        return grants.Select(g => new SupportGrantDto(g.Id, g.GrantedAt, g.ExpiresAt, g.RevokedAt, g.Reason, g.IsActiveAt(now), g.AllowChanges)).ToList();
    }

    /// <summary>
    /// Lets Makhazin support enter this account for a limited time, read-only unless <c>allowChanges</c>. Every support session and
    /// action is audited. Account owners only.
    /// </summary>
    [HttpPost("support-access")]
    [HasPermission(PlatformModule.SupportAccessResource, PermissionAction.Create)]
    public async Task<SupportGrantDto> GrantSupport(GrantSupportRequest request, CancellationToken ct)
    {
        await DemandOwnerAsync(ct);
        var now = time.GetUtcNow();
        var grant = new SupportAccessGrant
        {
            TenantId = tenant.TenantId,
            GrantedByUserId = user.RequireUserId(),
            GrantedAt = now,
            ExpiresAt = now.AddHours(request.Hours),
            Reason = request.Reason,
            AllowChanges = request.AllowChanges,
        };
        db.SupportAccessGrants.Add(grant);
        await db.SaveChangesAsync(ct);
        return new SupportGrantDto(grant.Id, grant.GrantedAt, grant.ExpiresAt, null, grant.Reason, true, grant.AllowChanges);
    }

    [HttpDelete("support-access/{id:guid}")]
    [HasPermission(PlatformModule.SupportAccessResource, PermissionAction.Edit)]
    public async Task<IActionResult> RevokeSupport(Guid id, [FromServices] ITokenIssuer tokens, CancellationToken ct)
    {
        await DemandOwnerAsync(ct);
        var grant = await db.SupportAccessGrants.FirstOrDefaultAsync(g => g.Id == id && g.TenantId == tenant.TenantId, ct)
                    ?? throw ApiException.NotFound();
        grant.RevokedAt ??= time.GetUtcNow();
        await db.SaveChangesAsync(ct);
        await tokens.RevokeSupportSessionsAsync(tenant.TenantId, ct);
        return NoContent();
    }

    private async Task DemandOwnerAsync(CancellationToken ct)
    {
        if (!await memberships.IsOwnerAsync(tenant.TenantId, user.RequireUserId(), ct))
        {
            throw ApiException.Forbidden(PlatformErrorCodes.OwnerOnly);
        }
    }
}

// ----------------------------------------------------------------------------------------------
// Platform admin console (internal): tenants, plans, modules.
// ----------------------------------------------------------------------------------------------

/// <param name="Region">The region the tenant is pinned to (ADR 0002).</param>
public sealed record TenantListItemDto(Guid Id, string Slug, string Name, string Country, TenantStatus Status, string PlanKey, SubscriptionStatus SubscriptionStatus, DateTimeOffset CreatedAt,
    string Region = "");

public sealed record TenantDetailDto(
    Guid Id,
    string Slug,
    string Name,
    string Country,
    TenantStatus Status,
    string DatabaseName,
    DateTimeOffset CreatedAt,
    DateTimeOffset? ActivatedAt,
    DateTimeOffset? SuspendedAt,
    string? SuspensionReason,
    string? ProvisioningError,
    TenantSubscriptionDto Subscription,
    int UsersUsed,
    DateTimeOffset? LastActivityAt,
    bool SupportAccessActive,
    string Region = "");

public sealed record TenantSubscriptionDto(
    string PlanKey,
    SubscriptionStatus Status,
    DateTimeOffset? TrialEndsAt,
    DateTimeOffset? CurrentPeriodEnd,
    int? UserLimitOverride,
    IReadOnlyList<string> AddOnModules,
    string? Notes);

public sealed record PagedResult<T>(IReadOnlyList<T> Items, int Total, int Page, int PageSize);

public sealed record UpdateSubscriptionRequest(
    string PlanKey,
    SubscriptionStatus Status,
    DateTimeOffset? TrialEndsAt,
    DateTimeOffset? CurrentPeriodEnd,
    int? UserLimitOverride,
    IReadOnlyList<string>? AddOnModules,
    string? Notes);

public sealed record SuspendRequest(string Reason);

public sealed class SuspendRequestValidator : AbstractValidator<SuspendRequest>
{
    public SuspendRequestValidator() => RuleFor(x => x.Reason).NotEmpty().MaximumLength(500);
}

[ApiController]
[Route("api/platform/tenants")]
[PlatformRole(PlatformRoles.Admin, PlatformRoles.Support, PlatformRoles.Billing)]
public sealed class PlatformTenantsController(
    PlatformDbContext db,
    ITenantMemberships memberships,
    IFeatureCache featureCache,
    IEnumerable<ModuleInfo> modules,
    TimeProvider time) : ControllerBase
{
    [HttpGet]
    public async Task<PagedResult<TenantListItemDto>> List([FromQuery] string? q, [FromQuery] TenantStatus? status,
        [FromQuery] int page = 1, [FromQuery] int pageSize = 25, CancellationToken ct = default)
    {
        pageSize = Math.Clamp(pageSize, 1, 100);
        page = Math.Max(1, page);
        var query = from t in db.Tenants.AsNoTracking()
                    join s in db.Subscriptions.AsNoTracking() on t.Id equals s.TenantId
                    select new { t, s, planKey = s.Plan!.Key };
        if (!string.IsNullOrWhiteSpace(q))
        {
            var term = q.Trim();
            query = query.Where(x => x.t.Name.Contains(term) || x.t.Slug.Contains(term));
        }

        if (status is not null)
        {
            query = query.Where(x => x.t.Status == status);
        }

        var total = await query.CountAsync(ct);
        var items = await query.OrderByDescending(x => x.t.CreatedAt).Skip((page - 1) * pageSize).Take(pageSize)
            .Select(x => new TenantListItemDto(x.t.Id, x.t.Slug, x.t.Name, x.t.Country, x.t.Status, x.planKey, x.s.Status, x.t.CreatedAt, x.t.Region))
            .ToListAsync(ct);
        return new PagedResult<TenantListItemDto>(items, total, page, pageSize);
    }

    [HttpGet("{id:guid}")]
    public async Task<TenantDetailDto> Get(Guid id, CancellationToken ct)
    {
        var tenant = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound(ErrorCodes.TenantNotFound);
        var s = await db.Subscriptions.AsNoTracking().Include(x => x.Plan).FirstAsync(x => x.TenantId == id, ct);
        var now = time.GetUtcNow();
        var support = await db.SupportAccessGrants.AnyAsync(g => g.TenantId == id && g.RevokedAt == null && g.ExpiresAt > now, ct);
        return new TenantDetailDto(tenant.Id, tenant.Slug, tenant.Name, tenant.Country, tenant.Status, tenant.DatabaseName, tenant.CreatedAt,
            tenant.ActivatedAt, tenant.SuspendedAt, tenant.SuspensionReason, tenant.ProvisioningError,
            new TenantSubscriptionDto(s.Plan!.Key, s.Status, s.TrialEndsAt, s.CurrentPeriodEnd, s.UserLimitOverride, s.AddOnModules, s.Notes),
            await memberships.CountBillableAsync(id, ct), await memberships.LastActivityAsync(id, ct), support, tenant.Region);
    }

    /// <summary>Changes the plan, status, limits or add-ons (manual activation until P49).</summary>
    [HttpPut("{id:guid}/subscription")]
    [PlatformRole(PlatformRoles.Admin, PlatformRoles.Billing)]
    public async Task<IActionResult> UpdateSubscription(Guid id, UpdateSubscriptionRequest request, CancellationToken ct)
    {
        var s = await db.Subscriptions.FirstOrDefaultAsync(x => x.TenantId == id, ct) ?? throw ApiException.NotFound(ErrorCodes.TenantNotFound);
        var plan = await db.Plans.FirstOrDefaultAsync(p => p.Key == request.PlanKey, ct) ?? throw ApiException.BadRequest(PlatformErrorCodes.PlanNotFound);
        var business = modules.Where(m => !m.IsSystem).Select(m => m.Key).ToHashSet();
        var addOns = (request.AddOnModules ?? []).Distinct().ToList();
        if (addOns.FirstOrDefault(m => !business.Contains(m)) is { } unknown)
        {
            throw ApiException.BadRequest(PlatformErrorCodes.UnknownModule, details: new { module = unknown });
        }

        s.PlanId = plan.Id;
        s.Status = request.Status;
        s.TrialEndsAt = request.TrialEndsAt;
        s.CurrentPeriodEnd = request.CurrentPeriodEnd;
        s.UserLimitOverride = request.UserLimitOverride;
        s.AddOnModules = addOns;
        s.Notes = request.Notes;
        await db.SaveChangesAsync(ct);
        featureCache.Invalidate(id);
        return NoContent();
    }

    [HttpPost("{id:guid}/suspend")]
    [PlatformAdmin]
    public async Task<IActionResult> Suspend(Guid id, SuspendRequest request, CancellationToken ct)
    {
        var tenant = await db.Tenants.FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound(ErrorCodes.TenantNotFound);
        tenant.Status = TenantStatus.Suspended;
        tenant.SuspendedAt = time.GetUtcNow();
        tenant.SuspensionReason = request.Reason;
        await db.SaveChangesAsync(ct);
        featureCache.Invalidate(id);
        return NoContent();
    }

    [HttpPost("{id:guid}/reactivate")]
    [PlatformAdmin]
    public async Task<IActionResult> Reactivate(Guid id, CancellationToken ct)
    {
        var tenant = await db.Tenants.FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound(ErrorCodes.TenantNotFound);
        if (tenant.Status != TenantStatus.Suspended)
        {
            throw ApiException.Conflict("TENANT_NOT_SUSPENDED");
        }

        tenant.Status = TenantStatus.Active;
        tenant.SuspendedAt = null;
        tenant.SuspensionReason = null;
        await db.SaveChangesAsync(ct);
        featureCache.Invalidate(id);
        return NoContent();
    }

    [HttpPost("{id:guid}/retry-provisioning")]
    [PlatformAdmin]
    public async Task<IActionResult> RetryProvisioning(Guid id, [FromServices] TenantProvisioner provisioner, CancellationToken ct)
    {
        var tenant = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound(ErrorCodes.TenantNotFound);
        if (tenant.Status is not (TenantStatus.Failed or TenantStatus.Provisioning))
        {
            throw ApiException.Conflict("TENANT_ALREADY_PROVISIONED");
        }

        await provisioner.ProvisionAsync(id, ct);
        return NoContent();
    }

    /// <summary>
    /// Enters the tenant as support (platform admins and support staff). Needs the owner's active consent, ends with it, and is
    /// read-only unless the owner allowed changes. Audited in the catalog; every action in the tenant's audit log carries the staff member.
    /// </summary>
    [HttpPost("{id:guid}/support-session")]
    [PlatformRole(PlatformRoles.Admin, PlatformRoles.Support)]
    public async Task<AuthTokens> SupportSession(Guid id, [FromServices] ITokenIssuer tokens, [FromServices] ICurrentUser user,
        [FromServices] IAuditLogger audit, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var grant = await db.SupportAccessGrants.AsNoTracking()
            .Where(g => g.TenantId == id && g.RevokedAt == null && g.ExpiresAt > now).OrderByDescending(g => g.GrantedAt).FirstOrDefaultAsync(ct)
            ?? throw ApiException.Forbidden(PlatformErrorCodes.NoSupportAccess);
        audit.Log(db, "SupportSessionStarted", nameof(Tenant), id.ToString(),
            $"Support entered the account (grant {grant.Id}, {(grant.AllowChanges ? "changes allowed" : "read-only")}).");
        await db.SaveChangesAsync(ct);
        return await tokens.IssueAsync(user.RequireUserId(), id,
            new SessionRequest("Support console", Support: true, ExpiresAt: grant.ExpiresAt, SupportCanWrite: grant.AllowChanges), ct);
    }
}

public sealed record PartnerOverviewRow(string PlanKey, SubscriptionStatus Status, int Tenants);

/// <summary>What the partner manager sees until P16 brings the partners (SPEC §4.1): counts by plan and subscription status, no tenant data.</summary>
public sealed record PartnerOverviewDto(int Total, IReadOnlyList<PartnerOverviewRow> Rows);

/// <summary>Counts and subscription status only (P1 "مدير الشركاء"): no names, no ids, no tenant data.</summary>
[ApiController]
[Route("api/platform/partner-overview")]
[PlatformRole(PlatformRoles.Admin, PlatformRoles.Partners)]
public sealed class PartnerOverviewController(PlatformDbContext db) : ControllerBase
{
    [HttpGet]
    public async Task<PartnerOverviewDto> Get(CancellationToken ct)
    {
        var rows = await db.Subscriptions.AsNoTracking()
            .GroupBy(s => new { s.Plan!.Key, s.Status })
            .Select(g => new { g.Key.Key, g.Key.Status, Count = g.Count() }).ToListAsync(ct);
        return new PartnerOverviewDto(rows.Sum(r => r.Count),
            rows.OrderBy(r => r.Key).ThenBy(r => r.Status).Select(r => new PartnerOverviewRow(r.Key, r.Status, r.Count)).ToList());
    }
}

public sealed record PlanDto(
    Guid Id,
    string Key,
    string NameAr,
    string NameEn,
    string? DescriptionAr,
    string? DescriptionEn,
    int MaxUsers,
    int MaxAttachmentMb,
    long StorageQuotaMb,
    int TrialDays,
    bool IsPublic,
    bool IsActive,
    int SortOrder,
    IReadOnlyList<string> Modules);

public sealed record SavePlanRequest(
    string Key,
    string NameAr,
    string NameEn,
    string? DescriptionAr,
    string? DescriptionEn,
    int MaxUsers,
    int MaxAttachmentMb,
    long StorageQuotaMb,
    int TrialDays,
    bool IsPublic,
    bool IsActive,
    int SortOrder,
    IReadOnlyList<string> Modules);

public sealed class SavePlanRequestValidator : AbstractValidator<SavePlanRequest>
{
    public SavePlanRequestValidator()
    {
        RuleFor(x => x.Key).NotEmpty().Matches("^[a-z0-9-]{2,50}$");
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(100);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(100);
        RuleFor(x => x.MaxUsers).InclusiveBetween(1, 10000);
        RuleFor(x => x.MaxAttachmentMb).InclusiveBetween(1, 500);
        RuleFor(x => x.StorageQuotaMb).InclusiveBetween(10, 10_000_000);
        RuleFor(x => x.TrialDays).InclusiveBetween(0, 365);
    }
}

public sealed record ModuleDto(string Key, string NameAr, string NameEn, bool IsSystem);

[ApiController]
[Route("api/platform")]
[PlatformRole(PlatformRoles.Admin, PlatformRoles.Billing)]
public sealed class PlatformPlansController(PlatformDbContext db, IEnumerable<ModuleInfo> modules) : ControllerBase
{
    [HttpGet("modules")]
    public IReadOnlyList<ModuleDto> Modules() => modules.Select(m => new ModuleDto(m.Key, m.NameAr, m.NameEn, m.IsSystem)).ToList();

    [HttpGet("plans")]
    public async Task<IReadOnlyList<PlanDto>> Plans(CancellationToken ct) =>
        (await db.Plans.AsNoTracking().Include(p => p.Modules).OrderBy(p => p.SortOrder).ToListAsync(ct)).Select(ToDto).ToList();

    [HttpGet("plans/{id:guid}")]
    public async Task<PlanDto> Plan(Guid id, CancellationToken ct) =>
        ToDto(await db.Plans.AsNoTracking().Include(p => p.Modules).FirstOrDefaultAsync(p => p.Id == id, ct) ?? throw ApiException.NotFound(PlatformErrorCodes.PlanNotFound));

    [HttpPost("plans")]
    [PlatformAdmin]
    public async Task<PlanDto> Create(SavePlanRequest request, CancellationToken ct)
    {
        if (await db.Plans.AnyAsync(p => p.Key == request.Key, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        var plan = new Plan();
        Apply(plan, request);
        db.Plans.Add(plan);
        await db.SaveChangesAsync(ct);
        return ToDto(plan);
    }

    [HttpPut("plans/{id:guid}")]
    [PlatformAdmin]
    public async Task<PlanDto> Update(Guid id, SavePlanRequest request, [FromServices] IFeatureCache featureCache, CancellationToken ct)
    {
        var plan = await db.Plans.Include(p => p.Modules).FirstOrDefaultAsync(p => p.Id == id, ct) ?? throw ApiException.NotFound(PlatformErrorCodes.PlanNotFound);
        if (plan.Key != request.Key && await db.Plans.AnyAsync(p => p.Key == request.Key, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        Apply(plan, request);
        await db.SaveChangesAsync(ct);
        foreach (var tenantId in await db.Subscriptions.Where(s => s.PlanId == id).Select(s => s.TenantId).ToListAsync(ct))
        {
            featureCache.Invalidate(tenantId);
        }

        return ToDto(plan);
    }

    private void Apply(Plan plan, SavePlanRequest r)
    {
        var business = modules.Where(m => !m.IsSystem).Select(m => m.Key).ToHashSet();
        if (r.Modules.FirstOrDefault(m => !business.Contains(m)) is { } unknown)
        {
            throw ApiException.BadRequest(PlatformErrorCodes.UnknownModule, details: new { module = unknown });
        }

        plan.Key = r.Key;
        plan.NameAr = r.NameAr;
        plan.NameEn = r.NameEn;
        plan.DescriptionAr = r.DescriptionAr;
        plan.DescriptionEn = r.DescriptionEn;
        plan.MaxUsers = r.MaxUsers;
        plan.MaxAttachmentMb = r.MaxAttachmentMb;
        plan.StorageQuotaMb = r.StorageQuotaMb;
        plan.TrialDays = r.TrialDays;
        plan.IsPublic = r.IsPublic;
        plan.IsActive = r.IsActive;
        plan.SortOrder = r.SortOrder;
        plan.Modules.RemoveAll(m => !r.Modules.Contains(m.ModuleKey));
        foreach (var key in r.Modules.Distinct().Where(k => plan.Modules.All(m => m.ModuleKey != k)))
        {
            plan.Modules.Add(new PlanModule { PlanId = plan.Id, ModuleKey = key });
        }
    }

    private static PlanDto ToDto(Plan p) => new(p.Id, p.Key, p.NameAr, p.NameEn, p.DescriptionAr, p.DescriptionEn, p.MaxUsers, p.MaxAttachmentMb,
        p.StorageQuotaMb, p.TrialDays, p.IsPublic, p.IsActive, p.SortOrder, p.Modules.Select(m => m.ModuleKey).ToList());
}
