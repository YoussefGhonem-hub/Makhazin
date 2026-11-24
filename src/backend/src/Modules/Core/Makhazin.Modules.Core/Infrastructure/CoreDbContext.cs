using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Core.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Core.Infrastructure;

/// <summary>
/// The tenant database's <c>core</c> schema: the shared audit log and outbox (owned here, mapped into
/// every module context), and the document framework of P3.
/// </summary>
public sealed class CoreDbContext(DbContextOptions<CoreDbContext> options, TenantDatabase database) : TenantDbContext(options, database)
{
    public const string SchemaName = CoreSchema;

    protected override string Schema => SchemaName;
    protected override bool OwnsSharedTables => true;

    public DbSet<NumberSeries> NumberSeries => Set<NumberSeries>();
    public DbSet<NumberSeriesCounter> NumberSeriesCounters => Set<NumberSeriesCounter>();
    public DbSet<ApprovalRule> ApprovalRules => Set<ApprovalRule>();
    public DbSet<ApprovalRuleStep> ApprovalRuleSteps => Set<ApprovalRuleStep>();
    public DbSet<ApprovalRequest> ApprovalRequests => Set<ApprovalRequest>();
    public DbSet<ApprovalStepState> ApprovalSteps => Set<ApprovalStepState>();
    public DbSet<DocumentLink> DocumentLinks => Set<DocumentLink>();
    public DbSet<DocumentLineLink> DocumentLineLinks => Set<DocumentLineLink>();
    public DbSet<ActivityEntry> Activities => Set<ActivityEntry>();
    public DbSet<Attachment> Attachments => Set<Attachment>();
    public DbSet<IdempotencyRecord> IdempotencyRecords => Set<IdempotencyRecord>();
    public DbSet<ApprovalDelegation> ApprovalDelegations => Set<ApprovalDelegation>();
    public DbSet<ApprovalSettings> ApprovalSettings => Set<ApprovalSettings>();
    public DbSet<SeedMarker> SeedMarkers => Set<SeedMarker>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.HasSequence<long>("DraftNumbers", SchemaName).StartsAt(1).IncrementsBy(1);

        b.Entity<NumberSeries>(e =>
        {
            e.Property(x => x.DocumentTypeKey).HasMaxLength(60);
            e.Property(x => x.NameAr).HasMaxLength(100);
            e.Property(x => x.NameEn).HasMaxLength(100);
            e.Property(x => x.DeviceCode).HasMaxLength(20);
            e.Property(x => x.Pattern).HasMaxLength(100);
            e.Property(x => x.Prefix).HasMaxLength(20);
            e.HasIndex(x => new { x.DocumentTypeKey, x.CompanyId, x.BranchId, x.DeviceCode });
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<NumberSeriesCounter>(e =>
        {
            e.HasKey(x => new { x.SeriesId, x.Period });
            e.Property(x => x.Period).HasMaxLength(10);
            e.HasOne<NumberSeries>().WithMany().HasForeignKey(x => x.SeriesId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<ApprovalRule>(e =>
        {
            e.Property(x => x.DocumentTypeKey).HasMaxLength(60);
            e.Property(x => x.NameAr).HasMaxLength(100);
            e.Property(x => x.NameEn).HasMaxLength(100);
            e.OwnsMany(x => x.Conditions, c =>
            {
                c.ToJson();
                c.Property(x => x.Fact).HasMaxLength(50);
            });
            e.HasMany(x => x.Steps).WithOne().HasForeignKey(x => x.RuleId).OnDelete(DeleteBehavior.Cascade);
            e.Property(x => x.SeedKey).HasMaxLength(100);
            e.HasIndex(x => new { x.DocumentTypeKey, x.Priority });
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<ApprovalRequest>(e =>
        {
            e.Property(x => x.DocumentTypeKey).HasMaxLength(60);
            e.Property(x => x.DocumentReference).HasMaxLength(60);
            e.Property(x => x.RuleNameAr).HasMaxLength(100);
            e.Property(x => x.RuleNameEn).HasMaxLength(100);
            e.HasMany(x => x.Steps).WithOne().HasForeignKey(x => x.RequestId).OnDelete(DeleteBehavior.Cascade);
            e.HasIndex(x => new { x.DocumentTypeKey, x.DocumentId });
            e.HasIndex(x => x.Status);
        });

        b.Entity<ApprovalDelegation>(e =>
        {
            e.Property(x => x.DocumentTypeKey).HasMaxLength(60);
            e.Property(x => x.Reason).HasMaxLength(500);
            e.HasIndex(x => new { x.ToUserId, x.EndsAt });
            e.HasIndex(x => new { x.FromUserId, x.EndsAt });
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<ApprovalSettings>(e =>
        {
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<ApprovalStepState>(e =>
        {
            e.Property(x => x.Comment).HasMaxLength(1000);
            e.Property(x => x.Channel).HasMaxLength(20);
            e.Property(x => x.EscalationReason).HasMaxLength(30);
            e.HasIndex(x => new { x.Status, x.ApproverUserId });
            e.HasIndex(x => new { x.Status, x.ApproverRoleId });
            e.HasIndex(x => new { x.Status, x.AssignedUserId });
        });

        b.Entity<DocumentLink>(e =>
        {
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.TargetType).HasMaxLength(60);
            e.HasIndex(x => new { x.SourceType, x.SourceId });
            e.HasIndex(x => new { x.TargetType, x.TargetId });
        });

        b.Entity<DocumentLineLink>(e =>
        {
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.TargetType).HasMaxLength(60);
            e.Property(x => x.Quantity).HasPrecision(18, 6);
            e.HasIndex(x => new { x.SourceType, x.SourceLineId });
            e.HasIndex(x => x.TargetDocumentId);
        });

        b.Entity<ActivityEntry>(e =>
        {
            e.Property(x => x.EntityType).HasMaxLength(60);
            e.Property(x => x.Body).HasMaxLength(4000);
            e.PrimitiveCollection(x => x.Mentions);
            e.HasIndex(x => new { x.EntityType, x.EntityId, x.CreatedAt });
        });

        b.Entity<Attachment>(e =>
        {
            e.Property(x => x.EntityType).HasMaxLength(60);
            e.Property(x => x.FileName).HasMaxLength(255);
            e.Property(x => x.ContentType).HasMaxLength(100);
            e.Property(x => x.StorageKey).HasMaxLength(300);
            e.HasIndex(x => new { x.EntityType, x.EntityId });
        });

        b.Entity<SeedMarker>(e =>
        {
            e.HasKey(x => x.Key);
            e.Property(x => x.Key).HasMaxLength(200);
        });

        b.Entity<IdempotencyRecord>(e =>
        {
            e.HasKey(x => x.Key);
            e.Property(x => x.Key).HasMaxLength(100);
            e.Property(x => x.DocumentTypeKey).HasMaxLength(60);
            e.Property(x => x.Result).HasMaxLength(2000);
        });
    }
}

internal sealed class CoreDesignTimeFactory : IDesignTimeDbContextFactory<CoreDbContext>
{
    public CoreDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new CoreDbContext(DataRegistration.OptionsFor<CoreDbContext>(cs, CoreDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
