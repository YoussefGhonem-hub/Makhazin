using System.Text.Json;
using FluentValidation;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.BuildingBlocks.Web;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Workspace.Application;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.Modules.Workspace.Domain;
using Makhazin.Modules.Workspace.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Workspace.Api;

// ---------------------------------------------------------------------------------------------
// Lists, export and saved filters
// ---------------------------------------------------------------------------------------------

public sealed record SavedFilterDto(Guid Id, string ListKey, string Name, bool IsShared, bool IsDefault, bool IsMine, JsonElement Query);

public sealed record SaveFilterRequest(string Name, bool IsShared, bool IsDefault, JsonElement Query);

public sealed class SaveFilterRequestValidator : AbstractValidator<SaveFilterRequest>
{
    public SaveFilterRequestValidator() => RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
}

[ApiController]
[Route("api/lists")]
[TenantMember]
public sealed class ListsController(ListEngine lists, WorkspaceDbContext db, ICurrentUser user) : ControllerBase
{
    [HttpGet("{key}")]
    public Task<ListDefinitionDto> Definition(string key, CancellationToken ct) => lists.DefinitionAsync(key, ct);

    [HttpPost("{key}/query")]
    public Task<ListResult> Query(string key, ListRequest request, CancellationToken ct) => lists.QueryAsync(key, request, export: false, ct);

    /// <summary>The whole filtered list (up to 50,000 rows) as Excel or PDF, with the visible columns in the user's language.</summary>
    [HttpPost("{key}/export")]
    public async Task<IActionResult> Export(string key, ListRequest request, [FromQuery] string format, [FromQuery] string? lang,
        [FromServices] ExportService export, CancellationToken ct)
    {
        if (format is not ("xlsx" or "pdf"))
        {
            throw ApiException.Validation("format", "UNSUPPORTED_FORMAT");
        }

        var (content, type, name) = await export.ExportAsync(key, request, format, lang ?? "ar", ct);
        return File(content, type, name);
    }

    [HttpGet("{key}/saved-filters")]
    public async Task<IReadOnlyList<SavedFilterDto>> SavedFilters(string key, CancellationToken ct)
    {
        await lists.SourceAsync(key, export: false, ct);
        var me = user.RequireUserId();
        return (await db.SavedFilters.AsNoTracking().Where(f => f.ListKey == key && (f.OwnerId == me || f.IsShared)).OrderBy(f => f.Name).ToListAsync(ct))
            .Select(f => ToDto(f, me)).ToList();
    }

    [HttpPost("{key}/saved-filters")]
    public async Task<SavedFilterDto> Save(string key, SaveFilterRequest request, CancellationToken ct)
    {
        await lists.SourceAsync(key, export: false, ct);
        var me = user.RequireUserId();
        var filter = new SavedFilter { ListKey = key, OwnerId = me };
        await ApplyAsync(filter, request, ct);
        db.SavedFilters.Add(filter);
        await db.SaveChangesAsync(ct);
        return ToDto(filter, me);
    }

    [HttpPut("saved-filters/{id:guid}")]
    public async Task<SavedFilterDto> Update(Guid id, SaveFilterRequest request, CancellationToken ct)
    {
        var me = user.RequireUserId();
        var filter = await db.SavedFilters.FirstOrDefaultAsync(f => f.Id == id && f.OwnerId == me, ct) ?? throw ApiException.NotFound();
        await ApplyAsync(filter, request, ct);
        await db.SaveChangesAsync(ct);
        return ToDto(filter, me);
    }

    [HttpDelete("saved-filters/{id:guid}")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var me = user.RequireUserId();
        var filter = await db.SavedFilters.FirstOrDefaultAsync(f => f.Id == id && f.OwnerId == me, ct) ?? throw ApiException.NotFound();
        db.SavedFilters.Remove(filter);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    private async Task ApplyAsync(SavedFilter filter, SaveFilterRequest request, CancellationToken ct)
    {
        // The query must be a valid ListRequest.
        _ = request.Query.Deserialize<ListRequest>(new JsonSerializerOptions(JsonSerializerDefaults.Web)) ?? throw ApiException.Validation("query", "INVALID_VALUE");
        filter.Name = request.Name.Trim();
        filter.IsShared = request.IsShared;
        filter.IsDefault = request.IsDefault;
        filter.Query = request.Query.GetRawText();
        if (request.IsDefault)
        {
            foreach (var other in await db.SavedFilters.Where(f => f.ListKey == filter.ListKey && f.OwnerId == filter.OwnerId && f.Id != filter.Id && f.IsDefault).ToListAsync(ct))
            {
                other.IsDefault = false;
            }
        }
    }

    private static SavedFilterDto ToDto(SavedFilter f, Guid me) =>
        new(f.Id, f.ListKey, f.Name, f.IsShared, f.IsDefault, f.OwnerId == me, JsonDocument.Parse(f.Query).RootElement.Clone());
}

// ---------------------------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------------------------

[ApiController]
[Route("api/imports")]
[TenantMember]
public sealed class ImportsController(ImportService imports) : ControllerBase
{
    private const string Xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    [HttpGet]
    public Task<IReadOnlyList<ImportDefinitionDto>> Definitions(CancellationToken ct) => imports.ListAsync(ct);

    [HttpGet("{key}/template")]
    public async Task<IActionResult> Template(string key, [FromQuery] string? lang, CancellationToken ct) =>
        File(await imports.TemplateAsync(key, lang ?? "ar", ct), Xlsx, $"{key}-template.xlsx");

    /// <summary>
    /// Uploads an Excel (.xlsx) or CSV (.csv, UTF-8, comma or semicolon separated) file. The definition's parameters (for
    /// example <c>bankAccountId</c> of a bank statement) come as form fields next to the file, or as query parameters.
    /// </summary>
    [HttpPost("{key}/upload")]
    [RequestSizeLimit(ImportService.MaxBytes + 64 * 1024)]
    public async Task<ImportJobDto> Upload(string key, IFormFile file, CancellationToken ct)
    {
        var parameters = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (name, value) in Request.Query)
        {
            parameters[name] = value.ToString();
        }

        if (Request.HasFormContentType)
        {
            foreach (var (name, value) in Request.Form)
            {
                parameters[name] = value.ToString();
            }
        }

        await using var stream = file.OpenReadStream();
        return await imports.UploadAsync(key, file.FileName, stream, file.Length, parameters, ct);
    }

    [HttpGet("jobs/{id:guid}")]
    public Task<ImportJobDto> Job(Guid id, CancellationToken ct) => imports.GetAsync(id, ct);

    [HttpPut("jobs/{id:guid}/mapping")]
    public Task<ImportJobDto> Mapping(Guid id, Dictionary<string, string> mapping, CancellationToken ct) => imports.SetMappingAsync(id, mapping, ct);

    [HttpPost("jobs/{id:guid}/validate")]
    public Task<ImportValidationDto> Validate(Guid id, CancellationToken ct) => imports.ValidateAsync(id, ct);

    [HttpPost("jobs/{id:guid}/commit")]
    public Task<ImportJobDto> Commit(Guid id, CancellationToken ct) => imports.CommitAsync(id, ct);

    [HttpGet("jobs/{id:guid}/errors")]
    public async Task<IActionResult> Errors(Guid id, [FromQuery] string? lang, CancellationToken ct) =>
        File(await imports.ErrorReportAsync(id, lang ?? "ar", ct), Xlsx, "import-errors.xlsx");
}

// ---------------------------------------------------------------------------------------------
// Search, recycle bin, terminology
// ---------------------------------------------------------------------------------------------

[ApiController]
[Route("api")]
[TenantMember]
public sealed class WorkspaceController : ControllerBase
{
    /// <summary>Global search across every module the user may see.</summary>
    [HttpGet("search")]
    public Task<IReadOnlyList<SearchGroupDto>> Search([FromQuery] string? q, [FromServices] SearchService search, CancellationToken ct, [FromQuery] int take = 8) =>
        search.SearchAsync(q, take, ct);

    [HttpGet("recycle-bin")]
    public Task<IReadOnlyList<RecycledItemDto>> RecycleBin([FromServices] RecycleBinService bin, CancellationToken ct) => bin.ListAsync(ct);

    [HttpPost("recycle-bin/{entityType}/{id:guid}/restore")]
    public async Task<IActionResult> Restore(string entityType, Guid id, [FromServices] RecycleBinService bin, CancellationToken ct)
    {
        await bin.RestoreAsync(entityType, id, ct);
        return NoContent();
    }

    [HttpDelete("recycle-bin/{entityType}/{id:guid}")]
    public async Task<IActionResult> Purge(string entityType, Guid id, [FromServices] RecycleBinService bin, CancellationToken ct)
    {
        await bin.PurgeAsync(entityType, id, ct);
        return NoContent();
    }

    /// <summary>The tenant's wording overrides, merged into the frontend translations at start-up.</summary>
    [HttpGet("terminology")]
    [AllowSuspendedTenant]
    public async Task<IReadOnlyDictionary<string, TermDto>> Terminology([FromServices] WorkspaceDbContext db, CancellationToken ct) =>
        await db.Terminology.AsNoTracking().ToDictionaryAsync(t => t.Key, t => new TermDto(t.ValueAr, t.ValueEn, t.Source), ct);

    [HttpPut("terminology")]
    [HasPermission(WorkspaceModule.Terminology, PermissionAction.Edit)]
    public async Task<IActionResult> SaveTerminology(Dictionary<string, TermDto> terms, [FromServices] WorkspaceDbContext db, CancellationToken ct)
    {
        if (terms.Keys.Any(k => k.Length is 0 or > 100))
        {
            throw ApiException.Validation("terms", "INVALID_KEY");
        }

        var existing = await db.Terminology.ToListAsync(ct);
        db.Terminology.RemoveRange(existing.Where(e => !terms.ContainsKey(e.Key)));
        foreach (var (key, term) in terms)
        {
            var row = existing.FirstOrDefault(e => e.Key == key);
            if (row is null)
            {
                db.Terminology.Add(row = new TerminologyOverride { Key = key });
            }

            row.ValueAr = term.ValueAr?.Trim();
            row.ValueEn = term.ValueEn?.Trim();
            row.Source = "tenant";
        }

        await db.SaveChangesAsync(ct);
        return NoContent();
    }
}

public sealed record TermDto(string? ValueAr, string? ValueEn, string? Source = null);

// ---------------------------------------------------------------------------------------------
// Custom fields
// ---------------------------------------------------------------------------------------------

public sealed record SaveCustomFieldRequest(string EntityType, string Key, string LabelAr, string LabelEn, CustomFieldType Type,
    IReadOnlyList<CustomFieldOption>? Options, bool IsRequired, bool ShowInList, bool ShowInPrint, bool ShowInFilters, int SortOrder);

public sealed class SaveCustomFieldRequestValidator : AbstractValidator<SaveCustomFieldRequest>
{
    public SaveCustomFieldRequestValidator()
    {
        RuleFor(x => x.EntityType).NotEmpty();
        RuleFor(x => x.Key).NotEmpty().Matches("^[a-z][a-zA-Z0-9_]{0,39}$").WithErrorCode("INVALID_KEY");
        RuleFor(x => x.LabelAr).NotEmpty().MaximumLength(100);
        RuleFor(x => x.LabelEn).NotEmpty().MaximumLength(100);
        RuleFor(x => x.Options).NotEmpty().When(x => x.Type == CustomFieldType.Select).WithErrorCode("OPTIONS_REQUIRED");
    }
}

public sealed record CustomizableEntityDto(string EntityType, string ModuleKey, string NameAr, string NameEn);

[ApiController]
[Route("api/custom-fields")]
public sealed class CustomFieldsController(WorkspaceDbContext db, IEnumerable<CustomizableEntity> entities, ICustomFields customFields,
    IPermissionChecker permissions) : ControllerBase
{
    [HttpGet("entities")]
    [TenantMember]
    public IReadOnlyList<CustomizableEntityDto> Entities() =>
        entities.Select(e => new CustomizableEntityDto(e.EntityType, e.ModuleKey, e.NameAr, e.NameEn)).ToList();

    [HttpGet]
    [TenantMember]
    public Task<IReadOnlyList<CustomFieldInfo>> List([FromQuery] string entityType, CancellationToken ct) => customFields.DefinitionsAsync(entityType, ct);

    [HttpPost]
    [HasPermission(WorkspaceModule.CustomFields, PermissionAction.Create)]
    public async Task<CustomFieldInfo> Create(SaveCustomFieldRequest request, CancellationToken ct)
    {
        Entity(request.EntityType);
        if (await db.CustomFields.AnyAsync(f => f.EntityType == request.EntityType && f.Key == request.Key, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "key" });
        }

        var field = new CustomFieldDefinition { EntityType = request.EntityType, Key = request.Key, Type = request.Type };
        Apply(field, request);
        db.CustomFields.Add(field);
        await db.SaveChangesAsync(ct);
        return Application.CustomFieldService.ToInfo(field);
    }

    /// <summary>Changes labels, options and flags. The key and type never change once values exist.</summary>
    [HttpPut("{id:guid}")]
    [HasPermission(WorkspaceModule.CustomFields, PermissionAction.Edit)]
    public async Task<CustomFieldInfo> Update(Guid id, SaveCustomFieldRequest request, CancellationToken ct)
    {
        var field = await db.CustomFields.FirstOrDefaultAsync(f => f.Id == id, ct) ?? throw ApiException.NotFound();
        if (field.Key != request.Key || field.Type != request.Type || field.EntityType != request.EntityType)
        {
            throw ApiException.Validation("key", "CANNOT_CHANGE");
        }

        Apply(field, request);
        await db.SaveChangesAsync(ct);
        return Application.CustomFieldService.ToInfo(field);
    }

    /// <summary>Hides the field; its stored values stay for history.</summary>
    [HttpDelete("{id:guid}")]
    [HasPermission(WorkspaceModule.CustomFields, PermissionAction.Edit)]
    public async Task<IActionResult> Deactivate(Guid id, CancellationToken ct)
    {
        var field = await db.CustomFields.FirstOrDefaultAsync(f => f.Id == id, ct) ?? throw ApiException.NotFound();
        field.IsActive = false;
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpGet("values/{entityType}/{entityId:guid}")]
    [TenantMember]
    public async Task<IReadOnlyDictionary<string, object?>> Values(string entityType, Guid entityId, CancellationToken ct)
    {
        await permissions.DemandAsync(Entity(entityType).ViewPermission, ct);
        return await customFields.GetAsync(entityType, entityId, ct);
    }

    [HttpPut("values/{entityType}/{entityId:guid}")]
    [TenantMember]
    public async Task<IActionResult> SaveValues(string entityType, Guid entityId, Dictionary<string, JsonElement> values, CancellationToken ct)
    {
        await permissions.DemandAsync(Entity(entityType).EditPermission, ct);
        await customFields.SaveAsync(entityType, entityId, values, ct);
        return NoContent();
    }

    private CustomizableEntity Entity(string entityType) =>
        entities.FirstOrDefault(e => e.EntityType == entityType) ?? throw ApiException.NotFound(CoreErrorCodes.UnknownEntityType);

    private static void Apply(CustomFieldDefinition field, SaveCustomFieldRequest r)
    {
        field.LabelAr = r.LabelAr.Trim();
        field.LabelEn = r.LabelEn.Trim();
        field.Options = r.Type == CustomFieldType.Select ? (r.Options ?? []).ToList() : [];
        field.IsRequired = r.IsRequired;
        field.ShowInList = r.ShowInList;
        field.ShowInPrint = r.ShowInPrint;
        field.ShowInFilters = r.ShowInFilters;
        field.SortOrder = r.SortOrder;
        field.IsActive = true;
    }
}

// ---------------------------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------------------------

public sealed record NotificationPage(IReadOnlyList<NotificationDto> Items, int Unread);

public sealed record PreferenceDto(string AlertKey, string ModuleKey, string NameAr, string NameEn, bool InApp, bool Email);

public sealed record SavePreference(string AlertKey, bool InApp, bool Email);

[ApiController]
[Route("api/notifications")]
[TenantMember]
public sealed class NotificationsController(WorkspaceDbContext db, ICurrentUser user, TimeProvider time) : ControllerBase
{
    [HttpGet]
    public async Task<NotificationPage> List([FromQuery] bool unreadOnly = false, [FromQuery] int take = 30, CancellationToken ct = default)
    {
        var me = user.RequireUserId();
        var query = db.Notifications.AsNoTracking().Where(n => n.UserId == me);
        if (unreadOnly)
        {
            query = query.Where(n => n.ReadAt == null);
        }

        var items = await query.OrderByDescending(n => n.CreatedAt).Take(Math.Clamp(take, 1, 100)).ToListAsync(ct);
        var unread = await db.Notifications.CountAsync(n => n.UserId == me && n.ReadAt == null, ct);
        return new NotificationPage(items.Select(Application.NotificationSender.ToDto).ToList(), unread);
    }

    [HttpPost("{id:guid}/read")]
    public async Task<IActionResult> Read(Guid id, CancellationToken ct)
    {
        var me = user.RequireUserId();
        await db.Notifications.Where(n => n.Id == id && n.UserId == me && n.ReadAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(n => n.ReadAt, time.GetUtcNow()), ct);
        return NoContent();
    }

    [HttpPost("read-all")]
    public async Task<IActionResult> ReadAll(CancellationToken ct)
    {
        var me = user.RequireUserId();
        await db.Notifications.Where(n => n.UserId == me && n.ReadAt == null).ExecuteUpdateAsync(s => s.SetProperty(n => n.ReadAt, time.GetUtcNow()), ct);
        return NoContent();
    }

    [HttpGet("preferences")]
    public async Task<IReadOnlyList<PreferenceDto>> Preferences([FromServices] IEnumerable<AlertDefinition> alerts, [FromServices] Makhazin.BuildingBlocks.Modules.IFeatureChecker features,
        CancellationToken ct)
    {
        var me = user.RequireUserId();
        var enabled = await features.EnabledModulesAsync(ct);
        var saved = await db.NotificationPreferences.AsNoTracking().Where(p => p.UserId == me).ToDictionaryAsync(p => p.AlertKey, ct);
        return alerts.Where(a => enabled.Contains(a.ModuleKey))
            .Select(a => saved.TryGetValue(a.Key, out var p)
                ? new PreferenceDto(a.Key, a.ModuleKey, a.NameAr, a.NameEn, p.InApp, p.Email)
                : new PreferenceDto(a.Key, a.ModuleKey, a.NameAr, a.NameEn, a.DefaultChannels.Contains(NotificationChannel.InApp), a.DefaultChannels.Contains(NotificationChannel.Email)))
            .ToList();
    }

    [HttpPut("preferences")]
    public async Task<IActionResult> SavePreferences(IReadOnlyList<SavePreference> preferences, [FromServices] IEnumerable<AlertDefinition> alerts, CancellationToken ct)
    {
        var me = user.RequireUserId();
        var known = alerts.Select(a => a.Key).ToHashSet();
        if (preferences.Any(p => !known.Contains(p.AlertKey)))
        {
            throw ApiException.Validation("alertKey", "UNKNOWN_ALERT");
        }

        db.NotificationPreferences.RemoveRange(await db.NotificationPreferences.Where(p => p.UserId == me).ToListAsync(ct));
        db.NotificationPreferences.AddRange(preferences.Select(p => new NotificationPreference { UserId = me, AlertKey = p.AlertKey, InApp = p.InApp, Email = p.Email }));
        await db.SaveChangesAsync(ct);
        return NoContent();
    }
}

// ---------------------------------------------------------------------------------------------
// Print templates, printing, emailing, share links
// ---------------------------------------------------------------------------------------------

public sealed record SavePrintTemplateRequest(string DocumentTypeKey, string Name, PrintLanguage Language, PaperSize Paper, bool IsDefault, Guid? CompanyId,
    PrintTemplateOptions Options, string? RowVersion = null);

public sealed class SavePrintTemplateRequestValidator : AbstractValidator<SavePrintTemplateRequest>
{
    public SavePrintTemplateRequestValidator()
    {
        RuleFor(x => x.DocumentTypeKey).NotEmpty();
        RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
        RuleFor(x => x.Options).NotNull();
        RuleFor(x => x.Options.FooterAr).MaximumLength(1000);
        RuleFor(x => x.Options.FooterEn).MaximumLength(1000);
    }
}

public sealed record EmailDocumentRequest(IReadOnlyList<string> To, IReadOnlyList<string>? Cc, string? Subject, string? Message, Guid? TemplateId);

public sealed class EmailDocumentRequestValidator : AbstractValidator<EmailDocumentRequest>
{
    public EmailDocumentRequestValidator()
    {
        RuleFor(x => x.To).NotEmpty();
        RuleForEach(x => x.To).EmailAddress();
        RuleForEach(x => x.Cc).EmailAddress();
        RuleFor(x => x.Subject).MaximumLength(200);
        RuleFor(x => x.Message).MaximumLength(4000);
    }
}

public sealed record CreateShareLinkRequest(string EntityType, Guid EntityId, ShareLinkPurpose Purpose, int Days = 14, Guid? TemplateId = null);

public sealed record RespondRequest(bool Accept, string Name, string? Comment);

public sealed class RespondRequestValidator : AbstractValidator<RespondRequest>
{
    public RespondRequestValidator()
    {
        RuleFor(x => x.Name).NotEmpty().MaximumLength(120);
        RuleFor(x => x.Comment).MaximumLength(1000);
    }
}

[ApiController]
[Route("api")]
public sealed class PrintController(PrintService print, WorkspaceDbContext db) : ControllerBase
{
    [HttpGet("print-templates")]
    [HasPermission(WorkspaceModule.PrintTemplates, PermissionAction.View)]
    public async Task<IReadOnlyList<PrintTemplateDto>> Templates([FromQuery] string? documentType, CancellationToken ct)
    {
        var query = db.PrintTemplates.AsNoTracking();
        if (!string.IsNullOrWhiteSpace(documentType))
        {
            query = query.Where(t => t.DocumentTypeKey == documentType);
        }

        return (await query.OrderBy(t => t.DocumentTypeKey).ThenByDescending(t => t.IsDefault).ThenBy(t => t.Name).ToListAsync(ct)).Select(ToDto).ToList();
    }

    [HttpPost("print-templates")]
    [HasPermission(WorkspaceModule.PrintTemplates, PermissionAction.Create)]
    public async Task<PrintTemplateDto> CreateTemplate(SavePrintTemplateRequest request, CancellationToken ct)
    {
        print.EnsureTemplateKey(request.DocumentTypeKey);
        var template = new PrintTemplate();
        await ApplyAsync(template, request, ct);
        db.PrintTemplates.Add(template);
        await db.SaveChangesAsync(ct);
        return ToDto(template);
    }

    [HttpPut("print-templates/{id:guid}")]
    [HasPermission(WorkspaceModule.PrintTemplates, PermissionAction.Edit)]
    public async Task<PrintTemplateDto> UpdateTemplate(Guid id, SavePrintTemplateRequest request, CancellationToken ct)
    {
        var template = await db.PrintTemplates.FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound();
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(template).Property(t => t.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        await ApplyAsync(template, request, ct);
        await db.SaveChangesAsync(ct);
        return ToDto(template);
    }

    [HttpDelete("print-templates/{id:guid}")]
    [HasPermission(WorkspaceModule.PrintTemplates, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteTemplate(Guid id, CancellationToken ct)
    {
        var template = await db.PrintTemplates.FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound();
        db.PrintTemplates.Remove(template);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>The document as a PDF with a template (the default one when none is given).</summary>
    [HttpGet("print/{type}/{id:guid}")]
    [TenantMember]
    public async Task<IActionResult> Print(string type, Guid id, [FromQuery] Guid? templateId, CancellationToken ct)
    {
        await print.DemandPrintAsync(type, ct);
        var (pdf, name) = await print.RenderAsync(type, id, templateId, ct);
        return File(pdf, "application/pdf", name);
    }

    /// <summary>Emails the document as a PDF attachment from inside the system (SPEC §4.4).</summary>
    [HttpPost("print/{type}/{id:guid}/email")]
    [TenantMember]
    public async Task<IActionResult> Email(string type, Guid id, EmailDocumentRequest request, [FromServices] IEmailSender email,
        [FromServices] IActivityLog activity, [FromServices] ITenantContext tenant, CancellationToken ct)
    {
        await print.DemandPrintAsync(type, ct);
        var (pdf, name) = await print.RenderAsync(type, id, request.TemplateId, ct);
        var definition = print.Type(type);
        var subject = string.IsNullOrWhiteSpace(request.Subject) ? $"{definition.NameAr} {name[..^4]} | {tenant.Tenant.Name}" : request.Subject;
        var body = System.Net.WebUtility.HtmlEncode(request.Message ?? "").Replace("\n", "<br>");
        await email.SendAsync(new EmailMessage(request.To, subject, $"<div dir=\"auto\" style=\"font-family:Segoe UI,Tahoma,sans-serif\">{body}</div>",
            Cc: request.Cc, Attachments: [new EmailAttachment(name, "application/pdf", pdf)]), ct);
        await activity.AddAsync(type, id, "emailed", new { to = request.To, cc = request.Cc, subject }, ct);
        return NoContent();
    }

    private async Task ApplyAsync(PrintTemplate t, SavePrintTemplateRequest r, CancellationToken ct)
    {
        t.DocumentTypeKey = r.DocumentTypeKey;
        t.Name = r.Name.Trim();
        t.Language = r.Language;
        t.Paper = r.Paper;
        t.CompanyId = r.CompanyId;
        t.Options = r.Options;
        t.IsDefault = r.IsDefault;
        if (r.IsDefault)
        {
            foreach (var other in await db.PrintTemplates.Where(x => x.DocumentTypeKey == r.DocumentTypeKey && x.CompanyId == r.CompanyId && x.Id != t.Id && x.IsDefault).ToListAsync(ct))
            {
                other.IsDefault = false;
            }
        }
    }

    private static PrintTemplateDto ToDto(PrintTemplate t) =>
        new(t.Id, t.DocumentTypeKey, t.Name, t.Language, t.Paper, t.IsDefault, t.CompanyId, t.Options, Convert.ToBase64String(t.RowVersion));
}

[ApiController]
[Route("api/share-links")]
[TenantMember]
public sealed class ShareLinksController(ShareLinkService links) : ControllerBase
{
    [HttpPost]
    public Task<ShareLinkDto> Create(CreateShareLinkRequest request, CancellationToken ct) =>
        links.CreateAsync(request.EntityType, request.EntityId, request.Purpose, request.Days, request.TemplateId, ct);

    [HttpGet("{entityType}/{entityId:guid}")]
    public Task<IReadOnlyList<ShareLinkDto>> List(string entityType, Guid entityId, CancellationToken ct) => links.ListAsync(entityType, entityId, ct);

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Revoke(Guid id, CancellationToken ct)
    {
        await links.RevokeAsync(id, ct);
        return NoContent();
    }
}

/// <summary>The public side of a share link: no sign-in, the token is the proof.</summary>
[ApiController]
[Route("api/public/share/{token}")]
[AllowAnonymous]
[EnableRateLimiting("auth")]
public sealed class PublicShareController(ITenantStore tenants, ITenantScopeFactory scopes) : ControllerBase
{
    [HttpGet]
    public Task<PublicShareDto> View(string token, CancellationToken ct) => InTenantAsync(token, (s, c) => s.ViewAsync(token, c), ct);

    [HttpGet("pdf")]
    public async Task<IActionResult> Pdf(string token, CancellationToken ct)
    {
        var (pdf, name) = await InTenantAsync(token, (s, c) => s.PdfAsync(token, c), ct);
        return File(pdf, "application/pdf", name);
    }

    [HttpPost("respond")]
    public async Task<IActionResult> Respond(string token, RespondRequest request, CancellationToken ct)
    {
        await InTenantAsync(token, async (s, c) =>
        {
            await s.RespondAsync(token, request.Accept, request.Name, request.Comment, c);
            return true;
        }, ct);
        return NoContent();
    }

    private async Task<T> InTenantAsync<T>(string token, Func<ShareLinkService, CancellationToken, Task<T>> work, CancellationToken ct)
    {
        var tenant = await tenants.FindByIdAsync(ShareLinkService.TenantOf(token), ct);
        if (tenant is not { Status: TenantStatus.Active })
        {
            throw ApiException.NotFound("LINK_NOT_FOUND");
        }

        await using var scope = scopes.Create(tenant);
        return await work(scope.ServiceProvider.GetRequiredService<ShareLinkService>(), ct);
    }
}
