using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Platform.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Platform.Infrastructure;

/// <summary>The catalog's <c>platform</c> schema. Owns the catalog audit table (<c>platform.AuditEntries</c>).</summary>
public sealed class PlatformDbContext(DbContextOptions<PlatformDbContext> options, CatalogDatabase database)
    : CatalogDbContext(options, database)
{
    public const string SchemaName = "platform";

    protected override string Schema => SchemaName;
    protected override bool OwnsSharedTables => true;

    public DbSet<Tenant> Tenants => Set<Tenant>();
    public DbSet<Plan> Plans => Set<Plan>();
    public DbSet<Subscription> Subscriptions => Set<Subscription>();
    public DbSet<SupportAccessGrant> SupportAccessGrants => Set<SupportAccessGrant>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.Entity<Tenant>(e =>
        {
            e.Property(x => x.Slug).HasMaxLength(63);
            e.HasIndex(x => x.Slug).IsUnique();
            e.Property(x => x.Name).HasMaxLength(200);
            e.Property(x => x.DatabaseName).HasMaxLength(128);
            e.Property(x => x.ConnectionStringOverride).HasMaxLength(1000);
            e.Property(x => x.Country).HasMaxLength(2);
            e.Property(x => x.Region).HasMaxLength(32);
            e.HasIndex(x => new { x.Region, x.Status });
            e.Property(x => x.SuspensionReason).HasMaxLength(500);
            e.Property(x => x.ProvisioningError).HasMaxLength(4000);
        });

        b.Entity<Plan>(e =>
        {
            e.Property(x => x.Key).HasMaxLength(50);
            e.HasIndex(x => x.Key).IsUnique();
            e.Property(x => x.NameAr).HasMaxLength(100);
            e.Property(x => x.NameEn).HasMaxLength(100);
            e.Property(x => x.DescriptionAr).HasMaxLength(500);
            e.Property(x => x.DescriptionEn).HasMaxLength(500);
            e.HasMany(x => x.Modules).WithOne().HasForeignKey(x => x.PlanId).OnDelete(DeleteBehavior.Cascade);
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<PlanModule>(e =>
        {
            e.HasKey(x => new { x.PlanId, x.ModuleKey });
            e.Property(x => x.ModuleKey).HasMaxLength(50);
        });

        b.Entity<Subscription>(e =>
        {
            e.HasIndex(x => x.TenantId).IsUnique();
            e.HasOne(x => x.Plan).WithMany().HasForeignKey(x => x.PlanId).OnDelete(DeleteBehavior.Restrict);
            e.Property(x => x.Notes).HasMaxLength(1000);
            e.PrimitiveCollection(x => x.AddOnModules);
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<SupportAccessGrant>(e =>
        {
            e.HasIndex(x => new { x.TenantId, x.ExpiresAt });
            e.Property(x => x.Reason).HasMaxLength(500);
        });
    }
}

/// <summary>For <c>dotnet ef migrations add</c>.</summary>
internal sealed class PlatformDesignTimeFactory : IDesignTimeDbContextFactory<PlatformDbContext>
{
    public PlatformDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Platform;Trusted_Connection=True;TrustServerCertificate=True";
        return new PlatformDbContext(DataRegistration.OptionsFor<PlatformDbContext>(cs, PlatformDbContext.SchemaName), new CatalogDatabase(cs));
    }
}
