using System.Globalization;
using System.Text.Json;
using ClosedXML.Excel;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.Modules.Workspace.Domain;
using Makhazin.Modules.Workspace.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using QuestPDF.Fluent;
using QuestPDF.Helpers;
using QuestPDF.Infrastructure;

namespace Makhazin.Modules.Workspace.Application;

// ------------------------------------------------------------------------------------------------
// Custom fields
// ------------------------------------------------------------------------------------------------

internal sealed class CustomFieldService(WorkspaceDbContext db) : ICustomFields
{
    private Dictionary<string, IReadOnlyList<CustomFieldInfo>>? _cache;

    public async Task<IReadOnlyList<CustomFieldInfo>> DefinitionsAsync(string entityType, CancellationToken ct = default)
    {
        _cache ??= [];
        if (_cache.TryGetValue(entityType, out var cached))
        {
            return cached;
        }

        var list = (await db.CustomFields.AsNoTracking().Where(f => f.EntityType == entityType && f.IsActive).OrderBy(f => f.SortOrder).ThenBy(f => f.Key).ToListAsync(ct))
            .Select(ToInfo).ToList();
        return _cache[entityType] = list;
    }

    public async Task ValidateAsync(string entityType, IReadOnlyDictionary<string, JsonElement>? values, CancellationToken ct = default)
    {
        var errors = new Dictionary<string, string[]>();
        var definitions = await DefinitionsAsync(entityType, ct);
        values ??= new Dictionary<string, JsonElement>();
        foreach (var key in values.Keys.Where(k => definitions.All(d => d.Key != k)))
        {
            errors[$"customFields.{key}"] = ["UNKNOWN_FIELD"];
        }

        foreach (var definition in definitions)
        {
            var present = values.TryGetValue(definition.Key, out var value) && value.ValueKind is not (JsonValueKind.Null or JsonValueKind.Undefined)
                          && !(value.ValueKind == JsonValueKind.String && string.IsNullOrWhiteSpace(value.GetString()));
            if (!present)
            {
                if (definition.IsRequired)
                {
                    errors[$"customFields.{definition.Key}"] = ["REQUIRED"];
                }

                continue;
            }

            if (!TryParse(definition, value, out _))
            {
                errors[$"customFields.{definition.Key}"] = ["INVALID_VALUE"];
            }
        }

        if (errors.Count > 0)
        {
            throw ApiException.Validation(errors);
        }
    }

    public async Task SaveAsync(string entityType, Guid entityId, IReadOnlyDictionary<string, JsonElement>? values, CancellationToken ct = default)
    {
        await ValidateAsync(entityType, values, ct);
        db.CustomFieldValues.RemoveRange(await db.CustomFieldValues.Where(v => v.EntityType == entityType && v.EntityId == entityId).ToListAsync(ct));
        foreach (var definition in await DefinitionsAsync(entityType, ct))
        {
            if (values is null || !values.TryGetValue(definition.Key, out var raw) || !TryParse(definition, raw, out var parsed) || parsed is null)
            {
                continue;
            }

            var row = new CustomFieldValue { EntityType = entityType, EntityId = entityId, FieldKey = definition.Key };
            switch (parsed)
            {
                case decimal n:
                    row.ValueNumber = n;
                    row.ValueText = n.ToString(CultureInfo.InvariantCulture);
                    break;
                case DateOnly d:
                    row.ValueDate = d;
                    row.ValueText = d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
                    break;
                case bool b:
                    row.ValueBoolean = b;
                    row.ValueText = b ? "true" : "false";
                    break;
                default:
                    row.ValueText = parsed.ToString();
                    break;
            }

            db.CustomFieldValues.Add(row);
        }

        await db.SaveChangesAsync(ct);
    }

    public async Task<IReadOnlyDictionary<string, object?>> GetAsync(string entityType, Guid entityId, CancellationToken ct = default) =>
        (await GetManyAsync(entityType, [entityId], ct)).GetValueOrDefault(entityId) ?? new Dictionary<string, object?>();

    public async Task<IReadOnlyDictionary<Guid, IReadOnlyDictionary<string, object?>>> GetManyAsync(string entityType, IReadOnlyCollection<Guid> entityIds, CancellationToken ct = default)
    {
        var ids = entityIds.ToList();
        var rows = await db.CustomFieldValues.AsNoTracking().Where(v => v.EntityType == entityType && ids.Contains(v.EntityId)).ToListAsync(ct);
        return rows.GroupBy(r => r.EntityId).ToDictionary(g => g.Key,
            g => (IReadOnlyDictionary<string, object?>)g.ToDictionary(r => r.FieldKey,
                r => (object?)(r.ValueNumber ?? (object?)r.ValueDate?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) ?? r.ValueBoolean ?? (object?)r.ValueText)));
    }

    internal static bool TryParse(CustomFieldInfo definition, JsonElement value, out object? parsed)
    {
        parsed = null;
        try
        {
            switch (definition.Type)
            {
                case CustomFieldType.Number:
                    parsed = value.ValueKind == JsonValueKind.Number ? value.GetDecimal() : decimal.Parse(value.GetString()!, CultureInfo.InvariantCulture);
                    return true;
                case CustomFieldType.Date:
                    parsed = DateOnly.ParseExact(value.GetString()!, "yyyy-MM-dd", CultureInfo.InvariantCulture);
                    return true;
                case CustomFieldType.Boolean:
                    parsed = value.ValueKind is JsonValueKind.True or JsonValueKind.False ? value.GetBoolean() : bool.Parse(value.GetString()!);
                    return true;
                case CustomFieldType.Select:
                    var option = value.GetString();
                    parsed = option;
                    return definition.Options.Any(o => o.Value == option);
                default:
                    var text = value.ValueKind == JsonValueKind.String ? value.GetString() : value.ToString();
                    parsed = text?.Trim();
                    return text is { Length: <= 1000 };
            }
        }
        catch (Exception e) when (e is FormatException or InvalidOperationException or ArgumentNullException or OverflowException)
        {
            return false;
        }
    }

    internal static CustomFieldInfo ToInfo(CustomFieldDefinition f) =>
        new(f.Id, f.EntityType, f.Key, f.LabelAr, f.LabelEn, f.Type, f.Options, f.IsRequired, f.ShowInList, f.ShowInPrint, f.ShowInFilters, f.SortOrder);
}

// ------------------------------------------------------------------------------------------------
// Notifications: in the app (stored + SignalR push) and by email, by the user's channel choices.
// ------------------------------------------------------------------------------------------------

/// <summary>The SignalR hub of in-app notifications. Each user joins the group <c>{tenant}:{user}</c>.</summary>
[Authorize]
public sealed class NotificationsHub : Hub
{
    public static string Group(Guid tenantId, Guid userId) => $"{tenantId:N}:{userId:N}";

    public override async Task OnConnectedAsync()
    {
        var user = Context.User;
        if (Guid.TryParse(user?.FindFirst(MakhazinClaims.Tenant)?.Value, out var tenant) && Guid.TryParse(user?.FindFirst(MakhazinClaims.UserId)?.Value, out var id))
        {
            await Groups.AddToGroupAsync(Context.ConnectionId, Group(tenant, id));
        }

        await base.OnConnectedAsync();
    }
}

public sealed record NotificationDto(Guid Id, string AlertKey, IReadOnlyDictionary<string, string> Params, string? Link, string? EntityType, string? EntityId,
    DateTimeOffset CreatedAt, DateTimeOffset? ReadAt);

internal sealed class NotificationSender(
    WorkspaceDbContext db,
    IEnumerable<AlertDefinition> alerts,
    IUserAccounts accounts,
    IEmailSender email,
    IHubContext<NotificationsHub> hub,
    ITenantContext tenant,
    TimeProvider time,
    Microsoft.Extensions.Configuration.IConfiguration configuration,
    ILogger<NotificationSender> logger) : INotificationSender
{
    public async Task SendAsync(NotificationRequest request, CancellationToken ct = default)
    {
        var userIds = request.UserIds.Distinct().ToList();
        if (userIds.Count == 0)
        {
            return;
        }

        var alert = alerts.FirstOrDefault(a => a.Key == request.AlertKey);
        var preferences = await db.NotificationPreferences.AsNoTracking()
            .Where(p => p.AlertKey == request.AlertKey && userIds.Contains(p.UserId)).ToDictionaryAsync(p => p.UserId, ct);
        var now = time.GetUtcNow();
        var inApp = new List<Notification>();
        var emailTo = new List<Guid>();
        foreach (var userId in userIds)
        {
            var wantsInApp = preferences.TryGetValue(userId, out var p) ? p.InApp : alert?.DefaultChannels.Contains(NotificationChannel.InApp) ?? true;
            var wantsEmail = preferences.TryGetValue(userId, out p) ? p.Email : alert?.DefaultChannels.Contains(NotificationChannel.Email) ?? false;
            if (wantsInApp)
            {
                inApp.Add(new Notification
                {
                    UserId = userId,
                    AlertKey = request.AlertKey,
                    Params = request.Params.ToDictionary(),
                    Link = request.Link,
                    EntityType = request.EntityType,
                    EntityId = request.EntityId,
                    CreatedAt = now,
                });
            }

            if (wantsEmail)
            {
                emailTo.Add(userId);
            }
        }

        if (inApp.Count > 0)
        {
            db.Notifications.AddRange(inApp);
            await db.SaveChangesAsync(ct);
            foreach (var n in inApp)
            {
                await hub.Clients.Group(NotificationsHub.Group(tenant.Tenant.Id, n.UserId)).SendAsync("notification", ToDto(n), ct);
            }
        }

        if (emailTo.Count == 0)
        {
            return;
        }

        // Email never fails the business action that raised the notification.
        try
        {
            var users = await accounts.FindManyAsync(emailTo, ct);
            foreach (var user in users.Values.Where(u => u.IsActive))
            {
                var message = request.Email is { } custom
                    ? custom with { To = [user.Email] }
                    : Generic(alert, request, user.Email);
                await email.SendAsync(message, ct);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "Sending {Alert} emails failed", request.AlertKey);
        }
    }

    private EmailMessage Generic(AlertDefinition? alert, NotificationRequest request, string to)
    {
        var link = request.Link is null ? "" : $"{(configuration["App:PublicUrl"] ?? "http://localhost:4200").TrimEnd('/')}{request.Link}";
        var button = link.Length == 0 ? "" : $"""<p><a href="{System.Net.WebUtility.HtmlEncode(link)}" style="background:#0F4C45;color:#fff;padding:10px 20px;border-radius:999px;text-decoration:none">فتح | Open</a></p>""";
        return new EmailMessage([to], $"{alert?.NameAr} | {alert?.NameEn}",
            $"""<div dir="rtl" style="font-family:Segoe UI,Tahoma,sans-serif;color:#12312C"><h3 style="color:#0F4C45">{alert?.NameAr}</h3></div><div dir="ltr" style="font-family:Segoe UI,Tahoma,sans-serif;color:#12312C"><h3 style="color:#0F4C45">{alert?.NameEn}</h3>{button}</div>""");
    }

    internal static NotificationDto ToDto(Notification n) => new(n.Id, n.AlertKey, n.Params, n.Link, n.EntityType, n.EntityId, n.CreatedAt, n.ReadAt);
}

// ------------------------------------------------------------------------------------------------
// Global search
// ------------------------------------------------------------------------------------------------

public sealed record SearchGroupDto(string Key, string GroupAr, string GroupEn, IReadOnlyList<SearchHit> Hits);

public sealed class SearchService(IEnumerable<ISearchProvider> providers, IPermissionChecker permissions, IFeatureChecker features)
{
    public async Task<IReadOnlyList<SearchGroupDto>> SearchAsync(string? q, int take, CancellationToken ct)
    {
        var term = q?.Trim() ?? "";
        if (term.Length < 2)
        {
            return [];
        }

        var normalized = ArabicText.Normalize(term);
        var granted = await permissions.GetAsync(ct);
        var enabled = await features.EnabledModulesAsync(ct);
        var groups = new List<SearchGroupDto>();
        foreach (var provider in providers.Where(p => granted.Contains(p.Permission) && enabled.Contains(p.ModuleKey)))
        {
            var hits = await provider.SearchAsync(term, normalized, Math.Clamp(take, 1, 20), ct);
            if (hits.Count > 0)
            {
                groups.Add(new SearchGroupDto(provider.Key, provider.GroupAr, provider.GroupEn, hits));
            }
        }

        return groups;
    }
}

// ------------------------------------------------------------------------------------------------
// Recycle bin
// ------------------------------------------------------------------------------------------------

public sealed class RecycleBinService(IEnumerable<IRecyclable> sources, IPermissionChecker permissions, IFeatureChecker features, ITenantUserDirectory users)
{
    public const int RetentionDays = 30;

    public async Task<IReadOnlyList<RecycledItemDto>> ListAsync(CancellationToken ct)
    {
        var granted = await permissions.GetAsync(ct);
        var enabled = await features.EnabledModulesAsync(ct);
        var items = new List<(IRecyclable Source, RecycledItem Item)>();
        foreach (var source in sources.Where(s => granted.Contains(s.Permission) && enabled.Contains(s.ModuleKey)))
        {
            items.AddRange((await source.ListAsync(ct)).Select(i => (source, i)));
        }

        var names = await users.DisplayNamesAsync(items.Where(i => i.Item.DeletedBy is not null).Select(i => i.Item.DeletedBy!.Value), ct);
        return items.OrderByDescending(i => i.Item.DeletedAt)
            .Select(i => new RecycledItemDto(i.Item.EntityType, i.Source.NameAr, i.Source.NameEn, i.Item.Id, i.Item.Title, i.Item.DeletedAt,
                i.Item.DeletedBy, i.Item.DeletedBy is { } by ? names.GetValueOrDefault(by) : null, i.Item.DeletedAt.AddDays(RetentionDays)))
            .ToList();
    }

    public async Task RestoreAsync(string entityType, Guid id, CancellationToken ct) => await (await SourceAsync(entityType, ct)).RestoreAsync(id, ct);

    public async Task PurgeAsync(string entityType, Guid id, CancellationToken ct) => await (await SourceAsync(entityType, ct)).PurgeAsync(id, ct);

    private async Task<IRecyclable> SourceAsync(string entityType, CancellationToken ct)
    {
        var source = sources.FirstOrDefault(s => s.EntityType == entityType) ?? throw ApiException.NotFound();
        await permissions.DemandAsync(source.Permission, ct);
        return source;
    }
}

public sealed record RecycledItemDto(string EntityType, string TypeNameAr, string TypeNameEn, Guid Id, string Title, DateTimeOffset DeletedAt,
    Guid? DeletedBy, string? DeletedByName, DateTimeOffset PurgeAt);

/// <summary>Purges items older than 30 days from every tenant's recycle bin, and expired notifications.</summary>
public sealed class RecycleBinPurgeJob(ITenantStore tenants, ITenantScopeFactory scopes, TimeProvider time, ILogger<RecycleBinPurgeJob> logger)
{
    public async Task RunAsync(CancellationToken ct)
    {
        foreach (var tenant in await tenants.ListActiveAsync(ct))
        {
            await RunForTenantAsync(tenant.Id, ct);
        }
    }

    public async Task<int> RunForTenantAsync(Guid tenantId, CancellationToken ct)
    {
        await using var scope = await scopes.CreateAsync(tenantId, null, ct);
        var cutoff = time.GetUtcNow().AddDays(-RecycleBinService.RetentionDays);
        var purged = 0;
        foreach (var source in scope.ServiceProvider.GetServices<IRecyclable>())
        {
            try
            {
                purged += await source.PurgeOlderThanAsync(cutoff, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogError(ex, "Purging {Type} in tenant {Tenant} failed", source.EntityType, tenantId);
            }
        }

        var db = scope.ServiceProvider.GetRequiredService<WorkspaceDbContext>();
        await db.Notifications.Where(n => n.CreatedAt < time.GetUtcNow().AddDays(-180)).ExecuteDeleteAsync(ct);
        return purged;
    }
}

// ------------------------------------------------------------------------------------------------
// Export (SPEC §4.6: any list to Excel or PDF).
// ------------------------------------------------------------------------------------------------

public sealed class ExportService(ListEngine lists, WorkspaceDbContext db, IAuditLogger audit)
{
    public async Task<(byte[] Content, string ContentType, string FileName)> ExportAsync(string key, ListRequest request, string format, string language, CancellationToken ct)
    {
        var definition = await lists.DefinitionAsync(key, ct);
        var result = await lists.QueryAsync(key, request, export: true, ct);
        var arabic = language == "ar";
        var columns = (request.Columns is { Count: > 0 } wanted
                ? wanted.Select(c => definition.Fields.FirstOrDefault(f => f.Key == c)).Where(f => f is not null).Select(f => f!)
                : definition.Fields.Where(f => !f.Hidden))
            .ToList();

        audit.Log(db, "Exported", "List", key, $"{format} {result.Items.Count} rows");
        await db.SaveChangesAsync(ct);

        var stamp = DateTime.UtcNow.ToString("yyyyMMdd-HHmm", CultureInfo.InvariantCulture);
        return format == "pdf"
            ? (Pdf(columns, result.Items, arabic, key), "application/pdf", $"{key}-{stamp}.pdf")
            : (Excel(columns, result.Items, arabic), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", $"{key}-{stamp}.xlsx");
    }

    internal static byte[] Excel(IReadOnlyList<ListFieldDto> columns, IReadOnlyList<IReadOnlyDictionary<string, object?>> rows, bool arabic)
    {
        using var workbook = new XLWorkbook();
        var sheet = workbook.Worksheets.Add("Data");
        sheet.RightToLeft = arabic;
        for (var c = 0; c < columns.Count; c++)
        {
            var cell = sheet.Cell(1, c + 1);
            cell.Value = arabic ? columns[c].LabelAr : columns[c].LabelEn;
            cell.Style.Font.Bold = true;
            cell.Style.Fill.BackgroundColor = XLColor.FromHtml("#CFE7DF");
        }

        for (var r = 0; r < rows.Count; r++)
        {
            for (var c = 0; c < columns.Count; c++)
            {
                var value = rows[r].GetValueOrDefault(columns[c].Key);
                var cell = sheet.Cell(r + 2, c + 1);
                cell.Value = value switch
                {
                    null => Blank.Value,
                    decimal d => d,
                    int i => i,
                    long l => l,
                    double dbl => dbl,
                    bool b => b,
                    DateOnly date => date.ToDateTime(TimeOnly.MinValue),
                    DateTimeOffset dto => dto.UtcDateTime,
                    DateTime dt => dt,
                    _ => value.ToString(),
                };
                if (columns[c].Type == ListFieldType.Money)
                {
                    cell.Style.NumberFormat.Format = "#,##0.00";
                }
                else if (columns[c].Type == ListFieldType.Date)
                {
                    cell.Style.DateFormat.Format = "yyyy-mm-dd";
                }
            }
        }

        sheet.Columns().AdjustToContents(1, Math.Min(rows.Count + 1, 500));
        sheet.SheetView.FreezeRows(1);
        using var stream = new MemoryStream();
        workbook.SaveAs(stream);
        return stream.ToArray();
    }

    internal static byte[] Pdf(IReadOnlyList<ListFieldDto> columns, IReadOnlyList<IReadOnlyDictionary<string, object?>> rows, bool arabic, string title,
        string? subtitle = null) =>
        Document.Create(container => container.Page(page =>
        {
            page.Size(PageSizes.A4.Landscape());
            page.Margin(24);
            page.DefaultTextStyle(t => t.FontFamily(PdfFonts.Families).FontSize(9));
            if (arabic)
            {
                page.ContentFromRightToLeft();
            }

            page.Header().PaddingBottom(8).Column(header =>
            {
                header.Item().Text(title).SemiBold().FontSize(14).FontColor("#0F4C45");
                if (!string.IsNullOrWhiteSpace(subtitle))
                {
                    header.Item().Text(subtitle).FontSize(9).FontColor("#3F5F58");
                }
            });
            page.Content().Table(table =>
            {
                table.ColumnsDefinition(d =>
                {
                    foreach (var _ in columns)
                    {
                        d.RelativeColumn();
                    }
                });
                table.Header(h =>
                {
                    foreach (var c in columns)
                    {
                        h.Cell().Background("#CFE7DF").Padding(4).Text(arabic ? c.LabelAr : c.LabelEn).SemiBold();
                    }
                });
                foreach (var row in rows)
                {
                    foreach (var c in columns)
                    {
                        var value = row.GetValueOrDefault(c.Key);
                        var text = value switch
                        {
                            null => "",
                            decimal d when c.Type == ListFieldType.Money => d.ToString("#,##0.00", CultureInfo.InvariantCulture),
                            DateOnly date => date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                            DateTimeOffset dto => dto.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture),
                            _ => Convert.ToString(value, CultureInfo.InvariantCulture) ?? "",
                        };
                        table.Cell().BorderBottom(0.5f).BorderColor("#C9DED5").Padding(4).Text(text);
                    }
                }
            });
            page.Footer().AlignCenter().Text(t =>
            {
                t.CurrentPageNumber();
                t.Span(" / ");
                t.TotalPages();
            });
        })).GeneratePdf();
}

/// <summary>Exports a report a module computed itself (trial balance, ledgers...) with the list-export layout.</summary>
internal sealed class TableExporter(WorkspaceDbContext db, IAuditLogger audit, IPermissionChecker permissions, ICurrentUser user) : ITableExporter
{
    public async Task<ExportedFile> ExportAsync(ExportTable table, string format, string language, CancellationToken ct = default)
    {
        if (format is not ("xlsx" or "pdf"))
        {
            throw ApiException.Validation("format", "UNSUPPORTED_FORMAT");
        }

        var arabic = language == "ar";
        // A sensitive column the user may not see leaves the file completely (SPEC §4.1: screens, reports and exports alike).
        var granted = user.IsSystem ? null : await permissions.GetAsync(ct);
        var columns = table.Columns
            .Where(c => c.SensitivePermission is null || granted is null || granted.Contains(c.SensitivePermission))
            .Select(c => new ListFieldDto(c.Key, c.LabelAr, c.LabelEn, c.Type, false, false, false, false, false, null, false))
            .ToList();
        audit.Log(db, "Exported", "Report", table.Key, $"{format} {table.Rows.Count} rows");
        await db.SaveChangesAsync(ct);

        var stamp = DateTime.UtcNow.ToString("yyyyMMdd-HHmm", CultureInfo.InvariantCulture);
        return format == "pdf"
            ? new ExportedFile(ExportService.Pdf(columns, table.Rows, arabic, arabic ? table.TitleAr : table.TitleEn, arabic ? table.SubtitleAr : table.SubtitleEn),
                "application/pdf", $"{table.Key}-{stamp}.pdf")
            : new ExportedFile(ExportService.Excel(columns, table.Rows, arabic),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", $"{table.Key}-{stamp}.xlsx");
    }
}
