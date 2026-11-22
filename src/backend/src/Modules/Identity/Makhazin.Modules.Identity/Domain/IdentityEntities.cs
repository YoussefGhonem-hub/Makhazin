using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Identity;

namespace Makhazin.Modules.Identity.Domain;

// ------------------------------------------------------------------------------------------------
// Catalog database (identity schema): accounts are global, so one sign-in can reach several tenants.
// ------------------------------------------------------------------------------------------------

public enum UserStatus
{
    Active,
    Disabled,
}

public enum ThemeMode
{
    System,
    Light,
    Dark,
}

/// <summary>SPEC §14: Arabic digits (0-9) or Hindi digits, chosen per user.</summary>
public enum DigitStyle
{
    Western,
    ArabicIndic,
}

public sealed class User : IdentityUser<Guid>
{
    public User()
    {
        Id = NewId.Next();
        SecurityStamp = Guid.NewGuid().ToString("N");
    }

    public string DisplayName { get; set; } = "";
    public UserStatus Status { get; set; } = UserStatus.Active;
    public bool MustChangePassword { get; set; }
    public string Locale { get; set; } = "ar";
    public ThemeMode ThemeMode { get; set; } = ThemeMode.System;
    public DigitStyle DigitStyle { get; set; } = DigitStyle.Western;

    /// <summary>Makhazin staff with access to the platform console.</summary>
    public bool IsPlatformAdmin { get; set; }

    /// <summary>The tenant the user worked in last, picked by default at the next sign-in.</summary>
    public Guid? LastTenantId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? LastLoginAt { get; set; }
}

public enum MembershipKind
{
    Member,

    /// <summary>An accounting firm's user (P16). Not counted in the plan's user limit.</summary>
    ExternalAccountant,
}

public enum MembershipStatus
{
    Active,
    Disabled,
}

/// <summary>A user's place in a tenant (catalog side). Roles and scope live in the tenant database.</summary>
public sealed class Membership : Entity
{
    public Guid UserId { get; set; }
    public Guid TenantId { get; set; }
    public MembershipKind Kind { get; set; } = MembershipKind.Member;
    public MembershipStatus Status { get; set; } = MembershipStatus.Active;

    /// <summary>The tenant's owner: holds every permission and cannot be disabled or removed.</summary>
    public bool IsOwner { get; set; }
    public DateTimeOffset JoinedAt { get; set; }
    public Guid? InvitedBy { get; set; }
    public DateTimeOffset? DisabledAt { get; set; }
}

/// <summary>One signed-in device. Revoking it signs that device out within seconds.</summary>
[NotAudited]
public sealed class Session : Entity
{
    public Guid UserId { get; set; }
    public Guid? TenantId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset LastSeenAt { get; set; }

    /// <summary>Absolute end of the session, whatever the refreshes.</summary>
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    public string? RevokedReason { get; set; }
    public string? DeviceName { get; set; }
    public string? UserAgent { get; set; }
    public string? IpAddress { get; set; }

    /// <summary>A platform admin's support session (P1), entered with the owner's consent.</summary>
    public bool IsSupport { get; set; }

    public bool IsActiveAt(DateTimeOffset now) => RevokedAt is null && ExpiresAt > now;
}

/// <summary>Refresh tokens rotate on every use; a reused token revokes its whole session.</summary>
[NotAudited]
public sealed class RefreshToken : Entity
{
    public Guid SessionId { get; set; }
    public string TokenHash { get; set; } = "";
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? UsedAt { get; set; }
    public Guid? ReplacedById { get; set; }
}

public sealed class Invitation : Entity
{
    public Guid TenantId { get; set; }
    public string Email { get; set; } = "";
    public string? DisplayName { get; set; }
    public List<Guid> RoleIds { get; set; } = [];
    public bool AllBranches { get; set; } = true;
    public List<Guid> BranchIds { get; set; } = [];
    public bool OwnCustomersOnly { get; set; }
    [AuditMask]
    public string TokenHash { get; set; } = "";
    public Guid InvitedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? AcceptedAt { get; set; }
    public Guid? AcceptedUserId { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }

    public bool IsPendingAt(DateTimeOffset now) => AcceptedAt is null && RevokedAt is null && ExpiresAt > now;
}

// ------------------------------------------------------------------------------------------------
// Tenant database (access schema): roles, permissions and data scope.
// ------------------------------------------------------------------------------------------------

public sealed class Role : Entity, IHasTimestamps, IHasRowVersion, IBilingualName
{
    /// <summary>Set for the predefined roles (<see cref="Makhazin.BuildingBlocks.Security.SystemRoles"/>).</summary>
    public string? Key { get; set; }
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string? DescriptionAr { get; set; }
    public string? DescriptionEn { get; set; }
    public bool IsSystem { get; set; }

    /// <summary>The General Manager role: every permission, including modules added later.</summary>
    public bool GrantsAll { get; set; }

    /// <summary>Holders must use two-factor sign-in (SPEC §4.1: mandatory for managers).</summary>
    public bool RequiresTwoFactor { get; set; }

    /// <summary>The largest discount holders may give without approval (used by sales, P12).</summary>
    public decimal? MaxDiscountPercent { get; set; }
    public List<RolePermission> Permissions { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

public sealed class RolePermission
{
    public Guid RoleId { get; set; }
    public string PermissionKey { get; set; } = "";
}

public sealed class RoleAssignment
{
    public Guid UserId { get; set; }
    public Guid RoleId { get; set; }
}

/// <summary>What part of the tenant a user may see (SPEC §4.1 data scope).</summary>
public sealed class UserScope
{
    public Guid UserId { get; set; }
    public bool AllBranches { get; set; } = true;
    public List<Guid> BranchIds { get; set; } = [];

    /// <summary>Sales reps see only their own customers (applied by sales, P12).</summary>
    public bool OwnCustomersOnly { get; set; }
}

/// <summary>The tenant's copy of a member, for names in lists, approvals and the timeline.</summary>
public sealed class TenantUser
{
    public Guid UserId { get; set; }
    public string DisplayName { get; set; } = "";
    public string Email { get; set; } = "";
    public string? Phone { get; set; }
    public bool IsOwner { get; set; }
    public bool IsActive { get; set; } = true;
    public string Kind { get; set; } = nameof(MembershipKind.Member);
    public DateTimeOffset JoinedAt { get; set; }
}

/// <summary>Permission keys this tenant has already seen, so new module permissions reach predefined roles once.</summary>
[NotAudited]
public sealed class KnownPermission
{
    public string PermissionKey { get; set; } = "";
    public DateTimeOffset AddedAt { get; set; }
}
