using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Treasury.Domain;

/// <summary>
/// A receipt voucher (سند قبض), payment voucher (سند صرف) or simple expense (مصروف), one P3 document type each. The treasury
/// side is the header (a cash box or bank, the payment method and, for cheques, the cheques); the counterparts are the lines
/// (a partner, an account, an expense category, an employee's custody). Posting writes one journal entry and the partner's open
/// items; the partner lines then settle the invoices they were allocated to (ADR 0008).
/// </summary>
public sealed class Voucher : Document
{
    public Guid TreasuryAccountId { get; set; }
    public PaymentMethod Method { get; set; }

    /// <summary>The total in the voucher currency: the lines with their tax.</summary>
    public decimal Amount { get; set; }

    public decimal AmountBase { get; set; }

    /// <summary>The account's currency and the amount that entered or left it, with the rate it implies (for a voucher in another currency).</summary>
    public string AccountCurrencyCode { get; set; } = "";

    public decimal AccountAmount { get; set; }
    public decimal AccountRate { get; set; } = 1m;

    /// <summary>Received from / paid to, as printed.</summary>
    public string? PartyName { get; set; }

    public string? Description { get; set; }

    /// <summary>The document it pays or collects (P11 bill, P12 invoice), when another module made it.</summary>
    public string? SourceType { get; set; }

    public Guid? SourceId { get; set; }
    public string? SourceNumber { get; set; }

    public List<VoucherLine> Lines { get; set; } = [];
    public List<VoucherCheque> Cheques { get; set; } = [];

    public TreasuryDirection Direction => TypeKey == TreasuryDocumentTypes.Receipt ? TreasuryDirection.Receipt : TreasuryDirection.Payment;

    public void Renumber()
    {
        for (var i = 0; i < Lines.Count; i++)
        {
            Lines[i].LineNo = i + 1;
        }

        for (var i = 0; i < Cheques.Count; i++)
        {
            Cheques[i].LineNo = i + 1;
        }
    }
}

/// <summary>
/// A counterpart of a voucher, in the voucher currency. An account or expense line may carry a tax code (P8): <see cref="TaxAmount"/> comes from
/// <see cref="TaxCodeId"/> through the tax engine, and posting records it in the tax register on the code's tax account.
/// </summary>
public sealed class VoucherLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public VoucherLineKind Kind { get; set; }

    public Guid? PartnerId { get; set; }
    public PartnerRole? PartnerRole { get; set; }

    /// <summary>The open item's kind: payment, advance or refund (from the direction and the role).</summary>
    public PartnerEntryKind? EntryKind { get; set; }

    public bool AutoApply { get; set; }

    /// <summary>The ledger account: chosen for an account line, from the category for an expense line.</summary>
    public Guid? AccountId { get; set; }

    public Guid? ExpenseCategoryId { get; set; }
    public Guid? CustodianId { get; set; }
    public Guid? CostCenterId { get; set; }

    /// <summary>Before tax.</summary>
    public decimal Amount { get; set; }

    public decimal TaxAmount { get; set; }
    public Guid? TaxCodeId { get; set; }
    public string? Description { get; set; }
    public List<VoucherAllocation> Allocations { get; set; } = [];

    public decimal Total => Amount + TaxAmount;
}

/// <summary>How much of a partner's open item (an invoice, a bill) a partner line settles, in the voucher currency.</summary>
public sealed class VoucherAllocation : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public Guid LineId { get; set; }

    /// <summary>The partner subledger item (P6).</summary>
    public Guid EntryId { get; set; }

    public string? EntryNumber { get; set; }
    public decimal Amount { get; set; }
}

/// <summary>A cheque written on a voucher paid by cheque. Posting turns it into an incoming or outgoing cheque.</summary>
public sealed class VoucherCheque : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public string? Number { get; set; }
    public DateOnly DueDate { get; set; }
    public decimal Amount { get; set; }
    public string? BankName { get; set; }
    public string? Drawer { get; set; }
    public string? Payee { get; set; }
    public string? Endorsement { get; set; }
    public Guid? ChequeBookId { get; set; }
    public string? Notes { get; set; }

    public ChequeDetails ToDetails() => new()
    {
        Number = Number, DueDate = DueDate, Amount = Amount, BankName = BankName, Drawer = Drawer, Payee = Payee, Endorsement = Endorsement,
        ChequeBookId = ChequeBookId, Notes = Notes,
    };
}

/// <summary>
/// Money moved between two cash boxes or banks (SPEC §8.4), possibly of different currencies (each side at its own rate, the
/// difference to realized FX) and possibly through cash in transit (posting moves it out; <see cref="TransferReceipt"/> brings it in).
/// The document currency is the source account's.
/// </summary>
public sealed class Transfer : Document
{
    public Guid FromAccountId { get; set; }
    public Guid ToAccountId { get; set; }

    /// <summary>Leaving the source account, in its currency (the document currency).</summary>
    public decimal Amount { get; set; }

    public decimal AmountBase { get; set; }
    public string ToCurrencyCode { get; set; } = "";

    /// <summary>Arriving in the target account, in its currency.</summary>
    public decimal ToAmount { get; set; }

    public decimal ToRate { get; set; } = 1m;
    public decimal ToAmountBase { get; set; }

    /// <summary>To base minus from base: a gain when positive.</summary>
    public decimal FxDifference { get; set; }

    public bool UseInTransit { get; set; }
    public Guid ToBranchId { get; set; }
    public string? Description { get; set; }
}

/// <summary>The arrival of an in-transit transfer: its second journal entry (step <see cref="TransferSteps.Received"/>).</summary>
public sealed class TransferReceipt : Entity, IHasTimestamps
{
    public Guid TransferId { get; set; }
    public DateOnly Date { get; set; }
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>
/// The settlement of an employee's custody (تسوية العهدة): expense lines spent from it, cash given back to a box, or cash paid
/// to the employee when the expenses were more than the custody. Debit the expenses (and the box), credit the custody.
/// </summary>
public sealed class CustodySettlement : Document
{
    public Guid CustodianId { get; set; }

    /// <summary>The box the unused cash goes back to, or the reimbursement comes from.</summary>
    public Guid? TreasuryAccountId { get; set; }

    public decimal ExpensesTotal { get; set; }
    public decimal ReturnedAmount { get; set; }
    public decimal ReimbursedAmount { get; set; }

    /// <summary>What leaves the custody: expenses + returned - reimbursed.</summary>
    public decimal CustodyAmount { get; set; }

    /// <summary>The custody open when it was posted.</summary>
    public decimal OpenBefore { get; set; }

    public string? Description { get; set; }
    public List<CustodySettlementLine> Lines { get; set; } = [];
}

/// <summary>An expense paid from the custody. Its tax (P8) works as on voucher lines.</summary>
public sealed class CustodySettlementLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid? ExpenseCategoryId { get; set; }
    public Guid AccountId { get; set; }
    public decimal Amount { get; set; }
    public decimal TaxAmount { get; set; }
    public Guid? TaxCodeId { get; set; }
    public Guid? CostCenterId { get; set; }
    public string? Description { get; set; }
    public string? SupplierName { get; set; }
    public string? InvoiceNumber { get; set; }

    public decimal Total => Amount + TaxAmount;
}
