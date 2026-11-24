using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.BuildingBlocks.Data;

/// <summary>A module DbContext that lives in every tenant database; the migrator runs them in <see cref="Order"/>.</summary>
public sealed record TenantDbContextType(Type ContextType, string Schema, int Order);

/// <summary>A module DbContext on the catalog database.</summary>
public sealed record CatalogDbContextType(Type ContextType, string Schema, int Order);

public static class DataRegistration
{
    public static IServiceCollection AddMakhazinData(this IServiceCollection services)
    {
        services.AddScoped<TenantContext>();
        services.AddScoped<ITenantContext>(sp => sp.GetRequiredService<TenantContext>());
        services.AddScoped<TenantDatabase>();
        services.AddScoped<CatalogDatabase>();
        services.AddScoped<AuditingInterceptor>();
        services.AddScoped<SetBasedWritesInterceptor>();
        services.AddScoped<IAuditLogger, AuditLogger>();
        services.AddSingleton<TenantMigrator>();
        services.AddSingleton<CatalogMigrator>();
        return services;
    }

    public static IServiceCollection AddTenantDbContext<TContext>(this IServiceCollection services, string schema, int order = 100)
        where TContext : TenantDbContext
    {
        services.AddDbContext<TContext>((sp, options) =>
        {
            options.UseSqlServer(sp.GetRequiredService<TenantDatabase>().Connection, sql => sql.MigrationsHistoryTable("__EFMigrationsHistory", schema));
            // The auditing interceptor first: the set-based writer takes rows only after their guards, timestamps and audit rows are made.
            options.AddInterceptors(sp.GetRequiredService<AuditingInterceptor>(), TenantConnectionGuard.Instance, sp.GetRequiredService<SetBasedWritesInterceptor>());
        });
        services.AddSingleton(new TenantDbContextType(typeof(TContext), schema, order));
        return services;
    }

    public static IServiceCollection AddCatalogDbContext<TContext>(this IServiceCollection services, string schema, int order = 100)
        where TContext : DbContext
    {
        services.AddDbContext<TContext>((sp, options) =>
        {
            options.UseSqlServer(sp.GetRequiredService<CatalogDatabase>().Connection, sql => sql.MigrationsHistoryTable("__EFMigrationsHistory", schema));
            options.AddInterceptors(sp.GetRequiredService<AuditingInterceptor>());
        });
        services.AddSingleton(new CatalogDbContextType(typeof(TContext), schema, order));
        return services;
    }

    /// <summary>Creating a database and applying migrations can take minutes on a busy server.</summary>
    public const int MigrationTimeoutSeconds = 600;

    /// <summary>Options for a context built outside DI (migrations, design time).</summary>
    public static DbContextOptions<TContext> OptionsFor<TContext>(string connectionString, string schema) where TContext : DbContext =>
        new DbContextOptionsBuilder<TContext>()
            .UseSqlServer(connectionString, sql => sql.MigrationsHistoryTable("__EFMigrationsHistory", schema).CommandTimeout(MigrationTimeoutSeconds))
            .Options;

    internal static DbContextOptions OptionsFor(Type contextType, string connectionString, string schema)
    {
        var builderType = typeof(DbContextOptionsBuilder<>).MakeGenericType(contextType);
        var builder = (DbContextOptionsBuilder)Activator.CreateInstance(builderType)!;
        builder.UseSqlServer(connectionString, sql => sql.MigrationsHistoryTable("__EFMigrationsHistory", schema).CommandTimeout(MigrationTimeoutSeconds));
        return builder.Options;
    }
}

/// <summary>
/// Creates a tenant database if needed (in the stamp's Azure SQL elastic pool when <c>Tenancy:ElasticPool</c> is set: <see cref="ElasticPools"/>)
/// and applies every tenant module's migrations.
/// </summary>
public sealed class TenantMigrator(IServiceProvider services, IEnumerable<TenantDbContextType> contexts, IConfiguration configuration)
{
    public async Task MigrateAsync(string connectionString, CancellationToken ct = default)
    {
        if (ElasticPools.PoolName(configuration) is { } pool)
        {
            await ElasticPools.EnsureDatabaseAsync(connectionString, pool, configuration["Tenancy:BackupStorageRedundancy"], ct);
        }

        foreach (var registration in contexts.OrderBy(c => c.Order))
        {
            await using var scope = services.CreateAsyncScope();
            var options = DataRegistration.OptionsFor(registration.ContextType, connectionString, registration.Schema);
            var database = TenantDatabase.ForConnectionString(connectionString);
            await using var context = (DbContext)ActivatorUtilities.CreateInstance(scope.ServiceProvider, registration.ContextType, options, database);
            await context.Database.MigrateAsync(ct);
        }
    }
}

/// <summary>Applies the catalog modules' migrations.</summary>
public sealed class CatalogMigrator(IServiceProvider services, IEnumerable<CatalogDbContextType> contexts)
{
    public async Task MigrateAsync(string connectionString, CancellationToken ct = default)
    {
        foreach (var registration in contexts.OrderBy(c => c.Order))
        {
            await using var scope = services.CreateAsyncScope();
            var options = DataRegistration.OptionsFor(registration.ContextType, connectionString, registration.Schema);
            var database = new CatalogDatabase(connectionString);
            await using var context = (DbContext)ActivatorUtilities.CreateInstance(scope.ServiceProvider, registration.ContextType, options, database);
            await context.Database.MigrateAsync(ct);
        }
    }
}

/// <summary>SQL used by the migrations that own the shared tables.</summary>
public static class SharedTableSql
{
    /// <summary>Makes an audit table append-only: every UPDATE or DELETE fails, whoever runs it (SPEC §4.2).</summary>
    public static string AppendOnlyTrigger(string schema) =>
        $"""
         CREATE TRIGGER [{schema}].[TR_AuditEntries_AppendOnly] ON [{schema}].[AuditEntries]
         INSTEAD OF UPDATE, DELETE
         AS
         BEGIN
             THROW 50001, 'The audit log is append-only.', 1;
         END
         """;
}

/// <summary>Writes audit rows for events that are not entity changes (sign-in, posting, exports).</summary>
public interface IAuditLogger
{
    /// <summary>Adds an audit row to <paramref name="context"/>; it is saved with the context's next SaveChanges.</summary>
    void Log(DbContext context, string action, string entityType, string entityId, string? summary = null, object? data = null);
}

internal sealed class AuditLogger(ICurrentUser user, IRequestInfo request, TimeProvider time, ITenantContext tenant) : IAuditLogger
{
    public void Log(DbContext context, string action, string entityType, string entityId, string? summary = null, object? data = null) =>
        context.Set<AuditEntry>().Add(new AuditEntry
        {
            OccurredAt = time.GetUtcNow(),
            UserId = user.UserId,
            UserName = user.DisplayName,
            TenantId = tenant.HasTenant ? tenant.Tenant.Id : user.TenantId,
            Action = action,
            EntityType = entityType,
            EntityId = entityId,
            Summary = summary is { Length: > 1000 } ? summary[..1000] : summary,
            Changes = data is null ? null : System.Text.Json.JsonSerializer.Serialize(data, OutboxExtensions.Json),
            IpAddress = request.IpAddress,
            UserAgent = request.UserAgent,
            DeviceId = request.DeviceId,
            CorrelationId = request.CorrelationId,
        });
}
