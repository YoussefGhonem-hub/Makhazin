using Makhazin.BuildingBlocks.Data;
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

/// <summary>A role limit: <see cref="Amount"/> null means explicitly unlimited; a kind missing from the list is not set by the role.</summary>
public sealed record RoleLimitDto(string Kind, decimal? Amount);

public sealed record DutyConflictDto(Guid RuleId, string NameAr, string NameEn, string PermissionA, string PermissionB)
{
    internal static DutyConflictDto From(DutyConflict c) => new(c.RuleId, c.NameAr, c.NameEn, c.PermissionA, c.PermissionB);
}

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
    string RowVersion,
    IReadOnlyList<string>? Denies = null,
    IReadOnlyList<RoleLimitDto>? Limits = null,
    bool IsAccountOwner = false,
    string? ModuleKey = null,
    bool IsExternal = false,
    bool RequiresTrustedDevice = false,
    IReadOnlyList<DutyConflictDto>? Warnings = null);

/// <param name="MaxDiscountPercent">Older clients: sets or clears the discount limit when <paramref name="Limits"/> is not sent.</param>
/// <param name="Denies">Explicit denies: they win over any allow the holder gets from another role.</param>
/// <param name="Limits">When sent, replaces every limit of the role.</param>
public sealed record SaveRoleRequest(
    string NameAr,
    string NameEn,
    string? DescriptionAr,
    string? DescriptionEn,
    bool RequiresTwoFactor,
    decimal? MaxDiscountPercent,
    IReadOnlyList<string> Permissions,
    string? RowVersion = null,
    IReadOnlyList<string>? Denies = null,
    IReadOnlyList<RoleLimitDto>? Limits = null,
    bool? RequiresTrustedDevice = null);

public sealed record CopyRoleRequest(string NameAr, string NameEn, string? DescriptionAr = null, string? DescriptionEn = null);

public sealed record SetRoleLimitsRequest(IReadOnlyList<RoleLimitDto> Limits);

public sealed record PermissionResourceDto(string Key, string ModuleKey, string GroupAr, string GroupEn, string NameAr, string NameEn, IReadOnlyList<string> Actions,
    bool OwnerOnly = false);

public sealed record SensitivePermissionDto(string Key, string ModuleKey, string NameAr, string NameEn, bool ReadOnly = false, bool OwnerOnly = false);

public sealed record PermissionCatalogDto(IReadOnlyList<PermissionResourceDto> Resources, IReadOnlyList<SensitivePermissionDto> Sensitive,
    IReadOnlyList<string>? LimitKinds = null);

/// <summary>A predefined role against today's defaults (ADR 0012 §1, §4), for the role editor's matrix and its "reset to defaults" notice.</summary>
/// <param name="IsPredefined">False for a custom role and for the roles that hold everything: they have no default list to compare with.</param>
/// <param name="Permissions">Today's default grants of the role, for the modules that are on (the SPEC §4.1 matrix plus the modules' extras).</param>
/// <param name="Missing">Defaults the role does not hold now: removed by the tenant, held back by a deny, or a default the tenant never received.</param>
/// <param name="Extra">What the role allows beyond its defaults (added by the tenant).</param>
public sealed record RoleDefaultsDto(Guid RoleId, string? Key, bool IsPredefined, IReadOnlyList<string> Permissions, IReadOnlyList<string> Missing,
    IReadOnlyList<string> Extra);

/// <summary>Roles (P2): custom roles, copies of predefined ones, allows and denies, limits, and the conflict warnings they raise.</summary>
public sealed class RoleService(
    AccessDbContext access,
    PermissionCatalog catalog,
    IFeatureChecker features,
    PermissionVersions versions,
    ITenantContext tenant,
    DefaultGrantResolver defaults,
    IDutyConflicts conflicts,
    IAuditLogger audit,
    TimeProvider time)
{
    public async Task<PermissionCatalogDto> CatalogAsync(CancellationToken ct)
    {
        var enabled = await features.EnabledModulesAsync(ct);
        return new PermissionCatalogDto(
            catalog.Resources.Where(r => enabled.Contains(r.ModuleKey))
                .Select(r => new PermissionResourceDto(r.Key, r.ModuleKey, r.GroupAr, r.GroupEn, r.NameAr, r.NameEn,
                    r.Actions.Select(a => a.ToString().ToLowerInvariant()).ToList(), r.OwnerOnly)).ToList(),
            catalog.Sensitive.Where(s => enabled.Contains(s.ModuleKey))
                .Select(s => new SensitivePermissionDto(s.Key, s.ModuleKey, s.NameAr, s.NameEn, s.ReadOnly, s.OwnerOnly)).ToList(),
            RoleLimitKinds.All);
    }

    /// <summary>The tenant's roles; a package role shows only while its module is on.</summary>
    public async Task<IReadOnlyList<RoleDto>> ListAsync(CancellationToken ct)
    {
        var enabled = await features.EnabledModulesAsync(ct);
        var roles = await access.Roles.AsNoTracking().Include(r => r.Permissions).Include(r => r.Limits)
            .OrderByDescending(r => r.IsSystem).ThenBy(r => r.SortOrder).ThenBy(r => r.NameEn).ToListAsync(ct);
        var counts = await access.RoleAssignments.GroupBy(a => a.RoleId).Select(g => new { g.Key, Count = g.Count() }).ToDictionaryAsync(x => x.Key, x => x.Count, ct);
        return roles.Where(r => r.ModuleKey is null || enabled.Contains(r.ModuleKey)).Select(r => ToDto(r, counts.GetValueOrDefault(r.Id))).ToList();
    }

    public async Task<RoleDto> GetAsync(Guid id, CancellationToken ct)
    {
        var role = await access.Roles.AsNoTracking().Include(r => r.Permissions).Include(r => r.Limits).FirstOrDefaultAsync(r => r.Id == id, ct)
                   ?? throw ApiException.NotFound();
        return ToDto(role, await access.RoleAssignments.CountAsync(a => a.RoleId == id, ct), await WarningsAsync(role, ct));
    }

    public async Task<RoleDto> CreateAsync(SaveRoleRequest request, CancellationToken ct)
    {
        var role = new Role();
        Apply(role, request);
        access.Roles.Add(role);
        audit.Log(access, "RoleCreated", nameof(Role), role.Id.ToString(), $"Role \"{role.NameEn}\" created: {Describe(role)}");
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
        return ToDto(role, 0, await WarningsAsync(role, ct));
    }

    /// <summary>A new custom role starting from any role (SPEC §4.1: the company copies a predefined role and adjusts it).</summary>
    public async Task<RoleDto> CopyAsync(Guid id, CopyRoleRequest request, CancellationToken ct)
    {
        var source = await access.Roles.AsNoTracking().Include(r => r.Permissions).Include(r => r.Limits).FirstOrDefaultAsync(r => r.Id == id, ct)
                     ?? throw ApiException.NotFound();
        var copy = new Role
        {
            NameAr = request.NameAr.Trim(),
            NameEn = request.NameEn.Trim(),
            DescriptionAr = request.DescriptionAr ?? source.DescriptionAr,
            DescriptionEn = request.DescriptionEn ?? source.DescriptionEn,
            RequiresTwoFactor = source.RequiresTwoFactor,
            RequiresTrustedDevice = source.RequiresTrustedDevice,
            ModuleKey = source.ModuleKey,
        };
        // An "everything" role becomes its explicit list today; the owner-only permissions never leave the Account Owner role.
        var allows = source.GrantsAll ? catalog.AllExceptOwnerOnly : source.Permissions.Where(p => !p.IsDenied).Select(p => p.PermissionKey);
        var denies = source.IsAccountOwner ? [] : source.Permissions.Where(p => p.IsDenied).Select(p => p.PermissionKey);
        copy.Permissions.AddRange(allows.Where(k => catalog.Exists(k) && !catalog.IsOwnerOnly(k))
            .Select(k => new RolePermission { RoleId = copy.Id, PermissionKey = k }));
        copy.Permissions.AddRange(denies.Select(k => new RolePermission { RoleId = copy.Id, PermissionKey = k, IsDenied = true }));
        copy.Limits.AddRange((source.GrantsAll ? RoleLimitKinds.All.Select(k => new RoleLimit { Kind = k, Amount = null }) : source.Limits)
            .Select(l => new RoleLimit { RoleId = copy.Id, Kind = l.Kind, Amount = l.Amount }));
        access.Roles.Add(copy);
        audit.Log(access, "RoleCopied", nameof(Role), copy.Id.ToString(), $"Role \"{copy.NameEn}\" copied from \"{source.NameEn}\": {Describe(copy)}");
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
        return ToDto(copy, 0, await WarningsAsync(copy, ct));
    }

    /// <summary>Predefined roles can be renamed and re-permissioned; the Account Owner and General Manager roles always keep everything.</summary>
    public async Task<RoleDto> UpdateAsync(Guid id, SaveRoleRequest request, CancellationToken ct)
    {
        var role = await access.Roles.Include(r => r.Permissions).Include(r => r.Limits).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        if (role.GrantsAll && !request.RequiresTwoFactor)
        {
            throw ApiException.Conflict(IdentityErrorCodes.SystemRole);
        }

        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            access.Entry(role).Property(r => r.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        var before = Describe(role);
        Apply(role, request);
        audit.Log(access, "RoleChanged", nameof(Role), role.Id.ToString(), $"Role \"{role.NameEn}\": {before} => {Describe(role)}");
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
        return ToDto(role, await access.RoleAssignments.CountAsync(a => a.RoleId == id, ct), await WarningsAsync(role, ct));
    }

    public async Task<RoleDto> SetLimitsAsync(Guid id, IReadOnlyList<RoleLimitDto> limits, CancellationToken ct)
    {
        var role = await access.Roles.Include(r => r.Permissions).Include(r => r.Limits).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        var before = DescribeLimits(role);
        ApplyLimits(role, limits);
        audit.Log(access, "RoleLimitsChanged", nameof(Role), role.Id.ToString(), $"Limits of \"{role.NameEn}\": {before} => {DescribeLimits(role)}");
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
        return ToDto(role, await access.RoleAssignments.CountAsync(a => a.RoleId == id, ct), await WarningsAsync(role, ct));
    }

    /// <summary>
    /// Today's default grants of a predefined role, with what it misses and what it holds beyond them, for the modules that are on.
    /// A custom role, the Account Owner and the "everything" roles answer <c>IsPredefined = false</c> and empty lists.
    /// </summary>
    public async Task<RoleDefaultsDto> DefaultsAsync(Guid id, CancellationToken ct)
    {
        var role = await access.Roles.AsNoTracking().Include(r => r.Permissions).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        if (!role.IsSystem || role.Key is null || role.GrantsAll || role.IsAccountOwner)
        {
            return new RoleDefaultsDto(role.Id, role.Key, false, [], [], []);
        }

        var enabled = await features.EnabledModulesAsync(ct);
        bool Shown(string key) => catalog.ModuleOf(key) is { } module && enabled.Contains(module);
        var wanted = defaults.For(role.Key).Where(Shown).ToHashSet(StringComparer.Ordinal);
        var allows = role.Permissions.Where(p => !p.IsDenied).Select(p => p.PermissionKey).Where(Shown).ToHashSet(StringComparer.Ordinal);
        return new RoleDefaultsDto(role.Id, role.Key, true, wanted.Order(StringComparer.Ordinal).ToList(),
            wanted.Except(allows).Order(StringComparer.Ordinal).ToList(), allows.Except(wanted).Order(StringComparer.Ordinal).ToList());
    }

    /// <summary>Gives a predefined role exactly its current default grants again (the SPEC §4.1 matrix), dropping its denies.</summary>
    public async Task<RoleDto> ResetDefaultsAsync(Guid id, CancellationToken ct)
    {
        var role = await access.Roles.Include(r => r.Permissions).Include(r => r.Limits).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        if (!role.IsSystem || role.Key is null)
        {
            throw ApiException.Conflict("NOT_A_PREDEFINED_ROLE");
        }

        var before = Describe(role);
        if (!role.GrantsAll)
        {
            var wanted = defaults.For(role.Key);
            role.Permissions.RemoveAll(p => p.IsDenied || !wanted.Contains(p.PermissionKey));
            foreach (var key in wanted.Where(k => role.Permissions.All(p => p.PermissionKey != k)))
            {
                role.Permissions.Add(new RolePermission { RoleId = role.Id, PermissionKey = key });
            }

            var known = await access.KnownRoleGrants.Where(k => k.RoleKey == role.Key).Select(k => k.PermissionKey).ToListAsync(ct);
            access.KnownRoleGrants.AddRange(wanted.Except(known).Select(k => new KnownRoleGrant { RoleKey = role.Key, PermissionKey = k, AddedAt = time.GetUtcNow() }));
        }
        else
        {
            role.Permissions.RemoveAll(_ => true);
        }

        audit.Log(access, "RoleReset", nameof(Role), role.Id.ToString(), $"Role \"{role.NameEn}\" reset to its defaults: {before} => {Describe(role)}");
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
        return ToDto(role, await access.RoleAssignments.CountAsync(a => a.RoleId == id, ct), await WarningsAsync(role, ct));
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
        audit.Log(access, "RoleDeleted", nameof(Role), role.Id.ToString(), $"Role \"{role.NameEn}\" deleted");
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
    }

    private void Apply(Role role, SaveRoleRequest r)
    {
        var requested = r.Permissions.Concat(r.Denies ?? []).ToList();
        var unknown = requested.FirstOrDefault(p => !catalog.Exists(p));
        if (unknown is not null)
        {
            throw ApiException.BadRequest(IdentityErrorCodes.UnknownPermission, details: new { permission = unknown });
        }

        role.NameAr = r.NameAr.Trim();
        role.NameEn = r.NameEn.Trim();
        role.DescriptionAr = r.DescriptionAr;
        role.DescriptionEn = r.DescriptionEn;
        role.RequiresTwoFactor = r.RequiresTwoFactor;
        role.RequiresTrustedDevice = r.RequiresTrustedDevice ?? role.RequiresTrustedDevice;
        if (r.Limits is not null)
        {
            ApplyLimits(role, r.Limits);
        }
        else
        {
            ApplyLimits(role, [.. role.Limits.Where(l => l.Kind != RoleLimitKinds.Discount).Select(l => new RoleLimitDto(l.Kind, l.Amount)),
                .. r.MaxDiscountPercent is { } discount ? [new RoleLimitDto(RoleLimitKinds.Discount, discount)] : Array.Empty<RoleLimitDto>()]);
        }

        if (role.IsAccountOwner)
        {
            return; // The Account Owner holds everything, always: no allows to store and no denies to honour.
        }

        if (!role.IsAccountOwner && requested.FirstOrDefault(catalog.IsOwnerOnly) is { } ownerOnly)
        {
            throw ApiException.BadRequest(IdentityErrorCodes.OwnerOnlyPermission, details: new { permission = ownerOnly });
        }

        var denies = (r.Denies ?? []).Distinct().ToHashSet(StringComparer.Ordinal);
        // "Everything" roles keep their everything; only denies are stored for them.
        var allows = role.GrantsAll ? [] : r.Permissions.Distinct().Where(p => !denies.Contains(p)).ToHashSet(StringComparer.Ordinal);
        role.Permissions.RemoveAll(p => p.IsDenied ? !denies.Contains(p.PermissionKey) : !allows.Contains(p.PermissionKey));
        foreach (var key in allows.Where(k => role.Permissions.All(p => p.PermissionKey != k)))
        {
            role.Permissions.Add(new RolePermission { RoleId = role.Id, PermissionKey = key });
        }

        foreach (var key in denies.Where(k => role.Permissions.All(p => p.PermissionKey != k)))
        {
            role.Permissions.Add(new RolePermission { RoleId = role.Id, PermissionKey = key, IsDenied = true });
        }
    }

    private static void ApplyLimits(Role role, IReadOnlyList<RoleLimitDto> limits)
    {
        foreach (var limit in limits)
        {
            if (!RoleLimitKinds.All.Contains(limit.Kind))
            {
                throw ApiException.BadRequest(IdentityErrorCodes.UnknownLimit, details: new { kind = limit.Kind });
            }

            if (limit.Amount is < 0 || (limit.Kind == RoleLimitKinds.Discount && limit.Amount is > 100))
            {
                throw ApiException.Validation("limits", "OUT_OF_RANGE");
            }
        }

        var wanted = limits.GroupBy(l => l.Kind).ToDictionary(g => g.Key, g => g.Last().Amount);
        role.Limits.RemoveAll(l => !wanted.ContainsKey(l.Kind));
        foreach (var (kind, amount) in wanted)
        {
            if (role.Limits.FirstOrDefault(l => l.Kind == kind) is { } existing)
            {
                existing.Amount = amount;
            }
            else
            {
                role.Limits.Add(new RoleLimit { RoleId = role.Id, Kind = kind, Amount = amount });
            }
        }
    }

    /// <summary>The conflict rules the role's own grants break (a warning, never a block).</summary>
    private async Task<IReadOnlyList<DutyConflictDto>> WarningsAsync(Role role, CancellationToken ct)
    {
        if (role.IsAccountOwner)
        {
            return [];
        }

        var held = role.GrantsAll
            ? catalog.AllExceptOwnerOnly.ToHashSet(StringComparer.Ordinal)
            : role.Permissions.Where(p => !p.IsDenied).Select(p => p.PermissionKey).ToHashSet(StringComparer.Ordinal);
        held.ExceptWith(role.Permissions.Where(p => p.IsDenied).Select(p => p.PermissionKey));
        return (await conflicts.ForPermissionsAsync(held, ct)).Select(DutyConflictDto.From).ToList();
    }

    private static string Describe(Role r) =>
        $"allows [{string.Join(", ", r.Permissions.Where(p => !p.IsDenied).Select(p => p.PermissionKey).Order())}]"
        + $" denies [{string.Join(", ", r.Permissions.Where(p => p.IsDenied).Select(p => p.PermissionKey).Order())}] limits {DescribeLimits(r)}";

    internal static string DescribeLimits(Role r) =>
        r.Limits.Count == 0 ? "none" : string.Join(", ", r.Limits.OrderBy(l => l.Kind).Select(l => $"{l.Kind}={l.Amount?.ToString("0.##") ?? "unlimited"}"));

    private static RoleDto ToDto(Role r, int members, IReadOnlyList<DutyConflictDto>? warnings = null) => new(r.Id, r.Key, r.NameAr, r.NameEn, r.DescriptionAr,
        r.DescriptionEn, r.IsSystem, r.GrantsAll, r.RequiresTwoFactor, r.MaxDiscountPercent,
        r.Permissions.Where(p => !p.IsDenied).Select(p => p.PermissionKey).OrderBy(p => p).ToList(), members, Convert.ToBase64String(r.RowVersion),
        r.Permissions.Where(p => p.IsDenied).Select(p => p.PermissionKey).OrderBy(p => p).ToList(),
        r.Limits.OrderBy(l => l.Kind).Select(l => new RoleLimitDto(l.Kind, l.Amount)).ToList(),
        r.IsAccountOwner, r.ModuleKey, r.IsExternal, r.RequiresTrustedDevice, warnings ?? []);
}

/// <summary>
/// Brings the tenant's predefined roles up to date, at sign-up and at every start-up (idempotent):
/// <list type="number">
/// <item>creates the registered roles that are missing (the 12 core roles, package and external roles), never touching custom roles;</item>
/// <item>gives each predefined role the default grants it has not received before (<see cref="KnownRoleGrant"/>), never removing
/// anything, so a grant the tenant removed or a deny it added survives every upgrade;</item>
/// <item>makes sure the tenant has an Account Owner (the first user of an existing tenant), the seeded conflict rule and its settings row.</item>
/// </list>
/// </summary>
internal sealed class AccessSeeder(
    PermissionCatalog catalog,
    DefaultGrantResolver defaults,
    IEnumerable<RoleDefinition> definitions,
    PermissionVersions versions,
    TimeProvider time) : ITenantSeeder
{
    /// <summary>The planned purchase-order permission (P11 registers it); the rule stays dormant until then.</summary>
    public const string PurchaseOrderCreate = "pu.orders.create";
    public const string VendorPaymentPost = "tr.payments.post";
    public const string PurchaseOrderVsPaymentRule = "purchase-order-vs-vendor-payment";

    public int Order => 20;

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var access = services.GetRequiredService<AccessDbContext>();
        var now = time.GetUtcNow();
        var roles = await access.Roles.Include(r => r.Permissions).Include(r => r.Limits).Where(r => r.Key != null).ToListAsync(ct);
        var existingTenant = roles.Count > 0;
        var created = new HashSet<string>(StringComparer.Ordinal);
        foreach (var definition in definitions)
        {
            var role = roles.FirstOrDefault(r => r.Key == definition.Key);
            if (role is null)
            {
                role = new Role
                {
                    Key = definition.Key, NameAr = definition.NameAr, NameEn = definition.NameEn, DescriptionAr = definition.DescriptionAr,
                    DescriptionEn = definition.DescriptionEn, IsSystem = true, GrantsAll = SystemRoles.GrantsAll(definition.Key),
                    RequiresTwoFactor = definition.RequiresTwoFactor,
                };
                foreach (var (kind, amount) in DefaultLimits(definition.Key))
                {
                    role.Limits.Add(new RoleLimit { RoleId = role.Id, Kind = kind, Amount = amount });
                }

                access.Roles.Add(role);
                roles.Add(role);
                created.Add(definition.Key);
            }

            role.ModuleKey = definition.ModuleKey;
            role.IsExternal = definition.IsExternal;
            role.SortOrder = definition.SortOrder;
        }

        // Default grants reach a predefined role once. An existing tenant upgrading to this mechanism treats the defaults of the
        // permissions it already knew as received (its built roles keep exactly what they have); new permissions and new roles get theirs.
        var known = (await access.KnownRoleGrants.Select(k => new { k.RoleKey, k.PermissionKey }).ToListAsync(ct))
            .Select(k => (k.RoleKey, k.PermissionKey)).ToHashSet();
        var knownPermissions = (await access.KnownPermissions.Select(k => k.PermissionKey).ToListAsync(ct)).ToHashSet(StringComparer.Ordinal);
        var bootstrap = existingTenant && known.Count == 0;
        foreach (var role in roles.Where(r => r.IsSystem && r.Key is not null))
        {
            foreach (var key in defaults.For(role.Key!))
            {
                if (known.Contains((role.Key!, key)))
                {
                    continue;
                }

                var alreadyHandled = bootstrap && !created.Contains(role.Key!) && knownPermissions.Contains(key);
                if (!alreadyHandled && !role.GrantsAll && role.Permissions.All(p => p.PermissionKey != key))
                {
                    role.Permissions.Add(new RolePermission { RoleId = role.Id, PermissionKey = key });
                }

                known.Add((role.Key!, key));
                access.KnownRoleGrants.Add(new KnownRoleGrant { RoleKey = role.Key!, PermissionKey = key, AddedAt = now });
            }
        }

        access.KnownPermissions.AddRange(catalog.AllKeys.Except(knownPermissions).Select(k => new KnownPermission { PermissionKey = k, AddedAt = now }));

        var owner = roles.First(r => r.Key == SystemRoles.AccountOwner);
        if (!await access.Users.AnyAsync(u => u.UserId == context.OwnerUserId, ct) && !await access.Users.AnyAsync(ct))
        {
            access.Users.Add(new TenantUser
            {
                UserId = context.OwnerUserId,
                DisplayName = context.OwnerName,
                Email = context.OwnerEmail,
                IsOwner = true,
                JoinedAt = now,
            });
            access.RoleAssignments.Add(new RoleAssignment { UserId = context.OwnerUserId, RoleId = owner.Id });
            access.UserScopes.Add(new UserScope { UserId = context.OwnerUserId, AllBranches = true });
        }
        else
        {
            await EnsureAccountOwnerAsync(access, owner, services, ct);
        }

        if (!await access.ConflictRules.AnyAsync(r => r.Key == PurchaseOrderVsPaymentRule, ct))
        {
            access.ConflictRules.Add(new RoleConflictRule
            {
                Key = PurchaseOrderVsPaymentRule,
                PermissionA = PurchaseOrderCreate,
                PermissionB = VendorPaymentPost,
                NameAr = "اللي يعمل أمر الشراء مايدفعش للمورد",
                NameEn = "Whoever creates a purchase order does not pay the vendor",
                IsSystem = true,
            });
        }

        if (!await access.Settings.AnyAsync(ct))
        {
            access.Settings.Add(new AccessSettings());
        }

        await access.SaveChangesAsync(ct);
        versions.Bump(context.Tenant.Id);
    }

    /// <summary>
    /// The Account Owner migration (SPEC §4.1): a tenant built before the role existed makes its owner (the user who signed up, else the
    /// earliest active member) the Account Owner. Idempotent: nothing happens once someone holds the role. The owner keeps their other roles.
    /// </summary>
    private static async Task EnsureAccountOwnerAsync(AccessDbContext access, Role owner, IServiceProvider services, CancellationToken ct)
    {
        if (await access.RoleAssignments.AnyAsync(a => a.RoleId == owner.Id, ct) || access.RoleAssignments.Local.Any(a => a.RoleId == owner.Id))
        {
            return;
        }

        var first = await access.Users.Where(u => u.IsOwner).OrderBy(u => u.JoinedAt).FirstOrDefaultAsync(ct)
                    ?? await access.Users.Where(u => u.IsActive && u.Kind == nameof(MembershipKind.Member)).OrderBy(u => u.JoinedAt).FirstOrDefaultAsync(ct);
        if (first is null)
        {
            return;
        }

        access.RoleAssignments.Add(new RoleAssignment { UserId = first.UserId, RoleId = owner.Id });
        if (!first.IsOwner)
        {
            first.IsOwner = true;
            var tenantId = services.GetRequiredService<ITenantContext>().Tenant.Id;
            await services.GetRequiredService<IdentityDbContext>().Memberships.Where(m => m.TenantId == tenantId && m.UserId == first.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(m => m.IsOwner, true), ct);
        }
    }

    /// <summary>The limits a new predefined role starts with: amounts depend on the company, so only "explicitly unlimited" is seeded.</summary>
    private static IEnumerable<(string Kind, decimal? Amount)> DefaultLimits(string roleKey) => roleKey switch
    {
        // The finance manager approves payments and closes the books: unlimited, so holding another limited role never narrows them.
        SystemRoles.FinanceManager => [(RoleLimitKinds.Approval, null), (RoleLimitKinds.CashPayout, null)],
        _ => [],
    };
}
