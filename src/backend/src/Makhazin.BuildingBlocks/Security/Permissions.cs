using Makhazin.BuildingBlocks.Modules;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace Makhazin.BuildingBlocks.Security;

/// <summary>The actions of the permission matrix (SPEC §4.1).</summary>
public enum PermissionAction
{
    View,
    Create,
    Edit,
    Approve,
    Post,
    Cancel,
    Print,
    Export,
}

/// <summary>
/// One row of the permission matrix: a screen or resource with the actions it supports.
/// Its permission keys are <c>{Key}.{action}</c>, for example <c>org.branches.create</c>.
/// </summary>
/// <param name="OwnerOnly">
/// Only the account owner holds it (SPEC §4.1: subscription and billing, managing the owners, support access): no other role
/// may include it, and the General Manager's "everything" leaves it out.
/// </param>
public sealed record PermissionResource(
    string Key,
    string ModuleKey,
    string GroupAr,
    string GroupEn,
    string NameAr,
    string NameEn,
    IReadOnlyList<PermissionAction> Actions,
    bool OwnerOnly = false)
{
    public string KeyFor(PermissionAction action) => Permissions.Key(Key, action);
}

/// <summary>A permission outside the matrix (SPEC §4.1 sensitive permissions), such as <c>sensitive.viewCost</c>.</summary>
/// <param name="ReadOnly">It only shows something (view cost, view balances): read-only holders (support, the auditor) may have it.</param>
public sealed record SensitivePermission(string Key, string ModuleKey, string NameAr, string NameEn, bool ReadOnly = false, bool OwnerOnly = false);

public static class Permissions
{
    public static string Key(string resource, PermissionAction action) => $"{resource}.{action.ToString().ToLowerInvariant()}";

    public static readonly PermissionAction[] Crud = [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Export];

    public static readonly PermissionAction[] AllDocumentActions = Enum.GetValues<PermissionAction>();

    /// <summary>The actions that only read: a read-only session (support by default) or role (the auditor) has no others.</summary>
    public static readonly PermissionAction[] ReadActions = [PermissionAction.View, PermissionAction.Print, PermissionAction.Export];

    /// <summary>The sensitive permissions of SPEC §4.1. Modules that use them check these keys.</summary>
    public static class Sensitive
    {
        public const string ViewCost = "sensitive.viewCost";
        public const string EditPrice = "sensitive.editPrice";
        public const string DiscountAboveLimit = "sensitive.discountAboveLimit";
        public const string SellNegativeStock = "sensitive.sellNegativeStock";
        public const string ExceedCreditLimit = "sensitive.exceedCreditLimit";
        public const string PostClosedPeriod = "sensitive.postClosedPeriod";

        /// <summary>Purchase prices (a vendor's last price, purchase documents' prices). Hidden like cost, in screens, reports and exports.</summary>
        public const string ViewPurchasePrice = "sensitive.viewPurchasePrice";

        /// <summary>Margins and profit (price minus cost). Hidden like cost, in screens, reports and exports.</summary>
        public const string ViewMargin = "sensitive.viewMargin";
    }

    /// <summary>
    /// The account owner's own permissions (SPEC §4.1) that have no screen yet. The phase that builds them registers them,
    /// owner-only: inviting the external accountant (P16) and asking for a data restore (SPEC §4.9).
    /// </summary>
    public static class Owner
    {
        public const string InviteExternalAccountant = "owner.externalAccountant";
        public const string RequestDataRestore = "owner.dataRestore";
    }

    public static IServiceCollection AddPermissions(this IServiceCollection services, params PermissionResource[] resources)
    {
        foreach (var resource in resources)
        {
            services.AddSingleton(resource);
        }

        return services;
    }

    public static IServiceCollection AddSensitivePermissions(this IServiceCollection services, params SensitivePermission[] permissions)
    {
        foreach (var permission in permissions)
        {
            services.AddSingleton(permission);
        }

        return services;
    }
}

/// <summary>Every permission the installed modules declare.</summary>
public sealed class PermissionCatalog
{
    private readonly Dictionary<string, string> _moduleByKey = new(StringComparer.Ordinal);
    private readonly HashSet<string> _ownerOnly = new(StringComparer.Ordinal);
    private readonly HashSet<string> _readOnly = new(StringComparer.Ordinal);
    private readonly HashSet<string> _sensitive = new(StringComparer.Ordinal);

    public PermissionCatalog(IEnumerable<PermissionResource> resources, IEnumerable<SensitivePermission> sensitive)
    {
        Resources = resources.ToList();
        Sensitive = sensitive.ToList();
        foreach (var resource in Resources)
        {
            foreach (var action in resource.Actions)
            {
                var key = resource.KeyFor(action);
                _moduleByKey[key] = resource.ModuleKey;
                if (resource.OwnerOnly)
                {
                    _ownerOnly.Add(key);
                }

                if (Permissions.ReadActions.Contains(action))
                {
                    _readOnly.Add(key);
                }
            }
        }

        foreach (var permission in Sensitive)
        {
            _moduleByKey[permission.Key] = permission.ModuleKey;
            _sensitive.Add(permission.Key);
            if (permission.OwnerOnly)
            {
                _ownerOnly.Add(permission.Key);
            }

            if (permission.ReadOnly)
            {
                _readOnly.Add(permission.Key);
            }
        }

        AllExceptOwnerOnly = _moduleByKey.Keys.Where(k => !_ownerOnly.Contains(k)).ToHashSet(StringComparer.Ordinal);
    }

    public IReadOnlyList<PermissionResource> Resources { get; }
    public IReadOnlyList<SensitivePermission> Sensitive { get; }

    public IEnumerable<string> AllKeys => _moduleByKey.Keys;

    /// <summary>What the General Manager's "everything" covers.</summary>
    public IReadOnlySet<string> AllExceptOwnerOnly { get; }

    /// <summary>Permissions only the account owner holds.</summary>
    public IReadOnlySet<string> OwnerOnlyKeys => _ownerOnly;

    /// <summary>Permissions that only read (view, print, export, and the "view" sensitive permissions).</summary>
    public IReadOnlySet<string> ReadOnlyKeys => _readOnly;

    public bool Exists(string key) => _moduleByKey.ContainsKey(key);

    public bool IsOwnerOnly(string key) => _ownerOnly.Contains(key);

    public bool IsReadOnly(string key) => _readOnly.Contains(key);

    public bool IsSensitive(string key) => _sensitive.Contains(key);

    public string? ModuleOf(string key) => _moduleByKey.GetValueOrDefault(key);
}

/// <summary>The current user's effective permissions in the current tenant. Implemented by the Identity module.</summary>
public interface IPermissionChecker
{
    ValueTask<bool> HasAsync(string permissionKey, CancellationToken ct = default);

    ValueTask<IReadOnlySet<string>> GetAsync(CancellationToken ct = default);

    /// <summary>Throws 403 <c>PERMISSION_DENIED</c> without the permission.</summary>
    async ValueTask DemandAsync(string permissionKey, CancellationToken ct = default)
    {
        if (!await HasAsync(permissionKey, ct))
        {
            throw new ApiException(403, ErrorCodes.PermissionDenied, details: new { permission = permissionKey });
        }
    }
}

/// <summary>
/// Requires a permission in the current tenant, for example <c>[HasPermission("org.branches", PermissionAction.Create)]</c>.
/// The resource's module must also be enabled for the tenant.
/// </summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method, AllowMultiple = true)]
public sealed class HasPermissionAttribute : AuthorizeAttribute
{
    public const string Prefix = "perm:";

    public HasPermissionAttribute(string resource, PermissionAction action) => Policy = Prefix + Permissions.Key(resource, action);

    public HasPermissionAttribute(string permissionKey) => Policy = Prefix + permissionKey;
}

/// <summary>Requires a tenant in the token, with no particular permission (for example /api/me).</summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class TenantMemberAttribute : AuthorizeAttribute
{
    public const string PolicyName = "tenant-member";

    public TenantMemberAttribute() => Policy = PolicyName;
}

/// <summary>Platform administrators only (the internal console).</summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class PlatformAdminAttribute : AuthorizeAttribute
{
    public const string PolicyName = "platform-admin";

    public PlatformAdminAttribute() => Policy = PolicyName;
}

/// <summary>
/// Makhazin staff holding one of the platform roles (P1, SPEC §4.1), for example
/// <c>[PlatformRole(PlatformRoles.Admin, PlatformRoles.Billing)]</c>. Platform accounts are separate from tenant users.
/// </summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class PlatformRoleAttribute : AuthorizeAttribute
{
    public const string Prefix = "platform-role:";

    public PlatformRoleAttribute(params string[] roles) => Policy = Prefix + string.Join(',', roles);
}

/// <summary>The roles of Makhazin's own staff (SPEC §4.1 "أدوار المنصة"). Two-factor sign-in is mandatory for all of them.</summary>
public static class PlatformRoles
{
    /// <summary>Tenants, subscriptions, plans and prices, activation and suspension, global settings. Enters a tenant only through a support grant.</summary>
    public const string Admin = "admin";

    /// <summary>Enters a tenant with the owner's consent, for a set period, read-only unless the owner allowed changes; every action is logged.</summary>
    public const string Support = "support";

    /// <summary>Subscription invoices, collection and refunds; no access to tenant data.</summary>
    public const string Billing = "billing";

    /// <summary>Accounting firms and resellers (P16): sees only counts and subscription status.</summary>
    public const string Partners = "partners";

    public static readonly string[] All = [Admin, Support, Billing, Partners];
}

public sealed class PlatformRoleRequirement(IReadOnlyList<string> roles) : IAuthorizationRequirement
{
    public IReadOnlyList<string> Roles { get; } = roles;
}

public sealed class PlatformRoleHandler(ICurrentUser user) : AuthorizationHandler<PlatformRoleRequirement>
{
    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, PlatformRoleRequirement requirement)
    {
        if (requirement.Roles.Any(user.PlatformRoles.Contains))
        {
            context.Succeed(requirement);
        }
        else
        {
            context.Fail(new CodedFailure(this, ErrorCodes.Forbidden));
        }

        return Task.CompletedTask;
    }
}

public sealed class PermissionRequirement(string permissionKey) : IAuthorizationRequirement
{
    public string PermissionKey { get; } = permissionKey;
}

public sealed class TenantMemberRequirement : IAuthorizationRequirement;

/// <summary>A failure reason that carries the error code the client sees.</summary>
public sealed class CodedFailure(IAuthorizationHandler handler, string code, object? details = null)
    : AuthorizationFailureReason(handler, code)
{
    public string Code { get; } = code;
    public object? Details { get; } = details;
}

public sealed class PermissionPolicyProvider(IOptions<AuthorizationOptions> options) : DefaultAuthorizationPolicyProvider(options)
{
    public override async Task<AuthorizationPolicy?> GetPolicyAsync(string policyName)
    {
        if (policyName.StartsWith(HasPermissionAttribute.Prefix, StringComparison.Ordinal))
        {
            return new AuthorizationPolicyBuilder()
                .RequireAuthenticatedUser()
                .AddRequirements(new TenantMemberRequirement(), new PermissionRequirement(policyName[HasPermissionAttribute.Prefix.Length..]))
                .Build();
        }

        if (policyName.StartsWith(PlatformRoleAttribute.Prefix, StringComparison.Ordinal))
        {
            return new AuthorizationPolicyBuilder()
                .RequireAuthenticatedUser()
                .AddRequirements(new PlatformRoleRequirement(policyName[PlatformRoleAttribute.Prefix.Length..].Split(',', StringSplitOptions.RemoveEmptyEntries)))
                .Build();
        }

        return await base.GetPolicyAsync(policyName);
    }
}

public sealed class TenantMemberHandler(ICurrentUser user) : AuthorizationHandler<TenantMemberRequirement>
{
    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, TenantMemberRequirement requirement)
    {
        if (user.TenantId is null)
        {
            context.Fail(new CodedFailure(this, ErrorCodes.TenantRequired));
        }
        else
        {
            context.Succeed(requirement);
        }

        return Task.CompletedTask;
    }
}

public sealed class PermissionHandler(
    IPermissionChecker permissions,
    IFeatureChecker features,
    PermissionCatalog catalog) : AuthorizationHandler<PermissionRequirement>
{
    protected override async Task HandleRequirementAsync(AuthorizationHandlerContext context, PermissionRequirement requirement)
    {
        var module = catalog.ModuleOf(requirement.PermissionKey);
        if (module is null)
        {
            context.Fail(new CodedFailure(this, ErrorCodes.PermissionDenied, new { permission = requirement.PermissionKey }));
            return;
        }

        if (!await features.IsEnabledAsync(module))
        {
            context.Fail(new CodedFailure(this, ErrorCodes.ModuleDisabled, new { module }));
            return;
        }

        if (!await permissions.HasAsync(requirement.PermissionKey))
        {
            context.Fail(new CodedFailure(this, ErrorCodes.PermissionDenied, new { permission = requirement.PermissionKey }));
            return;
        }

        context.Succeed(requirement);
    }
}

public sealed class PlatformAdminHandler(ICurrentUser user) : AuthorizationHandler<PlatformAdminRequirement>
{
    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, PlatformAdminRequirement requirement)
    {
        if (user.IsPlatformAdmin)
        {
            context.Succeed(requirement);
        }
        else
        {
            context.Fail(new CodedFailure(this, ErrorCodes.Forbidden));
        }

        return Task.CompletedTask;
    }
}

public sealed class PlatformAdminRequirement : IAuthorizationRequirement;
