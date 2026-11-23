using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Organization.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Organization.Infrastructure;

public sealed class OrganizationDbContext(DbContextOptions<OrganizationDbContext> options, TenantDatabase database)
    : TenantDbContext(options, database)
{
    public const string SchemaName = "org";

    protected override string Schema => SchemaName;

    public DbSet<Company> Companies => Set<Company>();
    public DbSet<Branch> Branches => Set<Branch>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.Entity<Company>(e =>
        {
            e.Property(x => x.Code).HasMaxLength(20);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.TaxNumber).HasMaxLength(30);
            e.Property(x => x.CommercialRegistration).HasMaxLength(30);
            e.Property(x => x.Country).HasMaxLength(2);
            e.Property(x => x.BaseCurrency).HasMaxLength(3);
            e.Property(x => x.TimeZone).HasMaxLength(60);
            e.Property(x => x.Phone).HasMaxLength(30);
            e.Property(x => x.Email).HasMaxLength(256);
            e.Property(x => x.Address).HasMaxLength(500);
            e.Property(x => x.LogoFileKey).HasMaxLength(300);
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<Branch>(e =>
        {
            e.Property(x => x.Code).HasMaxLength(20);
            e.HasIndex(x => new { x.CompanyId, x.Code }).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Address).HasMaxLength(500);
            e.Property(x => x.City).HasMaxLength(100);
            e.Property(x => x.Region).HasMaxLength(100);
            e.Property(x => x.PostalCode).HasMaxLength(20);
            e.Property(x => x.Phone).HasMaxLength(30);
            e.Property(x => x.TaxRegistrationNumber).HasMaxLength(30);
            e.Property(x => x.ActivityCode).HasMaxLength(20);
            e.Property(x => x.BuildingNumber).HasMaxLength(20);
            e.Property(x => x.District).HasMaxLength(100);
            e.Property(x => x.TaxBranchCode).HasMaxLength(20);
            e.HasOne<Company>().WithMany().HasForeignKey(x => x.CompanyId).OnDelete(DeleteBehavior.Restrict);
            e.ToTable(t => t.IsTemporal());
        });
    }
}

internal sealed class OrganizationDesignTimeFactory : IDesignTimeDbContextFactory<OrganizationDbContext>
{
    public OrganizationDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new OrganizationDbContext(DataRegistration.OptionsFor<OrganizationDbContext>(cs, OrganizationDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
