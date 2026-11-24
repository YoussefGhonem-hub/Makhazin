using System.Text.Json;
using System.Text.RegularExpressions;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Platform.Contracts;
using Makhazin.Modules.Platform.Domain;
using Makhazin.Modules.Platform.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Platform.Application;

/// <summary>Catalog lookups, cached for five minutes and dropped on every change.</summary>
internal sealed class TenantStore(IServiceScopeFactory scopes, IMemoryCache cache, IConfiguration configuration) : ITenantStore
{
    private static readonly TimeSpan Ttl = TimeSpan.FromMinutes(5);

    public async Task<TenantInfo?> FindByIdAsync(Guid id, CancellationToken ct = default)
    {
        if (cache.TryGetValue(IdKey(id), out TenantInfo? cached))
        {
            return cached;
        }

        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<PlatformDbContext>();
        var tenant = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == id, ct);
        if (tenant is null)
        {
            return null;
        }

        var info = ToInfo(tenant, configuration);
        cache.Set(IdKey(id), info, Ttl);
        cache.Set(SlugKey(tenant.Slug), id, Ttl);
        return info;
    }

    public async Task<TenantInfo?> FindBySlugAsync(string slug, CancellationToken ct = default)
    {
        slug = slug.Trim().ToLowerInvariant();
        if (cache.TryGetValue(SlugKey(slug), out Guid id))
        {
            return await FindByIdAsync(id, ct);
        }

        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<PlatformDbContext>();
        var found = await db.Tenants.AsNoTracking().Where(t => t.Slug == slug).Select(t => (Guid?)t.Id).FirstOrDefaultAsync(ct);
        return found is null ? null : await FindByIdAsync(found.Value, ct);
    }

    /// <summary>The active tenants this stamp serves (ADR 0002): background jobs never touch another region's tenants.</summary>
    public async Task<IReadOnlyList<TenantInfo>> ListActiveAsync(CancellationToken ct = default)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<PlatformDbContext>();
        var tenants = await db.Tenants.AsNoTracking().Where(t => t.Status == TenantStatus.Active).ToListAsync(ct);
        return tenants.Select(t => ToInfo(t, configuration)).Where(t => TenantRegions.Serves(configuration, t.Region)).ToList();
    }

    public void Invalidate(Guid id)
    {
        if (cache.TryGetValue(IdKey(id), out TenantInfo? cached) && cached is not null)
        {
            cache.Remove(SlugKey(cached.Slug));
        }

        cache.Remove(IdKey(id));
    }

    internal static TenantInfo ToInfo(Tenant t, IConfiguration configuration) => new(
        t.Id,
        t.Slug,
        t.Name,
        t.Status,
        t.ConnectionStringOverride ?? TenantConnectionStrings.Build(configuration, t.DatabaseName),
        t.Country,
        RegionOf(t, configuration));

    /// <summary>The tenant's region; a row from before regions (not filled yet) takes its country's.</summary>
    internal static string RegionOf(Tenant t, IConfiguration configuration) =>
        t.Region is { Length: > 0 } region ? region : TenantRegions.ForCountry(configuration, t.Country) ?? "";

    private static string IdKey(Guid id) => $"tenant:{id}";
    private static string SlugKey(string slug) => $"tenant-slug:{slug}";
}

/// <summary>Feature flags (SPEC §3): system modules always on; business modules from the plan plus add-ons.</summary>
internal sealed class FeatureChecker(
    ITenantContext tenant,
    IServiceScopeFactory scopes,
    IMemoryCache cache,
    IEnumerable<ModuleInfo> modules) : IFeatureChecker
{
    private readonly HashSet<string> _system = modules.Where(m => m.IsSystem).Select(m => m.Key).ToHashSet();

    public async ValueTask<bool> IsEnabledAsync(string moduleKey, CancellationToken ct = default) =>
        _system.Contains(moduleKey) || (await EnabledModulesAsync(ct)).Contains(moduleKey);

    public async ValueTask<IReadOnlySet<string>> EnabledModulesAsync(CancellationToken ct = default)
    {
        if (!tenant.HasTenant)
        {
            return _system;
        }

        var tenantId = tenant.Tenant.Id;
        if (cache.TryGetValue(FeatureCache.Key(tenantId), out IReadOnlySet<string>? cached) && cached is not null)
        {
            return cached;
        }

        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<PlatformDbContext>();
        var subscription = await db.Subscriptions.AsNoTracking()
            .Include(s => s.Plan).ThenInclude(p => p!.Modules)
            .FirstOrDefaultAsync(s => s.TenantId == tenantId, ct);

        var enabled = new HashSet<string>(_system);
        if (subscription is not null && subscription.Status is not (SubscriptionStatus.Suspended or SubscriptionStatus.Cancelled))
        {
            enabled.UnionWith(subscription.Plan!.Modules.Select(m => m.ModuleKey));
            enabled.UnionWith(subscription.AddOnModules);
        }

        cache.Set(FeatureCache.Key(tenantId), (IReadOnlySet<string>)enabled, TimeSpan.FromMinutes(1));
        return enabled;
    }
}

internal sealed class FeatureCache(IMemoryCache cache, ITenantStore store) : IFeatureCache
{
    public static string Key(Guid tenantId) => $"features:{tenantId}";

    public void Invalidate(Guid tenantId)
    {
        cache.Remove(Key(tenantId));
        store.Invalidate(tenantId);
    }
}

internal sealed class PlanLimitsService(PlatformDbContext db) : IPlanLimits
{
    public async Task<PlanLimits> GetAsync(Guid tenantId, CancellationToken ct = default)
    {
        var subscription = await db.Subscriptions.AsNoTracking().Include(s => s.Plan)
            .FirstOrDefaultAsync(s => s.TenantId == tenantId, ct)
            ?? throw ApiException.NotFound(ErrorCodes.TenantNotFound);
        var plan = subscription.Plan!;
        return new PlanLimits(plan.Key, subscription.UserLimitOverride ?? plan.MaxUsers, plan.MaxAttachmentMb, plan.StorageQuotaMb);
    }
}

/// <summary>Sign-up data kept on the tenant row, so a failed provisioning can run again.</summary>
internal sealed record TenantSeedData(Guid OwnerUserId, string OwnerName, string OwnerEmail, string CompanyNameAr, string CompanyNameEn, string Country, string BaseCurrency);

/// <summary>
/// Creates the tenant database, applies every tenant module's migrations, runs the seeders in one
/// transaction, then marks the tenant Active. Safe to run again after a failure.
/// </summary>
public sealed class TenantProvisioner(
    PlatformDbContext db,
    IConfiguration configuration,
    TenantMigrator migrator,
    ITenantScopeFactory tenantScopes,
    ITenantStore store,
    TimeProvider time,
    ILogger<TenantProvisioner> logger)
{
    public async Task ProvisionAsync(Guid tenantId, CancellationToken ct = default)
    {
        var tenant = await db.Tenants.FirstOrDefaultAsync(t => t.Id == tenantId, ct) ?? throw ApiException.NotFound(ErrorCodes.TenantNotFound);
        var seed = JsonSerializer.Deserialize<TenantSeedData>(tenant.SeedData ?? "null", OutboxExtensions.Json)
                   ?? throw new InvalidOperationException("The tenant has no seed data.");
        // ADR 0002: the database goes on this stamp's server only for a tenant of this stamp's region.
        tenant.Region = TenantStore.RegionOf(tenant, configuration);
        TenantRegions.EnsureServed(configuration, TenantStore.ToInfo(tenant, configuration));
        tenant.Status = TenantStatus.Provisioning;
        tenant.ProvisioningError = null;
        await db.SaveChangesAsync(ct);
        store.Invalidate(tenant.Id);

        var info = TenantStore.ToInfo(tenant, configuration);
        try
        {
            await MigrateAndSeedAsync(info, seed, ct);
            tenant.Status = TenantStatus.Active;
            tenant.ActivatedAt ??= time.GetUtcNow();
            await db.SaveChangesAsync(ct);
            logger.LogInformation("Tenant {Slug} ({TenantId}) provisioned in {Database}", tenant.Slug, tenant.Id, tenant.DatabaseName);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "Provisioning tenant {TenantId} failed", tenant.Id);
            tenant.Status = TenantStatus.Failed;
            tenant.ProvisioningError = ex.ToString()[..Math.Min(ex.ToString().Length, 4000)];
            await db.SaveChangesAsync(CancellationToken.None);
            throw new ApiException(500, PlatformErrorCodes.ProvisioningFailed, "The account could not be set up. Support has been told.");
        }
        finally
        {
            store.Invalidate(tenant.Id);
        }
    }

    /// <summary>
    /// Brings every active tenant of this stamp's region up to date at start-up: pending migrations, then the (idempotent)
    /// seeders, which give predefined roles the permissions of newly added modules.
    /// </summary>
    public async Task UpgradeAllAsync(CancellationToken ct)
    {
        var tenants = await db.Tenants.AsNoTracking().Where(t => t.Status == TenantStatus.Active || t.Status == TenantStatus.Suspended).ToListAsync(ct);
        foreach (var tenant in tenants.Where(t => TenantRegions.Serves(configuration, TenantStore.RegionOf(t, configuration))))
        {
            var seed = JsonSerializer.Deserialize<TenantSeedData>(tenant.SeedData ?? "null", OutboxExtensions.Json);
            if (seed is null)
            {
                continue;
            }

            try
            {
                await MigrateAndSeedAsync(TenantStore.ToInfo(tenant, configuration), seed, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogError(ex, "Upgrading tenant {Slug} ({TenantId}) failed", tenant.Slug, tenant.Id);
            }
        }
    }

    /// <summary>The start-up upgrade of one tenant (migrations, then the idempotent seeders), as <see cref="UpgradeAllAsync"/> runs it.</summary>
    public async Task UpgradeAsync(Guid tenantId, CancellationToken ct)
    {
        var tenant = await db.Tenants.AsNoTracking().FirstOrDefaultAsync(t => t.Id == tenantId, ct) ?? throw ApiException.NotFound(ErrorCodes.TenantNotFound);
        var seed = JsonSerializer.Deserialize<TenantSeedData>(tenant.SeedData ?? "null", OutboxExtensions.Json)
                   ?? throw new InvalidOperationException("The tenant has no seed data.");
        await MigrateAndSeedAsync(TenantStore.ToInfo(tenant, configuration), seed, ct);
    }

    private async Task MigrateAndSeedAsync(TenantInfo info, TenantSeedData seed, CancellationToken ct)
    {
        await migrator.MigrateAsync(info.ConnectionString, ct);
        await using var scope = tenantScopes.Create(info, seed.OwnerUserId);
        var context = new TenantSeedContext(info, seed.OwnerUserId, seed.OwnerName, seed.OwnerEmail,
            seed.CompanyNameAr, seed.CompanyNameEn, seed.Country, seed.BaseCurrency);
        var database = scope.ServiceProvider.GetRequiredService<TenantDatabase>();
        await database.InTransactionAsync(async () =>
        {
            foreach (var seeder in scope.ServiceProvider.GetServices<ITenantSeeder>().OrderBy(s => s.Order))
            {
                await seeder.SeedAsync(context, scope.ServiceProvider, ct);
            }
        }, ct);
    }
}

internal static partial class Slugs
{
    [GeneratedRegex("^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$")]
    public static partial Regex Valid();

    [GeneratedRegex("[^a-z0-9]+")]
    private static partial Regex NonAlphanumeric();

    /// <summary>Reserved for the app's own hosts.</summary>
    public static readonly HashSet<string> Reserved = ["www", "app", "api", "admin", "platform", "support", "mail", "static", "cdn"];

    public static string From(string text)
    {
        var slug = NonAlphanumeric().Replace(text.ToLowerInvariant(), "-").Trim('-');
        if (slug.Length > 40)
        {
            slug = slug[..40].Trim('-');
        }

        return slug.Length < 3 ? $"co-{Guid.NewGuid():N}"[..12] : slug;
    }
}

/// <summary>
/// Starting plans. Added when missing; never overwrites a plan a platform admin edited. A seeded plan
/// nobody has saved since it was seeded (<see cref="Plan.UpdatedAt"/> is null) receives the business
/// modules added to its seed later, such as accounting in P5, partners in P6, treasury in P7, tax in P8, inventory in P9 and the point of sale in P13.
/// </summary>
internal sealed class PlanSeeder(PlatformDbContext db)
{
    public async Task SeedAsync(CancellationToken ct)
    {
        var existing = await db.Plans.Include(p => p.Modules).ToListAsync(ct);
        var plans = new[]
        {
            // SPEC §12: the core (§4–§8, §10) is shared by every package, so accounting and the business partners
            // (customers, vendors, receivables and payables, §6–§8.3) are in every plan; the Starter package's invoices need customers too.
            // Treasury (§8.4: cash boxes, banks, vouchers, cheques, expenses) is in every package too, the Starter one included.
            // Taxes (§10: "مافيش عميل هيشتري سيستم مش مربوط بالضرائب") are part of the core of every package as well.
            // Inventory (§5) is in every MVP package: trading and retail run on it, and the Starter package has "مخزن واحد" (one warehouse).
            // Purchasing (§6) is part of the shared core too (§12: "الأساس (الأقسام 4 لـ 8 والقسم 10) مشترك بين كل الشركات"), and so is sales (§7).
            new Plan
            {
                Key = "standard", NameAr = "الباقة القياسية", NameEn = "Standard", MaxUsers = 10, MaxAttachmentMb = 10,
                StorageQuotaMb = 2048, TrialDays = 14, IsPublic = true, SortOrder = 1,
                Modules =
                [
                    new PlanModule { ModuleKey = ModuleKeys.Accounting }, new PlanModule { ModuleKey = ModuleKeys.Partners },
                    new PlanModule { ModuleKey = ModuleKeys.Treasury }, new PlanModule { ModuleKey = ModuleKeys.Tax },
                    new PlanModule { ModuleKey = ModuleKeys.Inventory }, new PlanModule { ModuleKey = ModuleKeys.Purchasing },
                    new PlanModule { ModuleKey = ModuleKeys.Sales },
                ],
            },
            // SPEC §12 "التجزئة: الأساس + نقاط البيع": the retail package is the core plus the point of sale (P13); loyalty and promotions come with P21.
            new Plan
            {
                Key = "retail", NameAr = "باقة التجزئة", NameEn = "Retail", MaxUsers = 10, MaxAttachmentMb = 10,
                StorageQuotaMb = 2048, TrialDays = 14, IsPublic = true, SortOrder = 2,
                Modules =
                [
                    new PlanModule { ModuleKey = ModuleKeys.Accounting }, new PlanModule { ModuleKey = ModuleKeys.Partners },
                    new PlanModule { ModuleKey = ModuleKeys.Treasury }, new PlanModule { ModuleKey = ModuleKeys.Tax },
                    new PlanModule { ModuleKey = ModuleKeys.Inventory }, new PlanModule { ModuleKey = ModuleKeys.Purchasing },
                    new PlanModule { ModuleKey = ModuleKeys.Sales }, new PlanModule { ModuleKey = ModuleKeys.Pos },
                ],
            },
            new Plan
            {
                Key = "development", NameAr = "باقة التطوير", NameEn = "Development", MaxUsers = 100, MaxAttachmentMb = 25,
                StorageQuotaMb = 10240, TrialDays = 365, IsPublic = false, SortOrder = 99,
                Modules =
                [
                    new PlanModule { ModuleKey = ModuleKeys.Samples }, new PlanModule { ModuleKey = ModuleKeys.Accounting },
                    new PlanModule { ModuleKey = ModuleKeys.Partners }, new PlanModule { ModuleKey = ModuleKeys.Treasury },
                    new PlanModule { ModuleKey = ModuleKeys.Tax }, new PlanModule { ModuleKey = ModuleKeys.Inventory },
                    new PlanModule { ModuleKey = ModuleKeys.Purchasing }, new PlanModule { ModuleKey = ModuleKeys.Sales },
                    new PlanModule { ModuleKey = ModuleKeys.Pos },
                ],
            },
        };

        foreach (var plan in plans)
        {
            var current = existing.FirstOrDefault(p => p.Key == plan.Key);
            if (current is null)
            {
                foreach (var module in plan.Modules)
                {
                    module.PlanId = plan.Id;
                }

                db.Plans.Add(plan);
            }
            else if (current.UpdatedAt is null)
            {
                foreach (var module in plan.Modules.Where(m => current.Modules.All(c => c.ModuleKey != m.ModuleKey)))
                {
                    current.Modules.Add(new PlanModule { PlanId = current.Id, ModuleKey = module.ModuleKey });
                }
            }
        }

        await db.SaveChangesAsync(ct);
    }
}
