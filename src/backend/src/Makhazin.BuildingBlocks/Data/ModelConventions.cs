using System.Linq.Expressions;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.BuildingBlocks.Data;

public static class QueryFilters
{
    /// <summary>Named filter that hides soft-deleted rows. Ignore it with <c>IgnoreQueryFilters([QueryFilters.SoftDelete])</c>.</summary>
    public const string SoftDelete = "SoftDelete";
}

public static class ModelConventions
{
    /// <summary>Type conventions every Makhazin context uses.</summary>
    public static void ApplyMakhazinConventions(this ModelConfigurationBuilder builder)
    {
        // Amounts are decimal(19,4) (PHASES section 3.3). Quantities and rates set their own precision.
        builder.Properties<decimal>().HavePrecision(19, 4);
        // Enums are stored by name, so a reordered enum never changes stored data.
        builder.Properties<Enum>().HaveConversion<string>().HaveMaxLength(40);
    }

    /// <summary>
    /// Maps the shared audit and outbox tables into a module context, so a module's changes and its
    /// audit rows are saved in the same SaveChanges. Only the context named by
    /// <paramref name="ownsSharedTables"/> creates them in its migrations.
    /// </summary>
    public static void MapSharedTables(this ModelBuilder builder, string sharedSchema, bool ownsSharedTables, bool mapOutbox)
    {
        builder.Entity<AuditEntry>(e =>
        {
            e.ToTable("AuditEntries", sharedSchema, t =>
            {
                if (!ownsSharedTables)
                {
                    t.ExcludeFromMigrations();
                }
            });
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).UseIdentityColumn();
            e.Property(x => x.Action).HasMaxLength(60);
            e.Property(x => x.EntityType).HasMaxLength(120);
            e.Property(x => x.EntityId).HasMaxLength(100);
            e.Property(x => x.UserName).HasMaxLength(200);
            e.Property(x => x.Summary).HasMaxLength(1000);
            e.Property(x => x.IpAddress).HasMaxLength(64);
            e.Property(x => x.UserAgent).HasMaxLength(512);
            e.Property(x => x.DeviceId).HasMaxLength(100);
            e.Property(x => x.CorrelationId).HasMaxLength(100);
            e.HasIndex(x => new { x.EntityType, x.EntityId });
            e.HasIndex(x => x.OccurredAt);
            e.HasIndex(x => x.UserId);
        });

        if (mapOutbox)
        {
            builder.Entity<OutboxMessage>(e =>
            {
                e.ToTable("OutboxMessages", sharedSchema, t =>
                {
                    if (!ownsSharedTables)
                    {
                        t.ExcludeFromMigrations();
                    }
                });
                e.HasKey(x => x.Id);
                e.Property(x => x.Type).HasMaxLength(300);
                e.Property(x => x.CorrelationId).HasMaxLength(100);
                e.HasIndex(x => new { x.ProcessedAt, x.NextAttemptAt });
            });
        }
    }

    /// <summary>Soft-delete filters and rowversion columns, from the marker interfaces.</summary>
    public static void ApplyEntityConventions(this ModelBuilder builder)
    {
        foreach (var entityType in builder.Model.GetEntityTypes().ToList())
        {
            if (entityType.IsOwned() || entityType.BaseType is not null)
            {
                continue;
            }

            var clr = entityType.ClrType;
            if (typeof(ISoftDeletable).IsAssignableFrom(clr))
            {
                var e = Expression.Parameter(clr, "e");
                var body = Expression.Equal(
                    Expression.Property(e, nameof(ISoftDeletable.DeletedAt)),
                    Expression.Constant(null, typeof(DateTimeOffset?)));
                builder.Entity(clr).HasQueryFilter(QueryFilters.SoftDelete, Expression.Lambda(body, e));
                builder.Entity(clr).HasIndex(nameof(ISoftDeletable.DeletedAt));
            }

            if (typeof(IHasRowVersion).IsAssignableFrom(clr))
            {
                builder.Entity(clr).Property(nameof(IHasRowVersion.RowVersion)).IsRowVersion();
            }
        }
    }
}

/// <summary>
/// Base of every module DbContext: a schema of its own, the shared audit and outbox tables, and the
/// Makhazin conventions. Tenant modules derive from <see cref="TenantDbContext"/>.
/// </summary>
public abstract class ModuleDbContext(DbContextOptions options) : DbContext(options), ISupportsHardDelete
{
    protected abstract string Schema { get; }
    protected abstract string SharedSchema { get; }
    protected virtual bool OwnsSharedTables => false;
    protected virtual bool MapsOutbox => true;

    /// <summary>Set by purge jobs to really delete soft-deletable rows.</summary>
    public bool HardDeleteMode { get; set; }

    protected abstract void ConfigureModel(ModelBuilder builder);

    protected override void ConfigureConventions(ModelConfigurationBuilder builder) => builder.ApplyMakhazinConventions();

    protected sealed override void OnModelCreating(ModelBuilder builder)
    {
        builder.HasDefaultSchema(Schema);
        ConfigureModel(builder);
        builder.MapSharedTables(SharedSchema, OwnsSharedTables, MapsOutbox);
        builder.ApplyEntityConventions();
    }
}

/// <summary>A module context on the tenant database. Shares the scope's connection (<see cref="TenantDatabase"/>).</summary>
public abstract class TenantDbContext : ModuleDbContext
{
    public const string CoreSchema = "core";

    protected TenantDbContext(DbContextOptions options, TenantDatabase database) : base(options) => database.Register(this);

    protected override string SharedSchema => CoreSchema;
}

/// <summary>A module context on the catalog database. Shares the scope's catalog connection.</summary>
public abstract class CatalogDbContext : ModuleDbContext
{
    public const string PlatformSchema = "platform";

    protected CatalogDbContext(DbContextOptions options, CatalogDatabase database) : base(options) => database.Register(this);

    protected override string SharedSchema => PlatformSchema;
    protected override bool MapsOutbox => false;
}
