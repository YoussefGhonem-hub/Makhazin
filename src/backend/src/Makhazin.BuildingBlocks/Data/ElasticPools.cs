using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;

namespace Makhazin.BuildingBlocks.Data;

/// <summary>
/// Azure SQL (ADR 0002): a stamp keeps its tenant databases in one elastic pool on its own logical server. With <c>Tenancy:ElasticPool</c>
/// set, a new tenant database is created in that pool, with local or zone backup redundancy (<c>Tenancy:BackupStorageRedundancy</c>, never
/// geo: Saudi Arabia East has no paired region and the backups must stay in the Kingdom), before EF applies the migrations. Without it EF
/// creates the database itself (SQL Server on premises, development, the tests).
/// </summary>
public static class ElasticPools
{
    public static string? PoolName(IConfiguration configuration) =>
        configuration["Tenancy:ElasticPool"]?.Trim() is { Length: > 0 } pool ? pool : null;

    /// <summary>The <c>CREATE DATABASE</c> statement of a tenant database in the pool (names quoted, redundancy checked).</summary>
    public static string CreateDatabaseSql(string database, string pool, string? backupRedundancy)
    {
        var redundancy = string.IsNullOrWhiteSpace(backupRedundancy) ? "LOCAL" : backupRedundancy.Trim().ToUpperInvariant();
        if (redundancy is not ("LOCAL" or "ZONE"))
        {
            throw new InvalidOperationException(
                $"Tenancy:BackupStorageRedundancy is \"{backupRedundancy}\": it must be Local or Zone (geo backups would leave the region, ADR 0002).");
        }

        return $"CREATE DATABASE {Quote(database)} (SERVICE_OBJECTIVE = ELASTIC_POOL(name = {Quote(pool)})) WITH BACKUP_STORAGE_REDUNDANCY = '{redundancy}';";
    }

    /// <summary>Creates the connection string's database in the pool when it does not exist yet, and waits until it is online.</summary>
    public static async Task EnsureDatabaseAsync(string connectionString, string pool, string? backupRedundancy, CancellationToken ct)
    {
        var builder = new SqlConnectionStringBuilder(connectionString);
        var database = builder.InitialCatalog;
        if (string.IsNullOrWhiteSpace(database))
        {
            throw new InvalidOperationException("A tenant connection string must name its database.");
        }

        builder.InitialCatalog = "master";
        await using var connection = new SqlConnection(builder.ConnectionString);
        await connection.OpenAsync(ct);
        if (await StateAsync(connection, database, ct) is null)
        {
            await using var create = new SqlCommand(CreateDatabaseSql(database, pool, backupRedundancy), connection)
            {
                CommandTimeout = DataRegistration.MigrationTimeoutSeconds,
            };
            await create.ExecuteNonQueryAsync(ct);
        }

        // Azure SQL may report a new database before it accepts connections.
        for (var attempt = 0; attempt < 60 && await StateAsync(connection, database, ct) != "ONLINE"; attempt++)
        {
            await Task.Delay(TimeSpan.FromSeconds(5), ct);
        }
    }

    private static async Task<string?> StateAsync(SqlConnection connection, string database, CancellationToken ct)
    {
        await using var command = new SqlCommand("SELECT state_desc FROM sys.databases WHERE name = @name", connection);
        command.Parameters.AddWithValue("@name", database);
        return await command.ExecuteScalarAsync(ct) as string;
    }

    private static string Quote(string name) => $"[{name.Replace("]", "]]", StringComparison.Ordinal)}]";
}
