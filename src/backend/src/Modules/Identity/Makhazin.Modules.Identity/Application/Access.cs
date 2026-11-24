using System.Collections.Concurrent;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace Makhazin.Modules.Identity.Application;

/// <summary>Bumped whenever roles, grants, denies, limits or assignments change in a tenant, so cached access refreshes at once.</summary>
public sealed class PermissionVersions
{
    private readonly ConcurrentDictionary<Guid, int> _versions = new();

    public int Get(Guid tenantId) => _versions.GetValueOrDefault(tenantId);

    public void Bump(Guid tenantId) => _versions.AddOrUpdate(tenantId, 1, (_, v) => v + 1);
}

/// <summary>What one of a user's roles contributes.</summary>
public sealed record RoleAccess(
    Guid Id,
    string? Key,
    string NameAr,
    string NameEn,
    bool GrantsAll,
    string? ModuleKey,
    bool IsExternal,
    bool RequiresTrustedDevice,
    IReadOnlySet<string> Allows,
    IReadOnlySet<string> Denies,
    IReadOnlyDictionary<string, decimal?> Limits)
{
    public bool IsAccountOwner => Key == SystemRoles.AccountOwner;

    public bool IsInForce(IReadOnlySet<string> enabledModules) => ModuleKey is null || enabledModules.Contains(ModuleKey);

    public static RoleAccess From(Role r) => new(r.Id, r.Key, r.NameAr, r.NameEn, r.GrantsAll, r.ModuleKey, r.IsExternal, r.RequiresTrustedDevice,
        r.Permissions.Where(p => !p.IsDenied).Select(p => p.PermissionKey).ToHashSet(StringComparer.Ordinal),
        r.Permissions.Where(p => p.IsDenied).Select(p => p.PermissionKey).ToHashSet(StringComparer.Ordinal),
        r.Limits.ToDictionary(l => l.Kind, l => l.Amount));
}

/// <summary>Everything that decides a member's access in a tenant, loaded once and cached per permission version.</summary>
public sealed record UserAccess(Guid UserId, bool IsOwner, bool IsActive, bool? RequiresTrustedDevice, IReadOnlyList<RoleAccess> Roles)
{
    public bool HoldsOwnership => IsOwner || Roles.Any(r => r.IsAccountOwner);
}

/// <summary>
/// The access rules of SPEC §4.1, as pure functions:
/// <list type="bullet">
/// <item>several roles add up (union of allows); an explicit deny on any role wins over every allow;</item>
/// <item>the Account Owner holds everything, denies included (an owner can never be locked out); the General Manager holds everything
/// except the owner-only permissions; no other role can hold an owner-only permission;</item>
/// <item>a package role counts only while its module is on;</item>
/// <item>limits: the most permissive of the roles that set one; unlimited when none does, for owners and for "everything" roles.</item>
/// </list>
/// </summary>
public static class AccessRules
{
    public static HashSet<string> Effective(PermissionCatalog catalog, UserAccess access, IReadOnlySet<string> enabledModules)
    {
        if (access.HoldsOwnership)
        {
            return catalog.AllKeys.ToHashSet(StringComparer.Ordinal);
        }

        var allowed = new HashSet<string>(StringComparer.Ordinal);
        var denied = new HashSet<string>(StringComparer.Ordinal);
        foreach (var role in access.Roles.Where(r => r.IsInForce(enabledModules)))
        {
            if (role.GrantsAll)
            {
                allowed.UnionWith(catalog.AllExceptOwnerOnly);
            }
            else
            {
                allowed.UnionWith(role.Allows.Where(catalog.Exists));
            }

            denied.UnionWith(role.Denies);
        }

        allowed.ExceptWith(denied);
        allowed.ExceptWith(catalog.OwnerOnlyKeys);
        return allowed;
    }

    /// <summary>The permissions explicitly denied to the user (none for an owner).</summary>
    public static IReadOnlySet<string> Denied(UserAccess access, IReadOnlySet<string> enabledModules) =>
        access.HoldsOwnership
            ? new HashSet<string>()
            : access.Roles.Where(r => r.IsInForce(enabledModules)).SelectMany(r => r.Denies).ToHashSet(StringComparer.Ordinal);

    /// <summary>A support session: read-only by default; with the owner's consent to changes, everything but the owner's own permissions.</summary>
    public static HashSet<string> Support(PermissionCatalog catalog, bool canWrite) =>
        (canWrite ? catalog.AllExceptOwnerOnly : catalog.ReadOnlyKeys.Where(k => !catalog.IsOwnerOnly(k))).ToHashSet(StringComparer.Ordinal);

    public static UserLimits Limits(UserAccess access, IReadOnlySet<string> enabledModules)
    {
        var roles = access.Roles.Where(r => r.IsInForce(enabledModules)).ToList();
        if (access.HoldsOwnership || roles.Any(r => r.GrantsAll))
        {
            return UserLimits.Unlimited;
        }

        return new UserLimits(Combine(roles, RoleLimitKinds.Discount), Combine(roles, RoleLimitKinds.Approval), Combine(roles, RoleLimitKinds.CashPayout));
    }

    /// <summary>The most permissive limit of the roles that set one: null (unlimited) when a role is explicitly unlimited or none sets it.</summary>
    public static decimal? Combine(IEnumerable<RoleAccess> roles, string kind)
    {
        decimal? best = null;
        var any = false;
        foreach (var role in roles)
        {
            if (!role.Limits.TryGetValue(kind, out var amount))
            {
                continue;
            }

            if (amount is null)
            {
                return null;
            }

            best = any ? Math.Max(best!.Value, amount.Value) : amount.Value;
            any = true;
        }

        return any ? best : null;
    }

    public static bool RequiresTrustedDevice(UserAccess access, IReadOnlySet<string> enabledModules) =>
        !access.HoldsOwnership
        && (access.RequiresTrustedDevice ?? access.Roles.Any(r => r.IsInForce(enabledModules) && r.RequiresTrustedDevice));

    /// <summary>The conflict rules a permission set breaks. Rules naming a permission nobody registered yet stay dormant.</summary>
    public static IReadOnlyList<DutyConflict> Conflicts(IEnumerable<RoleConflictRule> rules, IReadOnlySet<string> permissions, PermissionCatalog catalog) =>
        rules.Where(r => r.IsActive && catalog.Exists(r.PermissionA) && catalog.Exists(r.PermissionB)
                         && permissions.Contains(r.PermissionA) && permissions.Contains(r.PermissionB))
            .Select(r => new DutyConflict(r.Id, r.NameAr, r.NameEn, r.PermissionA, r.PermissionB)).ToList();
}

/// <summary>Loads and caches members' access (per tenant, user and permission version).</summary>
public sealed class AccessStore(AccessDbContext access, ITenantContext tenant, PermissionVersions versions, IMemoryCache cache)
{
    public async Task<UserAccess> ForUserAsync(Guid userId, CancellationToken ct)
    {
        var tenantId = tenant.Tenant.Id;
        var key = $"access:{tenantId}:{userId}:{versions.Get(tenantId)}";
        if (cache.TryGetValue(key, out UserAccess? cached) && cached is not null)
        {
            return cached;
        }

        var member = await access.Users.AsNoTracking().FirstOrDefaultAsync(u => u.UserId == userId, ct);
        var roles = await (from a in access.RoleAssignments
                           join r in access.Roles on a.RoleId equals r.Id
                           where a.UserId == userId
                           select r).Include(r => r.Permissions).Include(r => r.Limits).AsNoTracking().ToListAsync(ct);
        var result = new UserAccess(userId, member?.IsOwner == true, member?.IsActive == true, member?.RequiresTrustedDevice,
            roles.OrderBy(r => r.SortOrder).ThenBy(r => r.NameEn).Select(RoleAccess.From).ToList());
        cache.Set(key, result, TimeSpan.FromMinutes(1));
        return result;
    }

    /// <summary>Every member's access in one go (the access review, alert recipients).</summary>
    public async Task<IReadOnlyList<UserAccess>> AllAsync(CancellationToken ct)
    {
        var members = await access.Users.AsNoTracking().ToListAsync(ct);
        var roles = (await access.Roles.Include(r => r.Permissions).Include(r => r.Limits).AsNoTracking().ToListAsync(ct))
            .ToDictionary(r => r.Id, RoleAccess.From);
        var order = (await access.Roles.AsNoTracking().Select(r => new { r.Id, r.SortOrder, r.NameEn }).ToListAsync(ct))
            .ToDictionary(r => r.Id, r => (r.SortOrder, r.NameEn));
        var assignments = await access.RoleAssignments.AsNoTracking().ToListAsync(ct);
        return members.Select(m => new UserAccess(m.UserId, m.IsOwner, m.IsActive, m.RequiresTrustedDevice,
            assignments.Where(a => a.UserId == m.UserId && roles.ContainsKey(a.RoleId)).Select(a => roles[a.RoleId])
                .OrderBy(r => order[r.Id].SortOrder).ThenBy(r => order[r.Id].NameEn).ToList())).ToList();
    }
}

/// <summary>
/// Effective permissions of the current user in the current tenant (<see cref="AccessRules"/>), resolved once per request and
/// cached per user for a minute or until the tenant's permission version changes. Support sessions are read-only unless the
/// owner allowed changes.
/// </summary>
internal sealed class PermissionChecker(
    ICurrentUser user,
    ITenantContext tenant,
    AccessStore store,
    PermissionCatalog catalog,
    IFeatureChecker features) : IPermissionChecker
{
    private IReadOnlySet<string>? _resolved;

    public async ValueTask<bool> HasAsync(string permissionKey, CancellationToken ct = default) =>
        (await GetAsync(ct)).Contains(permissionKey);

    public async ValueTask<IReadOnlySet<string>> GetAsync(CancellationToken ct = default)
    {
        if (_resolved is not null)
        {
            return _resolved;
        }

        if (!tenant.HasTenant || user.UserId is not { } userId || user.TenantId != tenant.Tenant.Id)
        {
            return _resolved = new HashSet<string>();
        }

        if (user.IsSupport)
        {
            return _resolved = AccessRules.Support(catalog, user.SupportCanWrite);
        }

        var access = await store.ForUserAsync(userId, ct);
        return _resolved = AccessRules.Effective(catalog, access, await features.EnabledModulesAsync(ct));
    }
}

internal sealed class UserPermissions(AccessStore store, PermissionCatalog catalog, IFeatureChecker features) : IUserPermissions
{
    public async Task<IReadOnlySet<string>> EffectiveAsync(Guid userId, CancellationToken ct = default) =>
        AccessRules.Effective(catalog, await store.ForUserAsync(userId, ct), await features.EnabledModulesAsync(ct));

    public async Task<bool> HasAsync(Guid userId, string permissionKey, CancellationToken ct = default) =>
        (await EffectiveAsync(userId, ct)).Contains(permissionKey);
}

internal sealed class RoleLimitsService(AccessStore store, IFeatureChecker features, ICurrentUser user) : IRoleLimits
{
    /// <summary>Support never approves, discounts or pays out by itself (a support session with changes allowed still has zero limits).</summary>
    private static readonly UserLimits Support = new(0, 0, 0);

    public async Task<UserLimits> ForUserAsync(Guid userId, CancellationToken ct = default) =>
        AccessRules.Limits(await store.ForUserAsync(userId, ct), await features.EnabledModulesAsync(ct));

    public async Task<UserLimits> ForCurrentUserAsync(CancellationToken ct = default)
    {
        if (user.IsSystem)
        {
            return UserLimits.Unlimited;
        }

        if (user.IsSupport)
        {
            return Support;
        }

        return user.UserId is { } id ? await ForUserAsync(id, ct) : Support;
    }
}

internal sealed class DutyConflicts(AccessDbContext access, AccessStore store, IUserPermissions permissions, PermissionCatalog catalog) : IDutyConflicts
{
    /// <summary>The owner (or a holder of the Account Owner role) breaks no rule: the access review and role warnings skip them too (P11).</summary>
    public async Task<IReadOnlyList<DutyConflict>> ForUserAsync(Guid userId, CancellationToken ct = default) =>
        (await store.ForUserAsync(userId, ct)).HoldsOwnership ? [] : await ForPermissionsAsync(await permissions.EffectiveAsync(userId, ct), ct);

    public async Task<IReadOnlyList<DutyConflict>> ForPermissionsAsync(IReadOnlySet<string> permissionKeys, CancellationToken ct = default) =>
        AccessRules.Conflicts(await access.ConflictRules.AsNoTracking().ToListAsync(ct), permissionKeys, catalog);
}

internal sealed class DataScopeProvider(ICurrentUser user, ITenantContext tenant, AccessDbContext access) : IDataScopeProvider
{
    private DataScope? _resolved;

    public async Task<DataScope> GetAsync(CancellationToken ct = default)
    {
        if (_resolved is not null)
        {
            return _resolved;
        }

        if (tenant.HasTenant && user.IsSystem)
        {
            return _resolved = DataScope.Everything;
        }

        if (!tenant.HasTenant || user.UserId is not { } userId)
        {
            return _resolved = new DataScope(false, new HashSet<Guid>(), true);
        }

        if (user.IsSupport || await access.Users.AnyAsync(u => u.UserId == userId && u.IsOwner, ct))
        {
            return _resolved = DataScope.Everything;
        }

        // SPEC §4.1: the data scope belongs to the user, not to a role, so several roles never widen or narrow it.
        var scope = await access.UserScopes.AsNoTracking().FirstOrDefaultAsync(s => s.UserId == userId, ct);
        return _resolved = scope is null
            ? DataScope.Everything
            : new DataScope(scope.AllBranches, scope.BranchIds.ToHashSet(), scope.OwnCustomersOnly);
    }
}

internal sealed class TenantUserDirectory(AccessDbContext access, AccessStore store, PermissionCatalog catalog, IFeatureChecker features) : ITenantUserDirectory
{
    public async Task<IReadOnlyDictionary<Guid, string>> DisplayNamesAsync(IEnumerable<Guid> userIds, CancellationToken ct = default)
    {
        var ids = userIds.Distinct().ToList();
        return await access.Users.AsNoTracking().Where(u => ids.Contains(u.UserId)).ToDictionaryAsync(u => u.UserId, u => u.DisplayName, ct);
    }

    public async Task<IReadOnlyList<Guid>> UsersInRoleAsync(Guid roleId, CancellationToken ct = default) =>
        await (from a in access.RoleAssignments
               join u in access.Users on a.UserId equals u.UserId
               where a.RoleId == roleId && u.IsActive
               orderby u.JoinedAt
               select u.UserId).ToListAsync(ct);

    public async Task<Guid?> RoleIdAsync(string roleKey, CancellationToken ct = default) =>
        await access.Roles.AsNoTracking().Where(r => r.Key == roleKey).Select(r => (Guid?)r.Id).FirstOrDefaultAsync(ct);

    public Task<bool> IsActiveAsync(Guid userId, CancellationToken ct = default) =>
        access.Users.AnyAsync(u => u.UserId == userId && u.IsActive, ct);

    public async Task<Guid?> OwnerIdAsync(CancellationToken ct = default) => (await OwnerIdsAsync(ct)).Cast<Guid?>().FirstOrDefault();

    public async Task<IReadOnlyList<Guid>> OwnerIdsAsync(CancellationToken ct = default) =>
        await access.Users.AsNoTracking().Where(u => u.IsOwner && u.IsActive).OrderBy(u => u.JoinedAt).Select(u => u.UserId).ToListAsync(ct);

    public async Task<bool> CanAccessBranchAsync(Guid userId, Guid branchId, CancellationToken ct = default)
    {
        if (await access.Users.AnyAsync(u => u.UserId == userId && u.IsOwner, ct))
        {
            return true;
        }

        var scope = await access.UserScopes.AsNoTracking().FirstOrDefaultAsync(s => s.UserId == userId, ct);
        return scope is null || scope.AllBranches || scope.BranchIds.Contains(branchId);
    }

    public async Task<IReadOnlyList<Guid>> RoleIdsOfAsync(Guid userId, CancellationToken ct = default) =>
        await access.RoleAssignments.Where(a => a.UserId == userId).Select(a => a.RoleId).ToListAsync(ct);

    /// <summary>Alert recipients: evaluated with the same rules as the permission checker (denies, owner-only, package roles).</summary>
    public async Task<IReadOnlyList<Guid>> UsersWithPermissionAsync(string permissionKey, CancellationToken ct = default)
    {
        var enabled = await features.EnabledModulesAsync(ct);
        return (await store.AllAsync(ct))
            .Where(u => u.IsActive && AccessRules.Effective(catalog, u, enabled).Contains(permissionKey))
            .Select(u => u.UserId).ToList();
    }

    public async Task<IReadOnlyList<UserLookup>> SearchAsync(string? term, int take, CancellationToken ct = default)
    {
        var query = access.Users.AsNoTracking().Where(u => u.IsActive);
        if (!string.IsNullOrWhiteSpace(term))
        {
            var t = term.Trim();
            query = query.Where(u => u.DisplayName.Contains(t) || u.Email.Contains(t));
        }

        return await query.OrderBy(u => u.DisplayName).Take(Math.Clamp(take, 1, 50))
            .Select(u => new UserLookup(u.UserId, u.DisplayName, u.Email)).ToListAsync(ct);
    }
}
