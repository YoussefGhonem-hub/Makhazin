using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;

namespace Makhazin.Modules.Core.Application;

/// <summary>Removed attachments: restorable for 30 days; purging also deletes the stored file.</summary>
internal sealed class AttachmentRecyclable(CoreDbContext db, IFileStorage files) : SoftDeleteRecyclable<CoreDbContext, Attachment>(db)
{
    public override string EntityType => "core.attachment";
    public override string ModuleKey => ModuleKeys.Core;
    public override string NameAr => "مرفق";
    public override string NameEn => "Attachment";
    public override string Permission => Makhazin.BuildingBlocks.Security.Permissions.Key(CoreModule.Attachments, Makhazin.BuildingBlocks.Security.PermissionAction.Edit);

    protected override string TitleOf(Attachment entity) => entity.FileName;

    protected override async Task HardDeleteAsync(IReadOnlyList<Attachment> entities, CancellationToken ct)
    {
        var keys = entities.Select(e => e.StorageKey).ToList();
        await base.HardDeleteAsync(entities, ct);
        foreach (var key in keys)
        {
            await files.DeleteAsync(key, ct);
        }
    }
}
