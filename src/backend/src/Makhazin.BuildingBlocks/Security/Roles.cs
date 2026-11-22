using System.Text.Json.Serialization.Metadata;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.BuildingBlocks.Security;

/// <summary>Keys of the predefined roles (SPEC §4.1). Tenants can add their own roles on top.</summary>
public static class SystemRoles
{
    /// <summary>Holds every permission, including those of modules added later.</summary>
    public const string GeneralManager = "general-manager";
    public const string Accountant = "accountant";
    public const string Storekeeper = "storekeeper";
    public const string PurchasingOfficer = "purchasing-officer";
    public const string SalesRep = "sales-rep";
    public const string Cashier = "cashier";

    public static readonly string[] All = [GeneralManager, Accountant, Storekeeper, PurchasingOfficer, SalesRep, Cashier];
}

/// <summary>
/// A permission a predefined role gets by default. Each module declares its own. When a module adds a
/// permission later, existing tenants' predefined roles receive it once (a removal by the tenant sticks).
/// </summary>
public sealed record DefaultRoleGrant(string RoleKey, string PermissionKey);

public static class DefaultRoleGrants
{
    public static IServiceCollection AddDefaultRoleGrants(this IServiceCollection services, string roleKey, params string[] permissionKeys)
    {
        foreach (var key in permissionKeys)
        {
            services.AddSingleton(new DefaultRoleGrant(roleKey, key));
        }

        return services;
    }
}

/// <summary>
/// A response field only users with <see cref="PermissionKey"/> receive (SPEC §4.1: cost fields
/// disappear completely without "view cost"). The property is left out of the JSON, not nulled.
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
