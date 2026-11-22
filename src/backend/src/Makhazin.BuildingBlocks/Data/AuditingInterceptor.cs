using System.Reflection;
using System.Text.Json;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Diagnostics;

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
/// 4. one <see cref="AuditEntry"/> per changed entity, saved in the same transaction (SPEC §4.2).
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

    private readonly ISaveChangesGuard[] _guards = guards.ToArray();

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

    private void Process(DbContext? context)
    {
        if (context is null)
        {
            return;
        }

        context.ChangeTracker.DetectChanges();
        var now = time.GetUtcNow();
        var userId = currentUser.UserId;
        var auditMapped = context.Model.FindEntityType(typeof(AuditEntry)) is not null;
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

            if (!auditMapped || entry.Metadata.IsOwned() || entry.Metadata.ClrType.GetCustomAttribute<NotAuditedAttribute>() is not null)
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

        if (audits.Count > 0)
        {
            context.Set<AuditEntry>().AddRange(audits);
        }
    }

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

            var masked = MaskedNames.Contains(meta.Name)
                         || meta.PropertyInfo?.GetCustomAttribute<AuditMaskAttribute>() is not null;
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
