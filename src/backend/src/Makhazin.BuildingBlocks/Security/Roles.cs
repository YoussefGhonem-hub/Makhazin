using System.Text.Json.Serialization.Metadata;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.BuildingBlocks.Security;

/// <summary>
/// Keys of the 12 core roles of SPEC §4.1, seeded in every tenant. Tenants copy them or add their own roles on top;
/// package roles (one per sector module) are registered by the phase that builds their module (<see cref="RoleDefinition"/>).
/// </summary>
public static class SystemRoles
{
    /// <summary>Everything, plus subscription and billing, managing the account owners, support access and data restore. At least one per tenant.</summary>
    public const string AccountOwner = "account-owner";

    /// <summary>Every permission (including those of modules added later) except the account owner's own.</summary>
    public const string GeneralManager = "general-manager";
    public const string BranchManager = "branch-manager";
    public const string FinanceManager = "finance-manager";
    public const string Accountant = "accountant";
    public const string Treasurer = "treasurer";
    public const string SalesManager = "sales-manager";
    public const string SalesRep = "sales-rep";
    public const string Cashier = "cashier";
    public const string PurchasingOfficer = "purchasing-officer";
    public const string Storekeeper = "storekeeper";
    public const string Auditor = "auditor";

    /// <summary>The 12 core roles, in the order of the SPEC §4.1 table.</summary>
    public static readonly string[] All =
    [
        AccountOwner, GeneralManager, BranchManager, FinanceManager, Accountant, Treasurer,
        SalesManager, SalesRep, Cashier, PurchasingOfficer, Storekeeper, Auditor,
    ];

    /// <summary>The roles that hold every permission (no stored grants).</summary>
    public static bool GrantsAll(string? key) => key is AccountOwner or GeneralManager;
}

/// <summary>
/// A role the system seeds in every tenant (and adds to existing tenants at start-up). The Identity module registers the
/// 12 core roles; a sector module registers its package roles (<see cref="ModuleKey"/> set: the role shows only while the
/// module is on) and external roles (<see cref="IsExternal"/>: holders are not counted in the plan's user limit).
/// Default grants of a role come from <see cref="DefaultRoleGrants"/> and, for the core roles, from the SPEC §4.1 matrix.
/// </summary>
public sealed record RoleDefinition(
    string Key,
    string NameAr,
    string NameEn,
    string? DescriptionAr = null,
    string? DescriptionEn = null,
    bool RequiresTwoFactor = false,
    string? ModuleKey = null,
    bool IsExternal = false,
    int SortOrder = 100);

/// <summary>A permission a predefined role gets by default, on top of what the SPEC §4.1 matrix derives (see <see cref="AccessMatrix"/>).</summary>
public sealed record DefaultRoleGrant(string RoleKey, string PermissionKey);

/// <summary>A permission the matrix would derive for a role that the role must not get by default (a "without a permission" note of SPEC §4.1).</summary>
public sealed record DefaultGrantExclusion(string RoleKey, string PermissionKey);

public static class DefaultRoleGrants
{
    /// <summary>
    /// Extra default grants of a role (sensitive permissions, and screens the matrix does not reach). When a module adds a
    /// permission later, existing tenants' predefined roles receive it once; a removal by the tenant sticks.
    /// </summary>
    public static IServiceCollection AddDefaultRoleGrants(this IServiceCollection services, string roleKey, params string[] permissionKeys)
    {
        foreach (var key in permissionKeys)
        {
            services.AddSingleton(new DefaultRoleGrant(roleKey, key));
        }

        return services;
    }

    /// <summary>Keeps permissions the matrix would derive away from a role's defaults.</summary>
    public static IServiceCollection AddDefaultGrantExclusions(this IServiceCollection services, string roleKey, params string[] permissionKeys)
    {
        foreach (var key in permissionKeys)
        {
            services.AddSingleton(new DefaultGrantExclusion(roleKey, key));
        }

        return services;
    }

    /// <summary>Tags permission resources with the SPEC §4.1 matrix area they belong to, so every core role gets its default grants on them.</summary>
    public static IServiceCollection AddResourceAreas(this IServiceCollection services, params ResourceArea[] areas)
    {
        foreach (var area in areas)
        {
            services.AddSingleton(area);
        }

        return services;
    }

    public static IServiceCollection AddRoleDefinitions(this IServiceCollection services, params RoleDefinition[] roles)
    {
        foreach (var role in roles)
        {
            services.AddSingleton(role);
        }

        return services;
    }
}

/// <summary>
/// A response field only users with <see cref="PermissionKey"/> receive (SPEC §4.1: cost, purchase price and margin
/// disappear completely without "view cost", "view purchase price" and "view margin"). The property is left out of the JSON, not nulled.
/// </summary>
[AttributeUsage(AttributeTargets.Property)]
public sealed class SensitiveFieldAttribute(string permissionKey) : Attribute
{
    public string PermissionKey { get; } = permissionKey;
}

/// <summary>Loads the user's permissions before the response is written, for <see cref="SensitiveFieldAttribute"/>.</summary>
public sealed class PermissionSnapshotFilter(IPermissionChecker permissions, ICurrentUser user) : IAsyncResultFilter
{
    public const string ItemKey = "makhazin.permissions";

    public async Task OnResultExecutionAsync(ResultExecutingContext context, ResultExecutionDelegate next)
    {
        if (user.TenantId is not null)
        {
            context.HttpContext.Items[ItemKey] = await permissions.GetAsync(context.HttpContext.RequestAborted);
        }

        await next();
    }
}

public static class SensitiveFieldJson
{
    /// <summary>A System.Text.Json modifier that drops sensitive properties the current user may not see.</summary>
    public static Action<JsonTypeInfo> Modifier(IHttpContextAccessor accessor) => typeInfo =>
    {
        if (typeInfo.Kind != JsonTypeInfoKind.Object)
        {
            return;
        }

        foreach (var property in typeInfo.Properties)
        {
            var attribute = property.AttributeProvider?.GetCustomAttributes(typeof(SensitiveFieldAttribute), true)
                .OfType<SensitiveFieldAttribute>().FirstOrDefault();
            if (attribute is null)
            {
                continue;
            }

            var key = attribute.PermissionKey;
            property.ShouldSerialize = (_, _) =>
                accessor.HttpContext?.Items[PermissionSnapshotFilter.ItemKey] is IReadOnlySet<string> granted && granted.Contains(key);
        }
    };
}
