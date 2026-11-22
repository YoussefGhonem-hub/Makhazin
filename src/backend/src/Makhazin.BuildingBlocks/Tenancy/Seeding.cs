namespace Makhazin.BuildingBlocks.Tenancy;

/// <summary>What a new tenant starts with (from sign-up). Seeders turn it into rows in the tenant database.</summary>
public sealed record TenantSeedContext(
    TenantInfo Tenant,
    Guid OwnerUserId,
    string OwnerName,
    string OwnerEmail,
    string CompanyNameAr,
    string CompanyNameEn,
    string Country,
    string BaseCurrency);

/// <summary>
/// Fills a freshly migrated tenant database. Every module that needs starting data adds one
/// (Organization: the first company and branch; Identity: the predefined roles and the owner;
/// Core: number series; Workspace: print templates). They run in <see cref="Order"/>, in a scope bound
/// to the new tenant and acting as its owner.
/// </summary>
public interface ITenantSeeder
{
    int Order { get; }

    Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct);
}
