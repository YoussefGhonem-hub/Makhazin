using System.Data;
using System.Data.Common;
using Makhazin.BuildingBlocks.Tenancy;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Configuration;

namespace Makhazin.BuildingBlocks.Data;

/// <summary>
/// One SQL connection shared by every module DbContext of a scope, so a single transaction can span
/// several schemas (rule R4: document + stock + journal + outbox in one commit). Contexts register
/// themselves on creation and enlist in the open transaction automatically.
/// </summary>
public abstract class SharedDatabase : IAsyncDisposable
{
    private readonly List<DbContext> _contexts = [];
    private SqlConnection? _connection;
    private DbTransaction? _transaction;

    /// <summary>The connection string, or null while the scope has no database yet (a request without a tenant).</summary>
    protected abstract string? TryResolveConnectionString();

    /// <summary>
    /// The scope's connection. Creating a DbContext must not need the tenant (authorization handlers
    /// build contexts on every request), so the connection string is filled in when it is known;
    /// opening a connection without one fails with <c>TENANT_REQUIRED</c> (<see cref="TenantConnectionGuard"/>).
    /// </summary>
    public SqlConnection Connection
    {
        get
        {
            _connection ??= new SqlConnection();
            if (string.IsNullOrEmpty(_connection.ConnectionString) && TryResolveConnectionString() is { } cs)
            {
                _connection.ConnectionString = cs;
            }

            return _connection;
        }
    }

    public string ConnectionString => TryResolveConnectionString() ?? throw SharedKernel.ApiException.BadRequest(SharedKernel.ErrorCodes.TenantRequired);

    public DbTransaction? CurrentTransaction => _transaction;

    public void Register(DbContext context)
    {
        _contexts.Add(context);
        if (_transaction is not null)
        {
            context.Database.UseTransaction(_transaction);
        }
    }

    /// <summary>
    /// Begins the scope's transaction. A nested call joins the outer one: only the outermost
    /// <see cref="SharedTransaction.CommitAsync"/> commits.
    /// </summary>
    public async Task<SharedTransaction> BeginTransactionAsync(
        IsolationLevel isolation = IsolationLevel.ReadCommitted, CancellationToken ct = default)
    {
        if (_transaction is not null)
        {
            return new SharedTransaction(this, owner: false);
        }

        if (Connection.State != ConnectionState.Open)
        {
            await Connection.OpenAsync(ct);
        }

        _transaction = await Connection.BeginTransactionAsync(isolation, ct);
        foreach (var context in _contexts)
        {
            Enlist(context, _transaction);
        }

        return new SharedTransaction(this, owner: true);
    }

    /// <summary>Runs <paramref name="work"/> in the scope's transaction and commits when it returns.</summary>
    public async Task<T> InTransactionAsync<T>(Func<Task<T>> work, IsolationLevel isolation = IsolationLevel.ReadCommitted, CancellationToken ct = default)
    {
        await using var tx = await BeginTransactionAsync(isolation, ct);
        var result = await work();
        await tx.CommitAsync(ct);
        return result;
    }

    public Task InTransactionAsync(Func<Task> work, CancellationToken ct = default) =>
        InTransactionAsync(async () => { await work(); return true; }, ct: ct);

    internal async Task EndAsync(bool commit, CancellationToken ct)
    {
        var tx = _transaction;
        if (tx is null)
        {
            return;
        }

        _transaction = null;
        try
        {
            if (commit)
            {
                await tx.CommitAsync(ct);
            }
            else
            {
                await tx.RollbackAsync(ct);
            }
        }
        finally
        {
            foreach (var context in _contexts)
            {
                Enlist(context, null);
            }

            await tx.DisposeAsync();
        }
    }

    private static void Enlist(DbContext context, DbTransaction? transaction)
    {
        try
        {
            context.Database.UseTransaction(transaction);
        }
        catch (ObjectDisposedException)
        {
            // A context that already went away has nothing to enlist.
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (_transaction is not null)
        {
            await EndAsync(commit: false, CancellationToken.None);
        }

        if (_connection is not null)
        {
            await _connection.DisposeAsync();
        }

        GC.SuppressFinalize(this);
    }
}

public sealed class SharedTransaction(SharedDatabase database, bool owner) : IAsyncDisposable
{
    private bool _done;

    public Task CommitAsync(CancellationToken ct = default)
    {
        _done = true;
        return owner ? database.EndAsync(commit: true, ct) : Task.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        if (!_done && owner)
        {
            await database.EndAsync(commit: false, CancellationToken.None);
        }
    }
}

/// <summary>The tenant database of the scope (ADR 0001).</summary>
public sealed class TenantDatabase : SharedDatabase
{
    private readonly ITenantContext? _tenant;
    private readonly string? _connectionString;

    public TenantDatabase(ITenantContext tenant) => _tenant = tenant;

    private TenantDatabase(string connectionString) => _connectionString = connectionString;

    /// <summary>For migrations and provisioning, before the tenant is active.</summary>
    public static TenantDatabase ForConnectionString(string connectionString) => new(connectionString);

    protected override string? TryResolveConnectionString() =>
        _connectionString ?? (_tenant is { HasTenant: true } t ? t.Tenant.ConnectionString : null);
}

/// <summary>Turns "connection string not initialized" into a clear <c>TENANT_REQUIRED</c> error.</summary>
public sealed class TenantConnectionGuard : Microsoft.EntityFrameworkCore.Diagnostics.DbConnectionInterceptor
{
    public static readonly TenantConnectionGuard Instance = new();

    public override Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult ConnectionOpening(
        DbConnection connection, Microsoft.EntityFrameworkCore.Diagnostics.ConnectionEventData eventData,
        Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult result)
    {
        Check(connection);
        return result;
    }

    public override ValueTask<Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult> ConnectionOpeningAsync(
        DbConnection connection, Microsoft.EntityFrameworkCore.Diagnostics.ConnectionEventData eventData,
        Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult result, CancellationToken cancellationToken = default)
    {
        Check(connection);
        return ValueTask.FromResult(result);
    }

    private static void Check(DbConnection connection)
    {
        if (string.IsNullOrEmpty(connection.ConnectionString))
        {
            throw SharedKernel.ApiException.BadRequest(SharedKernel.ErrorCodes.TenantRequired, "This request needs a tenant.");
        }
    }
}

/// <summary>The catalog database (tenants, plans, global users).</summary>
public sealed class CatalogDatabase : SharedDatabase
{
    private readonly string _connectionString;

    public CatalogDatabase(IConfiguration configuration)
        : this(configuration.GetConnectionString("Platform")
               ?? throw new InvalidOperationException("ConnectionStrings:Platform is not set."))
    {
    }

    public CatalogDatabase(string connectionString) => _connectionString = connectionString;

    protected override string? TryResolveConnectionString() => _connectionString;
}

public static class TenantConnectionStrings
{
    /// <summary>Builds a tenant's connection string from the template in <c>Tenancy:ConnectionTemplate</c>.</summary>
    public static string Build(IConfiguration configuration, string databaseName)
    {
        var template = configuration["Tenancy:ConnectionTemplate"];
        if (string.IsNullOrWhiteSpace(template))
        {
            var platform = configuration.GetConnectionString("Platform")
                           ?? throw new InvalidOperationException("ConnectionStrings:Platform is not set.");
            var builder = new SqlConnectionStringBuilder(platform) { InitialCatalog = databaseName };
            return builder.ConnectionString;
        }

        return template.Replace("{database}", databaseName, StringComparison.OrdinalIgnoreCase);
    }
}
