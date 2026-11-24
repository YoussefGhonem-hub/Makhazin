using Makhazin.Modules.Core.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Core.Domain;

/// <summary>
/// A numbering series (SPEC §4.4), for example <c>{PREFIX}-{BRANCH}-{YYYY}-{SEQ}</c> giving
/// <c>INV-CAI-2026-00045</c>. The most specific active series wins: type + company + branch + device,
/// then type + company + branch, then type + company, then the type alone.
/// </summary>
public sealed class NumberSeries : Entity, IHasTimestamps, IHasRowVersion
{
    public string DocumentTypeKey { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid? CompanyId { get; set; }
    public Guid? BranchId { get; set; }

    /// <summary>An offline device's own series (POS, mobile), so numbers never collide (SPEC §3).</summary>
    public string? DeviceCode { get; set; }

    /// <summary>Tokens: {PREFIX} {COMPANY} {BRANCH} {DEVICE} {YYYY} {YY} {MM} {SEQ}.</summary>
    public string Pattern { get; set; } = "{PREFIX}-{YYYY}-{SEQ}";
    public string Prefix { get; set; } = "";
    public int Padding { get; set; } = 5;

    /// <summary>Restarts at 1 every year (the counter is kept per year).</summary>
    public bool ResetYearly { get; set; } = true;
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>The next value of a series in a period ("2026", or "*" when the series never resets).</summary>
[NotAudited]
public sealed class NumberSeriesCounter
{
    public Guid SeriesId { get; set; }
    public string Period { get; set; } = "*";
    public long NextValue { get; set; } = 1;
}

public enum ConditionOperator
{
    GreaterThan,
    GreaterOrEqual,
    LessThan,
    LessOrEqual,
    Equal,
    NotEqual,
}

/// <summary>One test of an approval rule, for example <c>amount GreaterThan 50000</c>.</summary>
public sealed class ApprovalCondition
{
    public string Fact { get; set; } = "";
    public ConditionOperator Operator { get; set; }
    public decimal Value { get; set; }

    public bool Matches(IReadOnlyDictionary<string, decimal> facts)
    {
        if (!facts.TryGetValue(Fact, out var actual))
        {
            return false;
        }

        return Operator switch
        {
            ConditionOperator.GreaterThan => actual > Value,
            ConditionOperator.GreaterOrEqual => actual >= Value,
            ConditionOperator.LessThan => actual < Value,
            ConditionOperator.LessOrEqual => actual <= Value,
            ConditionOperator.Equal => actual == Value,
            ConditionOperator.NotEqual => actual != Value,
            _ => false,
        };
    }
}

/// <summary>
/// An approval rule the customer defines without code (SPEC §4.3): for a document type, when all
/// conditions hold, the document needs the approvers of <see cref="Steps"/>, in order.
/// The first matching active rule by <see cref="Priority"/> applies.
/// </summary>
public sealed class ApprovalRule : Entity, IHasTimestamps, IHasRowVersion
{
    public string DocumentTypeKey { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public int Priority { get; set; } = 100;
    public bool IsActive { get; set; } = true;
    public Guid? CompanyId { get; set; }
    public Guid? BranchId { get; set; }

    /// <summary>When false, the person who submitted cannot approve their own document.</summary>
    public bool AllowSelfApproval { get; set; } = true;
    public List<ApprovalCondition> Conditions { get; set; } = [];
    public List<ApprovalRuleStep> Steps { get; set; } = [];

    /// <summary>
    /// The default this rule was seeded from (<c>DefaultApprovalRule.Key</c>, for example <c>sa.order:creditExceeded</c>); null for the
    /// tenant's own rules. Informational only: a seeded rule is an ordinary rule the tenant may edit, deactivate or delete.
    /// </summary>
    public string? SeedKey { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public bool Applies(Guid companyId, Guid branchId, IReadOnlyDictionary<string, decimal> facts) =>
        IsActive
        && (CompanyId is null || CompanyId == companyId)
        && (BranchId is null || BranchId == branchId)
        && Conditions.All(c => c.Matches(facts));
}

public sealed class ApprovalRuleStep : Entity
{
    public Guid RuleId { get; set; }
    public int Order { get; set; }

    /// <summary>A named approver, or any active holder of <see cref="ApproverRoleId"/>.</summary>
    public Guid? ApproverUserId { get; set; }
    public Guid? ApproverRoleId { get; set; }

    /// <summary>
    /// Hands the step on when nobody decides in time: to <see cref="EscalateToUserId"/>, else to the first active holder of
    /// <see cref="EscalateToRoleId"/> who may approve the amount, else to the account owner.
    /// </summary>
    public int? EscalateAfterHours { get; set; }
    public Guid? EscalateToUserId { get; set; }

    /// <summary>A role to escalate to (the seeded sales rules name the General Manager), resolved to a holder when the step escalates.</summary>
    public Guid? EscalateToRoleId { get; set; }
}

/// <summary>
/// Remembers that a default was applied to the tenant once (a seeded approval rule: <c>approval-rule:{key}</c>), so a default the tenant
/// changed or deleted is never created again at a later start-up.
/// </summary>
[NotAudited]
public sealed class SeedMarker
{
    public string Key { get; set; } = "";
    public DateTimeOffset AppliedAt { get; set; }
}

public enum ApprovalStatus
{
    Pending,
    Approved,
    Rejected,
    Cancelled,
}

public enum StepStatus
{
    Waiting,
    Pending,
    Approved,
    Rejected,
    Cancelled,
}

/// <summary>One document's trip through an approval rule.</summary>
public sealed class ApprovalRequest : Entity
{
    public string DocumentTypeKey { get; set; } = "";
    public Guid DocumentId { get; set; }
    public string DocumentReference { get; set; } = "";
    public Guid BranchId { get; set; }
    public decimal? Amount { get; set; }

    /// <summary>
    /// The amount in the company's base currency, which approval limits and the creator rule compare with: the document's
    /// <c>amountBase</c> fact, else its <c>amount</c> fact (modules give amounts in base currency).
    /// </summary>
    public decimal? AmountBase { get; set; }

    /// <summary>Who created the document (the creator rule of SPEC §4.1 looks at them as well as at the requester).</summary>
    public Guid? DocumentCreatedBy { get; set; }
    public Guid RuleId { get; set; }
    public string RuleNameAr { get; set; } = "";
    public string RuleNameEn { get; set; } = "";
    public bool AllowSelfApproval { get; set; } = true;
    public ApprovalStatus Status { get; set; } = ApprovalStatus.Pending;
    public int CurrentStep { get; set; } = 1;
    public Guid RequestedBy { get; set; }
    public DateTimeOffset RequestedAt { get; set; }
    public DateTimeOffset? CompletedAt { get; set; }
    public List<ApprovalStepState> Steps { get; set; } = [];
}

public sealed class ApprovalStepState : Entity
{
    public Guid RequestId { get; set; }
    public int Order { get; set; }
    public Guid? ApproverUserId { get; set; }
    public Guid? ApproverRoleId { get; set; }

    /// <summary>Set when the step was escalated or reassigned: only this user may decide it.</summary>
    public Guid? AssignedUserId { get; set; }
    public int? EscalateAfterHours { get; set; }
    public Guid? EscalateToUserId { get; set; }
    public Guid? EscalateToRoleId { get; set; }
    public StepStatus Status { get; set; } = StepStatus.Waiting;
    public DateTimeOffset? ActivatedAt { get; set; }
    public DateTimeOffset? EscalatedAt { get; set; }
    public Guid? DecidedBy { get; set; }
    public DateTimeOffset? DecidedAt { get; set; }
    public string? Comment { get; set; }

    /// <summary>web, email or mobile.</summary>
    public string? Channel { get; set; }

    /// <summary>The approver a delegate decided for (temporary delegation, SPEC §4.1): "on behalf of".</summary>
    public Guid? OnBehalfOfUserId { get; set; }

    /// <summary>Why the step went to <see cref="AssignedUserId"/>: <c>overdue</c>, <c>inactive</c>, <c>no-approver</c>, <c>approval-limit</c>, <c>reassigned</c>.</summary>
    public string? EscalationReason { get; set; }
}

/// <summary>
/// Temporary delegation (SPEC §4.1 تفويض مؤقت): an approver hands their approvals to a colleague for a period, for example during
/// leave, for every document type or one. During the period the delegate may decide what the approver could, pending requests
/// included; the decision is recorded as made on the approver's behalf, with the delegate's own approval limit and the creator
/// rule. It ends by itself at <see cref="EndsAt"/> (or when revoked); the approver keeps their own right meanwhile.
/// </summary>
public sealed class ApprovalDelegation : Entity, IHasTimestamps
{
    public Guid FromUserId { get; set; }
    public Guid ToUserId { get; set; }
    public DateTimeOffset StartsAt { get; set; }
    public DateTimeOffset EndsAt { get; set; }

    /// <summary>Only this document type; null for every type.</summary>
    public string? DocumentTypeKey { get; set; }
    public string? Reason { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    public Guid? RevokedBy { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public bool IsActiveAt(DateTimeOffset now) => RevokedAt is null && StartsAt <= now && now < EndsAt;

    public bool Covers(string documentTypeKey) => DocumentTypeKey is null || DocumentTypeKey == documentTypeKey;
}

/// <summary>The tenant's approval settings (one row).</summary>
public sealed class ApprovalSettings : IHasTimestamps
{
    public const int SingletonId = 1;

    public int Id { get; set; } = SingletonId;

    /// <summary>
    /// SPEC §4.1: the creator (or requester) of a document cannot approve it above this amount, in base currency, for every
    /// document type. Null switches the rule off.
    /// </summary>
    public decimal? CreatorApprovalLimit { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>A link between two documents (smart buttons, both directions).</summary>
public sealed class DocumentLink : Entity
{
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string TargetType { get; set; } = "";
    public Guid TargetId { get; set; }
    public DocumentLinkKind Kind { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>How much of a source line a target line took (Copy From remaining quantities).</summary>
public sealed class DocumentLineLink : Entity
{
    public string SourceType { get; set; } = "";
    public Guid SourceDocumentId { get; set; }
    public Guid SourceLineId { get; set; }
    public string TargetType { get; set; } = "";
    public Guid TargetDocumentId { get; set; }
    public Guid TargetLineId { get; set; }
    public decimal Quantity { get; set; }

    /// <summary>The target was cancelled: the quantity is free again.</summary>
    public bool IsVoid { get; set; }
}

public enum ActivityKind
{
    Comment,
    StatusChange,
    Approval,
    Attachment,
    System,
}

/// <summary>One entry of an entity's timeline (the chatter of SPEC §4.2).</summary>
public sealed class ActivityEntry : Entity, ISoftDeletable
{
    public string EntityType { get; set; } = "";
    public Guid EntityId { get; set; }
    public ActivityKind Kind { get; set; }

    /// <summary>A comment's text, or a short machine description such as <c>status:Posted</c>.</summary>
    public string? Body { get; set; }

    /// <summary>Extra data for the frontend (old/new status, file id...), as JSON.</summary>
    public string? Data { get; set; }
    public List<Guid> Mentions { get; set; } = [];
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? EditedAt { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
}

/// <summary>A file attached to any entity (images and PDFs, SPEC §4.4). Stored behind <c>IFileStorage</c>.</summary>
public sealed class Attachment : Entity, ISoftDeletable
{
    public string EntityType { get; set; } = "";
    public Guid EntityId { get; set; }
    public string FileName { get; set; } = "";
    public string ContentType { get; set; } = "";
    public long SizeBytes { get; set; }
    [AuditMask]
    public string StorageKey { get; set; } = "";
    public Guid? UploadedBy { get; set; }
    public DateTimeOffset UploadedAt { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
}

/// <summary>Remembers a posting request, so a retried POST never posts twice.</summary>
[NotAudited]
public sealed class IdempotencyRecord
{
    public string Key { get; set; } = "";
    public string DocumentTypeKey { get; set; } = "";
    public Guid DocumentId { get; set; }
    public string Result { get; set; } = "";
    public DateTimeOffset CreatedAt { get; set; }
}
