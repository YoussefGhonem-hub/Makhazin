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

public sealed record InvitationDto(Guid Id, string Email, string? DisplayName, IReadOnlyList<Guid> RoleIds, bool AllBranches, IReadOnlyList<Guid> BranchIds,
    bool OwnCustomersOnly, DateTimeOffset CreatedAt, DateTimeOffset ExpiresAt, string InvitedByName);

public sealed record PublicInvitationDto(string TenantName, string Email, string? DisplayName, string InvitedByName, bool HasAccount, DateTimeOffset ExpiresAt);

public sealed record AcceptInvitationRequest(string Password, string? DisplayName, string? Phone);

public sealed record ScopeDto(bool AllBranches, IReadOnlyList<Guid> BranchIds, bool OwnCustomersOnly);

public sealed record MemberDto(Guid UserId, string DisplayName, string Email, string? Phone, bool IsOwner, bool IsActive, string Kind,
    DateTimeOffset JoinedAt, IReadOnlyList<Guid> RoleIds, ScopeDto Scope);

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
        var now = time.GetUtcNow();
        await EnsureSeatAvailableAsync(tenantId, countPendingFor: address, ct);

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
        return await ToDtoAsync(invitation, ct);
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

        await EnsureSeatAvailableAsync(invitation.TenantId, countPendingFor: invitation.Email, ct);
        var now = time.GetUtcNow();

        // Tenant side first: it is idempotent, so a failure before the catalog commit can simply be retried.
        await using (var scope = await tenantScopes.CreateAsync(invitation.TenantId, user.Id, ct))
        {
            var tenantAccess = scope.ServiceProvider.GetRequiredService<AccessDbContext>();
            var mirror = await tenantAccess.Users.FirstOrDefaultAsync(u => u.UserId == user.Id, ct);
            if (mirror is null)
            {
                tenantAccess.Users.Add(new TenantUser { UserId = user.Id, DisplayName = user.DisplayName, Email = user.Email!, Phone = user.PhoneNumber, JoinedAt = now });
            }
            else
            {
                mirror.IsActive = true;
                mirror.DisplayName = user.DisplayName;
            }

            var validRoles = await tenantAccess.Roles.Where(r => invitation.RoleIds.Contains(r.Id)).Select(r => r.Id).ToListAsync(ct);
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
            db.Memberships.Add(new Membership { TenantId = invitation.TenantId, UserId = user.Id, JoinedAt = now, InvitedBy = invitation.InvitedBy });
        }
        else
        {
            membership.Status = MembershipStatus.Active;
            membership.DisabledAt = null;
        }

        invitation.AcceptedAt = now;
        invitation.AcceptedUserId = user.Id;
        await db.SaveChangesAsync(ct);
        versions.Bump(invitation.TenantId);
    }

    public async Task SetRolesAsync(Guid userId, IReadOnlyList<Guid> roleIds, CancellationToken ct)
    {
        await RequireMemberAsync(userId, ct);
        await ValidateRolesAndBranchesAsync(roleIds, true, null, ct);
        access.RoleAssignments.RemoveRange(await access.RoleAssignments.Where(a => a.UserId == userId).ToListAsync(ct));
        access.RoleAssignments.AddRange(roleIds.Distinct().Select(r => new RoleAssignment { UserId = userId, RoleId = r }));
        await access.SaveChangesAsync(ct);
        versions.Bump(tenant.Tenant.Id);
    }

    public async Task SetScopeAsync(Guid userId, ScopeDto request, CancellationToken ct)
    {
        await RequireMemberAsync(userId, ct);
        await ValidateRolesAndBranchesAsync([], request.AllBranches, request.BranchIds, ct);
        var scope = await access.UserScopes.FirstOrDefaultAsync(s => s.UserId == userId, ct);
        if (scope is null)
        {
            access.UserScopes.Add(scope = new UserScope { UserId = userId });
        }

        scope.AllBranches = request.AllBranches;
        scope.BranchIds = request.AllBranches ? [] : request.BranchIds.Distinct().ToList();
        scope.OwnCustomersOnly = request.OwnCustomersOnly;
        await access.SaveChangesAsync(ct);
    }

    /// <summary>Disables a member in this tenant and signs them out of it. The owner and yourself are protected.</summary>
    public async Task SetActiveAsync(Guid userId, bool active, CancellationToken ct)
    {
        var tenantId = tenant.Tenant.Id;
        var member = await RequireMemberAsync(userId, ct);
        if (member.IsOwner || userId == currentUser.UserId)
        {
            throw ApiException.Conflict(IdentityErrorCodes.OwnerProtected);
        }

        var membership = await db.Memberships.FirstAsync(m => m.TenantId == tenantId && m.UserId == userId, ct);
        if (active && membership.Status != MembershipStatus.Active)
        {
            await EnsureSeatAvailableAsync(tenantId, countPendingFor: null, ct);
        }

        membership.Status = active ? MembershipStatus.Active : MembershipStatus.Disabled;
        membership.DisabledAt = active ? null : time.GetUtcNow();
        member.IsActive = active;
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

    private async Task ValidateRolesAndBranchesAsync(IReadOnlyList<Guid> roleIds, bool allBranches, IReadOnlyList<Guid>? branchIds, CancellationToken ct)
    {
        var distinct = roleIds.Distinct().ToList();
        if (await access.Roles.CountAsync(r => distinct.Contains(r.Id), ct) != distinct.Count)
        {
            throw ApiException.Validation("roleIds", "UNKNOWN_ROLE");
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
            scope is null ? new ScopeDto(true, [], false) : new ScopeDto(scope.AllBranches, scope.BranchIds, scope.OwnCustomersOnly));
    }
}
