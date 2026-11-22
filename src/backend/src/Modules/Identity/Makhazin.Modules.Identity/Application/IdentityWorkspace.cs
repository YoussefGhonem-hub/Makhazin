using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Identity.Application;

public sealed class MemberRow
{
    public Guid Id { get; set; }
    public string DisplayName { get; set; } = "";
    public string Email { get; set; } = "";
    public string? Phone { get; set; }
    public bool IsOwner { get; set; }
    public bool IsActive { get; set; }
    public string Kind { get; set; } = "";
    public DateTimeOffset JoinedAt { get; set; }
}

internal sealed class MembersList : ListSource<MemberRow>
{
    public override string Key => "identity.users";
    public override string ModuleKey => ModuleKeys.Identity;
    public override string ViewPermission => Permissions.Key(IdentityModule.Users, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(IdentityModule.Users, PermissionAction.Export);
    public override string DefaultSort => "displayName";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("displayName", "الاسم", "Name", ListFieldType.Text, Searchable: true),
        new("email", "البريد الإلكتروني", "Email", ListFieldType.Text, Searchable: true),
        new("phone", "الموبايل", "Mobile", ListFieldType.Text, Searchable: true),
        new("isOwner", "المالك", "Owner", ListFieldType.Boolean),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
        new("kind", "النوع", "Kind", ListFieldType.Enum, Groupable: true,
            Options: [new("Member", "مستخدم", "Member"), new("ExternalAccountant", "محاسب خارجي", "External accountant")]),
        new("joinedAt", "تاريخ الانضمام", "Joined", ListFieldType.DateTime),
    ];

    public override Task<IQueryable<MemberRow>> QueryAsync(IServiceProvider services, CancellationToken ct) =>
        Task.FromResult(services.GetRequiredService<AccessDbContext>().Users.Select(u => new MemberRow
        {
            Id = u.UserId, DisplayName = u.DisplayName, Email = u.Email, Phone = u.Phone, IsOwner = u.IsOwner, IsActive = u.IsActive, Kind = u.Kind, JoinedAt = u.JoinedAt,
        }));
}

internal sealed class MembersSearch(AccessDbContext db) : ISearchProvider
{
    public string Key => "users";
    public string ModuleKey => ModuleKeys.Identity;
    public string GroupAr => "المستخدمون";
    public string GroupEn => "Users";
    public string Permission => Permissions.Key(IdentityModule.Users, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct) =>
        await db.Users.AsNoTracking()
            .Where(u => EF.Functions.Collate(u.DisplayName, "Arabic_CI_AI").Contains(term) || u.Email.Contains(term) || (u.Phone != null && u.Phone.Contains(term)))
            .OrderBy(u => u.DisplayName).Take(take)
            .Select(u => new SearchHit(u.UserId, u.DisplayName, u.Email, "/settings/users/" + u.UserId))
            .ToListAsync(ct);
}
