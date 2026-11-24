using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Tax.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Tax.Infrastructure;

/// <summary>
/// The tenant database's <c>tax</c> schema (P8): tax codes with their effective-dated rates, tax categories, company tax settings,
/// partner tax profiles and unit-code mappings (temporal master data), and the append-only tax register.
/// </summary>
public sealed class TaxDbContext : TenantDbContext
{
    public const string SchemaName = "tax";

    public TaxDbContext(DbContextOptions<TaxDbContext> options, TenantDatabase database) : base(options, database)
    {
        // A soft-deleted code keeps its rates (they go only when the recycle bin purges it, by the database cascade).
        ChangeTracker.CascadeDeleteTiming = CascadeTiming.Never;
        ChangeTracker.DeleteOrphansTiming = CascadeTiming.Never;
    }

    protected override string Schema => SchemaName;

    public DbSet<TaxCode> Codes => Set<TaxCode>();
    public DbSet<TaxRate> Rates => Set<TaxRate>();
    public DbSet<TaxCategory> Categories => Set<TaxCategory>();
    public DbSet<TaxCategoryCode> CategoryCodes => Set<TaxCategoryCode>();
    public DbSet<TaxSettings> Settings => Set<TaxSettings>();
    public DbSet<PartnerTaxProfile> PartnerProfiles => Set<PartnerTaxProfile>();
    public DbSet<UnitCodeMapping> UnitCodes => Set<UnitCodeMapping>();
    public DbSet<TaxEntry> Entries => Set<TaxEntry>();
    public DbSet<EtaReceiptSettings> EReceiptSettings => Set<EtaReceiptSettings>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.Entity<EtaReceiptSettings>(e =>
        {
            e.ToTable("EReceiptSettings", t => t.IsTemporal());
            e.HasIndex(x => x.CompanyId).IsUnique();
            e.Property(x => x.PortalUrl).HasMaxLength(200);
            e.Property(x => x.Rin).HasMaxLength(30);
            e.Property(x => x.ActivityCode).HasMaxLength(10);
            e.Property(x => x.ClientIdProtected).HasMaxLength(2000);
            e.Property(x => x.ClientSecretProtected).HasMaxLength(4000);
            e.Property(x => x.ClientIdHint).HasMaxLength(20);
        });

        b.Entity<TaxCode>(e =>
        {
            e.ToTable("Codes", t => t.IsTemporal());
            e.Property(x => x.Country).HasMaxLength(2);
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.OutputPurpose).HasMaxLength(60);
            e.Property(x => x.InputPurpose).HasMaxLength(60);
            e.Property(x => x.AuthorityTaxType).HasMaxLength(10);
            e.Property(x => x.AuthoritySubtype).HasMaxLength(20);
            e.Property(x => x.Category).HasMaxLength(2);
            e.Property(x => x.ExemptionReasonCode).HasMaxLength(30);
            e.Property(x => x.ExemptionReasonAr).HasMaxLength(300);
            e.Property(x => x.ExemptionReasonEn).HasMaxLength(300);
            e.Property(x => x.Notes).HasMaxLength(1000);
            e.HasIndex(x => new { x.Country, x.Code }).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.HasMany(x => x.Rates).WithOne().HasForeignKey(x => x.TaxCodeId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<TaxRate>(e =>
        {
            e.ToTable("Rates", t => t.IsTemporal());
            e.Property(x => x.Rate).HasPrecision(18, 6);
            e.HasIndex(x => new { x.TaxCodeId, x.ValidFrom }).IsUnique();
        });

        b.Entity<TaxCategory>(e =>
        {
            e.ToTable("Categories", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Notes).HasMaxLength(1000);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.HasMany(x => x.Codes).WithOne().HasForeignKey(x => x.CategoryId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<TaxCategoryCode>(e =>
        {
            e.ToTable("CategoryCodes", t => t.IsTemporal());
            e.HasIndex(x => new { x.CategoryId, x.TaxCodeId }).IsUnique();
            e.HasIndex(x => x.TaxCodeId);
        });

        b.Entity<TaxSettings>(e =>
        {
            e.ToTable("Settings", t => t.IsTemporal());
            e.Property(x => x.EInvoicingAdapter).HasMaxLength(30);
            e.HasIndex(x => x.CompanyId).IsUnique();
        });

        b.Entity<PartnerTaxProfile>(e =>
        {
            e.ToTable("PartnerProfiles", t => t.IsTemporal());
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => x.PartnerId).IsUnique();
        });

        b.Entity<UnitCodeMapping>(e =>
        {
            e.ToTable("UnitCodes", t => t.IsTemporal());
            e.Property(x => x.Country).HasMaxLength(2);
            e.Property(x => x.UnitCode).HasMaxLength(20);
            e.Property(x => x.AuthorityCode).HasMaxLength(20);
            e.Property(x => x.NameAr).HasMaxLength(100);
            e.Property(x => x.NameEn).HasMaxLength(100);
            e.HasIndex(x => new { x.Country, x.UnitCode }).IsUnique();
        });

        b.Entity<TaxEntry>(e =>
        {
            e.ToTable("Entries", t => t.HasTrigger(TaxEntry.AppendOnlyTrigger));
            e.Property(x => x.TaxRegistrationNumber).HasMaxLength(30);
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.Step).HasMaxLength(40);
            e.Property(x => x.LineKey).HasMaxLength(60);
            e.Property(x => x.Reference).HasMaxLength(100);
            e.Property(x => x.PartyName).HasMaxLength(200);
            e.Property(x => x.PartyTaxNumber).HasMaxLength(30);
            e.Property(x => x.PartyCountry).HasMaxLength(2);
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.Rate).HasPrecision(18, 6);
            e.Property(x => x.Category).HasMaxLength(2);
            e.Property(x => x.AuthorityTaxType).HasMaxLength(10);
            e.Property(x => x.AuthoritySubtype).HasMaxLength(20);
            e.Property(x => x.ExemptionReasonCode).HasMaxLength(30);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.ExchangeRate).HasPrecision(18, 8);
            e.HasIndex(x => new { x.CompanyId, x.Date }).IncludeProperties(x => new { x.Direction, x.TaxCodeId, x.BaseAmountBase, x.TaxAmountBase, x.LedgerAmountBase });
            e.HasIndex(x => new { x.SourceType, x.SourceId, x.Step });
            e.HasIndex(x => x.TaxCodeId);
            e.HasIndex(x => x.PartnerId).HasFilter("[PartnerId] IS NOT NULL");
        });
    }
}

/// <summary>SQL of the migrations that the model cannot express: the append-only register (rule R2).</summary>
internal static class TaxSql
{
    public static string AppendOnly(string schema, string table, string trigger) =>
        $"""
         CREATE TRIGGER [{schema}].[{trigger}] ON [{schema}].[{table}]
         INSTEAD OF UPDATE, DELETE
         AS
         BEGIN
             THROW 50007, '{table} are append-only: post a reversing document instead.', 1;
         END
         """;
}

internal sealed class TaxDesignTimeFactory : IDesignTimeDbContextFactory<TaxDbContext>
{
    public TaxDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new TaxDbContext(DataRegistration.OptionsFor<TaxDbContext>(cs, TaxDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
