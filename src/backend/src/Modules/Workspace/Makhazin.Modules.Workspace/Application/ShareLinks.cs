using System.Security.Cryptography;
using System.Text;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.Modules.Workspace.Domain;
using Makhazin.Modules.Workspace.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Workspace.Application;

public sealed record ShareLinkDto(Guid Id, string EntityType, Guid EntityId, ShareLinkPurpose Purpose, DateTimeOffset ExpiresAt, DateTimeOffset CreatedAt,
    DateTimeOffset? RevokedAt, int ViewCount, ShareResponse? Response, DateTimeOffset? RespondedAt, string? ResponderName, string? ResponseComment, string? Url,
    string? ResponderIp = null);

public sealed record PublicShareDto(string TenantName, string TypeNameAr, string TypeNameEn, string Number, DateOnly DocumentDate, decimal? Amount,
    DocumentStatus Status, ShareLinkPurpose Purpose, DateTimeOffset ExpiresAt, ShareResponse? Response, DateTimeOffset? RespondedAt);

/// <summary>
/// Signed, expiring public links to a document (P4): the recipient views and downloads it, and for an
/// approval link accepts or rejects it once. The token carries the tenant, so no sign-in is needed.
/// </summary>
public sealed class ShareLinkService(
    WorkspaceDbContext db,
    PrintService print,
    IEnumerable<IDocumentStore> stores,
    IActivityLog activity,
    INotificationSender notifications,
    ITenantContext tenant,
    ICurrentUser user,
    IConfiguration configuration,
    TimeProvider time,
    TenantDatabase database,
    IRequestInfo request,
    IEnumerable<IShareLinkResponseHandler> handlers)
{
    public const string RespondedAlert = "workspace.share.responded";

    public async Task<ShareLinkDto> CreateAsync(string entityType, Guid entityId, ShareLinkPurpose purpose, int days, Guid? templateId, CancellationToken ct)
    {
        await print.DemandPrintAsync(entityType, ct);
        var summary = await SummaryAsync(entityType, entityId, ct) ?? throw ApiException.NotFound();
        var secret = Convert.ToBase64String(RandomNumberGenerator.GetBytes(24)).Replace('+', '-').Replace('/', '_').TrimEnd('=');
        var token = $"{tenant.Tenant.Id:N}.{secret}";
        var now = time.GetUtcNow();
        var link = new ShareLink
        {
            TokenHash = Hash(token),
            EntityType = entityType,
            EntityId = entityId,
            Purpose = purpose,
            TemplateId = templateId,
            ExpiresAt = now.AddDays(Math.Clamp(days, 1, 90)),
            CreatedBy = user.UserId,
            CreatedAt = now,
        };
        db.ShareLinks.Add(link);
        await db.SaveChangesAsync(ct);
        await activity.AddAsync(entityType, entityId, "shared", new { linkId = link.Id, purpose = purpose.ToString(), number = summary.Number ?? summary.DraftReference }, ct);
        return ToDto(link, $"{PublicUrl}/s/{token}");
    }

    public async Task<IReadOnlyList<ShareLinkDto>> ListAsync(string entityType, Guid entityId, CancellationToken ct)
    {
        await print.DemandPrintAsync(entityType, ct);
        return (await db.ShareLinks.AsNoTracking().Where(l => l.EntityType == entityType && l.EntityId == entityId).OrderByDescending(l => l.CreatedAt).ToListAsync(ct))
            .Select(l => ToDto(l, null)).ToList();
    }

    public async Task RevokeAsync(Guid id, CancellationToken ct)
    {
        var link = await db.ShareLinks.FirstOrDefaultAsync(l => l.Id == id, ct) ?? throw ApiException.NotFound();
        await print.DemandPrintAsync(link.EntityType, ct);
        link.RevokedAt ??= time.GetUtcNow();
        await db.SaveChangesAsync(ct);
    }

    // -------- public side (runs in a scope bound to the token's tenant) --------

    public async Task<PublicShareDto> ViewAsync(string token, CancellationToken ct)
    {
        var link = await ActiveAsync(token, ct);
        var summary = await SummaryAsync(link.EntityType, link.EntityId, ct) ?? throw ApiException.NotFound("LINK_NOT_FOUND");
        link.ViewCount++;
        link.LastViewedAt = time.GetUtcNow();
        await db.SaveChangesAsync(ct);
        var type = print.Type(link.EntityType);
        return new PublicShareDto(tenant.Tenant.Name, type.NameAr, type.NameEn, summary.Number ?? summary.DraftReference, summary.DocumentDate, summary.Amount,
            summary.Status, link.Purpose, link.ExpiresAt, link.Response, link.RespondedAt);
    }

    public async Task<(byte[] Pdf, string FileName)> PdfAsync(string token, CancellationToken ct)
    {
        var link = await ActiveAsync(token, ct);
        return await print.RenderAsync(link.EntityType, link.EntityId, link.TemplateId, ct);
    }

    public async Task RespondAsync(string token, bool accept, string name, string? comment, CancellationToken ct)
    {
        var link = await ActiveAsync(token, ct);
        if (link.Purpose != ShareLinkPurpose.Approval)
        {
            throw ApiException.BadRequest("LINK_IS_VIEW_ONLY");
        }

        if (link.Response is not null)
        {
            throw ApiException.Conflict("ALREADY_RESPONDED");
        }

        // The document's module hears the response in the same transaction (P12: an expired quotation is refused, an accepted one recorded).
        await database.InTransactionAsync(async () =>
        {
            link.Response = accept ? ShareResponse.Accepted : ShareResponse.Rejected;
            link.RespondedAt = time.GetUtcNow();
            link.ResponderName = name.Trim();
            link.ResponseComment = comment?.Trim();
            link.ResponderIp = Limit(request.IpAddress, 64);
            link.ResponderUserAgent = Limit(request.UserAgent, 512);
            var response = new ShareLinkResponse(link.Id, link.EntityType, link.EntityId, accept, link.ResponderName, link.ResponseComment, link.ResponderIp,
                link.ResponderUserAgent, link.RespondedAt.Value);
            foreach (var handler in handlers.Where(h => h.Handles(link.EntityType)))
            {
                await handler.OnRespondedAsync(response, ct);
            }

            await db.SaveChangesAsync(ct);
        }, ct);
        await activity.AddAsync(link.EntityType, link.EntityId, accept ? "share:accepted" : "share:rejected",
            new { linkId = link.Id, by = link.ResponderName, comment = link.ResponseComment, ip = link.ResponderIp }, ct);
        if (link.CreatedBy is { } creator)
        {
            var type = print.Type(link.EntityType);
            await notifications.SendAsync(new NotificationRequest([creator], RespondedAlert,
                new Dictionary<string, string> { ["decision"] = accept ? "accepted" : "rejected", ["by"] = link.ResponderName ?? name.Trim(), ["typeAr"] = type.NameAr, ["typeEn"] = type.NameEn },
                type.Route.Replace("{id}", link.EntityId.ToString()), link.EntityType, link.EntityId.ToString()), ct);
        }
    }

    /// <summary>The tenant a token belongs to (its first part), before the scope is bound.</summary>
    public static Guid TenantOf(string token) =>
        token.Split('.') is [var id, _] && Guid.TryParseExact(id, "N", out var tenantId) ? tenantId : throw ApiException.NotFound("LINK_NOT_FOUND");

    private async Task<ShareLink> ActiveAsync(string token, CancellationToken ct)
    {
        var hash = Hash(token);
        var link = await db.ShareLinks.FirstOrDefaultAsync(l => l.TokenHash == hash, ct) ?? throw ApiException.NotFound("LINK_NOT_FOUND");
        if (link.RevokedAt is not null || link.ExpiresAt <= time.GetUtcNow())
        {
            throw new ApiException(410, "LINK_EXPIRED");
        }

        return link;
    }

    private async Task<DocumentSummary?> SummaryAsync(string entityType, Guid entityId, CancellationToken ct) =>
        stores.FirstOrDefault(s => s.TypeKey == entityType) is { } store ? (await store.SummariesAsync([entityId], ct)).FirstOrDefault() : null;

    private string PublicUrl => (configuration["App:PublicUrl"] ?? "http://localhost:4200").TrimEnd('/');

    private static string? Limit(string? value, int max) => value is null ? null : value.Length > max ? value[..max] : value;

    private static string Hash(string token) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)));

    private static ShareLinkDto ToDto(ShareLink l, string? url) => new(l.Id, l.EntityType, l.EntityId, l.Purpose, l.ExpiresAt, l.CreatedAt, l.RevokedAt, l.ViewCount,
        l.Response, l.RespondedAt, l.ResponderName, l.ResponseComment, url, l.ResponderIp);
}
