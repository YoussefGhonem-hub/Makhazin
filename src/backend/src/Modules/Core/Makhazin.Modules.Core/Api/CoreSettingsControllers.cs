using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Application;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Core.Api;

public sealed record NumberSeriesDto(Guid Id, string DocumentTypeKey, string NameAr, string NameEn, Guid? CompanyId, Guid? BranchId, string? DeviceCode,
    string Pattern, string Prefix, int Padding, bool ResetYearly, bool IsActive, string? NextNumber, string RowVersion);

public sealed record SaveNumberSeriesRequest(string DocumentTypeKey, string NameAr, string NameEn, Guid? CompanyId, Guid? BranchId, string? DeviceCode,
    string Pattern, string Prefix, int Padding, bool ResetYearly, bool IsActive, string? RowVersion = null);

public sealed class SaveNumberSeriesRequestValidator : AbstractValidator<SaveNumberSeriesRequest>
{
    public SaveNumberSeriesRequestValidator()
    {
        RuleFor(x => x.DocumentTypeKey).NotEmpty();
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(100);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(100);
        RuleFor(x => x.Pattern).NotEmpty().MaximumLength(100).Must(p => p.Contains("{SEQ}")).WithErrorCode("PATTERN_NEEDS_SEQ");
        RuleFor(x => x.Prefix).MaximumLength(20).Matches("^[A-Za-z0-9_-]*$");
        RuleFor(x => x.Padding).InclusiveBetween(1, 12);
        RuleFor(x => x.DeviceCode).MaximumLength(20).Matches("^[A-Za-z0-9_-]*$").When(x => x.DeviceCode is not null);
    }
}

[ApiController]
[Route("api/number-series")]
public sealed class NumberSeriesController(CoreDbContext db, DocumentRegistry registry, NumberingService numbering, IOrganizationDirectory organization, TimeProvider time)
    : ControllerBase
{
    [HttpGet]
    [HasPermission(CoreModule.NumberSeries, PermissionAction.View)]
    public async Task<IReadOnlyList<NumberSeriesDto>> List(CancellationToken ct)
    {
        var list = await db.NumberSeries.AsNoTracking().OrderBy(s => s.DocumentTypeKey).ThenBy(s => s.CreatedAt).ToListAsync(ct);
        var companies = await organization.ListCompaniesAsync(ct);
        var branches = await organization.ListBranchesAsync(ct);
        var today = DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime);
        var result = new List<NumberSeriesDto>();
        foreach (var s in list)
        {
            var company = s.CompanyId ?? companies.FirstOrDefault()?.Id ?? Guid.Empty;
            var branch = s.BranchId ?? branches.FirstOrDefault(b => b.CompanyId == company)?.Id ?? Guid.Empty;
            result.Add(ToDto(s, await numbering.PreviewAsync(s, today, company, branch, ct)));
        }

        return result;
    }

    [HttpPost]
    [HasPermission(CoreModule.NumberSeries, PermissionAction.Create)]
    public async Task<NumberSeriesDto> Create(SaveNumberSeriesRequest request, CancellationToken ct)
    {
        registry.Get(request.DocumentTypeKey);
        var series = new NumberSeries();
        Apply(series, request);
        db.NumberSeries.Add(series);
        await db.SaveChangesAsync(ct);
        return ToDto(series, null);
    }

    /// <summary>Changes a series. Numbers already given out never change; only later postings follow the new pattern.</summary>
    [HttpPut("{id:guid}")]
    [HasPermission(CoreModule.NumberSeries, PermissionAction.Edit)]
    public async Task<NumberSeriesDto> Update(Guid id, SaveNumberSeriesRequest request, CancellationToken ct)
    {
        var series = await db.NumberSeries.FirstOrDefaultAsync(s => s.Id == id, ct) ?? throw ApiException.NotFound();
        if (series.DocumentTypeKey != request.DocumentTypeKey)
        {
            throw ApiException.Validation("documentTypeKey", "CANNOT_CHANGE");
        }

        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(series).Property(s => s.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        Apply(series, request);
        await db.SaveChangesAsync(ct);
        return ToDto(series, null);
    }

    private static void Apply(NumberSeries s, SaveNumberSeriesRequest r)
    {
        s.DocumentTypeKey = r.DocumentTypeKey;
        s.NameAr = r.NameAr.Trim();
        s.NameEn = r.NameEn.Trim();
        s.CompanyId = r.CompanyId;
        s.BranchId = r.BranchId;
        s.DeviceCode = string.IsNullOrWhiteSpace(r.DeviceCode) ? null : r.DeviceCode.Trim();
        s.Pattern = r.Pattern.Trim();
        s.Prefix = r.Prefix.Trim();
        s.Padding = r.Padding;
        s.ResetYearly = r.ResetYearly;
        s.IsActive = r.IsActive;
    }

    private static NumberSeriesDto ToDto(NumberSeries s, string? next) => new(s.Id, s.DocumentTypeKey, s.NameAr, s.NameEn, s.CompanyId, s.BranchId, s.DeviceCode,
        s.Pattern, s.Prefix, s.Padding, s.ResetYearly, s.IsActive, next, Convert.ToBase64String(s.RowVersion));
}

public sealed record ConditionDto(string Fact, ConditionOperator Operator, decimal Value);

/// <param name="EscalateToUserId">The overdue step goes to this user; else to <paramref name="EscalateToRoleId"/>'s first active holder who may approve; else to the owner.</param>
/// <param name="EscalateToRoleId">A role to escalate to, resolved to a holder when the step escalates (the seeded sales rules name the General Manager).</param>
public sealed record RuleStepDto(int Order, Guid? ApproverUserId, Guid? ApproverRoleId, int? EscalateAfterHours, Guid? EscalateToUserId, Guid? EscalateToRoleId = null);

/// <param name="SeedKey">The default the rule was seeded from (for example <c>sa.order:creditExceeded</c>); null for the tenant's own rules. A seeded rule is an
/// ordinary rule: edit, deactivate or delete it; it is never seeded again.</param>
public sealed record ApprovalRuleDto(Guid Id, string DocumentTypeKey, string NameAr, string NameEn, int Priority, bool IsActive, Guid? CompanyId, Guid? BranchId,
    bool AllowSelfApproval, IReadOnlyList<ConditionDto> Conditions, IReadOnlyList<RuleStepDto> Steps, string RowVersion, string? SeedKey = null);

public sealed record SaveApprovalRuleRequest(string DocumentTypeKey, string NameAr, string NameEn, int Priority, bool IsActive, Guid? CompanyId, Guid? BranchId,
    bool AllowSelfApproval, IReadOnlyList<ConditionDto> Conditions, IReadOnlyList<RuleStepDto> Steps, string? RowVersion = null);

public sealed class SaveApprovalRuleRequestValidator : AbstractValidator<SaveApprovalRuleRequest>
{
    public SaveApprovalRuleRequestValidator()
    {
        RuleFor(x => x.DocumentTypeKey).NotEmpty();
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(100);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(100);
        RuleFor(x => x.Steps).NotEmpty().WithErrorCode("STEPS_REQUIRED");
        RuleForEach(x => x.Steps).Must(s => s.ApproverUserId is not null || s.ApproverRoleId is not null).WithErrorCode("APPROVER_REQUIRED");
        RuleForEach(x => x.Steps).Must(s => s.EscalateAfterHours is null or (>= 1 and <= 720)).WithErrorCode("INVALID_ESCALATION");
        RuleForEach(x => x.Conditions).Must(c => !string.IsNullOrWhiteSpace(c.Fact) && c.Fact.Length <= 50).WithErrorCode("INVALID_CONDITION");
    }
}

[ApiController]
[Route("api/approval-rules")]
public sealed class ApprovalRulesController(CoreDbContext db, DocumentRegistry registry) : ControllerBase
{
    [HttpGet]
    [HasPermission(CoreModule.ApprovalRules, PermissionAction.View)]
    public async Task<IReadOnlyList<ApprovalRuleDto>> List([FromQuery] string? documentType, CancellationToken ct)
    {
        var query = db.ApprovalRules.AsNoTracking().Include(r => r.Steps).AsQueryable();
        if (!string.IsNullOrWhiteSpace(documentType))
        {
            query = query.Where(r => r.DocumentTypeKey == documentType);
        }

        return (await query.OrderBy(r => r.DocumentTypeKey).ThenBy(r => r.Priority).ToListAsync(ct)).Select(ToDto).ToList();
    }

    [HttpGet("{id:guid}")]
    [HasPermission(CoreModule.ApprovalRules, PermissionAction.View)]
    public async Task<ApprovalRuleDto> Get(Guid id, CancellationToken ct) =>
        ToDto(await db.ApprovalRules.AsNoTracking().Include(r => r.Steps).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound());

    [HttpPost]
    [HasPermission(CoreModule.ApprovalRules, PermissionAction.Create)]
    public async Task<ApprovalRuleDto> Create(SaveApprovalRuleRequest request, CancellationToken ct)
    {
        var definition = registry.Get(request.DocumentTypeKey);
        if (!definition.SupportsApproval)
        {
            throw ApiException.BadRequest("APPROVAL_NOT_SUPPORTED");
        }

        var rule = new ApprovalRule();
        Apply(rule, request);
        db.ApprovalRules.Add(rule);
        await db.SaveChangesAsync(ct);
        return ToDto(rule);
    }

    /// <summary>Changes a rule. Requests already started keep the steps they started with.</summary>
    [HttpPut("{id:guid}")]
    [HasPermission(CoreModule.ApprovalRules, PermissionAction.Edit)]
    public async Task<ApprovalRuleDto> Update(Guid id, SaveApprovalRuleRequest request, CancellationToken ct)
    {
        var rule = await db.ApprovalRules.Include(r => r.Steps).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        registry.Get(request.DocumentTypeKey);
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(rule).Property(r => r.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        db.ApprovalRuleSteps.RemoveRange(rule.Steps);
        rule.Steps.Clear();
        Apply(rule, request);
        await db.SaveChangesAsync(ct);
        return ToDto(rule);
    }

    [HttpDelete("{id:guid}")]
    [HasPermission(CoreModule.ApprovalRules, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var rule = await db.ApprovalRules.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        db.ApprovalRules.Remove(rule);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    private void Apply(ApprovalRule rule, SaveApprovalRuleRequest r)
    {
        rule.DocumentTypeKey = r.DocumentTypeKey;
        rule.NameAr = r.NameAr.Trim();
        rule.NameEn = r.NameEn.Trim();
        rule.Priority = r.Priority;
        rule.IsActive = r.IsActive;
        rule.CompanyId = r.CompanyId;
        rule.BranchId = r.BranchId;
        rule.AllowSelfApproval = r.AllowSelfApproval;
        rule.Conditions = r.Conditions.Select(c => new ApprovalCondition { Fact = c.Fact.Trim(), Operator = c.Operator, Value = c.Value }).ToList();
        foreach (var (step, index) in r.Steps.OrderBy(s => s.Order).Select((s, i) => (s, i)))
        {
            var entity = new ApprovalRuleStep
            {
                RuleId = rule.Id,
                Order = index + 1,
                ApproverUserId = step.ApproverUserId,
                ApproverRoleId = step.ApproverRoleId,
                EscalateAfterHours = step.EscalateAfterHours,
                EscalateToUserId = step.EscalateToUserId,
                EscalateToRoleId = step.EscalateToRoleId,
            };
            rule.Steps.Add(entity);
            db.ApprovalRuleSteps.Add(entity);
        }
    }

    private static ApprovalRuleDto ToDto(ApprovalRule r) => new(r.Id, r.DocumentTypeKey, r.NameAr, r.NameEn, r.Priority, r.IsActive, r.CompanyId, r.BranchId,
        r.AllowSelfApproval, r.Conditions.Select(c => new ConditionDto(c.Fact, c.Operator, c.Value)).ToList(),
        r.Steps.OrderBy(s => s.Order).Select(s => new RuleStepDto(s.Order, s.ApproverUserId, s.ApproverRoleId, s.EscalateAfterHours, s.EscalateToUserId, s.EscalateToRoleId))
            .ToList(),
        Convert.ToBase64String(r.RowVersion), r.SeedKey);
}

/// <param name="CreatorApprovalLimit">
/// SPEC §4.1: the creator or requester of a document cannot approve it above this amount (base currency), whatever the document
/// type; null switches the rule off.
/// </param>
public sealed record ApprovalSettingsDto(decimal? CreatorApprovalLimit);

[ApiController]
[Route("api/approval-settings")]
public sealed class ApprovalSettingsController(CoreDbContext db, IAuditLogger audit) : ControllerBase
{
    [HttpGet]
    [HasPermission(CoreModule.ApprovalRules, PermissionAction.View)]
    public async Task<ApprovalSettingsDto> Get(CancellationToken ct) =>
        new((await db.ApprovalSettings.AsNoTracking().FirstOrDefaultAsync(ct))?.CreatorApprovalLimit);

    [HttpPut]
    [HasPermission(CoreModule.ApprovalRules, PermissionAction.Edit)]
    public async Task<ApprovalSettingsDto> Save(ApprovalSettingsDto request, CancellationToken ct)
    {
        if (request.CreatorApprovalLimit is < 0)
        {
            throw ApiException.Validation("creatorApprovalLimit", "OUT_OF_RANGE");
        }

        var settings = await db.ApprovalSettings.FirstOrDefaultAsync(ct);
        if (settings is null)
        {
            db.ApprovalSettings.Add(settings = new ApprovalSettings());
        }

        var before = settings.CreatorApprovalLimit;
        settings.CreatorApprovalLimit = request.CreatorApprovalLimit;
        audit.Log(db, "ApprovalSettingsChanged", nameof(ApprovalSettings), settings.Id.ToString(System.Globalization.CultureInfo.InvariantCulture),
            $"Creator approval limit: {before?.ToString("0.##") ?? "off"} => {settings.CreatorApprovalLimit?.ToString("0.##") ?? "off"}");
        await db.SaveChangesAsync(ct);
        return new ApprovalSettingsDto(settings.CreatorApprovalLimit);
    }
}

public sealed record CommentRequest(string Body, IReadOnlyList<Guid>? Mentions);

public sealed class CommentRequestValidator : AbstractValidator<CommentRequest>
{
    public CommentRequestValidator() => RuleFor(x => x.Body).NotEmpty().MaximumLength(4000);
}

[ApiController]
[Route("api/timeline")]
[TenantMember]
public sealed class TimelineController(TimelineService timeline) : ControllerBase
{
    [HttpGet("{entityType}/{entityId:guid}")]
    public Task<IReadOnlyList<ActivityDto>> List(string entityType, Guid entityId, CancellationToken ct) => timeline.ListAsync(entityType, entityId, ct);

    [HttpPost("{entityType}/{entityId:guid}/comments")]
    public Task<ActivityDto> Comment(string entityType, Guid entityId, CommentRequest request, CancellationToken ct) =>
        timeline.CommentAsync(entityType, entityId, request.Body, request.Mentions, ct);

    [HttpPut("comments/{id:guid}")]
    public async Task<IActionResult> Edit(Guid id, CommentRequest request, CancellationToken ct)
    {
        await timeline.EditAsync(id, request.Body, ct);
        return NoContent();
    }

    [HttpDelete("comments/{id:guid}")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await timeline.DeleteAsync(id, ct);
        return NoContent();
    }
}

[ApiController]
[Route("api/attachments")]
[TenantMember]
public sealed class AttachmentsController(AttachmentService attachments) : ControllerBase
{
    [HttpGet("{entityType}/{entityId:guid}")]
    public Task<IReadOnlyList<AttachmentDto>> List(string entityType, Guid entityId, CancellationToken ct) => attachments.ListAsync(entityType, entityId, ct);

    [HttpPost("{entityType}/{entityId:guid}")]
    [RequestSizeLimit(105 * 1024 * 1024)]
    public async Task<AttachmentDto> Upload(string entityType, Guid entityId, IFormFile file, CancellationToken ct)
    {
        await using var stream = file.OpenReadStream();
        return await attachments.UploadAsync(entityType, entityId, file.FileName, file.ContentType, file.Length, stream, ct);
    }

    [HttpGet("file/{id:guid}")]
    public async Task<IActionResult> Download(Guid id, CancellationToken ct)
    {
        var (content, type, name) = await attachments.DownloadAsync(id, ct);
        return File(content, type, name);
    }

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await attachments.DeleteAsync(id, ct);
        return NoContent();
    }
}

public sealed record AuditEntryDto(long Id, DateTimeOffset OccurredAt, Guid? UserId, string? UserName, string Action, string EntityType, string EntityId,
    string? Changes, string? Summary, string? IpAddress, string? DeviceId);

public sealed record AuditPage(IReadOnlyList<AuditEntryDto> Items, int Total, int Page, int PageSize);

/// <summary>The tenant's audit log (read only, SPEC §4.2).</summary>
[ApiController]
[Route("api/audit")]
public sealed class AuditController(CoreDbContext db) : ControllerBase
{
    [HttpGet]
    [HasPermission(CoreModule.Audit, PermissionAction.View)]
    public async Task<AuditPage> Search([FromQuery] string? entityType, [FromQuery] string? entityId, [FromQuery] Guid? userId, [FromQuery] string? action,
        [FromQuery] DateTimeOffset? from, [FromQuery] DateTimeOffset? to, [FromQuery] int page = 1, [FromQuery] int pageSize = 50, CancellationToken ct = default)
    {
        pageSize = Math.Clamp(pageSize, 1, 200);
        page = Math.Max(1, page);
        var query = db.Set<AuditEntry>().AsNoTracking().AsQueryable();
        if (!string.IsNullOrWhiteSpace(entityType))
        {
            query = query.Where(a => a.EntityType == entityType);
        }

        if (!string.IsNullOrWhiteSpace(entityId))
        {
            query = query.Where(a => a.EntityId == entityId);
        }

        if (userId is not null)
        {
            query = query.Where(a => a.UserId == userId);
        }

        if (!string.IsNullOrWhiteSpace(action))
        {
            query = query.Where(a => a.Action == action);
        }

        if (from is not null)
        {
            query = query.Where(a => a.OccurredAt >= from);
        }

        if (to is not null)
        {
            query = query.Where(a => a.OccurredAt < to);
        }

        var total = await query.CountAsync(ct);
        var items = await query.OrderByDescending(a => a.Id).Skip((page - 1) * pageSize).Take(pageSize)
            .Select(a => new AuditEntryDto(a.Id, a.OccurredAt, a.UserId, a.UserName, a.Action, a.EntityType, a.EntityId, a.Changes, a.Summary, a.IpAddress, a.DeviceId))
            .ToListAsync(ct);
        return new AuditPage(items, total, page, pageSize);
    }
}
