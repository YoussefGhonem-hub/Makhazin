using System.Text.Json;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.BuildingBlocks.Data;

/// <summary>
/// One row of the append-only audit log (SPEC §4.2): who, when, from which device, and the values
/// before and after. Tenant databases keep it in <c>core.AuditEntries</c>; the catalog in
/// <c>platform.AuditEntries</c>. A trigger rejects every UPDATE and DELETE, even from the owner.
/// </summary>
[NotAudited]
public sealed class AuditEntry
{
    public long Id { get; set; }
    public DateTimeOffset OccurredAt { get; set; }
    public Guid? UserId { get; set; }
    public string? UserName { get; set; }
    public Guid? TenantId { get; set; }

    /// <summary>Created, Updated, Deleted, SoftDeleted, Restored, or a named action such as "Posted" or "SignIn".</summary>
    public string Action { get; set; } = "";
    public string EntityType { get; set; } = "";
    public string EntityId { get; set; } = "";

    /// <summary>JSON object: property name to { old, new }.</summary>
    public string? Changes { get; set; }
    public string? Summary { get; set; }
    public string? IpAddress { get; set; }
    public string? UserAgent { get; set; }
    public string? DeviceId { get; set; }
    public string? CorrelationId { get; set; }
}

/// <summary>
/// An integration event waiting to be handled (outbox pattern). Written in the same transaction as
/// the change that raised it; a background dispatcher delivers it (P3 in-process, Part B externally).
/// </summary>
[NotAudited]
public sealed class OutboxMessage
{
    public Guid Id { get; set; } = NewId.Next();
    public string Type { get; set; } = "";
    public string Payload { get; set; } = "";
    public DateTimeOffset OccurredAt { get; set; }
    public DateTimeOffset NextAttemptAt { get; set; }
    public DateTimeOffset? ProcessedAt { get; set; }
    public int Attempts { get; set; }
    public string? LastError { get; set; }
    public string? CorrelationId { get; set; }
}

/// <summary>Marker for events written to the outbox. Keep them small, serializable records.</summary>
public interface IIntegrationEvent;

public interface IIntegrationEventHandler<in TEvent> where TEvent : IIntegrationEvent
{
    Task HandleAsync(TEvent @event, CancellationToken ct);
}

public static class OutboxExtensions
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>Queues <paramref name="event"/> in the outbox of <paramref name="context"/>'s database; it is saved with the next SaveChanges.</summary>
    public static void Publish(this DbContext context, IIntegrationEvent @event, DateTimeOffset now, string? correlationId = null)
    {
        context.Set<OutboxMessage>().Add(new OutboxMessage
        {
            Type = @event.GetType().FullName!,
            Payload = JsonSerializer.Serialize(@event, @event.GetType(), Json),
            OccurredAt = now,
            NextAttemptAt = now,
            CorrelationId = correlationId,
        });
    }
}
