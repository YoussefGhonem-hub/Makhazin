using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Platform.Application;
using Makhazin.Modules.Platform.Contracts;
using Makhazin.Modules.Platform.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Platform;

/// <summary>P1: tenants, plans, subscriptions, feature flags, provisioning and the platform console.</summary>
public sealed class PlatformModule : IModule
{
    public const string SubscriptionResource = "platform.subscription";

    /// <summary>Letting Makhazin support enter the account (owner-only, SPEC §4.1).</summary>
    public const string SupportAccessResource = "platform.supportAccess";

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
        services.AddSingleton<IStartupTask, TenantRegionTask>();
        if (configuration.GetValue("Tenancy:MigrateOnStartup", true))
        {
            services.AddSingleton<IStartupTask, TenantUpgradeTask>();
        }

        // SPEC §4.1: subscription and billing, and support access, belong to the account owner alone (the General Manager has
        // "everything except the subscription").
        services.AddPermissions(
            new PermissionResource(SubscriptionResource, ModuleKeys.Platform, "الإعدادات", "Settings", "الاشتراك والفوترة", "Subscription and billing",
                [PermissionAction.View], OwnerOnly: true),
            new PermissionResource(SupportAccessResource, ModuleKeys.Platform, "الإعدادات", "Settings", "إذن الدعم الفني", "Support access",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit], OwnerOnly: true));
    }

    private sealed class PlanSeederTask : IStartupTask
    {
        public int Order => 10;

        public Task RunAsync(IServiceProvider services, CancellationToken ct) => services.GetRequiredService<PlanSeeder>().SeedAsync(ct);
    }

    /// <summary>
    /// ADR 0002: pins the tenants created before regions to their country's region (<c>Hosting:CountryRegions</c>), once, before the tenant
    /// upgrade; a tenant whose country has no region stays unpinned (logged) until the configuration names one.
    /// </summary>
    private sealed class TenantRegionTask(IConfiguration configuration, ILogger<PlatformModule> logger) : IStartupTask
    {
        public int Order => 20;

        public async Task RunAsync(IServiceProvider services, CancellationToken ct)
        {
            var db = services.GetRequiredService<PlatformDbContext>();
            var unpinned = await db.Tenants.Where(t => t.Region == "").ToListAsync(ct);
            foreach (var tenant in unpinned)
            {
                if (TenantRegions.ForCountry(configuration, tenant.Country) is { } region)
                {
                    tenant.Region = region;
                }
                else
                {
                    logger.LogWarning("Tenant {Slug} has no region: set Hosting:CountryRegions:{Country}", tenant.Slug, tenant.Country);
                }
            }

            await db.SaveChangesAsync(ct);
            logger.LogInformation("This stamp serves {Region}", TenantRegions.StampRegion(configuration) ?? "every region");
        }
    }

    private sealed class TenantUpgradeTask : IStartupTask
    {
        public int Order => 100;

        public Task RunAsync(IServiceProvider services, CancellationToken ct) => services.GetRequiredService<TenantProvisioner>().UpgradeAllAsync(ct);
    }
}
