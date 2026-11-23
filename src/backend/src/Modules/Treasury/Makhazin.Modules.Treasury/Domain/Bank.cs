using Makhazin.SharedKernel;

namespace Makhazin.Modules.Treasury.Domain;

/// <summary>A bank statement imported from Excel or CSV for one bank account.</summary>
public sealed class BankStatement : Entity, IHasTimestamps
{
    public Guid BankAccountId { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public string? Reference { get; set; }
    public string? FileName { get; set; }
    public DateOnly FromDate { get; set; }
    public DateOnly ToDate { get; set; }
    public decimal? OpeningBalance { get; set; }
    public decimal? ClosingBalance { get; set; }
    public int LineCount { get; set; }
    public decimal TotalDeposits { get; set; }
    public decimal TotalWithdrawals { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>
/// A line of a bank statement, in the account's currency, as the bank sees it from our side: a deposit positive, a withdrawal
/// negative (the same sign as a debit to our bank account). <see cref="MatchId"/> links it to book lines once matched.
/// </summary>
public sealed class BankStatementLine : Entity
{
    public Guid StatementId { get; set; }
    public Guid BankAccountId { get; set; }
    public int LineNo { get; set; }
    public DateOnly Date { get; set; }
    public DateOnly? ValueDate { get; set; }
    public string? Description { get; set; }
    public string? Reference { get; set; }
    public decimal Amount { get; set; }

    /// <summary>The running balance the bank printed, when the file has one.</summary>
    public decimal? Balance { get; set; }

    public Guid? MatchId { get; set; }

    /// <summary>The journal entry made from this line (bank charges, interest).</summary>
    public Guid? JournalEntryId { get; set; }
}

public enum BankMatchKind
{
    Manual,

    /// <summary>Accepted from a rule-based suggestion.</summary>
    Suggested,

    /// <summary>Made with the entry created from the statement line.</summary>
    CreatedEntry,
}

/// <summary>
/// Statement lines and book lines (ledger lines of the bank's account) that are the same money: one or more of each, with equal
/// totals. A match is locked once the reconciliation it was closed in is closed.
/// </summary>
public sealed class BankMatch : Entity, IHasTimestamps
{
    public Guid BankAccountId { get; set; }
    public Guid? ReconciliationId { get; set; }
    public BankMatchKind Kind { get; set; }
    public string? Rule { get; set; }
    public decimal Amount { get; set; }
    public List<BankMatchLine> Lines { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>One side of a match: a statement line or a ledger line, with its signed amount in the account currency.</summary>
[NotAudited]
public sealed class BankMatchLine : Entity
{
    public Guid MatchId { get; set; }
    public Guid BankAccountId { get; set; }
    public Guid? StatementLineId { get; set; }
    public Guid? LedgerLineId { get; set; }
    public Guid? LedgerEntryId { get; set; }
    public DateOnly Date { get; set; }
    public decimal Amount { get; set; }
}

public enum ReconciliationStatus
{
    Open,
    Closed,
}

/// <summary>
/// A bank reconciliation at a date: the statement balance against the book balance, with the lines still unmatched on each
/// side. It closes when the adjusted balances agree (difference zero); closing keeps a snapshot of every line and locks the matches.
/// </summary>
public sealed class BankReconciliation : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid BankAccountId { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public DateOnly Date { get; set; }

    /// <summary>
    /// Lines dated on or before this day count as reconciled already (the books and the bank agreed on it when reconciliation
    /// started). Set on an account's first reconciliation and carried to the next ones; null means from the very first line.
    /// </summary>
    public DateOnly? StartDate { get; set; }

    public decimal StatementBalance { get; set; }
    public decimal BookBalance { get; set; }

    /// <summary>On the statement but not in the books (bank charges, interest not booked yet): signed.</summary>
    public decimal UnmatchedStatementTotal { get; set; }

    /// <summary>In the books but not on the statement (deposits in transit, cheques not presented yet): signed.</summary>
    public decimal UnmatchedBookTotal { get; set; }

    /// <summary>Statement balance + unmatched book lines: what the bank will show once everything goes through.</summary>
    public decimal ReconciledBalance { get; set; }

    public decimal Difference { get; set; }
    public int MatchedCount { get; set; }
    public int UnmatchedStatementCount { get; set; }
    public int UnmatchedBookCount { get; set; }
    public ReconciliationStatus Status { get; set; } = ReconciliationStatus.Open;
    public DateTimeOffset? ClosedAt { get; set; }
    public Guid? ClosedBy { get; set; }
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

public enum ReconciliationSide
{
    Statement,
    Book,
}

/// <summary>A line as it stood when its reconciliation closed: matched or still outstanding.</summary>
[NotAudited]
public sealed class BankReconciliationItem : Entity
{
    public Guid ReconciliationId { get; set; }
    public ReconciliationSide Side { get; set; }

    /// <summary>The statement line or the ledger line.</summary>
    public Guid LineId { get; set; }

    public DateOnly Date { get; set; }
    public decimal Amount { get; set; }
    public string? Description { get; set; }
    public string? Reference { get; set; }
    public bool Matched { get; set; }
    public Guid? MatchId { get; set; }
}
