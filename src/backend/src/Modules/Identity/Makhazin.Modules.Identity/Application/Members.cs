using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Platform.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Identity.Application;

public sealed record InviteRequest(string Email, string? DisplayName, IReadOnlyList<Guid> RoleIds, bool AllBranches, IReadOnlyList<Guid>? BranchIds, bool OwnCustomersOnly);

/// <param name="Warnings">Segregation-of-duties rules the invited roles break together (a warning, not a block).</param>
public sealed record InvitationDto(Guid Id, string Email, string? DisplayName, IReadOnlyList<Guid> RoleIds, bool AllBranches, IReadOnlyList<Guid> BranchIds,
    bool OwnCustomersOnly, DateTimeOffset CreatedAt, DateTimeOffset ExpiresAt, string InvitedByName, IReadOnlyList<DutyConflictDto>? Warnings = null);

public sealed record PublicInvitationDto(string TenantName, string Email, string? DisplayName, string InvitedByName, bool HasAccount, DateTimeOffset ExpiresAt);

public sealed record AcceptInvitationRequest(string Password, string? DisplayName, string? Phone);

public sealed record ScopeDto(bool AllBranches, IReadOnlyList<Guid> BranchIds, bool OwnCustomersOnly);

/// <param name="RequiresTrustedDevice">The user's own device restriction: null follows their roles.</param>
public sealed record MemberDto(Guid UserId, string DisplayName, string Email, string? Phone, bool IsOwner, bool IsActive, string Kind,
    DateTimeOffset JoinedAt, IReadOnlyList<Guid> RoleIds, ScopeDto Scope, bool? RequiresTrustedDevice = null);

/// <summary>The roles a user now holds, and the conflict rules they break together (a warning, never a block).</summary>
public sealed record UserRolesResult(Guid UserId, IReadOnlyList<Guid> RoleIds, IReadOnlyList<DutyConflictDto> Warnings);

/// <summary>Invitations, the tenant's member list, roles per member and data scope (P2).</summary>
public sealed class MemberService(
    IdentityDbContext db,
    AccessDbContext access,
    ITenantContext tenant,
    ICurrentUser currentUser,
    IPlanLimits limits,
    IOrganizationDirectory organization,
    IEmailSender email,
    ITenantStore tenants,
    ITenantScopeFactory tenantScopes,
    UserManager<User> users,
    IUserAccounts accounts,
    TokenService tokens,
    PermissionVersions versions,
    IPermissionChecker permissions,
    IFeatureChecker features,
    PermissionCatalog catalog,
    IDutyConflicts conflicts,
    IAuditLogger audit,
    IConfiguration configuration,
    TimeProvider time)
{
    private static readonly TimeSpan InvitationLifetime = TimeSpan.FromDays(7);

    public async Task<IReadOnlyList<MemberDto>> ListAsync(CancellationToken ct)
    {
        var members = await access.Users.AsNoTracking().OrderByDescending(u => u.IsOwner).ThenBy(u => u.DisplayName).ToListAsync(ct);
        var assignments = await access.RoleAssignments.AsNoTracking().ToListAsync(ct);
        var scopes = await access.UserScopes.AsNoTracking().ToDictionaryAsync(s => s.UserId, ct);
        return members.Select(m => ToDto(m, assignments, scopes)).ToList();
    }

    public async Task<MemberDto> GetAsync(Guid userId, CancellationToken ct)
    {
        var member = await access.Users.AsNoTracking().FirstOrDefaultAsync(u => u.UserId == userId, ct) ?? throw ApiException.NotFound();
        var assignments = await access.RoleAssignments.AsNoTracking().Where(a => a.UserId == userId).ToListAsync(ct);
        var scopes = await access.UserScopes.AsNoTracking().Where(s => s.UserId == userId).ToDictionaryAsync(s => s.UserId, ct);
        return ToDto(member, assignments, scopes);
    }

    public async Task<InvitationDto> InviteAsync(InviteRequest request, CancellationToken ct)
    {
        var tenantId = tenant.Tenant.Id;
        var address = request.Email.Trim().ToLowerInvariant();
        var existing = await users.FindByEmailAsync(address);
        if (existing is not null && await db.Memberships.AnyAsync(m => m.TenantId == tenantId && m.UserId == existing.Id && m.Status == MembershipStatus.Active, ct))
        {
            throw ApiException.Conflict(IdentityErrorCodes.AlreadyMember);
        }

        await ValidateRolesAndBranchesAsync(request.RoleIds, request.AllBranches, request.BranchIds, ct);
        var roles = await access.Roles.AsNoTracking().Where(r => request.RoleIds.Contains(r.Id)).ToListAsync(ct);
        if (roles.Any(r => r.IsAccountOwner))
        {
            await DemandOwnerManagementAsync(ct);
        }

        var now = time.GetUtcNow();
        // Users whose roles are all external (portal users, the property owner) do not take a seat of the plan.
        if (!IsExternalOnly(roles))
        {
            await EnsureSeatAvailableAsync(tenantId, countPendingFor: address, ct);
        }

        foreach (var old in await db.Invitations.Where(i => i.TenantId == tenantId && i.Email == address && i.AcceptedAt == null && i.RevokedAt == null).ToListAsync(ct))
        {
            old.RevokedAt = now;
        }

        var raw = Secrets.NewToken();
        var invitation = new Invitation
        {
            TenantId = tenantId,
            Email = address,
            DisplayName = request.DisplayName?.Trim(),
            RoleIds = request.RoleIds.Distinct().ToList(),
            AllBranches = request.AllBranches,
            BranchIds = request.AllBranches ? [] : (request.BranchIds ?? []).Distinct().ToList(),
            OwnCustomersOnly = request.OwnCustomersOnly,
            TokenHash = Secrets.Hash(raw),
            InvitedBy = currentUser.RequireUserId(),
            CreatedAt = now,
            ExpiresAt = now.Add(InvitationLifetime),
        };
        db.Invitations.Add(invitation);
        await db.SaveChangesAsync(ct);
        await SendInvitationAsync(invitation, raw, ct);
        return await ToDtoAsync(invitation, ct) with { Warnings = await WarningsForRolesAsync(invitation.RoleIds, ct) };
    }

    public async Task<IReadOnlyList<InvitationDto>> PendingAsync(CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var list = await db.Invitations.AsNoTracking()
            .Where(i => i.TenantId == tenant.Tenant.Id && i.AcceptedAt == null && i.RevokedAt == null && i.ExpiresAt > now)
            .OrderByDescending(i => i.CreatedAt).ToListAsync(ct);
        var names = await access.Users.AsNoTracking().ToDictionaryAsync(u => u.UserId, u => u.DisplayName, ct);
        return list.Select(i => ToDto(i, names.GetValueOrDefault(i.InvitedBy) ?? "")).ToList();
    }

    public async Task ResendAsync(Guid id, CancellationToken ct)
    {
        var invitation = await FindTenantInvitationAsync(id, ct);
        var raw = Secrets.NewToken();
        invitation.TokenHash = Secrets.Hash(raw);
        invitation.ExpiresAt = time.GetUtcNow().Add(InvitationLifetime);
        await db.SaveChangesAsync(ct);
        await SendInvitationAsync(invitation, raw, ct);
    }

    public async Task RevokeAsync(Guid id, CancellationToken ct)
    {
        var invitation = await FindTenantInvitationAsync(id, ct);
        invitation.RevokedAt = time.GetUtcNow();
        await db.SaveChangesAsync(ct);
    }

    public async Task<PublicInvitationDto> GetPublicAsync(string token, CancellationToken ct)
    {
        var invitation = await FindByTokenAsync(token, ct);
        var tenantInfo = await tenants.FindByIdAsync(invitation.TenantId, ct) ?? throw ApiException.NotFound(IdentityErrorCodes.InvitationNotFound);
        var inviter = await accounts.FindAsync(invitation.InvitedBy, ct);
        var hasAccount = await users.FindByEmailAsync(invitation.Email) is not null;
        return new PublicInvitationDto(tenantInfo.Name, invitation.Email, invitation.DisplayName, inviter?.DisplayName ?? "", hasAccount, invitation.ExpiresAt);
    }

    /// <summary>
    /// Accepts an invitation. A new person sets a name and password; someone who already has an
    /// account proves it with their password. They then sign in normally (2FA applies).
    /// </summary>
    public async Task AcceptAsync(string token, AcceptInvitationRequest request, CancellationToken ct)
    {
        var invitation = await FindByTokenAsync(token, ct);
        var user = await users.FindByEmailAsync(invitation.Email);
        if (user is null)
        {
            if (string.IsNullOrWhiteSpace(request.DisplayName ?? invitation.DisplayName))
            {
                throw ApiException.Validation("displayName", "REQUIRED");
            }

            var id = await accounts.CreateAsync(new NewUser((request.DisplayName ?? invitation.DisplayName)!, invitation.Email, request.Phone, request.Password), ct);
            user = (await users.FindByIdAsync(id.ToString()))!;
        }
        else if (!await users.CheckPasswordAsync(user, request.Password))
        {
            throw ApiException.BadRequest(IdentityErrorCodes.WrongPassword);
        }

        var now = time.GetUtcNow();
        bool externalOnly, owner;

        // Tenant side first: it is idempotent, so a failure before the catalog commit can simply be retried.
        await using (var scope = await tenantScopes.CreateAsync(invitation.TenantId, user.Id, ct))
        {
            var tenantAccess = scope.ServiceProvider.GetRequiredService<AccessDbContext>();
            var roles = await tenantAccess.Roles.Where(r => invitation.RoleIds.Contains(r.Id)).ToListAsync(ct);
            externalOnly = IsExternalOnly(roles);
            owner = roles.Any(r => r.IsAccountOwner);
            if (!externalOnly)
            {
                await EnsureSeatAvailableAsync(invitation.TenantId, countPendingFor: invitation.Email, ct);
            }

            var mirror = await tenantAccess.Users.FirstOrDefaultAsync(u => u.UserId == user.Id, ct);
            if (mirror is null)
            {
                tenantAccess.Users.Add(mirror = new TenantUser { UserId = user.Id, DisplayName = user.DisplayName, Email = user.Email!, Phone = user.PhoneNumber, JoinedAt = now });
            }
            else
            {
                mirror.IsActive = true;
                mirror.DisplayName = user.DisplayName;
            }

            mirror.IsOwner = owner;
            mirror.Kind = externalOnly ? nameof(MembershipKind.External) : nameof(MembershipKind.Member);
            var validRoles = roles.Select(r => r.Id).ToList();
            tenantAccess.RoleAssignments.RemoveRange(await tenantAccess.RoleAssignments.Where(a => a.UserId == user.Id).ToListAsync(ct));
            tenantAccess.RoleAssignments.AddRange(validRoles.Select(r => new RoleAssignment { UserId = user.Id, RoleId = r }));
            var scopeRow = await tenantAccess.UserScopes.FirstOrDefaultAsync(s => s.UserId == user.Id, ct);
            if (scopeRow is null)
            {
                tenantAccess.UserScopes.Add(scopeRow = new UserScope { UserId = user.Id });
            }

            scopeRow.AllBranches = invitation.AllBranches;
            scopeRow.BranchIds = invitation.BranchIds.ToList();
            scopeRow.OwnCustomersOnly = invitation.OwnCustomersOnly;
            await tenantAccess.SaveChangesAsync(ct);
        }

        var membership = await db.Memberships.FirstOrDefaultAsync(m => m.TenantId == invitation.TenantId && m.UserId == user.Id, ct);
        if (membership is null)
        {
            db.Memberships.Add(membership = new Membership { TenantId = invitation.TenantId, UserId = user.Id, JoinedAt = now, InvitedBy = invitation.InvitedBy });
        }
        else
        {
            membership.Status = MembershipStatus.Active;
            membership.DisabledAt = null;
        }

        membership.IsOwner = owner;
        if (membership.Kind != MembershipKind.ExternalAccountant)
        {
            membership.Kind = externalOnly ? MembershipKind.External : MembershipKind.Member;
        }

        invitation.AcceptedAt = now;
        invitation.AcceptedUserId = user.Id;
        await db.SaveChangesAsync(ct);
        versions.Bump(invitation.TenantId);
    }

    /// <summary>
    /// Replaces a user's roles (several roles add up; SPEC §4.1). Giving or taking the Account Owner role needs an account owner, and
    /// the last active account owner keeps it. Returns the conflict rules the new set of roles breaks, as warnings.
    /// </summary>
    public async Task<UserRolesResult> SetRolesAsync(Guid userId, IReadOnlyList<Guid> roleIds, CancellationToken ct)
    {
        var member = await RequireMemberAsync(userId, ct);
        var wanted = roleIds.Distinct().ToList();
        await ValidateRolesAndBranchesAsync(wanted, true, null, ct);
        var current = await access.RoleAssignments.Where(a => a.UserId == userId).ToListAsync(ct);
        var allRoles = await access.Roles.AsNoTracking().ToDictionaryAsync(r => r.Id, ct);
        var ownerRole = allRoles.Values.First(r => r.IsAccountOwner);
        var hadOwner = current.Any(a => a.RoleId == ownerRole.Id);
        var getsOwner = wanted.Contains(ownerRole.Id);
        // An account owner's roles, like the Account Owner role itself, are managed by account owners only.
        if (hadOwner != getsOwner || member.IsOwner)
        {
            await DemandOwnerManagementAsync(ct);
            if (hadOwner && !getsOwner)
            {
                await EnsureAnotherOwnerAsync(userId, ct);
            }
        }

        var before = Names(current.Select(a => a.RoleId), allRoles);
        access.RoleAssignments.RemoveRange(current.Where(a => !wanted.Contains(a.RoleId)));
        access.RoleAssignments.AddRange(wanted.Where(r => current.All(a => a.RoleId != r)).Select(r => new RoleAssignment { UserId = userId, RoleId = r }));
        member.IsOwner = getsOwner;
        var externalOnly = IsExternalOnly(wanted.Select(r => allRoles[r]).ToList());
        if (member.Kind != nameof(MembershipKind.ExternalAccountant))
        {
            member.Kind = externalOnly ? nameof(MembershipKind.External) : nameof(MembershipKind.Member);
        }

        var membership = await db.Memberships.FirstOrDefaultAsync(m => m.TenantId == tenant.Tenant.Id && m.UserId == userId, ct);
        if (membership is not null)
        {
            var becomesBillable = membership.Kind == MembershipKind.External && !externalOnly && membership.Status == MembershipStatus.Active;
            if (becomesBillable)
            {
                await EnsureSeatAvailableAsync(tenant.Tenant.Id, countPendingFor: null, ct);
            }

            membership.IsOwner = getsOwner;
            if (membership.Kind != MembershipKind.ExternalAccountant)
            {
                membership.Kind = externalOnly ? MembershipKind.External : MembershipKind.Member;
            }
        }

        audit.Log(access, "UserRolesChanged", nameof(TenantUser), userId.ToString(),
            $"Roles of {member.DisplayName} ({member.Email}): [{before}] => [{Names(wanted, allRoles)}]",
            new { before = current.Select(a => a.RoleId), after = wanted });
        await access.SaveChangesAsync(ct);
        await db.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
        return new UserRolesResult(userId, wanted, await WarningsForUserAsync(userId, ct));
    }

    public async Task<UserRolesResult> AddRoleAsync(Guid userId, Guid roleId, CancellationToken ct)
    {
        var current = await access.RoleAssignments.AsNoTracking().Where(a => a.UserId == userId).Select(a => a.RoleId).ToListAsync(ct);
        return await SetRolesAsync(userId, [.. current, roleId], ct);
    }

    public async Task<UserRolesResult> RemoveRoleAsync(Guid userId, Guid roleId, CancellationToken ct)
    {
        var current = await access.RoleAssignments.AsNoTracking().Where(a => a.UserId == userId).Select(a => a.RoleId).ToListAsync(ct);
        if (!current.Contains(roleId))
        {
            throw ApiException.NotFound();
        }

        return await SetRolesAsync(userId, current.Where(r => r != roleId).ToList(), ct);
    }

    /// <summary>The user's own device restriction: true or false overrides their roles, null follows them.</summary>
    public async Task<MemberDto> SetDeviceRestrictionAsync(Guid userId, bool? required, CancellationToken ct)
    {
        var member = await RequireMemberAsync(userId, ct);
        var before = member.RequiresTrustedDevice;
        member.RequiresTrustedDevice = required;
        audit.Log(access, "DeviceRestrictionChanged", nameof(TenantUser), userId.ToString(),
            $"Device restriction of {member.DisplayName}: {before?.ToString() ?? "roles"} => {required?.ToString() ?? "roles"}");
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
        return await GetAsync(userId, ct);
    }

    public async Task SetScopeAsync(Guid userId, ScopeDto request, CancellationToken ct)
    {
        var member = await RequireMemberAsync(userId, ct);
        await ValidateRolesAndBranchesAsync([], request.AllBranches, request.BranchIds, ct);
        var scope = await access.UserScopes.FirstOrDefaultAsync(s => s.UserId == userId, ct);
        if (scope is null)
        {
            access.UserScopes.Add(scope = new UserScope { UserId = userId });
        }

        var before = Describe(scope);
        scope.AllBranches = request.AllBranches;
        scope.BranchIds = request.AllBranches ? [] : request.BranchIds.Distinct().ToList();
        scope.OwnCustomersOnly = request.OwnCustomersOnly;
        audit.Log(access, "UserScopeChanged", nameof(UserScope), userId.ToString(), $"Scope of {member.DisplayName}: {before} => {Describe(scope)}");
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
    }

    /// <summary>
    /// Disables a member in this tenant and signs them out of it. Nobody disables themselves; only an account owner disables
    /// another account owner, and never the last active one.
    /// </summary>
    public async Task SetActiveAsync(Guid userId, bool active, CancellationToken ct)
    {
        var tenantId = tenant.Tenant.Id;
        var member = await RequireMemberAsync(userId, ct);
        if (userId == currentUser.UserId)
        {
            throw ApiException.Conflict(IdentityErrorCodes.OwnerProtected);
        }

        if (member.IsOwner)
        {
            if (!await permissions.HasAsync(Permissions.Key(IdentityModule.Owners, PermissionAction.Edit), ct))
            {
                throw ApiException.Conflict(IdentityErrorCodes.OwnerProtected);
            }

            if (!active)
            {
                await EnsureAnotherOwnerAsync(userId, ct);
            }
        }

        var membership = await db.Memberships.FirstAsync(m => m.TenantId == tenantId && m.UserId == userId, ct);
        // External users (only external roles) and external accountants take no seat of the plan.
        if (active && membership.Status != MembershipStatus.Active && membership.Kind == MembershipKind.Member)
        {
            await EnsureSeatAvailableAsync(tenantId, countPendingFor: null, ct);
        }

        membership.Status = active ? MembershipStatus.Active : MembershipStatus.Disabled;
        membership.DisabledAt = active ? null : time.GetUtcNow();
        member.IsActive = active;
        audit.Log(access, active ? "UserEnabled" : "UserDisabled", nameof(TenantUser), userId.ToString(), $"{member.DisplayName} ({member.Email}) {(active ? "enabled" : "disabled")}");
        await access.SaveChangesAsync(ct);
        await db.SaveChangesAsync(ct);
        if (!active)
        {
            await tokens.RevokeAllAsync(userId, "membership-disabled", null, ct, tenantId);
        }

        versions.Bump(tenantId);
    }

    private async Task<TenantUser> RequireMemberAsync(Guid userId, CancellationToken ct) =>
        await access.Users.FirstOrDefaultAsync(u => u.UserId == userId, ct) ?? throw ApiException.NotFound();

    /// <summary>Managing account owners is the owners' own permission (SPEC §4.1): 409 <c>OWNER_PROTECTED</c> for anyone else.</summary>
    private async Task DemandOwnerManagementAsync(CancellationToken ct)
    {
        if (!await permissions.HasAsync(Permissions.Key(IdentityModule.Owners, PermissionAction.Edit), ct))
        {
            throw ApiException.Conflict(IdentityErrorCodes.OwnerProtected);
        }
    }

    /// <summary>SPEC §4.1: at least one account owner per company; the last one cannot be removed, demoted or disabled.</summary>
    private async Task EnsureAnotherOwnerAsync(Guid leavingUserId, CancellationToken ct)
    {
        var ownerRoleId = await access.Roles.Where(r => r.Key == SystemRoles.AccountOwner).Select(r => r.Id).FirstAsync(ct);
        var others = await (from a in access.RoleAssignments
                            join u in access.Users on a.UserId equals u.UserId
                            where a.RoleId == ownerRoleId && u.IsActive && u.UserId != leavingUserId
                            select u.UserId).AnyAsync(ct);
        if (!others)
        {
            throw ApiException.Conflict(IdentityErrorCodes.LastAccountOwner);
        }
    }

    private static bool IsExternalOnly(IReadOnlyCollection<Role> roles) => roles.Count > 0 && roles.All(r => r.IsExternal);

    private static string Names(IEnumerable<Guid> roleIds, IReadOnlyDictionary<Guid, Role> roles) =>
        string.Join(", ", roleIds.Select(id => roles.TryGetValue(id, out var r) ? r.NameEn : id.ToString()).Order());

    private static string Describe(UserScope s) =>
        (s.AllBranches ? "all branches" : $"branches [{string.Join(", ", s.BranchIds)}]") + (s.OwnCustomersOnly ? ", own customers only" : "");

    private async Task<IReadOnlyList<DutyConflictDto>> WarningsForUserAsync(Guid userId, CancellationToken ct)
    {
        if ((await access.Users.AsNoTracking().FirstAsync(u => u.UserId == userId, ct)).IsOwner)
        {
            return [];
        }

        return (await conflicts.ForUserAsync(userId, ct)).Select(DutyConflictDto.From).ToList();
    }

    /// <summary>The conflicts a planned set of roles would raise (an invitation).</summary>
    private async Task<IReadOnlyList<DutyConflictDto>> WarningsForRolesAsync(IReadOnlyList<Guid> roleIds, CancellationToken ct)
    {
        var roles = await access.Roles.AsNoTracking().Include(r => r.Permissions).Include(r => r.Limits).Where(r => roleIds.Contains(r.Id)).ToListAsync(ct);
        if (roles.Any(r => r.IsAccountOwner))
        {
            return [];
        }

        var planned = new UserAccess(Guid.Empty, false, true, null, roles.Select(RoleAccess.From).ToList());
        var held = AccessRules.Effective(catalog, planned, await features.EnabledModulesAsync(ct));
        return (await conflicts.ForPermissionsAsync(held, ct)).Select(DutyConflictDto.From).ToList();
    }

    private async Task ValidateRolesAndBranchesAsync(IReadOnlyList<Guid> roleIds, bool allBranches, IReadOnlyList<Guid>? branchIds, CancellationToken ct)
    {
        var distinct = roleIds.Distinct().ToList();
        var roles = await access.Roles.AsNoTracking().Where(r => distinct.Contains(r.Id)).ToListAsync(ct);
        if (roles.Count != distinct.Count)
        {
            throw ApiException.Validation("roleIds", "UNKNOWN_ROLE");
        }

        var enabled = await features.EnabledModulesAsync(ct);
        if (roles.FirstOrDefault(r => r.ModuleKey is not null && !enabled.Contains(r.ModuleKey)) is { } off)
        {
            throw ApiException.BadRequest(IdentityErrorCodes.RoleModuleDisabled, details: new { roleId = off.Id, module = off.ModuleKey });
        }

        if (!allBranches)
        {
            var wanted = (branchIds ?? []).Distinct().ToList();
            if (wanted.Count == 0)
            {
                throw ApiException.Validation("branchIds", "REQUIRED");
            }

            var known = (await organization.ListBranchesAsync(ct)).Select(b => b.Id).ToHashSet();
            if (wanted.Any(b => !known.Contains(b)))
            {
                throw ApiException.Validation("branchIds", "UNKNOWN_BRANCH");
            }
        }
    }

    /// <summary>Billable members plus pending invitations may not exceed the plan's user limit.</summary>
    private async Task EnsureSeatAvailableAsync(Guid tenantId, string? countPendingFor, CancellationToken ct)
    {
        var limit = (await limits.GetAsync(tenantId, ct)).MaxUsers;
        var now = time.GetUtcNow();
        var used = await db.Memberships.CountAsync(m => m.TenantId == tenantId && m.Status == MembershipStatus.Active && m.Kind == MembershipKind.Member, ct);
        var pending = await db.Invitations.CountAsync(i => i.TenantId == tenantId && i.AcceptedAt == null && i.RevokedAt == null && i.ExpiresAt > now
                                                           && (countPendingFor == null || i.Email != countPendingFor), ct);
        if (used + pending >= limit)
        {
            throw ApiException.Conflict(IdentityErrorCodes.UserLimitReached, details: new { limit });
        }
    }

    private async Task<Invitation> FindTenantInvitationAsync(Guid id, CancellationToken ct) =>
        await db.Invitations.FirstOrDefaultAsync(i => i.Id == id && i.TenantId == tenant.Tenant.Id && i.AcceptedAt == null && i.RevokedAt == null, ct)
        ?? throw ApiException.NotFound(IdentityErrorCodes.InvitationNotFound);

    private async Task<Invitation> FindByTokenAsync(string token, CancellationToken ct)
    {
        var hash = Secrets.Hash(token);
        var invitation = await db.Invitations.FirstOrDefaultAsync(i => i.TokenHash == hash && i.AcceptedAt == null && i.RevokedAt == null, ct)
                         ?? throw ApiException.NotFound(IdentityErrorCodes.InvitationNotFound);
        if (invitation.ExpiresAt <= time.GetUtcNow())
        {
            throw new ApiException(410, IdentityErrorCodes.InvitationExpired);
        }

        return invitation;
    }

    private async Task SendInvitationAsync(Invitation invitation, string raw, CancellationToken ct)
    {
        var tenantInfo = await tenants.FindByIdAsync(invitation.TenantId, ct);
        var link = $"{(configuration["App:PublicUrl"] ?? "http://localhost:4200").TrimEnd('/')}/invite/{raw}";
        await email.SendAsync(IdentityEmails.Invitation(invitation.Email, tenantInfo?.Name ?? "", currentUser.DisplayName ?? "", link), ct);
    }

    private async Task<InvitationDto> ToDtoAsync(Invitation i, CancellationToken ct)
    {
        var inviter = await access.Users.AsNoTracking().Where(u => u.UserId == i.InvitedBy).Select(u => u.DisplayName).FirstOrDefaultAsync(ct);
        return ToDto(i, inviter ?? "");
    }

    private static InvitationDto ToDto(Invitation i, string inviter) =>
        new(i.Id, i.Email, i.DisplayName, i.RoleIds, i.AllBranches, i.BranchIds, i.OwnCustomersOnly, i.CreatedAt, i.ExpiresAt, inviter);

    private static MemberDto ToDto(TenantUser m, IEnumerable<RoleAssignment> assignments, IReadOnlyDictionary<Guid, UserScope> scopes)
    {
        var scope = scopes.GetValueOrDefault(m.UserId);
        return new MemberDto(m.UserId, m.DisplayName, m.Email, m.Phone, m.IsOwner, m.IsActive, m.Kind, m.JoinedAt,
            assignments.Where(a => a.UserId == m.UserId).Select(a => a.RoleId).ToList(),
            scope is null ? new ScopeDto(true, [], false) : new ScopeDto(scope.AllBranches, scope.BranchIds, scope.OwnCustomersOnly),
            m.RequiresTrustedDevice);
    }
}
