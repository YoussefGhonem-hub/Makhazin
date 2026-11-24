namespace Makhazin.Modules.Identity.Contracts;

public sealed record NewUser(string DisplayName, string Email, string? Phone, string Password, string Locale = "ar");

public sealed record UserSummary(Guid Id, string DisplayName, string Email, string? Phone, bool IsActive);

/// <summary>Global user accounts (catalog database).</summary>
public interface IUserAccounts
{
    /// <summary>Creates an active account. Fails with EMAIL_TAKEN, PHONE_TAKEN or the password rule codes.</summary>
    Task<Guid> CreateAsync(NewUser user, CancellationToken ct = default);

    Task<UserSummary?> FindAsync(Guid userId, CancellationToken ct = default);

    Task<IReadOnlyDictionary<Guid, UserSummary>> FindManyAsync(IEnumerable<Guid> userIds, CancellationToken ct = default);
}

/// <summary>Who belongs to which tenant.</summary>
public interface ITenantMemberships
{
    /// <summary>Makes <paramref name="userId"/> the owner of a new tenant (catalog side only).</summary>
    Task AddOwnerAsync(Guid tenantId, Guid userId, CancellationToken ct = default);

    /// <summary>Active members that count towards the plan's user limit (external accountants and support do not).</summary>
    Task<int> CountBillableAsync(Guid tenantId, CancellationToken ct = default);

    Task<DateTimeOffset?> LastActivityAsync(Guid tenantId, CancellationToken ct = default);

    Task<bool> IsOwnerAsync(Guid tenantId, Guid userId, CancellationToken ct = default);

    Task<IReadOnlyList<Guid>> ActiveMemberIdsAsync(Guid tenantId, CancellationToken ct = default);
}

public sealed record AuthTokens(
    string AccessToken,
    DateTimeOffset AccessTokenExpiresAt,
    string RefreshToken,
    DateTimeOffset RefreshTokenExpiresAt,
    Guid? TenantId);

/// <param name="ExpiresAt">Ends the session earlier than usual (a support session ends with the owner's consent).</param>
/// <param name="SupportCanWrite">A support session the owner allowed to change data (support is read-only by default).</param>
/// <param name="TrustedDeviceId">The tenant's trusted device the session is opened on (the cashier device restriction).</param>
public sealed record SessionRequest(string? DeviceName = null, bool Support = false, DateTimeOffset? ExpiresAt = null, bool SupportCanWrite = false,
    Guid? TrustedDeviceId = null);

/// <summary>Starts a session and issues its tokens (used by sign-up and by platform support access).</summary>
public interface ITokenIssuer
{
    Task<AuthTokens> IssueAsync(Guid userId, Guid? tenantId, SessionRequest request, CancellationToken ct = default);

    /// <summary>Ends every open support session in a tenant (the owner withdrew consent).</summary>
    Task RevokeSupportSessionsAsync(Guid tenantId, CancellationToken ct = default);
}

/// <summary>Tenant-side user directory (display names for audit, approvals, chatter).</summary>
public interface ITenantUserDirectory
{
    Task<IReadOnlyDictionary<Guid, string>> DisplayNamesAsync(IEnumerable<Guid> userIds, CancellationToken ct = default);

    /// <summary>Active users of the current tenant that hold <paramref name="roleId"/>, the earliest to join first.</summary>
    Task<IReadOnlyList<Guid>> UsersInRoleAsync(Guid roleId, CancellationToken ct = default);

    /// <summary>The id of the current tenant's predefined role <paramref name="roleKey"/> (<c>SystemRoles</c>, a package role), or null when it has none.</summary>
    Task<Guid?> RoleIdAsync(string roleKey, CancellationToken ct = default);

    Task<bool> IsActiveAsync(Guid userId, CancellationToken ct = default);

    /// <summary>The current tenant's first account owner (the earliest to join among the active holders of the Account Owner role).</summary>
    Task<Guid?> OwnerIdAsync(CancellationToken ct = default);

    /// <summary>Every active account owner of the current tenant, earliest first.</summary>
    Task<IReadOnlyList<Guid>> OwnerIdsAsync(CancellationToken ct = default);

    /// <summary>Whether <paramref name="userId"/> may act on <paramref name="branchId"/> (data scope).</summary>
    Task<bool> CanAccessBranchAsync(Guid userId, Guid branchId, CancellationToken ct = default);

    Task<IReadOnlyList<UserLookup>> SearchAsync(string? term, int take, CancellationToken ct = default);

    /// <summary>The roles <paramref name="userId"/> holds in the current tenant.</summary>
    Task<IReadOnlyList<Guid>> RoleIdsOfAsync(Guid userId, CancellationToken ct = default);

    /// <summary>
    /// Active users of the current tenant who hold <paramref name="permissionKey"/>: the owner, holders of the
    /// General Manager role and of any role that grants it (alert recipients, for example the overdue-invoice alert).
    /// </summary>
    Task<IReadOnlyList<Guid>> UsersWithPermissionAsync(string permissionKey, CancellationToken ct = default);
}

public sealed record UserLookup(Guid Id, string DisplayName, string Email);

/// <summary>The current user's data scope in the current tenant (SPEC §4.1).</summary>
public sealed record DataScope(bool AllBranches, IReadOnlySet<Guid> BranchIds, bool OwnCustomersOnly)
{
    public static readonly DataScope Everything = new(true, new HashSet<Guid>(), false);

    public bool Allows(Guid? branchId) => AllBranches || branchId is null || BranchIds.Contains(branchId.Value);
}

public interface IDataScopeProvider
{
    Task<DataScope> GetAsync(CancellationToken ct = default);
}

/// <summary>
/// A user's effective financial limits (SPEC §4.1 "حدود مالية لكل دور"): null means no limit. Amounts are in the company's base
/// currency, the discount in percent. With several roles the most permissive applies, and a limit binds only when one of the
/// user's roles sets it; account owners, General Manager holders and the system are unlimited.
/// </summary>
public sealed record UserLimits(decimal? MaxDiscountPercent, decimal? ApprovalLimit, decimal? CashPayoutLimit)
{
    public static readonly UserLimits Unlimited = new(null, null, null);

    /// <summary>P12: a line or document discount the user may give without "discount above limit" or an approval.</summary>
    public bool AllowsDiscount(decimal percent) => MaxDiscountPercent is not { } max || percent <= max;

    /// <summary>P3: an approval step the user may approve.</summary>
    public bool AllowsApproval(decimal amountBase) => ApprovalLimit is not { } max || amountBase <= max;

    /// <summary>P7: a cash payment from a box the user may make.</summary>
    public bool AllowsCashPayout(decimal amountBase) => CashPayoutLimit is not { } max || amountBase <= max;
}

/// <summary>Role limits for the modules that enforce them: discounts (P12), approvals (P3), cash payouts (P7).</summary>
public interface IRoleLimits
{
    Task<UserLimits> ForUserAsync(Guid userId, CancellationToken ct = default);

    /// <summary>The signed-in user's limits; unlimited for the system (jobs).</summary>
    Task<UserLimits> ForCurrentUserAsync(CancellationToken ct = default);
}

/// <summary>Effective permissions of any member of the current tenant (the current user's own go through <c>IPermissionChecker</c>).</summary>
public interface IUserPermissions
{
    /// <summary>The union of the user's roles' allows, minus every explicit deny (account owners hold everything).</summary>
    Task<IReadOnlySet<string>> EffectiveAsync(Guid userId, CancellationToken ct = default);

    Task<bool> HasAsync(Guid userId, string permissionKey, CancellationToken ct = default);
}

/// <summary>One segregation-of-duties rule a user (or a role) breaks: they hold both permissions.</summary>
public sealed record DutyConflict(Guid RuleId, string NameAr, string NameEn, string PermissionA, string PermissionB);

/// <summary>
/// Segregation of duties (SPEC §4.1). Assigning conflicting roles only warns; a module that must refuse an action (P11: the person
/// who created a purchase order does not pay its vendor) asks here and decides at the document.
/// </summary>
public interface IDutyConflicts
{
    /// <summary>The active rules the user's effective permissions break (none for the owner or a holder of the Account Owner role).</summary>
    Task<IReadOnlyList<DutyConflict>> ForUserAsync(Guid userId, CancellationToken ct = default);

    /// <summary>The active rules a set of permissions breaks (a role's grants, or a planned assignment).</summary>
    Task<IReadOnlyList<DutyConflict>> ForPermissionsAsync(IReadOnlySet<string> permissionKeys, CancellationToken ct = default);
}

/// <summary>A device registered for a branch (the cashier device restriction).</summary>
public sealed record TrustedDeviceInfo(Guid Id, Guid BranchId, string Name);

/// <summary>For P13 POS: the trusted device the current session runs on, and whether a user is held to trusted devices.</summary>
public interface ITrustedDevices
{
    /// <summary>The device the current session was opened on, or null (signed in without a device key).</summary>
    Task<TrustedDeviceInfo?> CurrentAsync(CancellationToken ct = default);

    /// <summary>Whether <paramref name="userId"/> may sign in only on trusted devices (their override, else any of their roles).</summary>
    Task<bool> IsRestrictedAsync(Guid userId, CancellationToken ct = default);
}

public static class IdentityErrorCodes
{
    public const string EmailTaken = "EMAIL_TAKEN";
    public const string PhoneTaken = "PHONE_TAKEN";
    public const string InvalidCredentials = "INVALID_CREDENTIALS";
    public const string AccountLocked = "ACCOUNT_LOCKED";
    public const string AccountDisabled = "ACCOUNT_DISABLED";
    public const string NotAMember = "NOT_A_MEMBER";
    public const string MembershipDisabled = "MEMBERSHIP_DISABLED";
    public const string InvalidChallenge = "INVALID_CHALLENGE";
    public const string InvalidCode = "INVALID_CODE";
    public const string TwoFactorSetupRequired = "TWO_FACTOR_SETUP_REQUIRED";
    public const string InvalidRefreshToken = "INVALID_REFRESH_TOKEN";
    public const string SessionRevoked = "SESSION_REVOKED";
    public const string InvalidToken = "INVALID_TOKEN";
    public const string InvitationNotFound = "INVITATION_NOT_FOUND";
    public const string InvitationExpired = "INVITATION_EXPIRED";
    public const string UserLimitReached = "USER_LIMIT_REACHED";
    public const string AlreadyMember = "ALREADY_MEMBER";
    public const string OwnerProtected = "OWNER_PROTECTED";
    public const string SystemRole = "SYSTEM_ROLE";
    public const string RoleInUse = "ROLE_IN_USE";
    public const string UnknownPermission = "UNKNOWN_PERMISSION";
    public const string WrongPassword = "WRONG_PASSWORD";
    public const string PasswordTooWeak = "PASSWORD_TOO_WEAK";

    /// <summary>The last active account owner cannot lose the role or be disabled.</summary>
    public const string LastAccountOwner = "LAST_ACCOUNT_OWNER";

    /// <summary>A permission only the Account Owner role may hold.</summary>
    public const string OwnerOnlyPermission = "OWNER_ONLY_PERMISSION";

    /// <summary>A package role whose module is switched off.</summary>
    public const string RoleModuleDisabled = "ROLE_MODULE_DISABLED";

    /// <summary>Sign-in or refresh from a device that is not a trusted device of the user's branches (403).</summary>
    public const string DeviceNotTrusted = "DEVICE_NOT_TRUSTED";

    /// <summary>The session was idle longer than the tenant's idle period (401).</summary>
    public const string SessionIdle = "SESSION_IDLE";

    public const string UnknownLimit = "UNKNOWN_LIMIT";
}
