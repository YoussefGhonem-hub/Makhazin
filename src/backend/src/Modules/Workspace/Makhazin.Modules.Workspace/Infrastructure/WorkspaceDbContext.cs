using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Workspace.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Workspace.Infrastructure;

public sealed class WorkspaceDbContext(DbContextOptions<WorkspaceDbContext> options, TenantDatabase database) : TenantDbContext(options, database)
{
    public const string SchemaName = "ws";

    protected override string Schema => SchemaName;

    public DbSet<PrintTemplate> PrintTemplates => Set<PrintTemplate>();
    public DbSet<ShareLink> ShareLinks => Set<ShareLink>();
    public DbSet<Notification> Notifications => Set<Notification>();
    public DbSet<NotificationPreference> NotificationPreferences => Set<NotificationPreference>();
    public DbSet<ImportJob> ImportJobs => Set<ImportJob>();
    public DbSet<ImportJobError> ImportJobErrors => Set<ImportJobError>();
    public DbSet<CustomFieldDefinition> CustomFields => Set<CustomFieldDefinition>();
    public DbSet<CustomFieldValue> CustomFieldValues => Set<CustomFieldValue>();
    public DbSet<SavedFilter> SavedFilters => Set<SavedFilter>();
    public DbSet<TerminologyOverride> Terminology => Set<TerminologyOverride>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.Entity<PrintTemplate>(e =>
        {
            e.Property(x => x.DocumentTypeKey).HasMaxLength(60);
            e.Property(x => x.Name).HasMaxLength(100);
            e.OwnsOne(x => x.Options, o =>
            {
                o.ToJson();
                o.Property(x => x.FooterAr).HasMaxLength(1000);
                o.Property(x => x.FooterEn).HasMaxLength(1000);
            });
            e.HasIndex(x => new { x.DocumentTypeKey, x.IsDefault });
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<ShareLink>(e =>
        {
            e.Property(x => x.TokenHash).HasMaxLength(64);
            e.HasIndex(x => x.TokenHash).IsUnique();
            e.Property(x => x.EntityType).HasMaxLength(60);
            e.HasIndex(x => new { x.EntityType, x.EntityId });
            e.Property(x => x.ResponderName).HasMaxLength(120);
            e.Property(x => x.ResponseComment).HasMaxLength(1000);
            e.Property(x => x.ResponderIp).HasMaxLength(64);
            e.Property(x => x.ResponderUserAgent).HasMaxLength(512);
        });

        b.Entity<Notification>(e =>
        {
            e.Property(x => x.AlertKey).HasMaxLength(100);
            e.Property(x => x.Link).HasMaxLength(300);
            e.Property(x => x.EntityType).HasMaxLength(60);
            e.Property(x => x.EntityId).HasMaxLength(100);
            e.Property(x => x.Params).HasConversion(
                v => System.Text.Json.JsonSerializer.Serialize(v, OutboxExtensions.Json),
                v => System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, string>>(v, OutboxExtensions.Json) ?? new(),
                new Microsoft.EntityFrameworkCore.ChangeTracking.ValueComparer<Dictionary<string, string>>(
                    (a, c) => System.Text.Json.JsonSerializer.Serialize(a, OutboxExtensions.Json) == System.Text.Json.JsonSerializer.Serialize(c, OutboxExtensions.Json),
                    v => v.Count, v => new Dictionary<string, string>(v)));
            e.HasIndex(x => new { x.UserId, x.ReadAt, x.CreatedAt });
        });

        b.Entity<NotificationPreference>(e =>
        {
            e.HasKey(x => new { x.UserId, x.AlertKey });
            e.Property(x => x.AlertKey).HasMaxLength(100);
        });

        b.Entity<ImportJob>(e =>
        {
            e.Property(x => x.DefinitionKey).HasMaxLength(60);
            e.Property(x => x.FileName).HasMaxLength(255);
            e.Property(x => x.StorageKey).HasMaxLength(300);
            e.Property(x => x.Failure).HasMaxLength(2000);
            e.PrimitiveCollection(x => x.Headers);
            e.Property(x => x.Mapping).HasConversion(
                v => System.Text.Json.JsonSerializer.Serialize(v, OutboxExtensions.Json),
                v => System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, string>>(v, OutboxExtensions.Json) ?? new(),
                new Microsoft.EntityFrameworkCore.ChangeTracking.ValueComparer<Dictionary<string, string>>(
                    (a, c) => System.Text.Json.JsonSerializer.Serialize(a, OutboxExtensions.Json) == System.Text.Json.JsonSerializer.Serialize(c, OutboxExtensions.Json),
                    v => v.Count, v => new Dictionary<string, string>(v)));
            e.Property(x => x.Parameters).HasConversion(
                    v => System.Text.Json.JsonSerializer.Serialize(v, OutboxExtensions.Json),
                    v => System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, string>>(v, OutboxExtensions.Json) ?? new(),
                    new Microsoft.EntityFrameworkCore.ChangeTracking.ValueComparer<Dictionary<string, string>>(
                        (a, c) => System.Text.Json.JsonSerializer.Serialize(a, OutboxExtensions.Json) == System.Text.Json.JsonSerializer.Serialize(c, OutboxExtensions.Json),
                        v => v.Count, v => new Dictionary<string, string>(v)))
                .HasMaxLength(2000)
                .HasDefaultValueSql("N'{}'");
        });

        b.Entity<ImportJobError>(e =>
        {
            e.Property(x => x.Id).UseIdentityColumn();
            e.Property(x => x.Column).HasMaxLength(60);
            e.Property(x => x.Code).HasMaxLength(60);
            e.HasIndex(x => x.JobId);
        });

        b.Entity<CustomFieldDefinition>(e =>
        {
            e.Property(x => x.EntityType).HasMaxLength(60);
            e.Property(x => x.Key).HasMaxLength(40);
            e.HasIndex(x => new { x.EntityType, x.Key }).IsUnique();
            e.Property(x => x.LabelAr).HasMaxLength(100);
            e.Property(x => x.LabelEn).HasMaxLength(100);
            e.OwnsMany(x => x.Options, o =>
            {
                o.ToJson();
                o.Property(x => x.Value).HasMaxLength(60);
            });
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<CustomFieldValue>(e =>
        {
            e.Property(x => x.EntityType).HasMaxLength(60);
            e.Property(x => x.FieldKey).HasMaxLength(40);
            e.Property(x => x.ValueText).HasMaxLength(1000);
            e.HasIndex(x => new { x.EntityType, x.EntityId });
            e.HasIndex(x => new { x.EntityType, x.FieldKey, x.ValueText });
        });

        b.Entity<SavedFilter>(e =>
        {
            e.Property(x => x.ListKey).HasMaxLength(60);
            e.Property(x => x.Name).HasMaxLength(100);
            e.Property(x => x.Query).HasMaxLength(8000);
            e.HasIndex(x => new { x.ListKey, x.OwnerId });
        });

        b.Entity<TerminologyOverride>(e =>
        {
            e.HasKey(x => x.Key);
            e.Property(x => x.Key).HasMaxLength(100);
            e.Property(x => x.ValueAr).HasMaxLength(200);
            e.Property(x => x.ValueEn).HasMaxLength(200);
            e.Property(x => x.Source).HasMaxLength(20);
        });
    }
}

internal sealed class WorkspaceDesignTimeFactory : IDesignTimeDbContextFactory<WorkspaceDbContext>
{
    public WorkspaceDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new WorkspaceDbContext(DataRegistration.OptionsFor<WorkspaceDbContext>(cs, WorkspaceDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
