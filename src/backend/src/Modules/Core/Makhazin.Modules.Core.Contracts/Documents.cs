using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Makhazin.Modules.Core.Contracts;

/// <summary>The document lifecycle (rule R3, ADR 0003).</summary>
public enum DocumentStatus
{
    Draft,
    PendingApproval,
    Approved,
    Posted,
    Cancelled,
}

/// <summary>
/// Base of every business document (invoices, orders, receipts, vouchers...). Modules inherit it in
/// their own schema and register a <see cref="DocumentTypeDefinition"/> plus an <see cref="IDocumentStore"/>;
/// the Core module then drives numbering, approvals, posting, cancellation, links and the timeline.
/// </summary>
public abstract class Document : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable
{
    /// <summary>The <see cref="DocumentTypeDefinition.Key"/>, for example <c>samples.request</c>.</summary>
    public string TypeKey { get; set; } = "";

    /// <summary>The official, gapless number. Assigned only when the document is posted.</summary>
    public string? Number { get; set; }

    /// <summary>Temporary reference shown until the document is posted.</summary>
    public string DraftReference { get; set; } = "";
    public DateOnly DocumentDate { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public string CurrencyCode { get; set; } = "EGP";
    public decimal ExchangeRate { get; set; } = 1m;
    public DocumentStatus Status { get; set; } = DocumentStatus.Draft;
    public string? Reference { get; set; }
    public string? Notes { get; set; }

    public Guid? SubmittedBy { get; set; }
    public DateTimeOffset? SubmittedAt { get; set; }
    public Guid? ApprovedBy { get; set; }
    public DateTimeOffset? ApprovedAt { get; set; }
    public Guid? PostedBy { get; set; }
    public DateTimeOffset? PostedAt { get; set; }
    public Guid? CancelledBy { get; set; }
    public DateTimeOffset? CancelledAt { get; set; }
    public string? CancellationReason { get; set; }

    /// <summary>On a reversal: the posted document it cancels.</summary>
    public Guid? ReversalOfId { get; set; }

    /// <summary>On a cancelled posted document: its reversal.</summary>
    public Guid? ReversedById { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    /// <summary>What the user sees as the document's id: the number once posted, else the draft reference.</summary>
    public string DisplayNumber => Number ?? DraftReference;

    public bool IsEditable => Status == DocumentStatus.Draft;

    /// <summary>Throws 409 <c>DOCUMENT_NOT_EDITABLE</c> unless the document is a draft (rule R2).</summary>
    public void EnsureEditable()
    {
        if (!IsEditable)
        {
            throw ApiException.Conflict(CoreErrorCodes.DocumentNotEditable, details: new { status = Status.ToString() });
        }
    }
}

/// <summary>A line of a document. Lines of a posted document cannot change (checked on save).</summary>
public interface IDocumentLine
{
    Guid DocumentId { get; }
}

public static class DocumentModel
{
    /// <summary>Column sizes and indexes every document table shares.</summary>
    public static void ConfigureDocument<T>(this EntityTypeBuilder<T> e) where T : Document
    {
        e.Property(x => x.TypeKey).HasMaxLength(60);
        e.Property(x => x.Number).HasMaxLength(60);
        e.Property(x => x.DraftReference).HasMaxLength(60);
        e.Property(x => x.CurrencyCode).HasMaxLength(3);
        e.Property(x => x.ExchangeRate).HasPrecision(18, 8);
        e.Property(x => x.Reference).HasMaxLength(100);
        e.Property(x => x.Notes).HasMaxLength(2000);
        e.Property(x => x.CancellationReason).HasMaxLength(500);
        e.HasIndex(x => new { x.TypeKey, x.Number }).IsUnique().HasFilter("[Number] IS NOT NULL");
        e.HasIndex(x => x.Status);
        e.HasIndex(x => new { x.BranchId, x.DocumentDate });
        e.Ignore(x => x.DisplayNumber);
        e.Ignore(x => x.IsEditable);
    }

    /// <summary>Loads a document with an update lock, so two users cannot post or cancel it at the same time.</summary>
    public static async Task<T?> FindForUpdateAsync<T>(this DbContext context, Guid id, CancellationToken ct) where T : Document
    {
        var entity = context.Model.FindEntityType(typeof(T)) ?? throw new InvalidOperationException($"{typeof(T).Name} is not mapped.");
        var table = $"[{entity.GetSchema()}].[{entity.GetTableName()}]";
#pragma warning disable EF1002 // the table name comes from the model, not from input
        return await context.Set<T>().FromSqlRaw($"SELECT * FROM {table} WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {{0}}", id).FirstOrDefaultAsync(ct);
#pragma warning restore EF1002
    }
}

/// <summary>Registers a document type with the framework.</summary>
/// <param name="Key">Unique key, for example <c>samples.request</c>.</param>
/// <param name="PermissionResource">
/// The permission resource whose actions guard the lifecycle: <c>edit</c> to submit, <c>approve</c>,
/// <c>post</c> and <c>cancel</c>, and <c>view</c> for links, the timeline and attachments.
/// </param>
/// <param name="DefaultPrefix">Prefix of the default number series, for example <c>INV</c>.</param>
/// <param name="Route">The frontend route of one document, with <c>{id}</c>, for links in notifications and search.</param>
public sealed record DocumentTypeDefinition(
    string Key,
    string ModuleKey,
    string NameAr,
    string NameEn,
    string PermissionResource,
    string DefaultPrefix,
    string Route,
    bool SupportsApproval = true,
    bool SupportsPosting = true,
    bool SupportsCancellation = true);

public sealed record DocumentSummary(Guid Id, string TypeKey, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid BranchId, decimal? Amount);

/// <summary>
/// What a module provides for each of its document types so the Core module can drive the lifecycle.
/// Implementations are scoped and use the module's own DbContext (which shares the scope's transaction).
/// </summary>
public interface IDocumentStore
{
    string TypeKey { get; }

    /// <summary>The tracked document with an update lock (<see cref="DocumentModel.FindForUpdateAsync{T}"/>), lines included.</summary>
    Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct);

    Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct);

    /// <summary>
    /// Values approval rules can test, for example <c>amount</c> and <c>discountPercent</c>. <c>amount</c> is in the company's base
    /// currency (approval limits and the creator rule compare it); a module whose <c>amount</c> is in the document currency also gives
    /// <c>amountBase</c>.
    /// </summary>
    IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document);

    /// <summary>
    /// Called in the submit transaction (and when a draft is posted in one step) before <see cref="ApprovalFacts"/> is read: the module checks
    /// what depends on the moment and on the submitting user (P12: the credit limit, the discount limit and the minimum price) and refreshes
    /// the values its facts read. Throw an <see cref="ApiException"/> to refuse. A store whose document must be approved whatever the rules
    /// say gives the fact <see cref="ApprovalRequiredFact"/> &gt; 0: without a matching rule the submission fails with
    /// <c>APPROVAL_RULE_REQUIRED</c> instead of approving it automatically.
    /// </summary>
    Task OnSubmittingAsync(Document document, CancellationToken ct) => Task.CompletedTask;

    /// <summary>The fact a store sets to require an approval (see <see cref="OnSubmittingAsync"/>).</summary>
    public const string ApprovalRequiredFact = "approvalRequired";

    /// <summary>
    /// Validates the document and writes its effects (stock movements, journal entry: later phases)
    /// in the posting transaction. Throw an <see cref="ApiException"/> to refuse.
    /// </summary>
    Task OnPostingAsync(Document document, CancellationToken ct);

    /// <summary>
    /// Builds the reversal of a posted document (rule R2): a new document of a type of this module with
    /// <see cref="Document.ReversalOfId"/> set, added to the module's context but not saved. The
    /// framework numbers and posts it (calling <see cref="OnPostingAsync"/> for it too).
    /// </summary>
    Task<Document> CreateReversalAsync(Document original, CancellationToken ct);

    /// <summary>Moves a draft to the recycle bin.</summary>
    Task DeleteAsync(Document document, CancellationToken ct);

    Task SaveChangesAsync(CancellationToken ct);
}

public sealed record LifecycleResult(Guid Id, string TypeKey, DocumentStatus Status, string DisplayNumber, Guid? ApprovalRequestId = null, Guid? ReversalId = null);

/// <summary>The document lifecycle (submit, approve, reject, post, cancel), with permissions, scope, numbering and audit.</summary>
public interface IDocumentLifecycle
{
    Task<LifecycleResult> SubmitAsync(string typeKey, Guid id, CancellationToken ct);

    Task<LifecycleResult> ApproveAsync(string typeKey, Guid id, string? comment, string channel, CancellationToken ct);

    Task<LifecycleResult> RejectAsync(string typeKey, Guid id, string reason, string channel, CancellationToken ct);

    Task<LifecycleResult> PostAsync(string typeKey, Guid id, string? idempotencyKey, CancellationToken ct);

    /// <summary>
    /// Posts a draft on behalf of a process that carries the authority itself (P11: a goods receipt when the warehouse completes its flow, run by
    /// a storekeeper who may not post receipts, or after the plan dropped the module): no permission, branch-scope or module check, and only for
    /// a type without approval. Joins the caller's transaction.
    /// </summary>
    Task<LifecycleResult> PostForProcessAsync(string typeKey, Guid id, CancellationToken ct);

    /// <summary>
    /// Posts a draft of a type that has approval, on behalf of a process that carried the approval itself (P13: the credit note of a return made
    /// at the till, approved there by the supervisor's override or the cashier's own return permission, its refund already paid out). No
    /// permission, branch-scope or module check and no approval rule is consulted; the document is stamped submitted and approved by the current
    /// user. Joins the caller's transaction.
    /// </summary>
    Task<LifecycleResult> PostApprovedByProcessAsync(string typeKey, Guid id, CancellationToken ct);

    Task<LifecycleResult> CancelAsync(string typeKey, Guid id, string reason, CancellationToken ct);

    Task DeleteDraftAsync(string typeKey, Guid id, CancellationToken ct);
}

public interface IDocumentNumbering
{
    /// <summary>A temporary reference for a new draft, for example <c>INV-D000123</c>.</summary>
    Task<string> NextDraftReferenceAsync(string typeKey, CancellationToken ct);
}

public enum DocumentLinkKind
{
    CopiedFrom,
    Reversal,
    Related,
}

/// <summary>The links between documents (smart buttons, Copy From with remaining quantities).</summary>
public interface IDocumentLinks
{
    /// <summary>Records that <paramref name="targetType"/>/<paramref name="targetId"/> was made from the source document.</summary>
    void Link(string sourceType, Guid sourceId, string targetType, Guid targetId, DocumentLinkKind kind);

    /// <summary>Records how much of a source line a target line took (Copy From).</summary>
    void LinkLine(string sourceType, Guid sourceDocumentId, Guid sourceLineId, string targetType, Guid targetDocumentId, Guid targetLineId, decimal quantity);

    /// <summary>Quantity already taken from each source line by targets that are not cancelled.</summary>
    Task<IReadOnlyDictionary<Guid, decimal>> TakenQuantitiesAsync(string sourceType, IReadOnlyCollection<Guid> sourceLineIds, Guid? excludingTargetDocumentId, CancellationToken ct);

    /// <summary>Drops the line links of <paramref name="targetDocumentId"/> (a draft target that is being rewritten).</summary>
    Task ClearLineLinksAsync(Guid targetDocumentId, CancellationToken ct);

    /// <summary>Saves the links added in this scope. Call it in the same shared transaction as the module's own save.</summary>
    Task SaveChangesAsync(CancellationToken ct);
}

/// <summary>Adds a system entry to an entity's timeline and saves it (for other modules: emailed, shared, accepted...).</summary>
public interface IActivityLog
{
    Task AddAsync(string entityType, Guid entityId, string body, object? data, CancellationToken ct);
}

/// <summary>An entity type that has a timeline and attachments, with the permission needed to see them.</summary>
public sealed record TimelineEntityDefinition(string EntityType, string ViewPermission, string EditPermission);

public static class CoreErrorCodes
{
    public const string DocumentNotEditable = "DOCUMENT_NOT_EDITABLE";
    public const string DocumentPosted = "DOCUMENT_POSTED";
    public const string InvalidTransition = "INVALID_TRANSITION";
    public const string ApprovalRequired = "APPROVAL_REQUIRED";

    /// <summary>The document must be approved (its store says so, P12: credit limit, discount or minimum price) but no approval rule of its type matches.</summary>
    public const string ApprovalRuleRequired = "APPROVAL_RULE_REQUIRED";
    public const string NotAnApprover = "NOT_AN_APPROVER";

    /// <summary>The amount is above the approver's approval limit (SPEC §4.1): a higher approver decides (the step escalates to one).</summary>
    public const string ApprovalLimitExceeded = "APPROVAL_LIMIT_EXCEEDED";

    /// <summary>The creator or requester of a document cannot approve it above the tenant's set amount (SPEC §4.1 segregation of duties).</summary>
    public const string CreatorCannotApprove = "CREATOR_CANNOT_APPROVE";
    public const string UnknownDocumentType = "UNKNOWN_DOCUMENT_TYPE";
    public const string NoNumberSeries = "NO_NUMBER_SERIES";
    public const string ReasonRequired = "REASON_REQUIRED";
    public const string FileTooLarge = "FILE_TOO_LARGE";
    public const string FileTypeNotAllowed = "FILE_TYPE_NOT_ALLOWED";
    public const string StorageQuotaExceeded = "STORAGE_QUOTA_EXCEEDED";
    public const string UnknownEntityType = "UNKNOWN_ENTITY_TYPE";
    public const string QuantityExceedsRemaining = "QUANTITY_EXCEEDS_REMAINING";
}
