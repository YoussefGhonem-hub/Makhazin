using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Samples.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Samples.Infrastructure;

public sealed class SamplesDbContext(DbContextOptions<SamplesDbContext> options, TenantDatabase database) : TenantDbContext(options, database)
{
    public const string SchemaName = "samples";

    protected override string Schema => SchemaName;

    public DbSet<SampleRequest> Requests => Set<SampleRequest>();
    public DbSet<SampleRequestLine> RequestLines => Set<SampleRequestLine>();
    public DbSet<SampleFulfilment> Fulfilments => Set<SampleFulfilment>();
    public DbSet<SampleFulfilmentLine> FulfilmentLines => Set<SampleFulfilmentLine>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.Entity<SampleRequest>(e =>
        {
            e.ToTable("Requests");
            e.ConfigureDocument();
            e.Property(x => x.PartnerName).HasMaxLength(200);
            e.Property(x => x.MaxDiscountPercent).HasPrecision(5, 2);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });
        b.Entity<SampleRequestLine>(e =>
        {
            e.ToTable("RequestLines");
            e.Property(x => x.Description).HasMaxLength(300);
            e.Property(x => x.Quantity).HasPrecision(18, 6);
            e.Property(x => x.DiscountPercent).HasPrecision(5, 2);
        });
        b.Entity<SampleFulfilment>(e =>
        {
            e.ToTable("Fulfilments");
            e.ConfigureDocument();
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });
        b.Entity<SampleFulfilmentLine>(e =>
        {
            e.ToTable("FulfilmentLines");
            e.Property(x => x.Description).HasMaxLength(300);
            e.Property(x => x.Quantity).HasPrecision(18, 6);
        });
    }
}

internal sealed class SamplesDesignTimeFactory : IDesignTimeDbContextFactory<SamplesDbContext>
{
    public SamplesDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new SamplesDbContext(DataRegistration.OptionsFor<SamplesDbContext>(cs, SamplesDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
