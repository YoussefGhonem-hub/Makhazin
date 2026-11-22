using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Core.Application;

/// <summary>
/// The document lifecycle (ADR 0003). Every action runs in one transaction on the scope's shared
/// connection: the document (locked), its module's effects, approvals, the number counter, the
/// timeline, links and outbox events commit together or not at all (rule R4).
/// </summary>
public sealed class DocumentLifecycle(
    DocumentRegistry registry,
    IEnumerable<IDocumentStore> stores,
    CoreDbContext core,
    TenantDatabase database,
    NumberingService numbering,
    ApprovalEngine approvals,
    TimelineWriter timeline,
    IDocumentLinks links,
    IPermissionChecker permissions,
    IFeatureChecker features,
    IDataScopeProvider scopes,
    ICurrentUser user,
    IRequestInfo request,
    TimeProvider time) : IDocumentLifecycle
{
    public async Task<LifecycleResult> SubmitAsync(string typeKey, Guid id, CancellationToken ct)
    {
        ApprovalRequest? started = null;
        DocumentTypeDefinition? definition = null;
        var result = await database.InTransactionAsync(async () =>
        {
            var (def, store, doc) = await LoadAsync(typeKey, id, PermissionAction.Edit, ct);
            definition = def;
            if (!def.SupportsApproval || doc.Status != DocumentStatus.Draft)
            {
                throw Invalid(doc, "submit");
            }

            var now = time.GetUtcNow();
            var userId = user.RequireUserId();
            doc.SubmittedBy = userId;
            doc.SubmittedAt = now;
            started = await approvals.StartAsync(doc, store.ApprovalFacts(doc), userId, ct);
            if (started is null)
            {
                doc.Status = DocumentStatus.Approved;
                doc.ApprovedBy = userId;
                doc.ApprovedAt = now;
            }
            else
            {
                doc.Status = DocumentStatus.PendingApproval;
            }

            timeline.StatusChanged(doc, DocumentStatus.Draft);
            await SaveAsync(store, ct);
            return Result(doc, started?.Id);
        }, ct: ct);

        if (started is not null)
        {
            await approvals.NotifyApproversAsync(started, definition!, ct);
        }

        return result;
    }

    public Task<LifecycleResult> ApproveAsync(string typeKey, Guid id, string? comment, string channel, CancellationToken ct) =>
        DecideAsync(typeKey, id, approve: true, comment, channel, ct);

    public Task<LifecycleResult> RejectAsync(string typeKey, Guid id, string reason, string channel, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(reason))
        {
            throw ApiException.Validation("reason", CoreErrorCodes.ReasonRequired);
        }

        return DecideAsync(typeKey, id, approve: false, reason, channel, ct);
    }

    public async Task<LifecycleResult> PostAsync(string typeKey, Guid id, string? idempotencyKey, CancellationToken ct)
    {
        if (!string.IsNullOrWhiteSpace(idempotencyKey)
            && await core.IdempotencyRecords.AsNoTracking().FirstOrDefaultAsync(r => r.Key == idempotencyKey, ct) is { } done)
        {
            return JsonSerializer.Deserialize<LifecycleResult>(done.Result, OutboxExtensions.Json)!;
        }

        return await database.InTransactionAsync(async () =>
        {
            var (def, store, doc) = await LoadAsync(typeKey, id, PermissionAction.Post, ct);
            if (!def.SupportsPosting)
            {
                throw Invalid(doc, "post");
            }

            var from = doc.Status;
            if (doc.Status == DocumentStatus.Draft)
            {
                // One-step posting is allowed only when no approval rule applies (ADR 0003).
                if (def.SupportsApproval && await approvals.FindRuleAsync(doc, store.ApprovalFacts(doc), ct) is not null)
                {
                    throw ApiException.Conflict(CoreErrorCodes.ApprovalRequired);
                }

                var now = time.GetUtcNow();
                doc.SubmittedBy = doc.ApprovedBy = user.RequireUserId();
                doc.SubmittedAt = doc.ApprovedAt = now;
            }
            else if (doc.Status != DocumentStatus.Approved)
            {
                throw Invalid(doc, "post");
            }

            await PostInternalAsync(store, doc, from, ct);
            var result = Result(doc);
            if (!string.IsNullOrWhiteSpace(idempotencyKey))
            {
                core.IdempotencyRecords.Add(new IdempotencyRecord
                {
                    Key = idempotencyKey,
                    DocumentTypeKey = typeKey,
                    DocumentId = id,
                    Result = JsonSerializer.Serialize(result, OutboxExtensions.Json),
                    CreatedAt = time.GetUtcNow(),
                });
            }

            await SaveAsync(store, ct);
            return result;
        }, ct: ct);
    }

    public async Task<LifecycleResult> CancelAsync(string typeKey, Guid id, string reason, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(reason))
        {
            throw ApiException.Validation("reason", CoreErrorCodes.ReasonRequired);
        }

        return await database.InTransactionAsync(async () =>
        {
            var (def, store, doc) = await LoadAsync(typeKey, id, PermissionAction.Cancel, ct);
            if (!def.SupportsCancellation)
            {
                throw Invalid(doc, "cancel");
            }

            var now = time.GetUtcNow();
            var from = doc.Status;
            Guid? reversalId = null;
            switch (doc.Status)
            {
                case DocumentStatus.PendingApproval or DocumentStatus.Approved:
                    if (await approvals.ActiveRequestAsync(doc.TypeKey, doc.Id, ct) is { } pending)
                    {
                        approvals.Cancel(pending);
                    }

                    break;

                case DocumentStatus.Posted:
                    // Rule R2: a posted document is cancelled by a posted reversal, never edited.
                    var reversal = await store.CreateReversalAsync(doc, ct);
                    var reversalStore = Store(reversal.TypeKey);
                    reversal.ReversalOfId = doc.Id;
                    reversal.CompanyId = doc.CompanyId;
                    reversal.BranchId = doc.BranchId;
                    reversal.CurrencyCode = doc.CurrencyCode;
                    reversal.ExchangeRate = doc.ExchangeRate;
                    if (reversal.DocumentDate == default)
                    {
                        reversal.DocumentDate = DateOnly.FromDateTime(now.UtcDateTime);
                    }

                    reversal.DraftReference = await numbering.NextDraftReferenceAsync(reversal.TypeKey, ct);
                    reversal.SubmittedBy = reversal.ApprovedBy = user.RequireUserId();
                    reversal.SubmittedAt = reversal.ApprovedAt = now;
                    reversal.Reference ??= doc.DisplayNumber;
                    await PostInternalAsync(reversalStore, reversal, DocumentStatus.Approved, ct);
                    links.Link(doc.TypeKey, doc.Id, reversal.TypeKey, reversal.Id, DocumentLinkKind.Reversal);
                    doc.ReversedById = reversal.Id;
                    reversalId = reversal.Id;
                    if (!ReferenceEquals(reversalStore, store))
                    {
                        await reversalStore.SaveChangesAsync(ct);
                    }

                    break;

                default:
                    throw Invalid(doc, "cancel");
            }

            doc.Status = DocumentStatus.Cancelled;
            doc.CancelledBy = user.RequireUserId();
            doc.CancelledAt = now;
            doc.CancellationReason = reason.Trim();
            await ((DocumentLinks)links).VoidLineLinksAsync(doc.Id, ct);
            timeline.StatusChanged(doc, from, reason);
            core.Publish(new DocumentCancelled(doc.TypeKey, doc.Id, doc.DisplayNumber, reversalId, now), now, request.CorrelationId);
            await SaveAsync(store, ct);
            return Result(doc, reversalId: reversalId);
        }, ct: ct);
    }

    public async Task DeleteDraftAsync(string typeKey, Guid id, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var (_, store, doc) = await LoadAsync(typeKey, id, PermissionAction.Edit, ct);
            doc.EnsureEditable();
            await links.ClearLineLinksAsync(doc.Id, ct);
            await store.DeleteAsync(doc, ct);
            await SaveAsync(store, ct);
        }, ct);
    }

    private async Task<LifecycleResult> DecideAsync(string typeKey, Guid id, bool approve, string? comment, string channel, CancellationToken ct)
    {
        ApprovalRequest? request = null;
        DocumentTypeDefinition? definition = null;
        var finished = false;
        var result = await database.InTransactionAsync(async () =>
        {
            var (def, store, doc) = await LoadAsync(typeKey, id, PermissionAction.Approve, ct);
            definition = def;
            if (doc.Status != DocumentStatus.PendingApproval)
            {
                throw Invalid(doc, approve ? "approve" : "reject");
            }

            request = await approvals.ActiveRequestAsync(typeKey, id, ct) ?? throw Invalid(doc, "approve");
            var userId = user.RequireUserId();
            if (!await approvals.CanDecideAsync(request, userId, ct))
            {
                throw ApiException.Forbidden(CoreErrorCodes.NotAnApprover);
            }

            var step = ApprovalEngine.CurrentStep(request).Order;
            var allApproved = approvals.Decide(request, userId, approve, comment, channel);
            timeline.Add(doc.TypeKey, doc.Id, ActivityKind.Approval, comment,
                new { decision = approve ? "approved" : "rejected", step, of = request.Steps.Count, channel });
            if (!approve)
            {
                doc.Status = DocumentStatus.Draft;
                doc.SubmittedBy = null;
                doc.SubmittedAt = null;
                timeline.StatusChanged(doc, DocumentStatus.PendingApproval, comment);
                finished = true;
            }
            else if (allApproved)
            {
                doc.Status = DocumentStatus.Approved;
                doc.ApprovedBy = userId;
                doc.ApprovedAt = time.GetUtcNow();
                timeline.StatusChanged(doc, DocumentStatus.PendingApproval);
                finished = true;
            }

            await SaveAsync(store, ct);
            return Result(doc, request.Id);
        }, ct: ct);

        if (finished)
        {
            await approvals.NotifyRequesterAsync(request!, definition!, approve, comment, ct);
        }
        else
        {
            await approvals.NotifyApproversAsync(request!, definition!, ct);
        }

        return result;
    }

    private async Task PostInternalAsync(IDocumentStore store, Document doc, DocumentStatus from, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        doc.Number = await numbering.AssignAsync(doc, request.DeviceId, ct);
        doc.Status = DocumentStatus.Posted;
        doc.PostedBy = user.RequireUserId();
        doc.PostedAt = now;
        await store.OnPostingAsync(doc, ct);
        timeline.StatusChanged(doc, from);
        core.Publish(new DocumentPosted(doc.TypeKey, doc.Id, doc.Number, doc.BranchId, now), now, request.CorrelationId);
    }

    private async Task<(DocumentTypeDefinition Definition, IDocumentStore Store, Document Document)> LoadAsync(
        string typeKey, Guid id, PermissionAction action, CancellationToken ct)
    {
        var definition = registry.Get(typeKey);
        if (!await features.IsEnabledAsync(definition.ModuleKey, ct))
        {
            throw ApiException.Forbidden(ErrorCodes.ModuleDisabled);
        }

        await permissions.DemandAsync(Permissions.Key(definition.PermissionResource, action), ct);
        var store = Store(typeKey);
        var document = await store.FindForUpdateAsync(id, ct) ?? throw ApiException.NotFound();
        if (!(await scopes.GetAsync(ct)).Allows(document.BranchId))
        {
            throw ApiException.NotFound();
        }

        return (definition, store, document);
    }

    private IDocumentStore Store(string typeKey) =>
        stores.FirstOrDefault(s => s.TypeKey == typeKey) ?? throw ApiException.NotFound(CoreErrorCodes.UnknownDocumentType);

    private async Task SaveAsync(IDocumentStore store, CancellationToken ct)
    {
        await store.SaveChangesAsync(ct);
        await core.SaveChangesAsync(ct);
    }

    private static ApiException Invalid(Document doc, string action) =>
        ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { status = doc.Status.ToString(), action });

    private static LifecycleResult Result(Document doc, Guid? approvalRequestId = null, Guid? reversalId = null) =>
        new(doc.Id, doc.TypeKey, doc.Status, doc.DisplayNumber, approvalRequestId, reversalId);
}
