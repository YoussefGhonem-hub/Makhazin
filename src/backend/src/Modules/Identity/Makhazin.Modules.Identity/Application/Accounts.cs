using System.Collections.Concurrent;
using System.Text.RegularExpressions;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace Makhazin.Modules.Identity.Application;

internal static partial class Phones
{
    [GeneratedRegex(@"[^\d+]")]
    private static partial Regex NotDigit();

    /// <summary>Keeps digits and a leading +, so the same number always matches.</summary>
    public static string? Normalize(string? phone)
    {
        if (string.IsNullOrWhiteSpace(phone))
        {
            return null;
        }

        var cleaned = NotDigit().Replace(phone.Trim(), "");
        return cleaned.Length == 0 ? null : cleaned;
    }
}

internal static class IdentityResults
{
    /// <summary>Turns ASP.NET Core Identity errors into Makhazin error codes.</summary>
    public static void ThrowIfFailed(IdentityResult result)
    {
        if (result.Succeeded)
        {
            return;
        }

        var codes = result.Errors.Select(e => e.Code).ToList();
        if (codes.Any(c => c is "DuplicateEmail" or "DuplicateUserName"))
        {
            throw ApiException.Conflict(IdentityErrorCodes.EmailTaken);
        }

        if (codes.Any(c => c.StartsWith("Password", StringComparison.Ordinal)))
        {
            throw ApiException.Validation(new Dictionary<string, string[]> { ["password"] = [IdentityErrorCodes.PasswordTooWeak, .. codes] });
        }

        if (codes.Contains("InvalidToken"))
        {
            throw ApiException.BadRequest(IdentityErrorCodes.InvalidToken);
        }

        throw ApiException.BadRequest("IDENTITY_ERROR", string.Join("; ", result.Errors.Select(e => e.Description)));
    }
}

internal sealed class UserAccounts(UserManager<User> users, IdentityDbContext db, TimeProvider time) : IUserAccounts
{
    public async Task<Guid> CreateAsync(NewUser request, CancellationToken ct = default)
    {
        var phone = Phones.Normalize(request.Phone);
        if (phone is not null && await db.Users.AnyAsync(u => u.PhoneNumber == phone, ct))
        {
            throw ApiException.Conflict(IdentityErrorCodes.PhoneTaken);
        }

        var user = new User
        {
            UserName = request.Email.Trim(),
            Email = request.Email.Trim(),
            EmailConfirmed = true,
            PhoneNumber = phone,
            DisplayName = request.DisplayName.Trim(),
            Locale = request.Locale,
            CreatedAt = time.GetUtcNow(),
        };
        IdentityResults.ThrowIfFailed(await users.CreateAsync(user, request.Password));
        return user.Id;
    }

    public async Task<UserSummary?> FindAsync(Guid userId, CancellationToken ct = default) =>
        await db.Users.AsNoTracking().Where(u => u.Id == userId)
            .Select(u => new UserSummary(u.Id, u.DisplayName, u.Email!, u.PhoneNumber, u.Status == UserStatus.Active))
            .FirstOrDefaultAsync(ct);

    public async Task<IReadOnlyDictionary<Guid, UserSummary>> FindManyAsync(IEnumerable<Guid> userIds, CancellationToken ct = default)
    {
        var ids = userIds.Distinct().ToList();
        return await db.Users.AsNoTracking().Where(u => ids.Contains(u.Id))
            .Select(u => new UserSummary(u.Id, u.DisplayName, u.Email!, u.PhoneNumber, u.Status == UserStatus.Active))
            .ToDictionaryAsync(u => u.Id, ct);
    }
}

internal sealed class TenantMemberships(IdentityDbContext db, TimeProvider time) : ITenantMemberships
{
    public async Task AddOwnerAsync(Guid tenantId, Guid userId, CancellationToken ct = default)
    {
        db.Memberships.Add(new Membership { TenantId = tenantId, UserId = userId, IsOwner = true, JoinedAt = time.GetUtcNow() });
        await db.SaveChangesAsync(ct);
    }

    public Task<int> CountBillableAsync(Guid tenantId, CancellationToken ct = default) =>
        db.Memberships.CountAsync(m => m.TenantId == tenantId && m.Status == MembershipStatus.Active && m.Kind == MembershipKind.Member, ct);

    public async Task<DateTimeOffset?> LastActivityAsync(Guid tenantId, CancellationToken ct = default) =>
        await db.Sessions.Where(s => s.TenantId == tenantId && !s.IsSupport).MaxAsync(s => (DateTimeOffset?)s.LastSeenAt, ct);

    public Task<bool> IsOwnerAsync(Guid tenantId, Guid userId, CancellationToken ct = default) =>
        db.Memberships.AnyAsync(m => m.TenantId == tenantId && m.UserId == userId && m.IsOwner, ct);

    public async Task<IReadOnlyList<Guid>> ActiveMemberIdsAsync(Guid tenantId, CancellationToken ct = default) =>
        await db.Memberships.Where(m => m.TenantId == tenantId && m.Status == MembershipStatus.Active).Select(m => m.UserId).ToListAsync(ct);
}

/// <summary>Bumped whenever roles or assignments change in a tenant, so cached permissions refresh.</summary>
public sealed class PermissionVersions
{
    private readonly ConcurrentDictionary<Guid, int> _versions = new();

    public int Get(Guid tenantId) => _versions.GetValueOrDefault(tenantId);

    public void Bump(Guid tenantId) => _versions.AddOrUpdate(tenantId, 1, (_, v) => v + 1);
}

/// <summary>
/// Effective permissions of the current user in the current tenant: the union of their roles'
/// permissions. The owner, General Manager holders and support sessions get every permission.
/// </summary>
internal sealed class PermissionChecker(
    ICurrentUser user,
    ITenantContext tenant,
    AccessDbContext access,
    PermissionCatalog catalog,
    PermissionVersions versions,
    IMemoryCache cache) : IPermissionChecker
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

        var tenantId = tenant.Tenant.Id;
        var key = $"perm:{tenantId}:{userId}:{versions.Get(tenantId)}:{user.IsSupport}";
        if (cache.TryGetValue(key, out IReadOnlySet<string>? cached) && cached is not null)
        {
            return _resolved = cached;
        }

        HashSet<string> granted;
        var isOwner = await access.Users.AnyAsync(u => u.UserId == userId && u.IsOwner, ct);
        var roles = await (from a in access.RoleAssignments
                           join r in access.Roles on a.RoleId equals r.Id
                           where a.UserId == userId
                           select r).Include(r => r.Permissions).AsNoTracking().ToListAsync(ct);
        if (user.IsSupport || isOwner || roles.Any(r => r.GrantsAll))
        {
            granted = catalog.AllKeys.ToHashSet();
        }
        else
        {
            granted = roles.SelectMany(r => r.Permissions).Select(p => p.PermissionKey).Where(catalog.Exists).ToHashSet();
        }

        cache.Set(key, (IReadOnlySet<string>)granted, TimeSpan.FromMinutes(1));
        return _resolved = granted;
    }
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

        var scope = await access.UserScopes.AsNoTracking().FirstOrDefaultAsync(s => s.UserId == userId, ct);
        return _resolved = scope is null
            ? DataScope.Everything
            : new DataScope(scope.AllBranches, scope.BranchIds.ToHashSet(), scope.OwnCustomersOnly);
    }
}

internal sealed class TenantUserDirectory(AccessDbContext access) : ITenantUserDirectory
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
               select u.UserId).ToListAsync(ct);

    public Task<bool> IsActiveAsync(Guid userId, CancellationToken ct = default) =>
        access.Users.AnyAsync(u => u.UserId == userId && u.IsActive, ct);

    public async Task<Guid?> OwnerIdAsync(CancellationToken ct = default) =>
        await access.Users.Where(u => u.IsOwner).Select(u => (Guid?)u.UserId).FirstOrDefaultAsync(ct);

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
