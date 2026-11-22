using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Platform.Application;
using Makhazin.Modules.Platform.Contracts;
using Makhazin.Modules.Platform.Infrastructure;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Platform;

/// <summary>P1: tenants, plans, subscriptions, feature flags, provisioning and the platform console.</summary>
public sealed class PlatformModule : IModule
{
    public const string SubscriptionResource = "platform.subscription";

    public ModuleInfo Info { get; } = new(ModuleKeys.Platform, "المنصة", "Platform", IsSystem: true);

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddMemoryCache();
        services.AddCatalogDbContext<PlatformDbContext>(PlatformDbContext.SchemaName, order: 10);
        services.AddSingleton<ITenantStore, TenantStore>();
        services.AddScoped<IFeatureChecker, FeatureChecker>();
        services.AddSingleton<IFeatureCache, FeatureCache>();
        services.AddScoped<IPlanLimits, PlanLimitsService>();
        services.AddScoped<TenantProvisioner>();
        services.AddScoped<SignupService>();
        services.AddScoped<PlanSeeder>();
        services.AddSingleton<IStartupTask, PlanSeederTask>();
        if (configuration.GetValue("Tenancy:MigrateOnStartup", true))
        {
            services.AddSingleton<IStartupTask, TenantUpgradeTask>();
        }

        services.AddPermissions(new PermissionResource(SubscriptionResource, ModuleKeys.Platform,
            "الإعدادات", "Settings", "الاشتراك", "Subscription", [PermissionAction.View]));
    }

    private sealed class PlanSeederTask : IStartupTask
    {
        public int Order => 10;

        public Task RunAsync(IServiceProvider services, CancellationToken ct) => services.GetRequiredService<PlanSeeder>().SeedAsync(ct);
    }

    private sealed class TenantUpgradeTask : IStartupTask
    {
        public int Order => 100;

        public Task RunAsync(IServiceProvider services, CancellationToken ct) => services.GetRequiredService<TenantProvisioner>().UpgradeAllAsync(ct);
    }
}
