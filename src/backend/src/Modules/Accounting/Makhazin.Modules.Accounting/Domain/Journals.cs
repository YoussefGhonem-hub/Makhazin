using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Accounting.Domain;

/// <summary>
/// A manual journal (قيد يومية): the P3 document an accountant types for adjustments, opening balances,
/// accruals and recurring entries. Posting writes its ledger entry; cancelling posts the mirror entry.
/// An auto-reversing journal is reversed on the first day of the next period by a background job.
/// </summary>
public sealed class ManualJournal : Document
{
    public const string Type = "gl.journal";

    public string? Description { get; set; }

    /// <summary>Standard or Opening (opening balances).</summary>
    public JournalEntryKind Kind { get; set; } = JournalEntryKind.Standard;

    /// <summary>An accrual: reversed automatically on <see cref="ReverseOn"/> (default: the first day of the next period).</summary>
    public bool AutoReverse { get; set; }
    public DateOnly? ReverseOn { get; set; }

    /// <summary>The recurring entry that generated it.</summary>
    public Guid? RecurringEntryId { get; set; }

    /// <summary>On an automatic reversal: the journal it reverses.</summary>
    public Guid? AutoReversalOfId { get; set; }

    /// <summary>Totals in base currency.</summary>
    public decimal TotalDebit { get; set; }
    public decimal TotalCredit { get; set; }

    public List<ManualJournalLine> Lines { get; set; } = [];

    public void Renumber()
    {
        for (var i = 0; i < Lines.Count; i++)
        {
            Lines[i].LineNo = i + 1;
        }

        TotalDebit = Lines.Sum(l => l.DebitBase);
        TotalCredit = Lines.Sum(l => l.CreditBase);
    }
}

/// <summary>A cost center's share of a manual journal line (stored as JSON on the line).</summary>
public sealed class CostCenterPart
{
    public Guid CostCenterId { get; set; }
    public decimal Percent { get; set; }
}

public sealed class ManualJournalLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid AccountId { get; set; }
    public Guid BranchId { get; set; }
    public string? Description { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal ExchangeRate { get; set; } = 1m;
    public decimal Debit { get; set; }
    public decimal Credit { get; set; }
    public decimal DebitBase { get; set; }
    public decimal CreditBase { get; set; }
    public Guid? CostCenterId { get; set; }
    public Guid? ProjectId { get; set; }
    public Guid? SalesRepId { get; set; }
    public List<CostCenterPart> CostCenterSplit { get; set; } = [];
}

public enum RecurrenceFrequency
{
    Monthly,
    Quarterly,
    SemiAnnually,
    Yearly,
}

/// <summary>
/// A recurring entry (SPEC §8.2, for example monthly rent). A job creates a <see cref="ManualJournal"/> on each
/// due date and posts it as <see cref="RunAsUserId"/>, or sends it for approval when a rule applies.
/// </summary>
public sealed class RecurringEntry : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable
{
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string? Description { get; set; }
    public RecurrenceFrequency Frequency { get; set; } = RecurrenceFrequency.Monthly;

    /// <summary>1–31; a day past the month's end means its last day.</summary>
    public int DayOfMonth { get; set; } = 1;
    public DateOnly StartDate { get; set; }
    public DateOnly? EndDate { get; set; }

    /// <summary>The next date to generate; null once the schedule has ended.</summary>
    public DateOnly? NextRunDate { get; set; }
    public DateOnly? LastRunDate { get; set; }
    public int RunCount { get; set; }

    /// <summary>Post each journal (true) or leave it as a draft for review (false).</summary>
    public bool AutoPost { get; set; } = true;
    public string CurrencyCode { get; set; } = "";

    /// <summary>Null: the rate of each run's date.</summary>
    public decimal? ExchangeRate { get; set; }

    /// <summary>The user the job acts as (their permissions and data scope apply). The creator by default.</summary>
    public Guid RunAsUserId { get; set; }
    public bool IsActive { get; set; } = true;
    public string? LastError { get; set; }
    public List<RecurringEntryLine> Lines { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

public sealed class RecurringEntryLine : Entity
{
    public Guid RecurringEntryId { get; set; }
    public int LineNo { get; set; }
    public Guid AccountId { get; set; }

    /// <summary>Null: the entry's branch.</summary>
    public Guid? BranchId { get; set; }
    public string? Description { get; set; }
    public decimal Debit { get; set; }
    public decimal Credit { get; set; }
    public Guid? CostCenterId { get; set; }
    public Guid? ProjectId { get; set; }
    public Guid? SalesRepId { get; set; }
}

public enum ScheduledReversalStatus
{
    Pending,
    Done,
    Cancelled,
    Failed,
}

/// <summary>The pending reversal of an auto-reversing journal. The posted journal itself never changes (rule R2).</summary>
public sealed class ScheduledReversal : Entity, IHasTimestamps
{
    public Guid JournalId { get; set; }
    public Guid CompanyId { get; set; }
    public DateOnly ReverseOn { get; set; }
    public ScheduledReversalStatus Status { get; set; } = ScheduledReversalStatus.Pending;
    public Guid? ReversalJournalId { get; set; }
    public int Attempts { get; set; }
    public string? LastError { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

public enum RevaluationStatus
{
    Posted,
    Cancelled,
}

/// <summary>
/// A period-end FX revaluation (SPEC §8.5). It may post up to three entries: the permanent adjustment of
/// foreign-currency accounts, the revaluation of open items from <see cref="IFxRevaluationSource"/>s, and that
/// revaluation's reversal on the next day.
/// </summary>
public sealed class FxRevaluationRun : Entity, IHasTimestamps
{
    public const string SourceType = "gl.fxRevaluation";

    public Guid CompanyId { get; set; }
    public DateOnly AsOfDate { get; set; }
    public RevaluationStatus Status { get; set; } = RevaluationStatus.Posted;
    public decimal TotalGain { get; set; }
    public decimal TotalLoss { get; set; }
    public int LineCount { get; set; }
    public DateTimeOffset? CancelledAt { get; set; }
    public Guid? CancelledBy { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}
