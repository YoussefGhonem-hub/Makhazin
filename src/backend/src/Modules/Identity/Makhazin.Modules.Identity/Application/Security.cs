using System.Globalization;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Identity.Application;

// ------------------------------------------------------------------------------------------------
// Security settings: idle sign-out (SPEC §4.1 الجلسات).
// ------------------------------------------------------------------------------------------------

public sealed record SecuritySettingsDto(int? IdleTimeoutMinutes);

/// <summary>Each tenant's idle period, cached for the session checks of the catalog (sign-in, refresh, every request).</summary>
public sealed class TenantSecuritySettings(ITenantScopeFactory tenantScopes, IMemoryCache cache)
{
    public const int MinIdleMinutes = 5;
    public const int MaxIdleMinutes = 24 * 60;

    private sealed record Entry(int? IdleTimeoutMinutes);

    public async Task<int?> IdleTimeoutAsync(Guid tenantId, CancellationToken ct)
    {
        var key = Key(tenantId);
        if (cache.TryGetValue(key, out Entry? cached) && cached is not null)
        {
            return cached.IdleTimeoutMinutes;
        }

        await using var scope = await tenantScopes.CreateAsync(tenantId, null, ct);
        var minutes = await scope.ServiceProvider.GetRequiredService<AccessDbContext>().Settings.AsNoTracking()
            .Select(s => s.IdleTimeoutMinutes).FirstOrDefaultAsync(ct);
        cache.Set(key, new Entry(minutes), TimeSpan.FromMinutes(1));
        return minutes;
    }

    public void Invalidate(Guid tenantId) => cache.Remove(Key(tenantId));

    private static string Key(Guid tenantId) => $"security:{tenantId}";
}

public sealed class SecuritySettingsService(AccessDbContext access, TenantSecuritySettings cache, ITenantContext tenant, IAuditLogger audit)
{
    public async Task<SecuritySettingsDto> GetAsync(CancellationToken ct)
    {
        var row = await access.Settings.AsNoTracking().FirstOrDefaultAsync(ct);
        return new SecuritySettingsDto(row?.IdleTimeoutMinutes);
    }

    public async Task<SecuritySettingsDto> SaveAsync(SecuritySettingsDto request, CancellationToken ct)
    {
        if (request.IdleTimeoutMinutes is { } minutes && minutes is < TenantSecuritySettings.MinIdleMinutes or > TenantSecuritySettings.MaxIdleMinutes)
        {
            throw ApiException.Validation("idleTimeoutMinutes", "OUT_OF_RANGE");
        }

        var row = await access.Settings.FirstOrDefaultAsync(ct);
        if (row is null)
        {
            access.Settings.Add(row = new AccessSettings());
        }

        var before = row.IdleTimeoutMinutes;
        row.IdleTimeoutMinutes = request.IdleTimeoutMinutes;
        audit.Log(access, "SecuritySettingsChanged", nameof(AccessSettings), row.Id.ToString(CultureInfo.InvariantCulture),
            $"Idle sign-out: {before?.ToString(CultureInfo.InvariantCulture) ?? "off"} => {row.IdleTimeoutMinutes?.ToString(CultureInfo.InvariantCulture) ?? "off"} minutes");
        await access.SaveChangesAsync(ct);
        cache.Invalidate(tenant.Tenant.Id);
        return new SecuritySettingsDto(row.IdleTimeoutMinutes);
    }
}

// ------------------------------------------------------------------------------------------------
// Trusted devices: the cashier device restriction (SPEC §4.1, used by P13).
// ------------------------------------------------------------------------------------------------

public sealed record TrustedDeviceDto(Guid Id, Guid BranchId, string Name, DateTimeOffset RegisteredAt, Guid? RegisteredBy, DateTimeOffset? LastUsedAt,
    DateTimeOffset? RevokedAt, bool IsActive);

/// <summary>A new device: <see cref="DeviceKey"/> is shown once; the device keeps it and sends it when signing in and refreshing.</summary>
public sealed record RegisteredDeviceDto(TrustedDeviceDto Device, string DeviceKey);

public sealed record RegisterDeviceRequest(Guid BranchId, string Name);

public sealed class TrustedDeviceService(
    AccessDbContext access,
    IdentityDbContext catalog,
    IDataScopeProvider scopes,
    IOrganizationDirectory organization,
    TokenService tokens,
    AccessStore store,
    IFeatureChecker features,
    ICurrentUser user,
    IAuditLogger audit,
    TimeProvider time) : ITrustedDevices
{
    public async Task<IReadOnlyList<TrustedDeviceDto>> ListAsync(CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        var devices = await access.TrustedDevices.AsNoTracking().OrderBy(d => d.Name).ToListAsync(ct);
        return devices.Where(d => scope.Allows(d.BranchId)).Select(ToDto).ToList();
    }

    public async Task<RegisteredDeviceDto> RegisterAsync(RegisterDeviceRequest request, CancellationToken ct)
    {
        if (await organization.FindBranchAsync(request.BranchId, ct) is null)
        {
            throw ApiException.Validation("branchId", "UNKNOWN_BRANCH");
        }

        if (!(await scopes.GetAsync(ct)).Allows(request.BranchId))
        {
            throw ApiException.Forbidden(OrganizationErrorCodes.BranchOutOfScope);
        }

        var raw = Secrets.NewToken();
        var device = new TrustedDevice { BranchId = request.BranchId, Name = request.Name.Trim(), KeyHash = Secrets.Hash(raw) };
        access.TrustedDevices.Add(device);
        audit.Log(access, "DeviceRegistered", nameof(TrustedDevice), device.Id.ToString(), $"Device \"{device.Name}\" registered for branch {request.BranchId}");
        await access.SaveChangesAsync(ct);
        return new RegisteredDeviceDto(ToDto(device), raw);
    }

    /// <summary>Revokes a device and ends every session opened on it.</summary>
    public async Task RevokeAsync(Guid id, CancellationToken ct)
    {
        var device = await access.TrustedDevices.FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();
        if (!(await scopes.GetAsync(ct)).Allows(device.BranchId))
        {
            throw ApiException.NotFound();
        }

        if (device.RevokedAt is null)
        {
            device.RevokedAt = time.GetUtcNow();
            device.RevokedBy = user.UserId;
            audit.Log(access, "DeviceRevoked", nameof(TrustedDevice), device.Id.ToString(), $"Device \"{device.Name}\" revoked");
            await access.SaveChangesAsync(ct);
        }

        await tokens.RevokeDeviceSessionsAsync(device.Id, ct);
    }

    public async Task<TrustedDeviceInfo?> CurrentAsync(CancellationToken ct = default)
    {
        if (user.SessionId is not { } sessionId)
        {
            return null;
        }

        var deviceId = await catalog.Sessions.AsNoTracking().Where(s => s.Id == sessionId).Select(s => s.TrustedDeviceId).FirstOrDefaultAsync(ct);
        if (deviceId is null)
        {
            return null;
        }

        return await access.TrustedDevices.AsNoTracking().Where(d => d.Id == deviceId && d.RevokedAt == null)
            .Select(d => new TrustedDeviceInfo(d.Id, d.BranchId, d.Name)).FirstOrDefaultAsync(ct);
    }

    public async Task<bool> IsRestrictedAsync(Guid userId, CancellationToken ct = default) =>
        AccessRules.RequiresTrustedDevice(await store.ForUserAsync(userId, ct), await features.EnabledModulesAsync(ct));

    internal static TrustedDeviceDto ToDto(TrustedDevice d) =>
        new(d.Id, d.BranchId, d.Name, d.CreatedAt, d.CreatedBy, d.LastUsedAt, d.RevokedAt, d.RevokedAt is null);
}

/// <summary>
/// The device check of sign-in, tenant switch and refresh. When the user is held to trusted devices (their override, else any of
/// their roles; never an account owner), the request must carry the key of an active device of a branch in their scope, and a
/// refresh must come from the device the session was opened on: else 403 <c>DEVICE_NOT_TRUSTED</c>.
/// </summary>
public sealed class TrustedDeviceGuard(ITenantScopeFactory tenantScopes, TimeProvider time)
{
    /// <summary>The trusted device to bind the session to (null when none was presented and none is needed).</summary>
    public async Task<Guid?> CheckAsync(Guid userId, Guid tenantId, string? deviceKey, Guid? sessionDeviceId, CancellationToken ct)
    {
        await using var scope = await tenantScopes.CreateAsync(tenantId, userId, ct);
        var services = scope.ServiceProvider;
        var access = services.GetRequiredService<AccessDbContext>();
        var userAccess = await services.GetRequiredService<AccessStore>().ForUserAsync(userId, ct);
        var required = AccessRules.RequiresTrustedDevice(userAccess, await services.GetRequiredService<IFeatureChecker>().EnabledModulesAsync(ct));

        TrustedDevice? device = null;
        string? problem = null;
        if (string.IsNullOrWhiteSpace(deviceKey))
        {
            problem = "missing";
        }
        else
        {
            var hash = Secrets.Hash(deviceKey.Trim());
            device = await access.TrustedDevices.AsNoTracking().FirstOrDefaultAsync(d => d.KeyHash == hash, ct);
            if (device is null)
            {
                problem = "unknown";
            }
            else if (device.RevokedAt is not null)
            {
                problem = "revoked";
            }
            else
            {
                var branchScope = await access.UserScopes.AsNoTracking().FirstOrDefaultAsync(s => s.UserId == userId, ct);
                if (!userAccess.HoldsOwnership && branchScope is { AllBranches: false } && !branchScope.BranchIds.Contains(device.BranchId))
                {
                    problem = "branch";
                }
                else if (sessionDeviceId is { } bound && bound != device.Id)
                {
                    problem = "other-device";
                }
            }
        }

        if (problem is not null)
        {
            if (required)
            {
                throw new ApiException(403, IdentityErrorCodes.DeviceNotTrusted, "This account signs in only on a registered device of its branch.",
                    details: new { reason = problem });
            }

            return null;
        }

        await access.TrustedDevices.Where(d => d.Id == device!.Id).ExecuteUpdateAsync(s => s.SetProperty(d => d.LastUsedAt, time.GetUtcNow()), ct);
        return device!.Id;
    }

    /// <summary>Whether the user must present a trusted device in the tenant (for a refresh of a session opened without one).</summary>
    public async Task<bool> IsRequiredAsync(Guid userId, Guid tenantId, CancellationToken ct)
    {
        await using var scope = await tenantScopes.CreateAsync(tenantId, userId, ct);
        var services = scope.ServiceProvider;
        return AccessRules.RequiresTrustedDevice(await services.GetRequiredService<AccessStore>().ForUserAsync(userId, ct),
            await services.GetRequiredService<IFeatureChecker>().EnabledModulesAsync(ct));
    }
}

// ------------------------------------------------------------------------------------------------
// Segregation of duties: the conflict rules (SPEC §4.1 الفصل بين المهام).
// ------------------------------------------------------------------------------------------------

public sealed record ConflictRuleDto(Guid Id, string? Key, string PermissionA, string PermissionB, string NameAr, string NameEn, bool IsActive, bool IsSystem,
    bool IsDormant, IReadOnlyList<string> UnknownPermissions);

public sealed record SaveConflictRuleRequest(string PermissionA, string PermissionB, string NameAr, string NameEn, bool IsActive = true);

public sealed class ConflictRuleService(AccessDbContext access, PermissionCatalog catalog, IAuditLogger audit)
{
    public async Task<IReadOnlyList<ConflictRuleDto>> ListAsync(CancellationToken ct) =>
        (await access.ConflictRules.AsNoTracking().OrderByDescending(r => r.IsSystem).ThenBy(r => r.NameEn).ToListAsync(ct)).Select(ToDto).ToList();

    public async Task<ConflictRuleDto> CreateAsync(SaveConflictRuleRequest request, CancellationToken ct)
    {
        Validate(request);
        var rule = new RoleConflictRule();
        Apply(rule, request);
        access.ConflictRules.Add(rule);
        audit.Log(access, "ConflictRuleCreated", nameof(RoleConflictRule), rule.Id.ToString(), $"{rule.NameEn}: {rule.PermissionA} x {rule.PermissionB}");
        await access.SaveChangesAsync(ct);
        return ToDto(rule);
    }

    /// <summary>Seeded rules keep their permissions; their names and their active flag can change.</summary>
    public async Task<ConflictRuleDto> UpdateAsync(Guid id, SaveConflictRuleRequest request, CancellationToken ct)
    {
        var rule = await access.ConflictRules.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        if (rule.IsSystem)
        {
            if (request.PermissionA != rule.PermissionA || request.PermissionB != rule.PermissionB)
            {
                throw ApiException.Conflict("SYSTEM_RULE", "A seeded rule keeps its permissions; deactivate it or add another rule.");
            }
        }
        else
        {
            Validate(request);
        }

        var before = $"{rule.NameEn}: {rule.PermissionA} x {rule.PermissionB} ({(rule.IsActive ? "active" : "inactive")})";
        Apply(rule, request);
        audit.Log(access, "ConflictRuleChanged", nameof(RoleConflictRule), rule.Id.ToString(),
            $"{before} => {rule.NameEn}: {rule.PermissionA} x {rule.PermissionB} ({(rule.IsActive ? "active" : "inactive")})");
        await access.SaveChangesAsync(ct);
        return ToDto(rule);
    }

    public async Task DeleteAsync(Guid id, CancellationToken ct)
    {
        var rule = await access.ConflictRules.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        if (rule.IsSystem)
        {
            throw ApiException.Conflict("SYSTEM_RULE", "A seeded rule cannot be deleted; deactivate it instead.");
        }

        access.ConflictRules.Remove(rule);
        audit.Log(access, "ConflictRuleDeleted", nameof(RoleConflictRule), rule.Id.ToString(), $"{rule.NameEn}: {rule.PermissionA} x {rule.PermissionB}");
        await access.SaveChangesAsync(ct);
    }

    private void Validate(SaveConflictRuleRequest r)
    {
        foreach (var (field, key) in new[] { ("permissionA", r.PermissionA), ("permissionB", r.PermissionB) })
        {
            if (!catalog.Exists(key))
            {
                throw ApiException.BadRequest(IdentityErrorCodes.UnknownPermission, details: new { field, permission = key });
            }
        }

        if (r.PermissionA == r.PermissionB)
        {
            throw ApiException.Validation("permissionB", "SAME_PERMISSION");
        }
    }

    private static void Apply(RoleConflictRule rule, SaveConflictRuleRequest r)
    {
        rule.PermissionA = r.PermissionA.Trim();
        rule.PermissionB = r.PermissionB.Trim();
        rule.NameAr = r.NameAr.Trim();
        rule.NameEn = r.NameEn.Trim();
        rule.IsActive = r.IsActive;
    }

    private ConflictRuleDto ToDto(RoleConflictRule r)
    {
        var unknown = new[] { r.PermissionA, r.PermissionB }.Where(k => !catalog.Exists(k)).ToList();
        return new ConflictRuleDto(r.Id, r.Key, r.PermissionA, r.PermissionB, r.NameAr, r.NameEn, r.IsActive, r.IsSystem, unknown.Count > 0, unknown);
    }
}

// ------------------------------------------------------------------------------------------------
// Access review: "who has what" (SPEC §4.1 المراجعة).
// ------------------------------------------------------------------------------------------------

public sealed record AccessReviewRoleDto(Guid Id, string? Key, string NameAr, string NameEn, bool InForce, bool IsExternal);

public sealed record AccessReviewUserDto(
    Guid UserId,
    string DisplayName,
    string Email,
    bool IsActive,
    bool IsOwner,
    string Kind,
    bool TwoFactorEnabled,
    IReadOnlyList<AccessReviewRoleDto> Roles,
    ScopeDto Scope,
    IReadOnlyList<string> ScopeBranches,
    int PermissionCount,
    IReadOnlyList<string> Permissions,
    IReadOnlyList<string> Denied,
    IReadOnlyList<string> SensitivePermissions,
    UserLimits Limits,
    bool RequiresTrustedDevice,
    IReadOnlyList<DutyConflictDto> Conflicts);

public sealed record AccessReviewDto(DateTimeOffset GeneratedAt, IReadOnlyList<AccessReviewUserDto> Users, IReadOnlyList<ConflictRuleDto> Rules);

public sealed class AccessReviewService(
    AccessDbContext access,
    IdentityDbContext catalog,
    AccessStore store,
    PermissionCatalog permissions,
    IFeatureChecker features,
    IOrganizationDirectory organization,
    ConflictRuleService rules,
    ITableExporter exporter,
    ITenantContext tenant,
    TimeProvider time)
{
    public async Task<AccessReviewDto> BuildAsync(CancellationToken ct)
    {
        var enabled = await features.EnabledModulesAsync(ct);
        var members = await access.Users.AsNoTracking().ToDictionaryAsync(u => u.UserId, ct);
        var scopes = await access.UserScopes.AsNoTracking().ToDictionaryAsync(s => s.UserId, ct);
        var branches = (await organization.ListBranchesAsync(ct)).ToDictionary(b => b.Id, b => b.Code);
        var conflictRules = await access.ConflictRules.AsNoTracking().ToListAsync(ct);
        var ids = members.Keys.ToList();
        var twoFactor = await catalog.Users.AsNoTracking().Where(u => ids.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.TwoFactorEnabled, ct);
        var users = new List<AccessReviewUserDto>();
        foreach (var userAccess in (await store.AllAsync(ct)).OrderByDescending(u => u.IsOwner).ThenBy(u => members[u.UserId].DisplayName))
        {
            var member = members[userAccess.UserId];
            var effective = AccessRules.Effective(permissions, userAccess, enabled);
            var scope = scopes.GetValueOrDefault(userAccess.UserId);
            var scopeDto = userAccess.HoldsOwnership || scope is null
                ? new ScopeDto(true, [], false)
                : new ScopeDto(scope.AllBranches, scope.BranchIds, scope.OwnCustomersOnly);
            users.Add(new AccessReviewUserDto(
                member.UserId, member.DisplayName, member.Email, member.IsActive, userAccess.HoldsOwnership, member.Kind, twoFactor.GetValueOrDefault(member.UserId),
                userAccess.Roles.Select(r => new AccessReviewRoleDto(r.Id, r.Key, r.NameAr, r.NameEn, r.IsInForce(enabled), r.IsExternal)).ToList(),
                scopeDto,
                scopeDto.AllBranches ? [] : scopeDto.BranchIds.Select(b => branches.GetValueOrDefault(b, b.ToString())).ToList(),
                effective.Count,
                effective.OrderBy(k => k).ToList(),
                AccessRules.Denied(userAccess, enabled).OrderBy(k => k).ToList(),
                effective.Where(permissions.IsSensitive).OrderBy(k => k).ToList(),
                AccessRules.Limits(userAccess, enabled),
                AccessRules.RequiresTrustedDevice(userAccess, enabled),
                userAccess.HoldsOwnership ? [] : AccessRules.Conflicts(conflictRules, effective, permissions).Select(DutyConflictDto.From).ToList()));
        }

        return new AccessReviewDto(time.GetUtcNow(), users, await rules.ListAsync(ct));
    }

    public async Task<ExportedFile> ExportAsync(string format, string language, CancellationToken ct)
    {
        var review = await BuildAsync(ct);
        var arabic = language == "ar";
        var sensitive = permissions.Sensitive.ToDictionary(s => s.Key, s => arabic ? s.NameAr : s.NameEn);
        static string Amount(decimal? value) => value?.ToString("#,0.##", CultureInfo.InvariantCulture) ?? "—";
        var rows = review.Users.Select(u => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["user"] = u.DisplayName,
            ["email"] = u.Email,
            ["status"] = u.IsActive ? (arabic ? "نشط" : "Active") : (arabic ? "موقوف" : "Disabled"),
            ["roles"] = string.Join("، ", u.Roles.Select(r => arabic ? r.NameAr : r.NameEn)),
            ["scope"] = u.Scope.AllBranches ? (arabic ? "كل الفروع" : "All branches") : string.Join(", ", u.ScopeBranches),
            ["ownCustomers"] = u.Scope.OwnCustomersOnly,
            ["permissions"] = u.PermissionCount,
            ["sensitive"] = string.Join("، ", u.SensitivePermissions.Select(k => sensitive.GetValueOrDefault(k, k))),
            ["denied"] = string.Join(", ", u.Denied),
            ["discount"] = u.Limits.MaxDiscountPercent is { } d ? $"{d.ToString("0.##", CultureInfo.InvariantCulture)}%" : "—",
            ["approval"] = Amount(u.Limits.ApprovalLimit),
            ["cashPayout"] = Amount(u.Limits.CashPayoutLimit),
            ["conflicts"] = string.Join("، ", u.Conflicts.Select(c => arabic ? c.NameAr : c.NameEn)),
            ["twoFactor"] = u.TwoFactorEnabled,
        }).ToList();
        var table = new ExportTable("identity.accessReview", "مراجعة الصلاحيات: مين عنده إيه", "Access review: who has what",
        [
            new ExportColumn("user", "المستخدم", "User"),
            new ExportColumn("email", "البريد", "Email"),
            new ExportColumn("status", "الحالة", "Status"),
            new ExportColumn("roles", "الأدوار", "Roles"),
            new ExportColumn("scope", "النطاق", "Scope"),
            new ExportColumn("ownCustomers", "عملاؤه فقط", "Own customers only", ListFieldType.Boolean),
            new ExportColumn("permissions", "عدد الصلاحيات", "Permissions", ListFieldType.Number),
            new ExportColumn("sensitive", "الصلاحيات الحساسة", "Sensitive permissions"),
            new ExportColumn("denied", "المنع الصريح", "Explicit denies"),
            new ExportColumn("discount", "حد الخصم", "Discount limit"),
            new ExportColumn("approval", "حد الاعتماد", "Approval limit"),
            new ExportColumn("cashPayout", "حد الصرف النقدي", "Cash payout limit"),
            new ExportColumn("conflicts", "تعارض المهام", "Duty conflicts"),
            new ExportColumn("twoFactor", "التحقق الثنائي", "Two-factor", ListFieldType.Boolean),
        ], rows, tenant.Tenant.Name, tenant.Tenant.Name);
        return await exporter.ExportAsync(table, format, language, ct);
    }
}

// ------------------------------------------------------------------------------------------------
// Platform staff (P1): our own accounts and their platform roles.
// ------------------------------------------------------------------------------------------------

public sealed record PlatformStaffDto(Guid Id, string DisplayName, string Email, IReadOnlyList<string> Roles, bool TwoFactorEnabled, bool IsActive, DateTimeOffset? LastLoginAt);

public sealed record CreateStaffRequest(string Email, string DisplayName, IReadOnlyList<string> Roles);

public sealed record CreatedStaffDto(PlatformStaffDto Staff, string TemporaryPassword);

public sealed record SetStaffRolesRequest(IReadOnlyList<string> Roles);

public sealed class PlatformStaffService(IdentityDbContext db, UserManager<User> users, TokenService tokens, IAuditLogger audit, TimeProvider time)
{
    public async Task<IReadOnlyList<PlatformStaffDto>> ListAsync(CancellationToken ct) =>
        (await db.Users.AsNoTracking().ToListAsync(ct)).Where(u => u.IsPlatformStaff).OrderBy(u => u.DisplayName).Select(ToDto).ToList();

    /// <summary>A staff account with a one-time password; it must set up two-factor sign-in on its first sign-in.</summary>
    public async Task<CreatedStaffDto> CreateAsync(CreateStaffRequest request, CancellationToken ct)
    {
        var roles = Validate(request.Roles);
        var email = request.Email.Trim().ToLowerInvariant();
        if (await users.FindByEmailAsync(email) is not null)
        {
            throw ApiException.Conflict(IdentityErrorCodes.EmailTaken);
        }

        var password = PlatformAdminSeeder.NewTemporaryPassword();
        var user = new User
        {
            UserName = email, Email = email, EmailConfirmed = true, DisplayName = request.DisplayName.Trim(), MustChangePassword = true, CreatedAt = time.GetUtcNow(),
            PlatformRoles = roles, IsPlatformAdmin = roles.Contains(PlatformRoles.Admin),
        };
        IdentityResults.ThrowIfFailed(await users.CreateAsync(user, password));
        audit.Log(db, "PlatformStaffCreated", nameof(User), user.Id.ToString(), $"{email}: {string.Join(", ", roles)}");
        await db.SaveChangesAsync(ct);
        return new CreatedStaffDto(ToDto(user), password);
    }

    public async Task<PlatformStaffDto> SetRolesAsync(Guid id, IReadOnlyList<string> requested, CancellationToken ct)
    {
        var roles = Validate(requested, allowEmpty: true);
        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == id, ct) ?? throw ApiException.NotFound();
        if (!user.IsPlatformStaff)
        {
            throw ApiException.NotFound();
        }

        var before = string.Join(", ", user.EffectivePlatformRoles);
        user.PlatformRoles = roles;
        user.IsPlatformAdmin = roles.Contains(PlatformRoles.Admin);
        audit.Log(db, "PlatformRolesChanged", nameof(User), user.Id.ToString(), $"{user.Email}: [{before}] => [{string.Join(", ", roles)}]");
        await db.SaveChangesAsync(ct);
        // The roles are in the access token: sign the account out so the next sign-in carries the new ones.
        await tokens.RevokeAllAsync(user.Id, "platform-roles-changed", null, ct);
        return ToDto(user);
    }

    private static List<string> Validate(IReadOnlyList<string> roles, bool allowEmpty = false)
    {
        var list = roles.Select(r => r.Trim().ToLowerInvariant()).Distinct().ToList();
        if (list.FirstOrDefault(r => !PlatformRoles.All.Contains(r)) is { } unknown)
        {
            throw ApiException.Validation("roles", "UNKNOWN_PLATFORM_ROLE");
        }

        if (list.Count == 0 && !allowEmpty)
        {
            throw ApiException.Validation("roles", "REQUIRED");
        }

        return list;
    }

    private static PlatformStaffDto ToDto(User u) =>
        new(u.Id, u.DisplayName, u.Email!, u.EffectivePlatformRoles.ToList(), u.TwoFactorEnabled, u.Status == UserStatus.Active, u.LastLoginAt);
}
