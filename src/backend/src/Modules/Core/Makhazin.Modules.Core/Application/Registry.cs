using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Core.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;

namespace Makhazin.Modules.Core.Application;

/// <summary>Every document type and timeline entity the installed modules registered.</summary>
public sealed class DocumentRegistry(IEnumerable<DocumentTypeDefinition> definitions, IEnumerable<TimelineEntityDefinition> timeline)
{
    private readonly Dictionary<string, DocumentTypeDefinition> _types = definitions.ToDictionary(d => d.Key, StringComparer.Ordinal);
    private readonly Dictionary<string, TimelineEntityDefinition> _timeline = timeline.GroupBy(t => t.EntityType).ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);

    public IReadOnlyCollection<DocumentTypeDefinition> Types => _types.Values;

    public DocumentTypeDefinition Get(string typeKey) =>
        _types.GetValueOrDefault(typeKey) ?? throw ApiException.NotFound(CoreErrorCodes.UnknownDocumentType);

    public bool IsDocument(string typeKey) => _types.ContainsKey(typeKey);

    public TimelineEntityDefinition TimelineEntity(string entityType) =>
        _timeline.GetValueOrDefault(entityType) ?? throw ApiException.NotFound(CoreErrorCodes.UnknownEntityType);
}

public sealed record DocumentPosted(string TypeKey, Guid DocumentId, string Number, Guid BranchId, DateTimeOffset PostedAt) : IIntegrationEvent;

public sealed record DocumentCancelled(string TypeKey, Guid DocumentId, string DisplayNumber, Guid? ReversalId, DateTimeOffset CancelledAt) : IIntegrationEvent;

/// <summary>
/// Rule R2 on every save: a posted document only changes to become cancelled; a cancelled document
/// never changes; lines of a posted or cancelled document never change.
/// </summary>
internal sealed class PostedDocumentGuard : ISaveChangesGuard
{
    private static readonly HashSet<string> CancellationFields =
    [
        nameof(Document.Status), nameof(Document.CancelledBy), nameof(Document.CancelledAt),
        nameof(Document.CancellationReason), nameof(Document.ReversedById), nameof(Document.UpdatedAt), nameof(Document.UpdatedBy),
    ];

    public void Check(EntityEntry entry)
    {
        switch (entry.Entity)
        {
            case Document when entry.State is EntityState.Modified or EntityState.Deleted:
                var original = (DocumentStatus)entry.Property(nameof(Document.Status)).OriginalValue!;
                if (original == DocumentStatus.Cancelled
                    || (original == DocumentStatus.Posted && (entry.State == EntityState.Deleted
                        || entry.Properties.Any(p => p.IsModified && !CancellationFields.Contains(p.Metadata.Name))
                        || (DocumentStatus)entry.Property(nameof(Document.Status)).CurrentValue! is not (DocumentStatus.Posted or DocumentStatus.Cancelled))))
                {
                    throw ApiException.Conflict(CoreErrorCodes.DocumentPosted);
                }

                break;

            case IDocumentLine line when entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted:
                var parent = entry.Context.ChangeTracker.Entries<Document>().FirstOrDefault(d => d.Entity.Id == line.DocumentId);
                if (parent is not null && (DocumentStatus)parent.Property(nameof(Document.Status)).OriginalValue! is DocumentStatus.Posted or DocumentStatus.Cancelled
                    && parent.State != EntityState.Added)
                {
                    throw ApiException.Conflict(CoreErrorCodes.DocumentPosted);
                }

                break;
        }
    }
}
