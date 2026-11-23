using Makhazin.Modules.Accounting.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Accounting.Domain;

/// <summary>
/// A posted ledger entry: append-only (an EF guard and a database trigger reject every update and delete).
/// Balances are always sums of its lines (rule R1). <see cref="SourceType"/> and <see cref="SourceId"/>
/// name the document that created it.
/// </summary>
public sealed class JournalEntry : Entity
{
    /// <summary>A running number from a sequence (it may skip a value when a posting rolls back; documents carry the gapless numbers).</summary>
    public long EntryNumber { get; set; }
    public Guid CompanyId { get; set; }
    public DateOnly Date { get; set; }
    public Guid FiscalPeriodId { get; set; }
    public JournalEntryKind Kind { get; set; }
    public JournalOrigin Origin { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public string Step { get; set; } = "";
    public string? Description { get; set; }
    public string? Reference { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal ExchangeRate { get; set; } = 1m;
    public decimal TotalDebitBase { get; set; }
    public decimal TotalCreditBase { get; set; }
    public int LineCount { get; set; }

    /// <summary>On a reversal: the entry it mirrors.</summary>
    public Guid? ReversalOfEntryId { get; set; }
    public DateTimeOffset PostedAt { get; set; }
    public Guid? PostedBy { get; set; }
    public List<JournalLine> Lines { get; set; } = [];

    public LedgerEntryInfo ToInfo() =>
        new(Id, EntryNumber, Date, Kind, SourceType, SourceId, SourceNumber, Step, ReversalOfEntryId, TotalDebitBase, LineCount);
}

/// <summary>
/// One ledger line, with its amounts in the transaction currency and in the company's base currency.
/// Company, date and kind are copied from the entry so the report index covers every report query.
/// Lines are not audited one by one: the entry is, and lines never change.
/// </summary>
[NotAudited]
[SetBasedWrites]
public sealed class JournalLine : Entity
{
    public Guid EntryId { get; set; }
    public int LineNo { get; set; }

    /// <summary>The request line it came from (several ledger lines share it after a cost-center split).</summary>
    public int SourceLineNo { get; set; }
    public Guid CompanyId { get; set; }
    public DateOnly Date { get; set; }
    public JournalEntryKind Kind { get; set; }
    public Guid AccountId { get; set; }
    public Guid BranchId { get; set; }
    public Guid? CostCenterId { get; set; }
    public Guid? ProjectId { get; set; }
    public Guid? SalesRepId { get; set; }
    public Guid? PartnerId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal ExchangeRate { get; set; } = 1m;
    public decimal Debit { get; set; }
    public decimal Credit { get; set; }
    public decimal DebitBase { get; set; }
    public decimal CreditBase { get; set; }
    public string? Description { get; set; }
    public string? Reference { get; set; }
}

public enum PeriodStatus
{
    Open,
    Closed,
}

/// <summary>A company's fiscal year (SPEC §8.6), made of monthly periods. Closing it posts the year-end entry.</summary>
public sealed class FiscalYear : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid CompanyId { get; set; }
    public string Name { get; set; } = "";
    public DateOnly StartDate { get; set; }
    public DateOnly EndDate { get; set; }
    public PeriodStatus Status { get; set; } = PeriodStatus.Open;
    public DateTimeOffset? ClosedAt { get; set; }
    public Guid? ClosedBy { get; set; }
    public List<FiscalPeriod> Periods { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>A month of a fiscal year. A closed period refuses postings except with <c>sensitive.postClosedPeriod</c>.</summary>
public sealed class FiscalPeriod : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid FiscalYearId { get; set; }
    public Guid CompanyId { get; set; }
    public int Number { get; set; }
    public DateOnly StartDate { get; set; }
    public DateOnly EndDate { get; set; }
    public PeriodStatus Status { get; set; } = PeriodStatus.Open;
    public DateTimeOffset? ClosedAt { get; set; }
    public Guid? ClosedBy { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}
