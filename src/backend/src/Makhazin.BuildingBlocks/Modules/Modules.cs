using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.BuildingBlocks.Modules;

/// <summary>
/// A business or system module. The host lists them explicitly in Program.cs. A module registers its
/// services, DbContexts, permissions, document types and so on in <see cref="Register"/>.
/// </summary>
public interface IModule
{
    ModuleInfo Info { get; }

    void Register(IServiceCollection services, IConfiguration configuration);
}

/// <summary>
/// What a plan can switch on or off. System modules (platform, identity, organization, core, workspace)
/// are always on; business modules follow the tenant's subscription (SPEC §3 feature flags).
/// </summary>
public sealed record ModuleInfo(string Key, string NameAr, string NameEn, bool IsSystem);

public static class ModuleKeys
{
    public const string Platform = "platform";
    public const string Identity = "identity";
    public const string Organization = "organization";
    public const string Core = "core";
    public const string Workspace = "workspace";

    /// <summary>The demo module (P0 "hello module"): only in plans that list it, such as the development plan.</summary>
    public const string Samples = "samples";
}

/// <summary>Whether a business module is on for the current tenant. Implemented by the Platform module.</summary>
public interface IFeatureChecker
{
    ValueTask<bool> IsEnabledAsync(string moduleKey, CancellationToken ct = default);

    ValueTask<IReadOnlySet<string>> EnabledModulesAsync(CancellationToken ct = default);
}

/// <summary>A module that maps endpoints other than controllers (a SignalR hub, for example).</summary>
public interface IEndpointModule
{
    void MapEndpoints(Microsoft.AspNetCore.Routing.IEndpointRouteBuilder endpoints);
}

/// <summary>
/// Work the host runs once at start-up, after the catalog migrations and before serving requests
/// (for example seeding the default plans). Runs in its own scope, in <see cref="Order"/>.
/// </summary>
public interface IStartupTask
{
    int Order { get; }

    Task RunAsync(IServiceProvider services, CancellationToken ct);
}

public static class ModuleRegistration
{
    public static IServiceCollection AddModules(this IServiceCollection services, IConfiguration configuration, params IModule[] modules)
    {
        foreach (var module in modules)
        {
            services.AddSingleton(module.Info);
            module.Register(services, configuration);
        }

        return services;
    }
}
