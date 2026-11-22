using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Identity.Application;

public sealed record RoleDto(
    Guid Id,
    string? Key,
    string NameAr,
    string NameEn,
    string? DescriptionAr,
    string? DescriptionEn,
    bool IsSystem,
    bool GrantsAll,
    bool RequiresTwoFactor,
    decimal? MaxDiscountPercent,
    IReadOnlyList<string> Permissions,
    int MemberCount,
    string RowVersion);

public sealed record SaveRoleRequest(
    string NameAr,
    string NameEn,
    string? DescriptionAr,
    string? DescriptionEn,
    bool RequiresTwoFactor,
    decimal? MaxDiscountPercent,
    IReadOnlyList<string> Permissions,
    string? RowVersion = null);

public sealed record PermissionResourceDto(string Key, string ModuleKey, string GroupAr, string GroupEn, string NameAr, string NameEn, IReadOnlyList<string> Actions);

public sealed record SensitivePermissionDto(string Key, string ModuleKey, string NameAr, string NameEn);

public sealed record PermissionCatalogDto(IReadOnlyList<PermissionResourceDto> Resources, IReadOnlyList<SensitivePermissionDto> Sensitive);

public sealed class RoleService(AccessDbContext access, PermissionCatalog catalog, IFeatureChecker features, PermissionVersions versions, ITenantContext tenant)
{
    public async Task<PermissionCatalogDto> CatalogAsync(CancellationToken ct)
    {
        var enabled = await features.EnabledModulesAsync(ct);
        return new PermissionCatalogDto(
            catalog.Resources.Where(r => enabled.Contains(r.ModuleKey))
                .Select(r => new PermissionResourceDto(r.Key, r.ModuleKey, r.GroupAr, r.GroupEn, r.NameAr, r.NameEn,
                    r.Actions.Select(a => a.ToString().ToLowerInvariant()).ToList())).ToList(),
            catalog.Sensitive.Where(s => enabled.Contains(s.ModuleKey)).Select(s => new SensitivePermissionDto(s.Key, s.ModuleKey, s.NameAr, s.NameEn)).ToList());
    }

    public async Task<IReadOnlyList<RoleDto>> ListAsync(CancellationToken ct)
    {
        var roles = await access.Roles.AsNoTracking().Include(r => r.Permissions).OrderByDescending(r => r.IsSystem).ThenBy(r => r.NameEn).ToListAsync(ct);
        var counts = await access.RoleAssignments.GroupBy(a => a.RoleId).Select(g => new { g.Key, Count = g.Count() }).ToDictionaryAsync(x => x.Key, x => x.Count, ct);
        return roles.Select(r => ToDto(r, counts.GetValueOrDefault(r.Id))).ToList();
    }

    public async Task<RoleDto> GetAsync(Guid id, CancellationToken ct)
    {
        var role = await access.Roles.AsNoTracking().Include(r => r.Permissions).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        return ToDto(role, await access.RoleAssignments.CountAsync(a => a.RoleId == id, ct));
    }

    public async Task<RoleDto> CreateAsync(SaveRoleRequest request, CancellationToken ct)
    {
        var role = new Role();
        Apply(role, request);
        access.Roles.Add(role);
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
        return ToDto(role, 0);
    }

    /// <summary>Predefined roles can be renamed and re-permissioned; the General Manager role always keeps everything.</summary>
    public async Task<RoleDto> UpdateAsync(Guid id, SaveRoleRequest request, CancellationToken ct)
    {
        var role = await access.Roles.Include(r => r.Permissions).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        if (role.GrantsAll && !request.RequiresTwoFactor)
        {
            throw ApiException.Conflict(IdentityErrorCodes.SystemRole);
        }

        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            access.Entry(role).Property(r => r.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        Apply(role, request);
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
        return ToDto(role, await access.RoleAssignments.CountAsync(a => a.RoleId == id, ct));
    }

    public async Task DeleteAsync(Guid id, CancellationToken ct)
    {
        var role = await access.Roles.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        if (role.IsSystem)
        {
            throw ApiException.Conflict(IdentityErrorCodes.SystemRole);
        }

        if (await access.RoleAssignments.AnyAsync(a => a.RoleId == id, ct))
        {
            throw ApiException.Conflict(IdentityErrorCodes.RoleInUse);
        }

        access.Roles.Remove(role);
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
    }

    private void Apply(Role role, SaveRoleRequest r)
    {
        var unknown = r.Permissions.FirstOrDefault(p => !catalog.Exists(p));
        if (unknown is not null)
        {
            throw ApiException.BadRequest(IdentityErrorCodes.UnknownPermission, details: new { permission = unknown });
        }

        role.NameAr = r.NameAr.Trim();
        role.NameEn = r.NameEn.Trim();
        role.DescriptionAr = r.DescriptionAr;
        role.DescriptionEn = r.DescriptionEn;
        role.RequiresTwoFactor = r.RequiresTwoFactor;
        role.MaxDiscountPercent = r.MaxDiscountPercent;
        if (role.GrantsAll)
        {
            return;
        }

        var wanted = r.Permissions.Distinct().ToHashSet();
        role.Permissions.RemoveAll(p => !wanted.Contains(p.PermissionKey));
        foreach (var key in wanted.Where(k => role.Permissions.All(p => p.PermissionKey != k)))
        {
            role.Permissions.Add(new RolePermission { RoleId = role.Id, PermissionKey = key });
        }
    }

    private static RoleDto ToDto(Role r, int members) => new(r.Id, r.Key, r.NameAr, r.NameEn, r.DescriptionAr, r.DescriptionEn, r.IsSystem, r.GrantsAll,
        r.RequiresTwoFactor, r.MaxDiscountPercent, r.Permissions.Select(p => p.PermissionKey).OrderBy(p => p).ToList(), members, Convert.ToBase64String(r.RowVersion));
}

/// <summary>
/// Creates the predefined roles and the owner's tenant record; on later runs gives predefined roles
/// the default grants of permissions this tenant has not seen before (new modules).
/// </summary>
internal sealed class AccessSeeder(PermissionCatalog catalog, IEnumerable<DefaultRoleGrant> grants, TimeProvider time) : ITenantSeeder
{
    private static readonly (string Key, string NameAr, string NameEn, bool GrantsAll, bool TwoFactor)[] Predefined =
    [
        (SystemRoles.GeneralManager, "المدير العام", "General Manager", true, true),
        (SystemRoles.Accountant, "محاسب", "Accountant", false, false),
        (SystemRoles.Storekeeper, "أمين مخزن", "Storekeeper", false, false),
        (SystemRoles.PurchasingOfficer, "مسؤول مشتريات", "Purchasing Officer", false, false),
        (SystemRoles.SalesRep, "مندوب مبيعات", "Sales Rep", false, false),
        (SystemRoles.Cashier, "كاشير", "Cashier", false, false),
    ];

    public int Order => 20;

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var access = services.GetRequiredService<AccessDbContext>();
        var roles = await access.Roles.Include(r => r.Permissions).Where(r => r.Key != null).ToListAsync(ct);
        foreach (var (key, nameAr, nameEn, grantsAll, twoFactor) in Predefined)
        {
            if (roles.All(r => r.Key != key))
            {
                var role = new Role { Key = key, NameAr = nameAr, NameEn = nameEn, IsSystem = true, GrantsAll = grantsAll, RequiresTwoFactor = twoFactor };
                access.Roles.Add(role);
                roles.Add(role);
            }
        }

        var known = await access.KnownPermissions.Select(k => k.PermissionKey).ToListAsync(ct);
        var fresh = catalog.AllKeys.Except(known).ToHashSet();
        foreach (var grant in grants.Where(g => fresh.Contains(g.PermissionKey)))
        {
            var role = roles.FirstOrDefault(r => r.Key == grant.RoleKey);
            if (role is { GrantsAll: false } && role.Permissions.All(p => p.PermissionKey != grant.PermissionKey))
            {
                role.Permissions.Add(new RolePermission { RoleId = role.Id, PermissionKey = grant.PermissionKey });
            }
        }

        var now = time.GetUtcNow();
        access.KnownPermissions.AddRange(fresh.Select(k => new KnownPermission { PermissionKey = k, AddedAt = now }));

        if (!await access.Users.AnyAsync(u => u.UserId == context.OwnerUserId, ct))
        {
            access.Users.Add(new TenantUser
            {
                UserId = context.OwnerUserId,
                DisplayName = context.OwnerName,
                Email = context.OwnerEmail,
                IsOwner = true,
                JoinedAt = now,
            });
            var manager = roles.First(r => r.Key == SystemRoles.GeneralManager);
            access.RoleAssignments.Add(new RoleAssignment { UserId = context.OwnerUserId, RoleId = manager.Id });
            access.UserScopes.Add(new UserScope { UserId = context.OwnerUserId, AllBranches = true });
        }

        await access.SaveChangesAsync(ct);
    }
}
