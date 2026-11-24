using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;

namespace Makhazin.Modules.Core.Application;

/// <summary>An approval email link: who may decide which step, in which tenant.</summary>
internal sealed record ApprovalLinkPayload(Guid TenantId, Guid StepId, Guid UserId);

/// <summary>Why a user who may decide a step cannot approve it (they may still reject).</summary>
public enum ApprovalBlock
{
    None,

    /// <summary>The amount is above the user's approval limit.</summary>
    Limit,

    /// <summary>The user created or requested the document and the amount is above the tenant's creator limit.</summary>
    Creator,
}

/// <summary>
/// Whether a user may decide the current step of a request: directly, or as an active delegate of an approver
/// (<see cref="OnBehalfOf"/>); and whether an approval would pass their approval limit and the creator rule.
/// </summary>
public sealed record ApprovalAuthority(bool CanDecide, Guid? OnBehalfOf, ApprovalBlock Block, decimal? Limit, decimal? Amount)
{
    public static readonly ApprovalAuthority None = new(false, null, ApprovalBlock.None, null, null);

    public bool CanApprove => CanDecide && Block == ApprovalBlock.None;
}

/// <summary>
/// The approval engine (SPEC §4.3, §4.1): matches rules at submit, walks the steps in order, checks who may decide (approvers,
/// their active delegates, the approval limit of each role, the creator rule), sends a step a nobody-can-approve amount to a
/// higher approver, notifies approvers and delegates in the app and by email (with an approve/reject link), and escalates.
/// </summary>
public sealed class ApprovalEngine(
    CoreDbContext db,
    ITenantUserDirectory users,
    IRoleLimits limits,
    INotificationSender notifications,
    IDataProtectionProvider protection,
    ITenantContext tenant,
    IConfiguration configuration,
    TimeProvider time)
{
    public const string RequestedAlert = "core.approval.requested";
    public const string DecidedAlert = "core.approval.decided";

    private ITimeLimitedDataProtector Links => protection.CreateProtector("Makhazin.Core.ApprovalEmail").ToTimeLimitedDataProtector();

    public async Task<ApprovalRule?> FindRuleAsync(Document document, IReadOnlyDictionary<string, decimal> facts, CancellationToken ct)
    {
        var rules = await db.ApprovalRules.AsNoTracking().Include(r => r.Steps)
            .Where(r => r.DocumentTypeKey == document.TypeKey && r.IsActive)
            .OrderBy(r => r.Priority).ThenBy(r => r.CreatedAt)
            .ToListAsync(ct);
        return rules.FirstOrDefault(r => r.Steps.Count > 0 && r.Applies(document.CompanyId, document.BranchId, facts));
    }

    /// <summary>Starts an approval request when a rule matches; null means the document is approved automatically.</summary>
    public async Task<ApprovalRequest?> StartAsync(Document document, IReadOnlyDictionary<string, decimal> facts, Guid requestedBy, CancellationToken ct)
    {
        var rule = await FindRuleAsync(document, facts, ct);
        if (rule is null)
        {
            return null;
        }

        var now = time.GetUtcNow();
        var request = new ApprovalRequest
        {
            DocumentTypeKey = document.TypeKey,
            DocumentId = document.Id,
            DocumentReference = document.DisplayNumber,
            BranchId = document.BranchId,
            Amount = facts.TryGetValue("amount", out var amount) ? amount : null,
            AmountBase = facts.TryGetValue("amountBase", out var amountBase) ? amountBase : facts.TryGetValue("amount", out var plain) ? plain : null,
            DocumentCreatedBy = document.CreatedBy,
            RuleId = rule.Id,
            RuleNameAr = rule.NameAr,
            RuleNameEn = rule.NameEn,
            AllowSelfApproval = rule.AllowSelfApproval,
            RequestedBy = requestedBy,
            RequestedAt = now,
        };
        foreach (var step in rule.Steps.OrderBy(s => s.Order))
        {
            request.Steps.Add(new ApprovalStepState
            {
                RequestId = request.Id,
                Order = request.Steps.Count + 1,
                ApproverUserId = step.ApproverUserId,
                ApproverRoleId = step.ApproverRoleId,
                EscalateAfterHours = step.EscalateAfterHours,
                EscalateToUserId = step.EscalateToUserId,
                EscalateToRoleId = step.EscalateToRoleId,
            });
        }

        Activate(request.Steps[0], now);
        await RouteAsync(request, request.Steps[0], ct);
        db.ApprovalRequests.Add(request);
        return request;
    }

    public async Task<ApprovalRequest?> ActiveRequestAsync(string typeKey, Guid documentId, CancellationToken ct) =>
        await db.ApprovalRequests.Include(r => r.Steps)
            .FirstOrDefaultAsync(r => r.DocumentTypeKey == typeKey && r.DocumentId == documentId && r.Status == ApprovalStatus.Pending, ct);

    public static ApprovalStepState CurrentStep(ApprovalRequest request) => request.Steps.Single(s => s.Order == request.CurrentStep);

    /// <summary>Whether <paramref name="userId"/> may decide (approve or reject) the request's current step.</summary>
    public async Task<bool> CanDecideAsync(ApprovalRequest request, Guid userId, CancellationToken ct) =>
        (await AuthorityAsync(request, userId, ct)).CanDecide;

    /// <summary>
    /// The user's authority on the current step: as an approver of the step, else as the active delegate of one (for this document
    /// type). An approval also needs the amount within the user's own approval limit and, above the tenant's creator limit, a user
    /// who neither created nor requested the document; a delegate's own limit and the creator rule apply to them like to anyone.
    /// </summary>
    public async Task<ApprovalAuthority> AuthorityAsync(ApprovalRequest request, Guid userId, CancellationToken ct)
    {
        var step = CurrentStep(request);
        if (step.Status != StepStatus.Pending || (!request.AllowSelfApproval && request.RequestedBy == userId))
        {
            return ApprovalAuthority.None;
        }

        Guid? onBehalfOf = null;
        if (!await IsApproverAsync(step, userId, ct))
        {
            var now = time.GetUtcNow();
            var delegators = await db.ApprovalDelegations.AsNoTracking()
                .Where(d => d.ToUserId == userId && d.RevokedAt == null && d.StartsAt <= now && d.EndsAt > now
                            && (d.DocumentTypeKey == null || d.DocumentTypeKey == request.DocumentTypeKey))
                .OrderBy(d => d.StartsAt).Select(d => d.FromUserId).ToListAsync(ct);
            foreach (var from in delegators.Distinct())
            {
                if ((request.AllowSelfApproval || request.RequestedBy != from) && await IsApproverAsync(step, from, ct) && await users.IsActiveAsync(userId, ct))
                {
                    onBehalfOf = from;
                    break;
                }
            }

            if (onBehalfOf is null)
            {
                return ApprovalAuthority.None;
            }
        }

        var (block, limit) = await BlockAsync(request, userId, ct);
        return new ApprovalAuthority(true, onBehalfOf, block, limit, request.AmountBase);
    }

    /// <summary>Records a decision. Returns true when the whole request is now approved.</summary>
    public bool Decide(ApprovalRequest request, Guid userId, bool approve, string? comment, string channel, Guid? onBehalfOf = null)
    {
        var now = time.GetUtcNow();
        var step = CurrentStep(request);
        step.Status = approve ? StepStatus.Approved : StepStatus.Rejected;
        step.DecidedBy = userId;
        step.OnBehalfOfUserId = onBehalfOf;
        step.DecidedAt = now;
        step.Comment = comment;
        step.Channel = channel;
        if (!approve)
        {
            request.Status = ApprovalStatus.Rejected;
            request.CompletedAt = now;
            foreach (var later in request.Steps.Where(s => s.Order > step.Order))
            {
                later.Status = StepStatus.Cancelled;
            }

            return false;
        }

        if (request.Steps.Any(s => s.Order > step.Order))
        {
            request.CurrentStep++;
            Activate(CurrentStep(request), now);
            return false;
        }

        request.Status = ApprovalStatus.Approved;
        request.CompletedAt = now;
        return true;
    }

    /// <summary>Routes the newly activated step after a decision (approval limits).</summary>
    public Task RouteCurrentAsync(ApprovalRequest request, CancellationToken ct) =>
        request.Status == ApprovalStatus.Pending ? RouteAsync(request, CurrentStep(request), ct) : Task.CompletedTask;

    public void Cancel(ApprovalRequest request)
    {
        request.Status = ApprovalStatus.Cancelled;
        request.CompletedAt = time.GetUtcNow();
        foreach (var step in request.Steps.Where(s => s.Status is StepStatus.Pending or StepStatus.Waiting))
        {
            step.Status = StepStatus.Cancelled;
        }
    }

    /// <summary>The users who may decide a step now (without delegates).</summary>
    public async Task<IReadOnlyList<Guid>> ApproversOfAsync(ApprovalStepState step, CancellationToken ct)
    {
        if (step.AssignedUserId is { } assigned)
        {
            return [assigned];
        }

        var list = new List<Guid>();
        if (step.ApproverUserId is { } user)
        {
            list.Add(user);
        }

        if (step.ApproverRoleId is { } role)
        {
            list.AddRange(await users.UsersInRoleAsync(role, ct));
        }

        return list.Distinct().ToList();
    }

    /// <summary>The active delegations of <paramref name="approvers"/> that cover the request's document type.</summary>
    public async Task<IReadOnlyList<ApprovalDelegation>> DelegationsOfAsync(IReadOnlyCollection<Guid> approvers, string documentTypeKey, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        return await db.ApprovalDelegations.AsNoTracking()
            .Where(d => approvers.Contains(d.FromUserId) && d.RevokedAt == null && d.StartsAt <= now && d.EndsAt > now
                        && (d.DocumentTypeKey == null || d.DocumentTypeKey == documentTypeKey))
            .ToListAsync(ct);
    }

    /// <summary>
    /// Tells whoever may approve the current step, in the app and by email with a one-click link: its approvers, and the active
    /// delegates of those approvers (their link acts for the approver). Users the amount is above (limit, creator rule) are skipped.
    /// </summary>
    public async Task NotifyApproversAsync(ApprovalRequest request, DocumentTypeDefinition definition, CancellationToken ct)
    {
        var step = CurrentStep(request);
        var approvers = await ApproversOfAsync(step, ct);
        var recipients = approvers.ToList();
        recipients.AddRange((await DelegationsOfAsync(approvers, request.DocumentTypeKey, ct)).Select(d => d.ToUserId));
        foreach (var recipient in recipients.Distinct())
        {
            if (!(await AuthorityAsync(request, recipient, ct)).CanApprove)
            {
                continue;
            }

            await NotifyAsync(request, step, definition, recipient, ct);
        }
    }

    /// <summary>A new delegate hears about the requests already waiting for the approver they now stand in for.</summary>
    public async Task NotifyDelegateOfPendingAsync(ApprovalDelegation delegation, DocumentRegistry registry, CancellationToken ct)
    {
        var pending = await db.ApprovalRequests.Include(r => r.Steps).AsNoTracking()
            .Where(r => r.Status == ApprovalStatus.Pending && (delegation.DocumentTypeKey == null || r.DocumentTypeKey == delegation.DocumentTypeKey))
            .ToListAsync(ct);
        foreach (var request in pending.Where(r => registry.IsDocument(r.DocumentTypeKey)))
        {
            var authority = await AuthorityAsync(request, delegation.ToUserId, ct);
            if (authority.CanApprove && authority.OnBehalfOf == delegation.FromUserId)
            {
                await NotifyAsync(request, CurrentStep(request), registry.Get(request.DocumentTypeKey), delegation.ToUserId, ct);
            }
        }
    }

    private async Task NotifyAsync(ApprovalRequest request, ApprovalStepState step, DocumentTypeDefinition definition, Guid recipient, CancellationToken ct)
    {
        var link = definition.Route.Replace("{id}", request.DocumentId.ToString());
        var token = Links.Protect(JsonSerializer.Serialize(new ApprovalLinkPayload(tenant.Tenant.Id, step.Id, recipient), OutboxExtensions.Json), TimeSpan.FromDays(7));
        var emailLink = $"{(configuration["App:PublicUrl"] ?? "http://localhost:4200").TrimEnd('/')}/approve/{Uri.EscapeDataString(token)}";
        var parameters = new Dictionary<string, string>
        {
            ["document"] = request.DocumentReference,
            ["typeAr"] = definition.NameAr,
            ["typeEn"] = definition.NameEn,
            ["amount"] = request.Amount?.ToString("0.##") ?? "",
            ["rule"] = request.RuleNameEn,
            ["ruleAr"] = request.RuleNameAr,
            ["ruleEn"] = request.RuleNameEn,
        };
        await notifications.SendAsync(new NotificationRequest([recipient], RequestedAlert, parameters, link, definition.Key, request.DocumentId.ToString(),
            CoreEmails.ApprovalRequested(definition, request, emailLink)), ct);
    }

    public async Task NotifyRequesterAsync(ApprovalRequest request, DocumentTypeDefinition definition, bool approved, string? comment, CancellationToken ct)
    {
        var parameters = new Dictionary<string, string>
        {
            ["document"] = request.DocumentReference,
            ["typeAr"] = definition.NameAr,
            ["typeEn"] = definition.NameEn,
            ["decision"] = approved ? "approved" : "rejected",
            ["comment"] = comment ?? "",
        };
        await notifications.SendAsync(new NotificationRequest([request.RequestedBy], DecidedAlert, parameters,
            definition.Route.Replace("{id}", request.DocumentId.ToString()), definition.Key, request.DocumentId.ToString()), ct);
    }

    internal ApprovalLinkPayload ReadLink(string token)
    {
        try
        {
            return JsonSerializer.Deserialize<ApprovalLinkPayload>(Links.Unprotect(token), OutboxExtensions.Json)
                   ?? throw ApiException.BadRequest("INVALID_LINK");
        }
        catch (System.Security.Cryptography.CryptographicException)
        {
            throw ApiException.BadRequest("INVALID_LINK");
        }
    }

    /// <summary>
    /// Hands over steps nobody decided in time (to the step's escalation user, else the first holder of its escalation role who may
    /// approve, else the owner), steps whose approver left (to the owner), and steps whose amount no approver may approve (to a higher
    /// approver). Run every 15 minutes per tenant.
    /// </summary>
    public async Task<int> EscalateAsync(CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var owner = await users.OwnerIdAsync(ct);
        var pending = await db.ApprovalSteps.Where(s => s.Status == StepStatus.Pending).ToListAsync(ct);
        var changed = 0;
        foreach (var step in pending)
        {
            Guid? target = null;
            string? reason = null;
            if (step.EscalatedAt is null && step.EscalateAfterHours is { } hours && step.ActivatedAt is { } since && since.AddHours(hours) <= now)
            {
                var escalation = step.EscalateToUserId;
                if (escalation is null && step.EscalateToRoleId is not null)
                {
                    var request = await db.ApprovalRequests.AsNoTracking().FirstAsync(r => r.Id == step.RequestId, ct);
                    escalation = await RoleEscalationTargetAsync(request, step, ct);
                }

                (target, reason) = (escalation ?? owner, "overdue");
            }
            else if (step.AssignedUserId is { } assigned && !await users.IsActiveAsync(assigned, ct))
            {
                (target, reason) = (owner, "inactive");
            }
            else if (step.AssignedUserId is null && step.ApproverUserId is { } named && step.ApproverRoleId is null && !await users.IsActiveAsync(named, ct))
            {
                (target, reason) = (owner, "inactive");
            }
            else if (step.AssignedUserId is null && step.ApproverUserId is null && step.ApproverRoleId is { } role && (await users.UsersInRoleAsync(role, ct)).Count == 0)
            {
                (target, reason) = (owner, "no-approver");
            }

            if (target is null || target == step.AssignedUserId)
            {
                if (target is null && step.EscalationReason != "approval-limit"
                    && await db.ApprovalRequests.Include(r => r.Steps).FirstOrDefaultAsync(r => r.Id == step.RequestId && r.Status == ApprovalStatus.Pending, ct) is { } request
                    && request.CurrentStep == step.Order && await RouteAsync(request, step, ct))
                {
                    changed++;
                }

                continue;
            }

            step.AssignedUserId = target;
            step.EscalatedAt = now;
            step.EscalationReason = reason;
            changed++;
        }

        await db.SaveChangesAsync(ct);
        return changed;
    }

    /// <summary>
    /// SPEC §4.1 approval limits: when none of a step's approvers may approve its amount (their limits, the creator rule), the step
    /// goes to a higher approver at once: the step's escalation user when they may, else a holder of its escalation role who may, else
    /// the first account owner who may. Returns whether the step was reassigned.
    /// </summary>
    private async Task<bool> RouteAsync(ApprovalRequest request, ApprovalStepState step, CancellationToken ct)
    {
        var approvers = await ApproversOfAsync(step, ct);
        // A step nobody can decide at all (an empty role, an inactive approver) is the escalation job's: it waits for its timer.
        if (request.AmountBase is null || approvers.Count == 0)
        {
            return false;
        }

        foreach (var approver in approvers)
        {
            if ((request.AllowSelfApproval || request.RequestedBy != approver) && (await BlockAsync(request, approver, ct)).Block == ApprovalBlock.None)
            {
                return false;
            }
        }

        var candidates = new List<Guid>();
        if (step.EscalateToUserId is { } escalation)
        {
            candidates.Add(escalation);
        }

        if (step.EscalateToRoleId is { } escalationRole)
        {
            candidates.AddRange(await users.UsersInRoleAsync(escalationRole, ct));
        }

        candidates.AddRange(await users.OwnerIdsAsync(ct));
        foreach (var candidate in candidates.Distinct())
        {
            if (candidate == step.AssignedUserId || !await users.IsActiveAsync(candidate, ct) || (!request.AllowSelfApproval && request.RequestedBy == candidate))
            {
                continue;
            }

            if ((await BlockAsync(request, candidate, ct)).Block == ApprovalBlock.None)
            {
                step.AssignedUserId = candidate;
                step.EscalatedAt = time.GetUtcNow();
                step.EscalationReason = "approval-limit";
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// The holder of the step's escalation role an overdue step goes to: the earliest to join who is not already assigned, is not the
    /// requester (unless the rule allows self-approval) and may approve the amount. Null when nobody qualifies (the owner then takes it).
    /// </summary>
    private async Task<Guid?> RoleEscalationTargetAsync(ApprovalRequest request, ApprovalStepState step, CancellationToken ct)
    {
        if (step.EscalateToRoleId is not { } role)
        {
            return null;
        }

        foreach (var holder in await users.UsersInRoleAsync(role, ct))
        {
            if (holder == step.AssignedUserId || (!request.AllowSelfApproval && request.RequestedBy == holder))
            {
                continue;
            }

            if ((await BlockAsync(request, holder, ct)).Block == ApprovalBlock.None)
            {
                return holder;
            }
        }

        return null;
    }

    /// <summary>What stops <paramref name="userId"/> from approving the request's amount, and their limit.</summary>
    private async Task<(ApprovalBlock Block, decimal? Limit)> BlockAsync(ApprovalRequest request, Guid userId, CancellationToken ct)
    {
        if (request.AmountBase is not { } amount)
        {
            return (ApprovalBlock.None, null);
        }

        var settings = await db.ApprovalSettings.AsNoTracking().FirstOrDefaultAsync(ct);
        if (settings?.CreatorApprovalLimit is { } creatorLimit && amount > creatorLimit && (userId == request.DocumentCreatedBy || userId == request.RequestedBy))
        {
            return (ApprovalBlock.Creator, creatorLimit);
        }

        var userLimits = await limits.ForUserAsync(userId, ct);
        return userLimits.AllowsApproval(amount) ? (ApprovalBlock.None, userLimits.ApprovalLimit) : (ApprovalBlock.Limit, userLimits.ApprovalLimit);
    }

    private async Task<bool> IsApproverAsync(ApprovalStepState step, Guid userId, CancellationToken ct)
    {
        if (step.AssignedUserId is { } assigned)
        {
            return assigned == userId;
        }

        if (step.ApproverUserId == userId)
        {
            return true;
        }

        return step.ApproverRoleId is { } role && (await users.RoleIdsOfAsync(userId, ct)).Contains(role);
    }

    private static void Activate(ApprovalStepState step, DateTimeOffset now)
    {
        step.Status = StepStatus.Pending;
        step.ActivatedAt = now;
    }
}

internal static class CoreEmails
{
    public static EmailMessage ApprovalRequested(DocumentTypeDefinition type, ApprovalRequest request, string link)
    {
        var encoded = System.Net.WebUtility.HtmlEncode(link);
        var button = $"""<a href="{encoded}" style="background:#0F4C45;color:#fff;padding:10px 20px;border-radius:999px;text-decoration:none">""";
        return new EmailMessage(
            [],
            $"مستند ينتظر اعتمادك: {request.DocumentReference} | Waiting for your approval",
            $"""
             <div dir="rtl" style="font-family:Segoe UI,Tahoma,sans-serif;color:#12312C">
               <h2 style="color:#0F4C45">مستند ينتظر اعتمادك</h2>
               <p>{type.NameAr} <b dir="ltr">{request.DocumentReference}</b> ({request.RuleNameAr})</p>
               <p>{button}مراجعة واعتماد</a></p>
             </div>
             <hr style="border:none;border-top:1px solid #C9DED5;margin:24px 0">
             <div dir="ltr" style="font-family:Segoe UI,Tahoma,sans-serif;color:#12312C">
               <h2 style="color:#0F4C45">Waiting for your approval</h2>
               <p>{type.NameEn} <b>{request.DocumentReference}</b> ({request.RuleNameEn})</p>
               <p>{button}Review and approve</a></p>
             </div>
             """);
    }
}
