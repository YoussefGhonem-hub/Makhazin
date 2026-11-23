using FluentValidation;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Application;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Core.Api;

public sealed record DecisionRequest(string? Comment);

public sealed record ReasonRequest(string Reason);

public sealed record DocumentTypeDto(string Key, string ModuleKey, string NameAr, string NameEn, string PermissionResource, string DefaultPrefix, string Route,
    bool SupportsApproval, bool SupportsPosting, bool SupportsCancellation);

public sealed record LinkedDocumentDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, decimal? Amount, DocumentLinkKind Kind);

public sealed record LinkGroupDto(string TypeKey, string NameAr, string NameEn, string Route, string Direction, int Count, IReadOnlyList<LinkedDocumentDto> Items);

/// <param name="OnBehalfOfUserId">The approver a delegate decided for ("on behalf of").</param>
/// <param name="EscalationReason">Why the step went to <paramref name="AssignedUserId"/>: overdue, inactive, no-approver, approval-limit, reassigned.</param>
public sealed record ApprovalStepDto(int Order, StepStatus Status, Guid? ApproverUserId, string? ApproverUserName, Guid? ApproverRoleId, Guid? AssignedUserId,
    string? AssignedUserName, DateTimeOffset? ActivatedAt, Guid? DecidedBy, string? DecidedByName, DateTimeOffset? DecidedAt, string? Comment, string? Channel,
    Guid? OnBehalfOfUserId = null, string? OnBehalfOfName = null, string? EscalationReason = null);

/// <param name="CanApprove">The current user may approve now (within their approval limit and the creator rule); <paramref name="CanDecide"/> also covers rejecting.</param>
/// <param name="OnBehalfOfUserId">Set when the current user decides as the delegate of this approver.</param>
public sealed record ApprovalRequestDto(Guid Id, string DocumentTypeKey, Guid DocumentId, string DocumentReference, decimal? Amount, string RuleNameAr, string RuleNameEn,
    ApprovalStatus Status, int CurrentStep, Guid RequestedBy, string? RequestedByName, DateTimeOffset RequestedAt, DateTimeOffset? CompletedAt,
    bool CanDecide, IReadOnlyList<ApprovalStepDto> Steps, decimal? AmountBase = null, bool CanApprove = false, Guid? OnBehalfOfUserId = null);

/// <summary>The generic lifecycle of every document type: <c>/api/documents/{type}/{id}/…</c>.</summary>
[ApiController]
[Route("api/documents/{type}/{id:guid}")]
[TenantMember]
public sealed class DocumentsController(IDocumentLifecycle lifecycle) : ControllerBase
{
    [HttpPost("submit")]
    public Task<LifecycleResult> Submit(string type, Guid id, CancellationToken ct) => lifecycle.SubmitAsync(type, id, ct);

    [HttpPost("approve")]
    public Task<LifecycleResult> Approve(string type, Guid id, DecisionRequest request, CancellationToken ct) =>
        lifecycle.ApproveAsync(type, id, request.Comment, "web", ct);

    [HttpPost("reject")]
    public Task<LifecycleResult> Reject(string type, Guid id, ReasonRequest request, CancellationToken ct) =>
        lifecycle.RejectAsync(type, id, request.Reason, "web", ct);

    /// <summary>Posts the document. Send an <c>Idempotency-Key</c> header so a retry never posts twice.</summary>
    [HttpPost("post")]
    public Task<LifecycleResult> Post(string type, Guid id, [FromHeader(Name = "Idempotency-Key")] string? idempotencyKey, CancellationToken ct) =>
        lifecycle.PostAsync(type, id, idempotencyKey, ct);

    /// <summary>Cancels: a posted document gets a posted reversal (rule R2); an unposted one is simply voided.</summary>
    [HttpPost("cancel")]
    public Task<LifecycleResult> Cancel(string type, Guid id, ReasonRequest request, CancellationToken ct) =>
        lifecycle.CancelAsync(type, id, request.Reason, ct);

    /// <summary>Moves a draft to the recycle bin (posted documents are never deleted).</summary>
    [HttpDelete]
    public async Task<IActionResult> Delete(string type, Guid id, CancellationToken ct)
    {
        await lifecycle.DeleteDraftAsync(type, id, ct);
        return NoContent();
    }

    /// <summary>Smart buttons: documents linked to this one, in both directions, grouped by type.</summary>
    [HttpGet("links")]
    public async Task<IReadOnlyList<LinkGroupDto>> Links(string type, Guid id, [FromServices] CoreDbContext db, [FromServices] DocumentRegistry registry,
        [FromServices] IEnumerable<IDocumentStore> stores, [FromServices] EntityAccess access, CancellationToken ct)
    {
        await access.DemandAsync(type, id, edit: false, ct);
        var outgoing = await db.DocumentLinks.AsNoTracking().Where(l => l.SourceType == type && l.SourceId == id)
            .Select(l => new { Type = l.TargetType, Id = l.TargetId, l.Kind, Direction = "outgoing" }).ToListAsync(ct);
        var incoming = await db.DocumentLinks.AsNoTracking().Where(l => l.TargetType == type && l.TargetId == id)
            .Select(l => new { Type = l.SourceType, Id = l.SourceId, l.Kind, Direction = "incoming" }).ToListAsync(ct);
        var groups = new List<LinkGroupDto>();
        foreach (var group in outgoing.Concat(incoming).GroupBy(l => (l.Type, l.Direction)))
        {
            if (!registry.IsDocument(group.Key.Type) || stores.FirstOrDefault(s => s.TypeKey == group.Key.Type) is not { } store)
            {
                continue;
            }

            var definition = registry.Get(group.Key.Type);
            var kinds = group.GroupBy(l => l.Id).ToDictionary(g => g.Key, g => g.First().Kind);
            var summaries = await store.SummariesAsync(kinds.Keys.ToList(), ct);
            var items = summaries.OrderByDescending(s => s.DocumentDate)
                .Select(s => new LinkedDocumentDto(s.Id, s.Number, s.DraftReference, s.Status, s.DocumentDate, s.Amount, kinds[s.Id])).ToList();
            groups.Add(new LinkGroupDto(definition.Key, definition.NameAr, definition.NameEn, definition.Route, group.Key.Direction, items.Count, items));
        }

        return groups;
    }

    /// <summary>The document's approval requests, newest first, with the steps and who may decide now.</summary>
    [HttpGet("approvals")]
    public async Task<IReadOnlyList<ApprovalRequestDto>> Approvals(string type, Guid id, [FromServices] CoreDbContext db, [FromServices] EntityAccess access,
        [FromServices] ApprovalQueries queries, CancellationToken ct)
    {
        await access.DemandAsync(type, id, edit: false, ct);
        var requests = await db.ApprovalRequests.AsNoTracking().Include(r => r.Steps)
            .Where(r => r.DocumentTypeKey == type && r.DocumentId == id).OrderByDescending(r => r.RequestedAt).ToListAsync(ct);
        return await queries.ToDtosAsync(requests, ct);
    }
}

[ApiController]
[Route("api/document-types")]
[TenantMember]
public sealed class DocumentTypesController(DocumentRegistry registry, IFeatureChecker features) : ControllerBase
{
    [HttpGet]
    public async Task<IReadOnlyList<DocumentTypeDto>> List(CancellationToken ct)
    {
        var enabled = await features.EnabledModulesAsync(ct);
        return registry.Types.Where(t => enabled.Contains(t.ModuleKey))
            .Select(t => new DocumentTypeDto(t.Key, t.ModuleKey, t.NameAr, t.NameEn, t.PermissionResource, t.DefaultPrefix, t.Route,
                t.SupportsApproval, t.SupportsPosting, t.SupportsCancellation))
            .OrderBy(t => t.Key).ToList();
    }
}

/// <param name="OnBehalfOfUserId">The request waits for an approver the current user stands in for (temporary delegation).</param>
/// <param name="CanApprove">False when the amount is above the user's approval limit or the creator rule stops them (they may still reject).</param>
public sealed record InboxItemDto(Guid RequestId, string DocumentTypeKey, string TypeNameAr, string TypeNameEn, string Route, Guid DocumentId, string DocumentReference,
    decimal? Amount, string RuleNameAr, string RuleNameEn, int Step, int StepCount, Guid RequestedBy, string? RequestedByName, DateTimeOffset RequestedAt, DateTimeOffset? WaitingSince,
    Guid? OnBehalfOfUserId = null, string? OnBehalfOfName = null, bool CanApprove = true);

public sealed record ReassignRequest(Guid UserId);

public sealed record EmailDecisionRequest(bool Approve, string? Comment);

public sealed record EmailApprovalInfoDto(string TenantName, string DocumentTypeAr, string DocumentTypeEn, string DocumentReference, decimal? Amount,
    string RuleNameAr, string RuleNameEn, string ApproverName, bool StillPending);

/// <summary>Builds approval DTOs with names and whether the current user may decide.</summary>
public sealed class ApprovalQueries(ITenantUserDirectory users, ApprovalEngine engine, ICurrentUser user)
{
    public async Task<IReadOnlyList<ApprovalRequestDto>> ToDtosAsync(IReadOnlyList<ApprovalRequest> requests, CancellationToken ct)
    {
        var ids = requests.SelectMany(r => r.Steps.SelectMany(s => new[] { s.ApproverUserId, s.AssignedUserId, s.DecidedBy, s.OnBehalfOfUserId }).Append(r.RequestedBy))
            .Where(i => i is not null).Select(i => i!.Value);
        var names = await users.DisplayNamesAsync(ids, ct);
        var list = new List<ApprovalRequestDto>();
        foreach (var r in requests)
        {
            var authority = r.Status == ApprovalStatus.Pending && user.UserId is { } me ? await engine.AuthorityAsync(r, me, ct) : ApprovalAuthority.None;
            list.Add(new ApprovalRequestDto(r.Id, r.DocumentTypeKey, r.DocumentId, r.DocumentReference, r.Amount, r.RuleNameAr, r.RuleNameEn, r.Status,
                r.CurrentStep, r.RequestedBy, names.GetValueOrDefault(r.RequestedBy), r.RequestedAt, r.CompletedAt, authority.CanDecide,
                r.Steps.OrderBy(s => s.Order).Select(s => new ApprovalStepDto(s.Order, s.Status, s.ApproverUserId, Name(s.ApproverUserId), s.ApproverRoleId,
                    s.AssignedUserId, Name(s.AssignedUserId), s.ActivatedAt, s.DecidedBy, Name(s.DecidedBy), s.DecidedAt, s.Comment, s.Channel,
                    s.OnBehalfOfUserId, Name(s.OnBehalfOfUserId), s.EscalationReason)).ToList(),
                r.AmountBase, authority.CanApprove, authority.OnBehalfOf));
        }

        return list;

        string? Name(Guid? id) => id is { } v ? names.GetValueOrDefault(v) : null;
    }
}

[ApiController]
[Route("api/approvals")]
public sealed class ApprovalsController(CoreDbContext db, DocumentRegistry registry, ITenantUserDirectory users, ICurrentUser user, IDataScopeProvider scopes) : ControllerBase
{
    /// <summary>
    /// The approvals waiting for the current user: named, through a role, assigned after escalation, or waiting for an approver the
    /// user stands in for (an active delegation; those carry <c>onBehalfOfUserId</c>).
    /// </summary>
    [HttpGet("inbox")]
    [TenantMember]
    public async Task<IReadOnlyList<InboxItemDto>> Inbox([FromServices] ApprovalEngine engine, [FromServices] TimeProvider time, CancellationToken ct)
    {
        var me = user.RequireUserId();
        var now = time.GetUtcNow();
        var delegations = await db.ApprovalDelegations.AsNoTracking()
            .Where(d => d.ToUserId == me && d.RevokedAt == null && d.StartsAt <= now && d.EndsAt > now).ToListAsync(ct);
        var scope = await scopes.GetAsync(ct);
        var items = new List<(ApprovalRequest Request, DateTimeOffset? Since, int Steps)>();
        foreach (var identity in delegations.Select(d => d.FromUserId).Prepend(me).Distinct())
        {
            var roles = await users.RoleIdsOfAsync(identity, ct);
            var rows = await (from s in db.ApprovalSteps.AsNoTracking()
                              join r in db.ApprovalRequests.AsNoTracking() on s.RequestId equals r.Id
                              where s.Status == StepStatus.Pending && r.Status == ApprovalStatus.Pending && s.Order == r.CurrentStep
                                    && (s.AssignedUserId == identity
                                        || (s.AssignedUserId == null && (s.ApproverUserId == identity || (s.ApproverRoleId != null && roles.Contains(s.ApproverRoleId.Value)))))
                              orderby s.ActivatedAt
                              select new { r, s.ActivatedAt, StepCount = db.ApprovalSteps.Count(x => x.RequestId == r.Id) }).ToListAsync(ct);
            items.AddRange(rows.Where(x => items.All(i => i.Request.Id != x.r.Id)).Select(x => (x.r, x.ActivatedAt, x.StepCount)));
        }

        var names = await users.DisplayNamesAsync(items.Select(x => x.Request.RequestedBy).Concat(delegations.Select(d => d.FromUserId)), ct);
        var inbox = new List<InboxItemDto>();
        foreach (var (r, since, stepCount) in items.OrderBy(i => i.Since))
        {
            if (!registry.IsDocument(r.DocumentTypeKey))
            {
                continue;
            }

            var full = await db.ApprovalRequests.AsNoTracking().Include(x => x.Steps).FirstAsync(x => x.Id == r.Id, ct);
            var authority = await engine.AuthorityAsync(full, me, ct);
            var inScope = scope.Allows(r.BranchId)
                          || (authority.OnBehalfOf is { } principal && await users.CanAccessBranchAsync(principal, r.BranchId, ct));
            if (!authority.CanDecide || !inScope)
            {
                continue;
            }

            var t = registry.Get(r.DocumentTypeKey);
            inbox.Add(new InboxItemDto(r.Id, t.Key, t.NameAr, t.NameEn, t.Route, r.DocumentId, r.DocumentReference, r.Amount, r.RuleNameAr, r.RuleNameEn,
                r.CurrentStep, stepCount, r.RequestedBy, names.GetValueOrDefault(r.RequestedBy), r.RequestedAt, since,
                authority.OnBehalfOf, authority.OnBehalfOf is { } on ? names.GetValueOrDefault(on) : null, authority.CanApprove));
        }

        return inbox;
    }

    /// <summary>
    /// Temporary delegations (SPEC §4.1): those the current user gave or received, or (with <c>all=true</c> and the approval rules
    /// view permission) every delegation of the tenant.
    /// </summary>
    [HttpGet("delegations")]
    [TenantMember]
    public async Task<IReadOnlyList<DelegationDto>> Delegations([FromServices] DelegationService delegations, [FromQuery] bool all = false, CancellationToken ct = default) =>
        await delegations.ListAsync(all, ct);

    /// <summary>
    /// Hands the approvals of <c>fromUserId</c> (the current user when omitted; another user needs the approval rules edit permission)
    /// to <c>toUserId</c> between <c>startsAt</c> and <c>endsAt</c>, for every document type or one. It ends by itself; the delegate is
    /// told about the requests already waiting.
    /// </summary>
    [HttpPost("delegations")]
    [TenantMember]
    public Task<DelegationDto> Delegate(CreateDelegationRequest request, [FromServices] DelegationService delegations, CancellationToken ct) =>
        delegations.CreateAsync(request, ct);

    [HttpPost("delegations/{id:guid}/revoke")]
    [TenantMember]
    public async Task<IActionResult> RevokeDelegation(Guid id, [FromServices] DelegationService delegations, CancellationToken ct)
    {
        await delegations.RevokeAsync(id, ct);
        return NoContent();
    }

    /// <summary>Hands the current step to another user (an admin action, audited).</summary>
    [HttpPost("{requestId:guid}/reassign")]
    [HasPermission(CoreModule.ApprovalRules, PermissionAction.Edit)]
    public async Task<IActionResult> Reassign(Guid requestId, ReassignRequest request, [FromServices] ApprovalEngine engine,
        [FromServices] TimelineWriter timeline, CancellationToken ct)
    {
        var approval = await db.ApprovalRequests.Include(r => r.Steps).FirstOrDefaultAsync(r => r.Id == requestId && r.Status == ApprovalStatus.Pending, ct)
                       ?? throw ApiException.NotFound();
        if (!await users.IsActiveAsync(request.UserId, ct))
        {
            throw ApiException.Validation("userId", "INACTIVE_USER");
        }

        var step = ApprovalEngine.CurrentStep(approval);
        step.AssignedUserId = request.UserId;
        step.EscalationReason = "reassigned";
        timeline.Add(approval.DocumentTypeKey, approval.DocumentId, ActivityKind.Approval, null, new { reassignedTo = request.UserId, step = step.Order });
        await db.SaveChangesAsync(ct);
        await engine.NotifyApproversAsync(approval, registry.Get(approval.DocumentTypeKey), ct);
        return NoContent();
    }

    /// <summary>What an approval email link points to (no sign-in needed: the link itself is the proof).</summary>
    [HttpGet("email/{token}")]
    [AllowAnonymous]
    public async Task<EmailApprovalInfoDto> EmailInfo(string token, [FromServices] ApprovalEngine engine, [FromServices] ITenantScopeFactory tenantScopes,
        [FromServices] ITenantStore tenants, CancellationToken ct)
    {
        var payload = engine.ReadLink(token);
        var tenant = await tenants.FindByIdAsync(payload.TenantId, ct) ?? throw ApiException.NotFound();
        await using var scope = tenantScopes.Create(tenant, payload.UserId);
        var tdb = scope.ServiceProvider.GetRequiredService<CoreDbContext>();
        var step = await tdb.ApprovalSteps.AsNoTracking().FirstOrDefaultAsync(s => s.Id == payload.StepId, ct) ?? throw ApiException.NotFound();
        var approval = await tdb.ApprovalRequests.AsNoTracking().FirstAsync(r => r.Id == step.RequestId, ct);
        var type = registry.Get(approval.DocumentTypeKey);
        var names = await scope.ServiceProvider.GetRequiredService<ITenantUserDirectory>().DisplayNamesAsync([payload.UserId], ct);
        return new EmailApprovalInfoDto(tenant.Name, type.NameAr, type.NameEn, approval.DocumentReference, approval.Amount, approval.RuleNameAr, approval.RuleNameEn,
            names.GetValueOrDefault(payload.UserId) ?? "", step.Status == StepStatus.Pending && approval.Status == ApprovalStatus.Pending && approval.CurrentStep == step.Order);
    }

    /// <summary>Approves or rejects from the email link, acting as the approver it was sent to.</summary>
    [HttpPost("email/{token}")]
    [AllowAnonymous]
    public async Task<LifecycleResult> EmailDecide(string token, EmailDecisionRequest request, [FromServices] ApprovalEngine engine,
        [FromServices] ITenantScopeFactory tenantScopes, [FromServices] ITenantStore tenants, CancellationToken ct)
    {
        var payload = engine.ReadLink(token);
        var tenant = await tenants.FindByIdAsync(payload.TenantId, ct) ?? throw ApiException.NotFound();
        if (tenant.Status != TenantStatus.Active)
        {
            throw ApiException.Forbidden(ErrorCodes.TenantSuspended);
        }

        await using var scope = tenantScopes.Create(tenant, payload.UserId);
        var tdb = scope.ServiceProvider.GetRequiredService<CoreDbContext>();
        var step = await tdb.ApprovalSteps.AsNoTracking().FirstOrDefaultAsync(s => s.Id == payload.StepId, ct) ?? throw ApiException.NotFound();
        var approval = await tdb.ApprovalRequests.AsNoTracking().FirstAsync(r => r.Id == step.RequestId, ct);
        if (approval.CurrentStep != step.Order || step.Status != StepStatus.Pending)
        {
            throw ApiException.Conflict("ALREADY_DECIDED");
        }

        if (!await scope.ServiceProvider.GetRequiredService<ITenantUserDirectory>().IsActiveAsync(payload.UserId, ct))
        {
            throw ApiException.Forbidden(IdentityErrorCodes.MembershipDisabled);
        }

        var lifecycle = scope.ServiceProvider.GetRequiredService<IDocumentLifecycle>();
        return request.Approve
            ? await lifecycle.ApproveAsync(approval.DocumentTypeKey, approval.DocumentId, request.Comment, "email", ct)
            : await lifecycle.RejectAsync(approval.DocumentTypeKey, approval.DocumentId, request.Comment ?? "", "email", ct);
    }
}
