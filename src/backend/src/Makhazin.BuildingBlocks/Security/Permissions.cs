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
public sealed record PermissionResource(
    string Key,
    string ModuleKey,
    string GroupAr,
    string GroupEn,
    string NameAr,
    string NameEn,
    IReadOnlyList<PermissionAction> Actions)
{
    public string KeyFor(PermissionAction action) => Permissions.Key(Key, action);
}

/// <summary>A permission outside the matrix (SPEC §4.1 sensitive permissions), such as <c>sensitive.viewCost</c>.</summary>
public sealed record SensitivePermission(string Key, string ModuleKey, string NameAr, string NameEn);

public static class Permissions
{
    public static string Key(string resource, PermissionAction action) => $"{resource}.{action.ToString().ToLowerInvariant()}";

    public static readonly PermissionAction[] Crud = [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Export];

    public static readonly PermissionAction[] AllDocumentActions = Enum.GetValues<PermissionAction>();

    /// <summary>The sensitive permissions of SPEC §4.1. Modules that use them check these keys.</summary>
    public static class Sensitive
    {
        public const string ViewCost = "sensitive.viewCost";
        public const string EditPrice = "sensitive.editPrice";
        public const string DiscountAboveLimit = "sensitive.discountAboveLimit";
        public const string SellNegativeStock = "sensitive.sellNegativeStock";
        public const string ExceedCreditLimit = "sensitive.exceedCreditLimit";
        public const string PostClosedPeriod = "sensitive.postClosedPeriod";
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

    public PermissionCatalog(IEnumerable<PermissionResource> resources, IEnumerable<SensitivePermission> sensitive)
    {
        Resources = resources.ToList();
        Sensitive = sensitive.ToList();
        foreach (var resource in Resources)
        {
            foreach (var action in resource.Actions)
            {
                _moduleByKey[resource.KeyFor(action)] = resource.ModuleKey;
            }
        }

        foreach (var permission in Sensitive)
        {
            _moduleByKey[permission.Key] = permission.ModuleKey;
        }
    }

    public IReadOnlyList<PermissionResource> Resources { get; }
    public IReadOnlyList<SensitivePermission> Sensitive { get; }

    public IEnumerable<string> AllKeys => _moduleByKey.Keys;

    public bool Exists(string key) => _moduleByKey.ContainsKey(key);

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
