using Makhazin.Modules.Partners.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Partners.Domain;

/// <summary>
/// An open item of a partner's subledger (SPEC §8.3), written once by the document that posted it. Amounts are
/// debit-positive, in the document currency and in base currency, exactly as on the document's control-account
/// journal line (ADR 0007). Only <see cref="Remaining"/>, <see cref="RemainingBase"/> and the closing fields change,
/// and only through settlements; a database trigger refuses any other update and every delete.
/// </summary>
public sealed class PartnerLedgerEntry : Entity
{
    public const string ImmutableTrigger = "TR_LedgerEntries_Immutable";

    /// <summary>A running number from a sequence, for display and a stable order.</summary>
    public long EntryNumber { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid PartnerId { get; set; }
    public PartnerRole Role { get; set; }
    public PartnerEntryKind Kind { get; set; }

    /// <summary>The control account the document posted the item to (receivable, payable or an advances account).</summary>
    public Guid AccountId { get; set; }

    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public string Step { get; set; } = "";

    /// <summary>1..n: the installment, or the row of an opening-balance import.</summary>
    public int Sequence { get; set; } = 1;

    /// <summary>The posting date (the journal entry's).</summary>
    public DateOnly Date { get; set; }

    /// <summary>The document's own date (an opening item keeps its historical date here).</summary>
    public DateOnly DocumentDate { get; set; }
    public DateOnly DueDate { get; set; }
    public Guid? PaymentTermId { get; set; }

    public string CurrencyCode { get; set; } = "";
    public decimal ExchangeRate { get; set; } = 1m;
    public decimal Amount { get; set; }
    public decimal AmountBase { get; set; }
    public decimal Remaining { get; set; }
    public decimal RemainingBase { get; set; }
    public bool IsOpen { get; set; }

    /// <summary>When it closed: the latest date of its active settlements. Null while open. Lets "as of" queries skip items closed before the date.</summary>
    public DateOnly? ClosedOn { get; set; }

    /// <summary>On a mirror item: the item it cancels.</summary>
    public Guid? ReversalOfEntryId { get; set; }

    /// <summary>On a cancelled item: its mirror.</summary>
    public Guid? ReversedByEntryId { get; set; }

    public Guid? SalesRepId { get; set; }
    public string? Description { get; set; }
    public string? Reference { get; set; }

    /// <summary>The day the overdue alert went out for it (once per item).</summary>
    public DateOnly? OverdueNotifiedOn { get; set; }

    public DateTimeOffset PostedAt { get; set; }
    public Guid? PostedBy { get; set; }

    /// <summary>The properties a settlement, a reversal or the overdue job may change; everything else is fixed.</summary>
    public static readonly HashSet<string> Mutable =
    [
        nameof(Remaining), nameof(RemainingBase), nameof(IsOpen), nameof(ClosedOn), nameof(ReversedByEntryId), nameof(OverdueNotifiedOn),
    ];

    public PartnerItemInfo ToInfo() => new(Id, EntryNumber, CompanyId, BranchId, PartnerId, Role, Kind, AccountId, SourceType, SourceId, SourceNumber, Step,
        Sequence, Date, DocumentDate, DueDate, CurrencyCode, ExchangeRate, Amount, AmountBase, Remaining, RemainingBase, IsOpen, ReversalOfEntryId,
        ReversedByEntryId, Description, Reference);
}

/// <summary>
/// A match of open items of one partner, role, company and currency. It records what it took from each item
/// (<see cref="SettlementLine"/>), so remaining amounts at any date are the item amounts minus the settlements
/// active at that date. Unapplying keeps the row and dates it (<see cref="UnappliedOn"/>).
/// </summary>
public sealed class Settlement : Entity, IHasTimestamps
{
    public const string ImmutableTrigger = "TR_Settlements_Immutable";

    public long Number { get; set; }
    public Guid CompanyId { get; set; }
    public Guid PartnerId { get; set; }
    public PartnerRole Role { get; set; }
    public string CurrencyCode { get; set; } = "";
    public DateOnly Date { get; set; }
    public Guid BranchId { get; set; }
    public SettlementKind Kind { get; set; }
    public string? SourceType { get; set; }
    public Guid? SourceId { get; set; }
    public string? SourceNumber { get; set; }

    /// <summary>The amount matched on each side, in <see cref="CurrencyCode"/>.</summary>
    public decimal Amount { get; set; }

    /// <summary>The realized difference in base currency: positive for a gain, negative for a loss.</summary>
    public decimal FxDifference { get; set; }

    /// <summary>The settlement posted a journal entry (FX or a change of control account); unapplying reverses it.</summary>
    public Guid? JournalEntryId { get; set; }

    public SettlementStatus Status { get; set; } = SettlementStatus.Applied;
    public DateOnly? UnappliedOn { get; set; }
    public DateTimeOffset? UnappliedAt { get; set; }
    public Guid? UnappliedBy { get; set; }
    public string? UnapplyReason { get; set; }
    public string? Notes { get; set; }
    public List<SettlementLine> Lines { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public static readonly HashSet<string> Mutable =
    [
        nameof(Status), nameof(UnappliedOn), nameof(UnappliedAt), nameof(UnappliedBy), nameof(UnapplyReason), nameof(UpdatedAt), nameof(UpdatedBy),
    ];

    public bool IsActiveOn(DateOnly date) => Date <= date && (UnappliedOn is null || UnappliedOn > date);

    public SettlementInfo ToInfo() => new(Id, Number, CompanyId, PartnerId, Role, CurrencyCode, Date, BranchId, Kind, Status, Amount, FxDifference, JournalEntryId,
        SourceType, SourceId, SourceNumber, UnappliedOn, Lines.Select(l => new SettlementLineInfo(l.EntryId, l.Amount, l.AmountBase)).ToList());
}

/// <summary>
/// A payment hold on a document's items: placed by the document's own module (P11 three-way match), or by a user on the open item
/// (<see cref="IsManual"/>). While <see cref="ReleasedAt"/> is null the items cannot be settled; a source may have one active hold of each
/// kind, and each is released on its own. Released holds stay as the history (who released, when and why).
/// </summary>
public sealed class PaymentHold : Entity, IHasTimestamps
{
    public Guid CompanyId { get; set; }
    public Guid PartnerId { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }

    /// <summary>Placed by a user on the open item. Only those are released there; a document's own hold is released by its module.</summary>
    public bool IsManual { get; set; }

    public string Reason { get; set; } = "";
    public DateTimeOffset PlacedAt { get; set; }
    public Guid? PlacedBy { get; set; }
    public DateTimeOffset? ReleasedAt { get; set; }
    public Guid? ReleasedBy { get; set; }
    public string? ReleaseReason { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public PaymentHoldInfo ToInfo() =>
        new(Id, SourceType, SourceId, SourceNumber, PartnerId, Reason, PlacedAt, PlacedBy, ReleasedAt, ReleasedBy, ReleaseReason) { IsManual = IsManual };
}

/// <summary>What a settlement took from one item, with the item's sign, in its currency and in base currency. Never changes.</summary>
[NotAudited]
public sealed class SettlementLine : Entity
{
    public Guid SettlementId { get; set; }
    public Guid EntryId { get; set; }
    public decimal Amount { get; set; }
    public decimal AmountBase { get; set; }
}
