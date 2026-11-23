using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Treasury.Domain;

/// <summary>
/// A cheque received (SPEC §8.4, "very important in Egypt"). Its amounts are fixed when it is received: every later step
/// (deposited, collected, bounced) posts at the same base amount, so the cheque never creates an FX difference of its own; the
/// foreign-currency bank it is collected into is revalued at period end (P5). Only the status fields change.
/// </summary>
public sealed class IncomingCheque : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public string Number { get; set; } = "";
    public string? BankName { get; set; }
    public string? Drawer { get; set; }
    public string? Endorsement { get; set; }
    public DateOnly DueDate { get; set; }
    public DateOnly ReceivedOn { get; set; }
    public decimal Amount { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal ExchangeRate { get; set; } = 1m;
    public decimal AmountBase { get; set; }

    /// <summary>The payer: a bounce re-opens this partner's balance.</summary>
    public Guid? PartnerId { get; set; }

    public PartnerRole? PartnerRole { get; set; }

    /// <summary>For a cheque without a partner: the account a bounce debits again.</summary>
    public Guid? CounterAccountId { get; set; }

    /// <summary>The cash box (or bank) that holds the cheque while it is in the safe.</summary>
    public Guid HoldingAccountId { get; set; }

    public Guid NotesReceivableAccountId { get; set; }

    /// <summary>The bank account it was deposited to for collection.</summary>
    public Guid? DepositAccountId { get; set; }

    public Guid? UnderCollectionAccountId { get; set; }

    /// <summary>The document that brought it (a receipt voucher, a P12 invoice, the opening import).</summary>
    public string SourceType { get; set; } = "";

    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }

    public IncomingChequeStatus Status { get; set; } = IncomingChequeStatus.InSafe;
    public DateOnly? DepositedOn { get; set; }
    public DateOnly? CollectedOn { get; set; }
    public DateOnly? BouncedOn { get; set; }
    public string? BounceReason { get; set; }
    public DateOnly? CancelledOn { get; set; }

    /// <summary>The day the cheque-due alert told about it (once).</summary>
    public DateOnly? DueNotifiedOn { get; set; }

    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    /// <summary>Everything else is fixed once the cheque is received.</summary>
    public static readonly HashSet<string> Mutable =
    [
        nameof(Status), nameof(DepositAccountId), nameof(UnderCollectionAccountId), nameof(DepositedOn), nameof(CollectedOn), nameof(BouncedOn),
        nameof(BounceReason), nameof(CancelledOn), nameof(DueNotifiedOn), nameof(Notes), nameof(UpdatedAt), nameof(UpdatedBy),
    ];
}

/// <summary>
/// A cheque issued (outgoing). Its liability stays on notes payable until it clears the bank, even when it is dated today; a
/// post-dated cheque therefore never touches the bank before its clearing. Only the status fields change.
/// </summary>
public sealed class OutgoingCheque : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }

    /// <summary>The bank account it is drawn on.</summary>
    public Guid BankAccountId { get; set; }

    public Guid? ChequeBookId { get; set; }
    public string Number { get; set; } = "";
    public string? Payee { get; set; }
    public string? Endorsement { get; set; }
    public DateOnly DueDate { get; set; }
    public DateOnly IssuedOn { get; set; }
    public decimal Amount { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal ExchangeRate { get; set; } = 1m;
    public decimal AmountBase { get; set; }
    public Guid? PartnerId { get; set; }
    public PartnerRole? PartnerRole { get; set; }
    public Guid? CounterAccountId { get; set; }
    public Guid NotesPayableAccountId { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }

    public OutgoingChequeStatus Status { get; set; } = OutgoingChequeStatus.Issued;
    public DateOnly? ClearedOn { get; set; }
    public DateOnly? CancelledOn { get; set; }
    public string? CancelReason { get; set; }
    public DateOnly? DueNotifiedOn { get; set; }
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public static readonly HashSet<string> Mutable =
    [
        nameof(Status), nameof(ClearedOn), nameof(CancelledOn), nameof(CancelReason), nameof(DueNotifiedOn), nameof(Notes), nameof(UpdatedAt),
        nameof(UpdatedBy),
    ];
}

/// <summary>
/// The register of money that entered or left a cash box or bank, one row per movement of a source (a voucher, a transfer, a
/// cheque step, a P12 or P13 document through <see cref="ITreasuryPostings"/>), in the account's currency. Balances still come from
/// the ledger (rule R1); the register tells which accounts a source moved, so cancelling it can check them, and gives the
/// method and counterpart for the cash and bank book. Only <see cref="ReversedOn"/> changes.
/// </summary>
public sealed class TreasuryMovement : Entity
{
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid AccountId { get; set; }
    public TreasuryDirection Direction { get; set; }
    public PaymentMethod Method { get; set; }
    public DateOnly Date { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public string Step { get; set; } = "";
    public string CurrencyCode { get; set; } = "";
    public decimal Amount { get; set; }
    public decimal AmountBase { get; set; }
    public Guid? PartnerId { get; set; }
    public string? Description { get; set; }
    public DateOnly? ReversedOn { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
}

/// <summary>One step of a cheque's life, with the journal entry it posted. Append-only (a trigger refuses changes).</summary>
[NotAudited]
public sealed class ChequeEvent : Entity
{
    public const string AppendOnlyTrigger = "TR_ChequeEvents_AppendOnly";

    public Guid ChequeId { get; set; }
    public TreasuryDirection Direction { get; set; }
    public string? FromStatus { get; set; }
    public string ToStatus { get; set; } = "";
    public DateOnly Date { get; set; }

    /// <summary>The bank of a deposit, collection or clearing.</summary>
    public Guid? AccountId { get; set; }

    public Guid? JournalEntryId { get; set; }
    public string? Reason { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
}

/// <summary>
/// The custody subledger: an advance to an employee is positive, what they spend or give back negative, in the custody's currency.
/// The employee-custody account holds the sum (rule R1). Append-only: a cancellation adds a mirror row.
/// </summary>
public sealed class CustodyEntry : Entity
{
    public const string AppendOnlyTrigger = "TR_CustodyEntries_AppendOnly";

    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid CustodianId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal ExchangeRate { get; set; } = 1m;
    public decimal Amount { get; set; }
    public decimal AmountBase { get; set; }
    public DateOnly Date { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public string? Description { get; set; }
    public Guid? ReversalOfId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
}
