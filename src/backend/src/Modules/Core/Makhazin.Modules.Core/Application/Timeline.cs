using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Core.Application;

/// <summary>Adds timeline entries (status changes, approvals, attachments, system events) to the core context.</summary>
public sealed class TimelineWriter(CoreDbContext db, ICurrentUser user, TimeProvider time)
{
    public ActivityEntry Add(string entityType, Guid entityId, ActivityKind kind, string? body, object? data = null, IReadOnlyCollection<Guid>? mentions = null)
    {
        var entry = new ActivityEntry
        {
            EntityType = entityType,
            EntityId = entityId,
            Kind = kind,
            Body = body,
            Data = data is null ? null : JsonSerializer.Serialize(data, OutboxExtensions.Json),
            Mentions = mentions?.ToList() ?? [],
            CreatedBy = user.UserId,
            CreatedAt = time.GetUtcNow(),
        };
        db.Activities.Add(entry);
        return entry;
    }

    public void StatusChanged(Document document, DocumentStatus from, string? reason = null) =>
        Add(document.TypeKey, document.Id, ActivityKind.StatusChange, $"status:{document.Status}",
            new { from = from.ToString(), to = document.Status.ToString(), number = document.DisplayNumber, reason });
}

internal sealed class ActivityLog(TimelineWriter writer, CoreDbContext db) : IActivityLog
{
    public async Task AddAsync(string entityType, Guid entityId, string body, object? data, CancellationToken ct)
    {
        writer.Add(entityType, entityId, ActivityKind.System, body, data);
        await db.SaveChangesAsync(ct);
    }
}

internal sealed class DocumentLinks(CoreDbContext db, TimeProvider time) : IDocumentLinks
{
    public void Link(string sourceType, Guid sourceId, string targetType, Guid targetId, DocumentLinkKind kind) =>
        db.DocumentLinks.Add(new DocumentLink
        {
            SourceType = sourceType,
            SourceId = sourceId,
            TargetType = targetType,
            TargetId = targetId,
            Kind = kind,
            CreatedAt = time.GetUtcNow(),
        });

    public void LinkLine(string sourceType, Guid sourceDocumentId, Guid sourceLineId, string targetType, Guid targetDocumentId, Guid targetLineId, decimal quantity) =>
        db.DocumentLineLinks.Add(new DocumentLineLink
        {
            SourceType = sourceType,
            SourceDocumentId = sourceDocumentId,
            SourceLineId = sourceLineId,
            TargetType = targetType,
            TargetDocumentId = targetDocumentId,
            TargetLineId = targetLineId,
            Quantity = quantity,
        });

    public async Task<IReadOnlyDictionary<Guid, decimal>> TakenQuantitiesAsync(string sourceType, IReadOnlyCollection<Guid> sourceLineIds, Guid? excludingTargetDocumentId, CancellationToken ct)
    {
        var ids = sourceLineIds.ToList();
        return await db.DocumentLineLinks.AsNoTracking()
            .Where(l => l.SourceType == sourceType && ids.Contains(l.SourceLineId) && !l.IsVoid && l.TargetDocumentId != excludingTargetDocumentId)
            .GroupBy(l => l.SourceLineId)
            .Select(g => new { g.Key, Quantity = g.Sum(l => l.Quantity) })
            .ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
    }

    public async Task ClearLineLinksAsync(Guid targetDocumentId, CancellationToken ct)
    {
        db.DocumentLineLinks.RemoveRange(await db.DocumentLineLinks.Where(l => l.TargetDocumentId == targetDocumentId).ToListAsync(ct));
        db.DocumentLinks.RemoveRange(await db.DocumentLinks.Where(l => l.TargetId == targetDocumentId && l.Kind == DocumentLinkKind.CopiedFrom).ToListAsync(ct));
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);

    /// <summary>A cancelled target frees the quantity it took.</summary>
    public async Task VoidLineLinksAsync(Guid targetDocumentId, CancellationToken ct)
    {
        foreach (var link in await db.DocumentLineLinks.Where(l => l.TargetDocumentId == targetDocumentId && !l.IsVoid).ToListAsync(ct))
        {
            link.IsVoid = true;
        }
    }
}
