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

    /// <summary>Makhazin staff with access to the platform console (kept in step with <see cref="PlatformRoles"/> holding "admin").</summary>
    public bool IsPlatformAdmin { get; set; }

    /// <summary>
    /// The platform roles of a Makhazin staff account (P1: admin, support, billing, partners). Staff accounts are separate from
    /// tenant users, and two-factor sign-in is mandatory for every one of them.
    /// </summary>
    public List<string> PlatformRoles { get; set; } = [];

    public bool IsPlatformStaff => IsPlatformAdmin || PlatformRoles.Count > 0;

    /// <summary>The platform roles in force (an admin flagged before the roles existed is an admin).</summary>
    public IReadOnlyList<string> EffectivePlatformRoles =>
        IsPlatformAdmin && !PlatformRoles.Contains(Makhazin.BuildingBlocks.Security.PlatformRoles.Admin)
            ? [.. PlatformRoles, Makhazin.BuildingBlocks.Security.PlatformRoles.Admin]
            : PlatformRoles;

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

    /// <summary>A user whose roles are all external roles (portal users, the property owner). Not counted in the plan's user limit.</summary>
    External,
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

    /// <summary>A support session the owner allowed to change data; otherwise support is read-only.</summary>
    public bool SupportCanWrite { get; set; }

    /// <summary>The tenant's trusted device the session was opened on (cashier device restriction, P2/P13).</summary>
    public Guid? TrustedDeviceId { get; set; }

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

    /// <summary>
    /// The Account Owner and General Manager roles: every permission, including modules added later. Only the Account Owner
    /// role also holds the owner-only permissions (subscription and billing, managing owners, support access).
    /// </summary>
    public bool GrantsAll { get; set; }

    /// <summary>Holders must use two-factor sign-in (SPEC §4.1: mandatory for managers).</summary>
    public bool RequiresTwoFactor { get; set; }

    /// <summary>A package role: shown and in force only while this module is on for the tenant.</summary>
    public string? ModuleKey { get; set; }

    /// <summary>An external role (portal users, the external accountant, the property owner): holders are not counted as plan users.</summary>
    public bool IsExternal { get; set; }

    /// <summary>Holders sign in only on a trusted device of their branches (the cashier device restriction).</summary>
    public bool RequiresTrustedDevice { get; set; }

    public int SortOrder { get; set; } = 100;

    /// <summary>Allows and explicit denies (<see cref="RolePermission.IsDenied"/>).</summary>
    public List<RolePermission> Permissions { get; set; } = [];

    /// <summary>The role's financial limits (SPEC §4.1 "حدود مالية لكل دور").</summary>
    public List<RoleLimit> Limits { get; set; } = [];

    /// <summary>The discount limit (kept for clients written before <see cref="Limits"/>).</summary>
    public decimal? MaxDiscountPercent => Limits.FirstOrDefault(l => l.Kind == RoleLimitKinds.Discount)?.Amount;

    public bool IsAccountOwner => Key == Makhazin.BuildingBlocks.Security.SystemRoles.AccountOwner;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>A permission of a role: an allow, or an explicit deny that wins over any allow the user gets from another role.</summary>
public sealed class RolePermission
{
    public Guid RoleId { get; set; }
    public string PermissionKey { get; set; } = "";
    public bool IsDenied { get; set; }
}

/// <summary>A user's role (the <c>UserRole</c> of PHASES P2): a user holds any number of roles.</summary>
public sealed class RoleAssignment
{
    public Guid UserId { get; set; }
    public Guid RoleId { get; set; }
}

/// <summary>The kinds of <see cref="RoleLimit"/>.</summary>
public static class RoleLimitKinds
{
    /// <summary>The largest discount in percent a holder may give without approval (enforced by sales, P12).</summary>
    public const string Discount = "discount";

    /// <summary>The largest amount, in the company's base currency, a holder may approve (enforced by the P3 approval engine).</summary>
    public const string Approval = "approval";

    /// <summary>The largest cash payment, in base currency, a holder may make from a cash box (enforced by the treasury, P7).</summary>
    public const string CashPayout = "cashPayout";

    public static readonly string[] All = [Discount, Approval, CashPayout];
}

/// <summary>
/// One financial limit of a role. No row: the role sets no limit of this kind. A row with a null <see cref="Amount"/>: the role
/// is explicitly unlimited. With several roles the most permissive applies; a limit binds only when one of the user's roles sets it.
/// </summary>
public sealed class RoleLimit
{
    public Guid RoleId { get; set; }
    public string Kind { get; set; } = "";
    public decimal? Amount { get; set; }
}

/// <summary>
/// Segregation of duties (SPEC §4.1): two permissions one person should not hold together, such as creating a purchase order and
/// paying the vendor. Holding both gives a warning (on the role, on the user, in the access review), never a block. A rule may
/// name a permission a later phase registers (<c>pu.orders.create</c> until P11): it stays dormant until the key exists.
/// </summary>
public sealed class RoleConflictRule : Entity, IHasTimestamps
{
    /// <summary>Set for the seeded rules.</summary>
    public string? Key { get; set; }
    public string PermissionA { get; set; } = "";
    public string PermissionB { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public bool IsActive { get; set; } = true;
    public bool IsSystem { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>
/// A device registered for a branch by a manager (the cashier device restriction, used by P13 POS). The server issues the key
/// once; the device keeps it and sends it when signing in and refreshing. Revoking it ends the sessions opened on it.
/// </summary>
public sealed class TrustedDevice : Entity, IHasTimestamps
{
    public Guid BranchId { get; set; }
    public string Name { get; set; } = "";

    [AuditMask]
    public string KeyHash { get; set; } = "";
    public DateTimeOffset? RevokedAt { get; set; }
    public Guid? RevokedBy { get; set; }
    public DateTimeOffset? LastUsedAt { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public bool IsActive => RevokedAt is null;
}

/// <summary>The tenant's security settings (one row).</summary>
public sealed class AccessSettings : IHasTimestamps
{
    public const int SingletonId = 1;

    public int Id { get; set; } = SingletonId;

    /// <summary>Signs a session out after this many idle minutes (SPEC §4.1 "خروج تلقائي بعد مدة خمول"); null = never.</summary>
    public int? IdleTimeoutMinutes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>
/// A default grant this tenant's predefined role already received once. A default reaches a role only once, so a grant the
/// tenant removed stays removed, and a grant added to the defaults later (a new module, a revised matrix) still arrives.
/// </summary>
[NotAudited]
public sealed class KnownRoleGrant
{
    public string RoleKey { get; set; } = "";
    public string PermissionKey { get; set; } = "";
    public DateTimeOffset AddedAt { get; set; }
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
    /// <summary>Holds the Account Owner role (kept in step with the role assignment and the catalog membership).</summary>
    public bool IsOwner { get; set; }
    public bool IsActive { get; set; } = true;
    public string Kind { get; set; } = nameof(MembershipKind.Member);
    public DateTimeOffset JoinedAt { get; set; }

    /// <summary>The device restriction for this user: null follows their roles, true or false overrides them.</summary>
    public bool? RequiresTrustedDevice { get; set; }
}

/// <summary>Permission keys this tenant has already seen, so new module permissions reach predefined roles once.</summary>
[NotAudited]
public sealed class KnownPermission
{
    public string PermissionKey { get; set; } = "";
    public DateTimeOffset AddedAt { get; set; }
}
