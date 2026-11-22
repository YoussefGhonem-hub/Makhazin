using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Platform.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Core.Application;

public sealed record ActivityDto(Guid Id, ActivityKind Kind, string? Body, string? Data, IReadOnlyList<Guid> Mentions,
    Guid? CreatedBy, string? CreatedByName, DateTimeOffset CreatedAt, DateTimeOffset? EditedAt, bool CanEdit);

public sealed record AttachmentDto(Guid Id, string FileName, string ContentType, long SizeBytes, Guid? UploadedBy, string? UploadedByName, DateTimeOffset UploadedAt);

/// <summary>
/// Access to an entity's timeline and attachments: the entity type's view (or edit) permission,
/// and for documents also the user's branch scope.
/// </summary>
public sealed class EntityAccess(DocumentRegistry registry, IEnumerable<IDocumentStore> stores, IPermissionChecker permissions, IDataScopeProvider scopes)
{
    public async Task DemandAsync(string entityType, Guid entityId, bool edit, CancellationToken ct)
    {
        var definition = registry.TimelineEntity(entityType);
        await permissions.DemandAsync(edit ? definition.EditPermission : definition.ViewPermission, ct);
        if (registry.IsDocument(entityType))
        {
            var store = stores.First(s => s.TypeKey == entityType);
            var summary = (await store.SummariesAsync([entityId], ct)).FirstOrDefault() ?? throw ApiException.NotFound();
            if (!(await scopes.GetAsync(ct)).Allows(summary.BranchId))
            {
                throw ApiException.NotFound();
            }
        }
    }
}

/// <summary>The timeline (chatter): comments with @mentions, and the system's own entries.</summary>
public sealed class TimelineService(
    CoreDbContext db,
    TimelineWriter writer,
    EntityAccess access,
    ITenantUserDirectory users,
    INotificationSender notifications,
    DocumentRegistry registry,
    ICurrentUser user,
    TimeProvider time)
{
    public const string MentionAlert = "core.mention";

    public async Task<IReadOnlyList<ActivityDto>> ListAsync(string entityType, Guid entityId, CancellationToken ct)
    {
        await access.DemandAsync(entityType, entityId, edit: false, ct);
        var entries = await db.Activities.AsNoTracking().Where(a => a.EntityType == entityType && a.EntityId == entityId)
            .OrderByDescending(a => a.CreatedAt).Take(500).ToListAsync(ct);
        var names = await users.DisplayNamesAsync(entries.Where(e => e.CreatedBy is not null).Select(e => e.CreatedBy!.Value), ct);
        return entries.Select(e => new ActivityDto(e.Id, e.Kind, e.Body, e.Data, e.Mentions, e.CreatedBy,
            e.CreatedBy is { } by ? names.GetValueOrDefault(by) : null, e.CreatedAt, e.EditedAt,
            e.Kind == ActivityKind.Comment && e.CreatedBy == user.UserId)).ToList();
    }

    public async Task<ActivityDto> CommentAsync(string entityType, Guid entityId, string body, IReadOnlyList<Guid>? mentions, CancellationToken ct)
    {
        await access.DemandAsync(entityType, entityId, edit: false, ct);
        var mentioned = (mentions ?? []).Distinct().Where(m => m != user.UserId).ToList();
        var entry = writer.Add(entityType, entityId, ActivityKind.Comment, body.Trim(), mentions: mentioned);
        await db.SaveChangesAsync(ct);
        if (mentioned.Count > 0)
        {
            var link = registry.IsDocument(entityType) ? registry.Get(entityType).Route.Replace("{id}", entityId.ToString()) : null;
            await notifications.SendAsync(new NotificationRequest(mentioned, MentionAlert,
                new Dictionary<string, string> { ["by"] = user.DisplayName ?? "", ["text"] = body.Length > 140 ? body[..140] : body },
                link, entityType, entityId.ToString()), ct);
        }

        return new ActivityDto(entry.Id, entry.Kind, entry.Body, null, entry.Mentions, entry.CreatedBy, user.DisplayName, entry.CreatedAt, null, true);
    }

    public async Task EditAsync(Guid id, string body, CancellationToken ct)
    {
        var entry = await OwnCommentAsync(id, ct);
        entry.Body = body.Trim();
        entry.EditedAt = time.GetUtcNow();
        await db.SaveChangesAsync(ct);
    }

    public async Task DeleteAsync(Guid id, CancellationToken ct)
    {
        db.Activities.Remove(await OwnCommentAsync(id, ct));
        await db.SaveChangesAsync(ct);
    }

    private async Task<ActivityEntry> OwnCommentAsync(Guid id, CancellationToken ct)
    {
        var entry = await db.Activities.FirstOrDefaultAsync(a => a.Id == id && a.Kind == ActivityKind.Comment, ct) ?? throw ApiException.NotFound();
        if (entry.CreatedBy != user.UserId)
        {
            throw ApiException.Forbidden();
        }

        return entry;
    }
}

/// <summary>
/// Attachments (SPEC §4.4): images and PDFs, checked by their first bytes, within the plan's size limit
/// and storage quota. Files are served only through the authorized download endpoint.
/// </summary>
public sealed class AttachmentService(
    CoreDbContext db,
    EntityAccess access,
    TimelineWriter timeline,
    IFileStorage files,
    IPlanLimits limits,
    ITenantUserDirectory users,
    ITenantContext tenant,
    ICurrentUser user,
    TimeProvider time)
{
    private static readonly Dictionary<string, Func<byte[], bool>> Signatures = new()
    {
        ["application/pdf"] = b => b is [0x25, 0x50, 0x44, 0x46, ..],
        ["image/png"] = b => b is [0x89, 0x50, 0x4E, 0x47, ..],
        ["image/jpeg"] = b => b is [0xFF, 0xD8, 0xFF, ..],
        ["image/gif"] = b => b is [0x47, 0x49, 0x46, ..],
        ["image/webp"] = b => b.Length >= 12 && b[0] == 0x52 && b[1] == 0x49 && b[2] == 0x46 && b[3] == 0x46 && b[8] == 0x57 && b[9] == 0x45 && b[10] == 0x42 && b[11] == 0x50,
        ["image/heic"] = b => b.Length >= 12 && b[4] == 0x66 && b[5] == 0x74 && b[6] == 0x79 && b[7] == 0x70,
    };

    public async Task<IReadOnlyList<AttachmentDto>> ListAsync(string entityType, Guid entityId, CancellationToken ct)
    {
        await access.DemandAsync(entityType, entityId, edit: false, ct);
        var list = await db.Attachments.AsNoTracking().Where(a => a.EntityType == entityType && a.EntityId == entityId)
            .OrderByDescending(a => a.UploadedAt).ToListAsync(ct);
        var names = await users.DisplayNamesAsync(list.Where(a => a.UploadedBy is not null).Select(a => a.UploadedBy!.Value), ct);
        return list.Select(a => ToDto(a, names)).ToList();
    }

    public async Task<AttachmentDto> UploadAsync(string entityType, Guid entityId, string fileName, string contentType, long length, Stream content, CancellationToken ct)
    {
        await access.DemandAsync(entityType, entityId, edit: true, ct);
        var plan = await limits.GetAsync(tenant.Tenant.Id, ct);
        if (length <= 0 || length > plan.MaxAttachmentMb * 1024L * 1024L)
        {
            throw ApiException.BadRequest(CoreErrorCodes.FileTooLarge, details: new { maxMb = plan.MaxAttachmentMb });
        }

        var used = await db.Attachments.IgnoreQueryFilters().SumAsync(a => (long?)a.SizeBytes, ct) ?? 0;
        if (used + length > plan.StorageQuotaMb * 1024L * 1024L)
        {
            throw ApiException.Conflict(CoreErrorCodes.StorageQuotaExceeded, details: new { quotaMb = plan.StorageQuotaMb });
        }

        var buffer = new MemoryStream();
        await content.CopyToAsync(buffer, ct);
        var head = buffer.GetBuffer().AsSpan(0, (int)Math.Min(16, buffer.Length)).ToArray();
        if (!Signatures.TryGetValue(contentType, out var check) || !check(head))
        {
            throw ApiException.BadRequest(CoreErrorCodes.FileTypeNotAllowed);
        }

        buffer.Position = 0;
        var safeName = Path.GetFileName(fileName);
        if (safeName.Length > 255)
        {
            safeName = safeName[^255..];
        }

        var key = await files.SaveAsync(tenant.Tenant.Id, "attachments", safeName, buffer, ct);
        var attachment = new Attachment
        {
            EntityType = entityType,
            EntityId = entityId,
            FileName = safeName,
            ContentType = contentType,
            SizeBytes = buffer.Length,
            StorageKey = key,
            UploadedBy = user.UserId,
            UploadedAt = time.GetUtcNow(),
        };
        db.Attachments.Add(attachment);
        timeline.Add(entityType, entityId, ActivityKind.Attachment, safeName, new { attachmentId = attachment.Id, action = "added" });
        await db.SaveChangesAsync(ct);
        return ToDto(attachment, new Dictionary<Guid, string>());
    }

    public async Task<(Stream Content, string ContentType, string FileName)> DownloadAsync(Guid id, CancellationToken ct)
    {
        var attachment = await db.Attachments.AsNoTracking().FirstOrDefaultAsync(a => a.Id == id, ct) ?? throw ApiException.NotFound();
        await access.DemandAsync(attachment.EntityType, attachment.EntityId, edit: false, ct);
        return (await files.OpenReadAsync(attachment.StorageKey, ct), attachment.ContentType, attachment.FileName);
    }

    /// <summary>Moves the file to the recycle bin (the file itself is purged after 30 days).</summary>
    public async Task DeleteAsync(Guid id, CancellationToken ct)
    {
        var attachment = await db.Attachments.FirstOrDefaultAsync(a => a.Id == id, ct) ?? throw ApiException.NotFound();
        if (attachment.UploadedBy != user.UserId)
        {
            await access.DemandAsync(attachment.EntityType, attachment.EntityId, edit: true, ct);
        }

        db.Attachments.Remove(attachment);
        timeline.Add(attachment.EntityType, attachment.EntityId, ActivityKind.Attachment, attachment.FileName, new { attachmentId = attachment.Id, action = "removed" });
        await db.SaveChangesAsync(ct);
    }

    private static AttachmentDto ToDto(Attachment a, IReadOnlyDictionary<Guid, string> names) =>
        new(a.Id, a.FileName, a.ContentType, a.SizeBytes, a.UploadedBy, a.UploadedBy is { } by ? names.GetValueOrDefault(by) : null, a.UploadedAt);
}
