using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Workspace.Domain;

public enum PrintLanguage
{
    Arabic,
    English,
    Bilingual,
}

public enum PaperSize
{
    A4,
    A5,

    /// <summary>80mm thermal receipt roll.</summary>
    Thermal80,
}

/// <summary>What a print template shows. Field and column keys come from the document's print model.</summary>
public sealed class PrintTemplateOptions
{
    public bool ShowLogo { get; set; } = true;
    public bool ShowCompanyDetails { get; set; } = true;
    public bool ShowBranch { get; set; } = true;

    /// <summary>Header fields to show, in order; empty shows them all.</summary>
    public List<string> HeaderFields { get; set; } = [];

    /// <summary>Line columns to show, in order; empty shows them all.</summary>
    public List<string> Columns { get; set; } = [];
    public bool ShowTotals { get; set; } = true;
    public bool ShowAmountInWords { get; set; } = true;
    public bool ShowCustomFields { get; set; } = true;
    public bool ShowNotes { get; set; } = true;
    public string? FooterAr { get; set; }
    public string? FooterEn { get; set; }
}

/// <summary>A print layout for a document type (SPEC §4.4 print designer).</summary>
public sealed class PrintTemplate : Entity, IHasTimestamps, IHasRowVersion
{
    public string DocumentTypeKey { get; set; } = "";
    public string Name { get; set; } = "";
    public PrintLanguage Language { get; set; } = PrintLanguage.Bilingual;
    public PaperSize Paper { get; set; } = PaperSize.A4;
    public bool IsDefault { get; set; }

    /// <summary>Null applies to every company.</summary>
    public Guid? CompanyId { get; set; }
    public PrintTemplateOptions Options { get; set; } = new();

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

public enum ShareLinkPurpose
{
    /// <summary>The recipient can view and download the document.</summary>
    View,

    /// <summary>The recipient can also accept or reject it (a quotation, SPEC §7).</summary>
    Approval,
}

public enum ShareResponse
{
    Accepted,
    Rejected,
}

/// <summary>A signed, expiring public link to one document (SPEC §7 quotation approval; WhatsApp reuses it in P46).</summary>
public sealed class ShareLink : Entity
{
    [AuditMask]
    public string TokenHash { get; set; } = "";
    public string EntityType { get; set; } = "";
    public Guid EntityId { get; set; }
    public ShareLinkPurpose Purpose { get; set; }
    public Guid? TemplateId { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    public int ViewCount { get; set; }
    public DateTimeOffset? LastViewedAt { get; set; }
    public ShareResponse? Response { get; set; }
    public DateTimeOffset? RespondedAt { get; set; }
    public string? ResponderName { get; set; }
    public string? ResponseComment { get; set; }

    /// <summary>The address and browser the response came from (SPEC §7: who, when and from where a quotation was accepted).</summary>
    public string? ResponderIp { get; set; }

    public string? ResponderUserAgent { get; set; }
}

/// <summary>One in-app notification. Texts are built by the frontend from the alert key and parameters.</summary>
[NotAudited]
public sealed class Notification : Entity
{
    public Guid UserId { get; set; }
    public string AlertKey { get; set; } = "";
    public Dictionary<string, string> Params { get; set; } = [];
    public string? Link { get; set; }
    public string? EntityType { get; set; }
    public string? EntityId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? ReadAt { get; set; }
}

/// <summary>A user's channels for one alert (missing = the alert's defaults).</summary>
public sealed class NotificationPreference
{
    public Guid UserId { get; set; }
    public string AlertKey { get; set; } = "";
    public bool InApp { get; set; } = true;
    public bool Email { get; set; }
}

public enum ImportStatus
{
    Uploaded,
    Validated,
    Completed,
    Failed,
}

/// <summary>One Excel import: the uploaded file, the column mapping and the outcome.</summary>
public sealed class ImportJob : Entity
{
    public string DefinitionKey { get; set; } = "";
    public string FileName { get; set; } = "";
    [AuditMask]
    public string StorageKey { get; set; } = "";
    public ImportStatus Status { get; set; } = ImportStatus.Uploaded;

    /// <summary>The headers found in the file, in order.</summary>
    public List<string> Headers { get; set; } = [];

    /// <summary>Column key to the header it is read from.</summary>
    public Dictionary<string, string> Mapping { get; set; } = [];

    /// <summary>The definition's upload parameters (for example a bank statement's bank account).</summary>
    public Dictionary<string, string> Parameters { get; set; } = [];
    public int TotalRows { get; set; }
    public int ErrorRows { get; set; }
    public int ImportedRows { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset? CompletedAt { get; set; }
    public string? Failure { get; set; }
}

[NotAudited]
public sealed class ImportJobError
{
    public long Id { get; set; }
    public Guid JobId { get; set; }
    public int RowNumber { get; set; }
    public string? Column { get; set; }
    public string Code { get; set; } = "";
}

/// <summary>A field the tenant added to an entity type (SPEC §4.7).</summary>
public sealed class CustomFieldDefinition : Entity, IHasTimestamps
{
    public string EntityType { get; set; } = "";
    public string Key { get; set; } = "";
    public string LabelAr { get; set; } = "";
    public string LabelEn { get; set; } = "";
    public CustomFieldType Type { get; set; }
    public List<CustomFieldOption> Options { get; set; } = [];
    public bool IsRequired { get; set; }
    public bool ShowInList { get; set; } = true;
    public bool ShowInPrint { get; set; }
    public bool ShowInFilters { get; set; } = true;
    public int SortOrder { get; set; }
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

public sealed class CustomFieldValue : Entity
{
    public string EntityType { get; set; } = "";
    public Guid EntityId { get; set; }
    public string FieldKey { get; set; } = "";
    public string? ValueText { get; set; }
    public decimal? ValueNumber { get; set; }
    public DateOnly? ValueDate { get; set; }
    public bool? ValueBoolean { get; set; }
}

/// <summary>A list filter a user saved, optionally shared with everyone (SPEC §4.6).</summary>
public sealed class SavedFilter : Entity, IHasTimestamps
{
    public string ListKey { get; set; } = "";
    public string Name { get; set; } = "";
    public Guid OwnerId { get; set; }
    public bool IsShared { get; set; }
    public bool IsDefault { get; set; }

    /// <summary>The <c>ListRequest</c> as JSON (filters, search, sort, group-by, columns).</summary>
    public string Query { get; set; } = "{}";

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>A tenant's wording for a UI term, for example "Customer" shown as "Patient" (SPEC §3).</summary>
public sealed class TerminologyOverride
{
    public string Key { get; set; } = "";
    public string? ValueAr { get; set; }
    public string? ValueEn { get; set; }

    /// <summary>"package" (set by a sector package, P15) or "tenant" (edited by the tenant).</summary>
    public string Source { get; set; } = "tenant";
}
