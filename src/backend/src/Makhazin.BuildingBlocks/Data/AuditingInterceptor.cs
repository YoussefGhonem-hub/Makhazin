using System.Collections.Concurrent;
using System.Reflection;
using System.Text.Json;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Metadata;

namespace Makhazin.BuildingBlocks.Data;

/// <summary>
/// Lets a module refuse a change before it is saved, for example any edit of a posted document
/// (rule R2). Throw an <see cref="ApiException"/> to stop the whole SaveChanges.
/// </summary>
public interface ISaveChangesGuard
{
    void Check(EntityEntry entry);
}

/// <summary>
/// Runs on every SaveChanges of every module context:
/// 1. guards (<see cref="ISaveChangesGuard"/>);
/// 2. soft delete: a deleted <see cref="ISoftDeletable"/> row is kept and stamped instead;
/// 3. timestamps (<see cref="IHasTimestamps"/>);
/// 4. one <see cref="AuditEntry"/> per changed entity, saved in the same transaction (SPEC §4.2). When a save inside a transaction (a
///    posting) makes many of them, they are written right after the save, with those logged by <see cref="IAuditLogger"/>, in one
///    statement whose text never changes (<see cref="SetBasedSql"/>); a failed save writes none of them and gives the logged rows back.
/// </summary>
public sealed class AuditingInterceptor(
    ICurrentUser currentUser,
    IRequestInfo requestInfo,
    TimeProvider time,
    ITenantContext tenant,
    IEnumerable<ISaveChangesGuard> guards) : SaveChangesInterceptor
{
    private static readonly HashSet<string> MaskedNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "PasswordHash", "SecurityStamp", "ConcurrencyStamp", "TokenHash", "Secret", "AuthenticatorKey", "RecoveryCodes",
    };

    private static readonly ConcurrentDictionary<Type, bool> NotAudited = new();
    private static readonly ConcurrentDictionary<IProperty, bool> Masked = new();

    private readonly ISaveChangesGuard[] _guards = guards.ToArray();

    /// <summary>Audit rows waiting for their save to succeed, and the rows <see cref="IAuditLogger"/> had added to the context.</summary>
    private sealed record Pending(List<AuditEntry> Rows, List<AuditEntry> Logged);

    private readonly Dictionary<DbContext, Pending> _pending = new(ReferenceEqualityComparer.Instance);

    public override InterceptionResult<int> SavingChanges(DbContextEventData eventData, InterceptionResult<int> result)
    {
        Process(eventData.Context);
        return result;
    }

    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        Process(eventData.Context);
        return ValueTask.FromResult(result);
    }

    public override int SavedChanges(SaveChangesCompletedEventData eventData, int result)
    {
        WriteAsync(eventData.Context, async: false, CancellationToken.None).AsTask().GetAwaiter().GetResult();
        return result;
    }

    public override async ValueTask<int> SavedChangesAsync(SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
    {
        await WriteAsync(eventData.Context, async: true, cancellationToken);
        return result;
    }

    public override void SaveChangesFailed(DbContextErrorEventData eventData) => Discard(eventData.Context);

    public override Task SaveChangesFailedAsync(DbContextErrorEventData eventData, CancellationToken cancellationToken = default)
    {
        Discard(eventData.Context);
        return Task.CompletedTask;
    }

    public override void SaveChangesCanceled(DbContextEventData eventData) => Discard(eventData.Context);

    public override Task SaveChangesCanceledAsync(DbContextEventData eventData, CancellationToken cancellationToken = default)
    {
        Discard(eventData.Context);
        return Task.CompletedTask;
    }

    private void Process(DbContext? context)
    {
        if (context is null)
        {
            return;
        }

        // A save that failed before EF saw it (a guard refused it) leaves nothing behind.
        Discard(context);
        context.ChangeTracker.DetectChanges();
        var now = time.GetUtcNow();
        var userId = currentUser.UserId;
        var auditType = context.Model.FindEntityType(typeof(AuditEntry));
        var hardDelete = context is ModuleDbContext { HardDeleteMode: true };
        var audits = new List<AuditEntry>();

        foreach (var entry in context.ChangeTracker.Entries().ToList())
        {
            if (entry.State is EntityState.Detached or EntityState.Unchanged || entry.Entity is AuditEntry or OutboxMessage)
            {
                continue;
            }

            foreach (var guard in _guards)
            {
                guard.Check(entry);
            }

            var action = entry.State switch
            {
                EntityState.Added => "Created",
                EntityState.Deleted => "Deleted",
                _ => "Updated",
            };

            if (entry is { State: EntityState.Deleted, Entity: ISoftDeletable softDeletable } && !hardDelete)
            {
                entry.State = EntityState.Modified;
                softDeletable.DeletedAt = now;
                softDeletable.DeletedBy = userId;
                action = "SoftDeleted";
            }
            else if (entry is { State: EntityState.Modified, Entity: ISoftDeletable restored }
                     && entry.Property(nameof(ISoftDeletable.DeletedAt)).IsModified
                     && restored.DeletedAt is null)
            {
                action = "Restored";
            }

            if (entry.Entity is IHasTimestamps stamped)
            {
                if (entry.State == EntityState.Added)
                {
                    stamped.CreatedAt = now;
                    stamped.CreatedBy ??= userId;
                }
                else if (entry.State == EntityState.Modified)
                {
                    stamped.UpdatedAt = now;
                    stamped.UpdatedBy = userId;
                }
            }

            if (auditType is null || entry.Metadata.IsOwned() || IsNotAudited(entry.Metadata.ClrType))
            {
                continue;
            }

            audits.Add(new AuditEntry
            {
                OccurredAt = now,
                UserId = userId,
                UserName = currentUser.DisplayName,
                TenantId = tenant.HasTenant ? tenant.Tenant.Id : currentUser.TenantId,
                Action = action,
                EntityType = entry.Metadata.ClrType.Name,
                EntityId = KeyOf(entry),
                Changes = ChangesOf(entry),
                IpAddress = requestInfo.IpAddress,
                UserAgent = requestInfo.UserAgent,
                DeviceId = requestInfo.DeviceId,
                CorrelationId = requestInfo.CorrelationId,
            });
        }

        if (audits.Count >= SetBasedSql.MinRows && auditType is not null && context.Database.CurrentTransaction is not null
            && SetBasedSql.Describe(auditType, skipIdentityKey: true) is not null)
        {
            // The rows logged before the save first, then the save's own: the order EF would have inserted them in.
            var logged = context.ChangeTracker.Entries<AuditEntry>().Where(e => e.State == EntityState.Added).ToList();
            foreach (var e in logged)
            {
                e.State = EntityState.Detached;
            }

            _pending[context] = new Pending(logged.Select(e => e.Entity).Concat(audits).ToList(), logged.Select(e => e.Entity).ToList());
            return;
        }

        if (audits.Count > 0)
        {
            context.Set<AuditEntry>().AddRange(audits);
        }
    }

    private async ValueTask WriteAsync(DbContext? context, bool async, CancellationToken ct)
    {
        if (context is null || !_pending.Remove(context, out var pending))
        {
            return;
        }

        var table = SetBasedSql.Describe(context.Model.FindEntityType(typeof(AuditEntry))!, skipIdentityKey: true)!;
        var json = SetBasedSql.Json(pending.Rows, table.Columns, static (row, p) => p.GetGetter().GetClrValue(row));
        await SetBasedSql.ExecuteAsync(context, SetBasedSql.Insert(table), json, returnsCount: false, async, ct);
    }

    private void Discard(DbContext? context)
    {
        if (context is not null && _pending.Remove(context, out var pending))
        {
            // The save may be tried again: the logged rows go back with it, its own rows are made anew.
            context.Set<AuditEntry>().AddRange(pending.Logged);
        }
    }

    private static bool IsNotAudited(Type type) => NotAudited.GetOrAdd(type, static t => t.GetCustomAttribute<NotAuditedAttribute>() is not null);

    private static bool IsMasked(IProperty property) =>
        Masked.GetOrAdd(property, static p => MaskedNames.Contains(p.Name) || p.PropertyInfo?.GetCustomAttribute<AuditMaskAttribute>() is not null);

    private static string KeyOf(EntityEntry entry) =>
        string.Join(",", entry.Properties.Where(p => p.Metadata.IsPrimaryKey()).Select(p => p.CurrentValue?.ToString()));

    private static string? ChangesOf(EntityEntry entry)
    {
        var changes = new Dictionary<string, object?>();
        foreach (var property in entry.Properties)
        {
            var meta = property.Metadata;
            if (meta.IsPrimaryKey() || meta.IsShadowProperty() || meta.ClrType == typeof(byte[]))
            {
                continue;
            }

            var masked = IsMasked(meta);
            switch (entry.State)
            {
                case EntityState.Added:
                    if (property.CurrentValue is not null)
                    {
                        changes[meta.Name] = new { @new = masked ? "***" : property.CurrentValue };
                    }

                    break;
                case EntityState.Deleted:
                    changes[meta.Name] = new { old = masked ? "***" : property.OriginalValue };
                    break;
                case EntityState.Modified when property.IsModified && !Equals(property.OriginalValue, property.CurrentValue):
                    changes[meta.Name] = masked
                        ? new { old = (object?)"***", @new = (object?)"***" }
                        : new { old = property.OriginalValue, @new = property.CurrentValue };
                    break;
            }
        }

        return changes.Count == 0 ? null : JsonSerializer.Serialize(changes, AuditJson);
    }

    /// <summary>Enums are written by name, so the audit log reads "Paper" rather than 2.</summary>
    private static readonly JsonSerializerOptions AuditJson = new(JsonSerializerDefaults.Web)
    {
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() },
    };
}
