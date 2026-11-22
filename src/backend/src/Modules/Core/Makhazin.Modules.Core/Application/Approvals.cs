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

/// <summary>
/// The approval engine (SPEC §4.3): matches rules at submit, walks the steps in order, checks who may
/// decide, notifies approvers in the app and by email (with an approve/reject link), and escalates.
/// </summary>
public sealed class ApprovalEngine(
    CoreDbContext db,
    ITenantUserDirectory users,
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
            });
        }

        Activate(request.Steps[0], now);
        db.ApprovalRequests.Add(request);
        return request;
    }

    public async Task<ApprovalRequest?> ActiveRequestAsync(string typeKey, Guid documentId, CancellationToken ct) =>
        await db.ApprovalRequests.Include(r => r.Steps)
            .FirstOrDefaultAsync(r => r.DocumentTypeKey == typeKey && r.DocumentId == documentId && r.Status == ApprovalStatus.Pending, ct);

    public static ApprovalStepState CurrentStep(ApprovalRequest request) => request.Steps.Single(s => s.Order == request.CurrentStep);

    /// <summary>Whether <paramref name="userId"/> may decide the request's current step.</summary>
    public async Task<bool> CanDecideAsync(ApprovalRequest request, Guid userId, CancellationToken ct)
    {
        if (!request.AllowSelfApproval && request.RequestedBy == userId)
        {
            return false;
        }

        var step = CurrentStep(request);
        if (step.Status != StepStatus.Pending)
        {
            return false;
        }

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

    /// <summary>Records a decision. Returns true when the whole request is now approved.</summary>
    public bool Decide(ApprovalRequest request, Guid userId, bool approve, string? comment, string channel)
    {
        var now = time.GetUtcNow();
        var step = CurrentStep(request);
        step.Status = approve ? StepStatus.Approved : StepStatus.Rejected;
        step.DecidedBy = userId;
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

    public void Cancel(ApprovalRequest request)
    {
        request.Status = ApprovalStatus.Cancelled;
        request.CompletedAt = time.GetUtcNow();
        foreach (var step in request.Steps.Where(s => s.Status is StepStatus.Pending or StepStatus.Waiting))
        {
            step.Status = StepStatus.Cancelled;
        }
    }

    /// <summary>The users who may decide a step now.</summary>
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

    /// <summary>Tells the current step's approvers, in the app and by email with a one-click link.</summary>
    public async Task NotifyApproversAsync(ApprovalRequest request, DocumentTypeDefinition definition, CancellationToken ct)
    {
        var step = CurrentStep(request);
        var link = definition.Route.Replace("{id}", request.DocumentId.ToString());
        foreach (var approver in await ApproversOfAsync(step, ct))
        {
            if (approver == request.RequestedBy && !request.AllowSelfApproval)
            {
                continue;
            }

            var token = Links.Protect(JsonSerializer.Serialize(new ApprovalLinkPayload(tenant.Tenant.Id, step.Id, approver), OutboxExtensions.Json), TimeSpan.FromDays(7));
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
            await notifications.SendAsync(new NotificationRequest([approver], RequestedAlert, parameters, link, definition.Key, request.DocumentId.ToString(),
                CoreEmails.ApprovalRequested(definition, request, emailLink)), ct);
        }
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
    /// Hands over steps nobody decided in time (to the step's escalation user, else the owner) and steps
    /// whose approver left (to the owner). Run every 15 minutes per tenant.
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
            if (step.EscalatedAt is null && step.EscalateAfterHours is { } hours && step.ActivatedAt is { } since && since.AddHours(hours) <= now)
            {
                target = step.EscalateToUserId ?? owner;
            }
            else if (step.AssignedUserId is { } assigned && !await users.IsActiveAsync(assigned, ct))
            {
                target = owner;
            }
            else if (step.AssignedUserId is null && step.ApproverUserId is { } named && step.ApproverRoleId is null && !await users.IsActiveAsync(named, ct))
            {
                target = owner;
            }
            else if (step.AssignedUserId is null && step.ApproverUserId is null && step.ApproverRoleId is { } role && (await users.UsersInRoleAsync(role, ct)).Count == 0)
            {
                target = owner;
            }

            if (target is null || target == step.AssignedUserId)
            {
                continue;
            }

            step.AssignedUserId = target;
            step.EscalatedAt = now;
            changed++;
        }

        await db.SaveChangesAsync(ct);
        return changed;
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
