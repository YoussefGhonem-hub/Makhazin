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
public sealed record SessionRequest(string? DeviceName = null, bool Support = false, DateTimeOffset? ExpiresAt = null);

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

    /// <summary>Active users of the current tenant that hold <paramref name="roleId"/>.</summary>
    Task<IReadOnlyList<Guid>> UsersInRoleAsync(Guid roleId, CancellationToken ct = default);

    Task<bool> IsActiveAsync(Guid userId, CancellationToken ct = default);

    /// <summary>The current tenant's owner.</summary>
    Task<Guid?> OwnerIdAsync(CancellationToken ct = default);

    /// <summary>Whether <paramref name="userId"/> may act on <paramref name="branchId"/> (data scope).</summary>
    Task<bool> CanAccessBranchAsync(Guid userId, Guid branchId, CancellationToken ct = default);

    Task<IReadOnlyList<UserLookup>> SearchAsync(string? term, int take, CancellationToken ct = default);

    /// <summary>The roles <paramref name="userId"/> holds in the current tenant.</summary>
    Task<IReadOnlyList<Guid>> RoleIdsOfAsync(Guid userId, CancellationToken ct = default);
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
}
