using Makhazin.Modules.Accounting.Contracts;

namespace Makhazin.Modules.Partners.Contracts;

// ------------------------------------------------------------------------------------------------
// The partner subledger (SPEC §8.3, ADR 0007): open items per partner, role and company, settled against
// each other. P7 vouchers, P11 bills, P12 invoices and P13 receipts call IPartnerLedger inside their own
// posting transaction (rule R4), so the document, its journal entry and its open items commit together.
//
// Sign convention: amounts are debit-positive, as on the journal line. A customer invoice is positive and
// a receipt negative; a vendor bill is negative and a payment to the vendor positive.
// ------------------------------------------------------------------------------------------------

/// <summary>What kind of document an open item comes from.</summary>
public enum PartnerEntryKind
{
    /// <summary>A sales invoice (customer, debit) or a vendor bill (vendor, credit).</summary>
    Invoice,

    /// <summary>A debit note: to a customer (debit), or a purchase-return note to a vendor (debit).</summary>
    DebitNote,

    /// <summary>A credit note: to a customer (credit), or a vendor's credit note to us (debit).</summary>
    CreditNote,

    /// <summary>A receipt from a customer (credit) or a payment to a vendor (debit).</summary>
    Payment,

    /// <summary>Money paid back to a customer (debit) or refunded by a vendor (credit).</summary>
    Refund,

    /// <summary>An advance received from a customer (credit) or paid to a vendor (debit); it lives on the advances account until matched.</summary>
    Advance,

    /// <summary>Anything else (either direction).</summary>
    Other,
}

public enum SettlementKind
{
    /// <summary>Matched by a user on the matching screen.</summary>
    Manual,

    /// <summary>Applied by a document (a receipt voucher applying itself to invoices).</summary>
    Document,

    /// <summary>Closes a cancelled item against its mirror. It cannot be unapplied.</summary>
    Reversal,
}

public enum SettlementStatus
{
    Applied,
    Unapplied,
}

/// <summary>The rules every caller shares: which way a kind posts and which control account it uses.</summary>
public static class PartnerEntryKinds
{
    /// <summary>Whether a document of <paramref name="kind"/> debits the partner (raises a receivable, lowers a payable); null for <see cref="PartnerEntryKind.Other"/>.</summary>
    public static bool? IsDebit(PartnerRole role, PartnerEntryKind kind) => (role, kind) switch
    {
        (_, PartnerEntryKind.Other) => null,
        (PartnerRole.Customer, PartnerEntryKind.Invoice or PartnerEntryKind.DebitNote or PartnerEntryKind.Refund) => true,
        (PartnerRole.Customer, _) => false,
        (PartnerRole.Vendor, PartnerEntryKind.Invoice or PartnerEntryKind.Refund) => false,
        (PartnerRole.Vendor, _) => true,
        _ => null,
    };

    /// <summary>Whether the item is something the partner owes or is owed on terms: its due date comes from the payment terms.</summary>
    public static bool UsesPaymentTerms(PartnerRole role, PartnerEntryKind kind) => kind switch
    {
        PartnerEntryKind.Invoice => true,
        PartnerEntryKind.DebitNote => role == PartnerRole.Customer,
        _ => false,
    };

    /// <summary>The posting purpose of the item's control account: advances have their own accounts.</summary>
    public static string Purpose(PartnerRole role, PartnerEntryKind kind) => kind == PartnerEntryKind.Advance
        ? role == PartnerRole.Customer ? PostingPurposes.CustomerAdvances : PostingPurposes.VendorAdvances
        : role == PartnerRole.Customer ? PostingPurposes.Receivable : PostingPurposes.Payable;
}

/// <summary>Source types of the entries the Partners module posts itself.</summary>
public static class PartnerSourceTypes
{
    /// <summary>A settlement's journal entry (realized FX, and reclassification between control accounts such as an advance applied to an invoice).</summary>
    public const string Settlement = "bp.settlement";

    /// <summary>Opening open items imported from Excel, with their System-origin opening entry.</summary>
    public const string OpeningBalance = "bp.openingBalance";
}

/// <summary>
/// The partner amount of a posted document: one open item, or one per installment when its payment terms
/// have installments. Exactly one of <see cref="Debit"/> and <see cref="Credit"/> is positive, in the
/// document currency, as on the document's control-account journal line.
/// </summary>
public sealed record PartnerItemRequest
{
    public required Guid CompanyId { get; init; }

    /// <summary>The document's branch (rule R6).</summary>
    public required Guid BranchId { get; init; }

    public required Guid PartnerId { get; init; }

    /// <summary>The ledger the item goes to; the partner must hold the role.</summary>
    public required PartnerRole Role { get; init; }

    public required PartnerEntryKind Kind { get; init; }

    /// <summary>The document type key, for example <c>sales.invoice</c>. Same as the journal entry's.</summary>
    public required string SourceType { get; init; }

    public required Guid SourceId { get; init; }

    /// <summary>The document's official number, shown on statements.</summary>
    public string? SourceNumber { get; init; }

    /// <summary>The journal entry's step (a cheque's <c>bounced</c>, for example). A source records each step once.</summary>
    public string Step { get; init; } = "";

    /// <summary>The posting date (the journal entry's date).</summary>
    public required DateOnly Date { get; init; }

    /// <summary>The document's own date, from which due dates count; null means <see cref="Date"/> (opening items keep their historical date here).</summary>
    public DateOnly? DocumentDate { get; init; }

    /// <summary>A fixed due date (one installment). Null computes the schedule from the payment terms.</summary>
    public DateOnly? DueDate { get; init; }

    /// <summary>The payment terms of this document; null means the partner's terms for the role.</summary>
    public Guid? PaymentTermId { get; init; }

    /// <summary>An explicit schedule (amounts in the document currency adding up to the item); wins over <see cref="DueDate"/> and the terms.</summary>
    public IReadOnlyList<DueInstallment>? Installments { get; init; }

    /// <summary>The document currency (rule R7).</summary>
    public required string CurrencyCode { get; init; }

    /// <summary>The document's rate: base units per one unit of <see cref="CurrencyCode"/>; 1 for the base currency.</summary>
    public required decimal ExchangeRate { get; init; }

    public decimal Debit { get; init; }
    public decimal Credit { get; init; }

    /// <summary>The amount in base currency (positive); null means amount × rate, rounded to the base currency.</summary>
    public decimal? AmountBase { get; init; }

    /// <summary>The control account; null resolves it from the posting setup (by <see cref="Purpose"/> and the partner's group).</summary>
    public Guid? AccountId { get; init; }

    /// <summary>The posting purpose; null means <see cref="PartnerEntryKinds.Purpose"/> (receivable, payable, or the advances account).</summary>
    public string? Purpose { get; init; }

    /// <summary>The sales rep of the document (P12: own customers, commission on collections). Stored on the item, not put on the journal line.</summary>
    public Guid? SalesRepId { get; init; }

    public string? Description { get; init; }
    public string? Reference { get; init; }
}

/// <summary>
/// A request made ready for posting: <see cref="Item"/> has its account, base amount and schedule fixed, and
/// <see cref="Line"/> is the matching control-account journal line (partner set, explicit base amount) to add
/// to the document's journal request. Post the line, then record the item, in one transaction.
/// </summary>
public sealed record PreparedPartnerItem(PartnerItemRequest Item, JournalLineRequest Line);

/// <param name="Amount">Debit-positive, in <paramref name="CurrencyCode"/>.</param>
/// <param name="Remaining">What is still open, with the same sign as <paramref name="Amount"/>; it changes only through settlements.</param>
public sealed record PartnerItemInfo(
    Guid Id,
    long EntryNumber,
    Guid CompanyId,
    Guid BranchId,
    Guid PartnerId,
    PartnerRole Role,
    PartnerEntryKind Kind,
    Guid AccountId,
    string SourceType,
    Guid SourceId,
    string? SourceNumber,
    string Step,
    int Sequence,
    DateOnly Date,
    DateOnly DocumentDate,
    DateOnly DueDate,
    string CurrencyCode,
    decimal ExchangeRate,
    decimal Amount,
    decimal AmountBase,
    decimal Remaining,
    decimal RemainingBase,
    bool IsOpen,
    Guid? ReversalOfEntryId,
    Guid? ReversedByEntryId,
    string? Description,
    string? Reference)
{
    /// <summary>Its document is on payment hold (<see cref="IPaymentHolds"/>): it cannot be settled until the hold is released.</summary>
    public bool OnHold { get; init; }
}

/// <summary>A document's journal entry together with the open items it created.</summary>
public sealed record PartnerPostingResult(PostedJournal Journal, IReadOnlyList<PartnerItemInfo> Items);

/// <summary>
/// Cancels a source's open items (rule R2): each one gets a mirror item at its original amounts, and the pair
/// is closed by a reversal settlement. Settled items stop the reversal unless <see cref="UnapplySettlements"/>.
/// </summary>
public sealed record PartnerReversalRequest
{
    public required string SourceType { get; init; }
    public required Guid SourceId { get; init; }

    /// <summary>One step only; null reverses every step of the source.</summary>
    public string? Step { get; init; }

    public required DateOnly Date { get; init; }

    /// <summary>The reversing document (a cancellation, a credit note). Null keeps the original source, as the journal reversal does.</summary>
    public string? ReversalSourceType { get; init; }

    public Guid? ReversalSourceId { get; init; }
    public string? ReversalSourceNumber { get; init; }
    public string? Description { get; init; }

    /// <summary>Unapplies the items' settlements first, dated <see cref="Date"/> (a bounced cheque's receipt, for example).</summary>
    public bool UnapplySettlements { get; init; }

    /// <summary>Also reverses the source's journal entries through <see cref="IJournalPoster.ReverseAsync"/>; false when the caller already did.</summary>
    public bool ReverseJournal { get; init; } = true;
}

/// <summary>How much of an open item a settlement takes, in the item's currency (positive).</summary>
public sealed record SettlementAllocation(Guid EntryId, decimal Amount);

/// <summary>
/// Matches open items of one partner, role, company and currency: payments, credit notes and advances against
/// invoices, in full or in part, one-to-many or many-to-many. The debit-side and credit-side amounts must be equal.
/// </summary>
public sealed record SettlementRequest
{
    public required DateOnly Date { get; init; }

    public required IReadOnlyList<SettlementAllocation> Allocations { get; init; }

    /// <summary>The branch of the settlement's journal lines (realized FX, reclassification); null means the latest item's branch.</summary>
    public Guid? BranchId { get; init; }

    /// <summary>The document that applied the items (a receipt voucher); null for a manual match.</summary>
    public string? SourceType { get; init; }

    public Guid? SourceId { get; init; }
    public string? SourceNumber { get; init; }
    public string? Notes { get; init; }
}

/// <param name="Amount">What the settlement took from the item, with the item's sign.</param>
/// <param name="AmountBase">The base amount it took (proportional; the whole remaining base when the item closes).</param>
public sealed record SettlementLineInfo(Guid EntryId, decimal Amount, decimal AmountBase);

/// <param name="Amount">The amount matched (each side), in <paramref name="CurrencyCode"/>.</param>
/// <param name="FxDifference">The realized difference in base currency: positive for a gain, negative for a loss.</param>
/// <param name="JournalEntryId">The settlement's journal entry, when it needed one (FX or a change of control account).</param>
public sealed record SettlementInfo(
    Guid Id,
    long Number,
    Guid CompanyId,
    Guid PartnerId,
    PartnerRole Role,
    string CurrencyCode,
    DateOnly Date,
    Guid BranchId,
    SettlementKind Kind,
    SettlementStatus Status,
    decimal Amount,
    decimal FxDifference,
    Guid? JournalEntryId,
    string? SourceType,
    Guid? SourceId,
    string? SourceNumber,
    DateOnly? UnappliedOn,
    IReadOnlyList<SettlementLineInfo> Lines);

/// <summary>Open items to match automatically, oldest due first. With <see cref="EntryId"/>, only that item is matched against the others.</summary>
public sealed record SettlementSuggestionRequest(Guid CompanyId, Guid PartnerId, PartnerRole Role, string CurrencyCode, Guid? EntryId = null, DateOnly? Date = null);

/// <summary>One suggested match between a debit item and a credit item.</summary>
public sealed record SuggestedMatch(Guid DebitEntryId, Guid CreditEntryId, decimal Amount);

public sealed record SettlementSuggestion(IReadOnlyList<SuggestedMatch> Matches, IReadOnlyList<SettlementAllocation> Allocations, decimal Amount);

public sealed record CurrencyBalance(string CurrencyCode, decimal Balance, decimal BalanceBase);

/// <summary>A partner's balance in one role and company, debit-positive: what a customer owes is positive, what the company owes a vendor negative.</summary>
public sealed record PartnerBalance(Guid CompanyId, Guid PartnerId, PartnerRole Role, DateOnly? AsOf, string BaseCurrency, decimal BalanceBase,
    IReadOnlyList<CurrencyBalance> ByCurrency);

/// <summary>
/// A customer's credit exposure (P12 credit-limit check: open balance plus overdue amount and days). Base currency.
/// </summary>
/// <param name="BalanceBase">Net open balance: invoices minus unapplied receipts, credit notes and advances.</param>
/// <param name="OpenDebitBase">Open invoices and debit notes.</param>
/// <param name="UnappliedCreditBase">Unapplied receipts, credit notes and advances (negative).</param>
/// <param name="OverdueBase">Open debits whose due date is before <paramref name="AsOf"/>.</param>
/// <param name="OldestOverdueDays">Days since the oldest overdue due date; 0 when nothing is overdue.</param>
public sealed record CreditExposure(
    Guid CompanyId,
    Guid PartnerId,
    DateOnly AsOf,
    string BaseCurrency,
    decimal BalanceBase,
    decimal OpenDebitBase,
    decimal UnappliedCreditBase,
    decimal OverdueBase,
    int OverdueCount,
    int OldestOverdueDays,
    DateOnly? OldestOverdueDueDate);

/// <summary>
/// The partner subledger (ADR 0007). Every write joins the scope's shared transaction (<c>TenantDatabase</c>),
/// or opens its own. Like the posting engine it works whatever the plan; only the partner screens follow the
/// <c>partners</c> module key. It does not apply the user's data scope: the calling document already did.
/// </summary>
public interface IPartnerLedger
{
    /// <summary>
    /// Fixes the item's account (posting setup by purpose and partner group), base amount and due-date schedule,
    /// and builds the control-account <see cref="JournalLineRequest"/> with the partner and the explicit base amount.
    /// </summary>
    Task<PreparedPartnerItem> PrepareAsync(PartnerItemRequest request, CancellationToken ct = default);

    /// <summary>
    /// Records the open items of a posted document. Call it after <see cref="IJournalPoster.PostAsync"/>, in the same
    /// transaction, with all the items of the source step: it checks them against that journal entry (same account,
    /// partner, currency and amounts) and fails with <c>BP_LEDGER_MISMATCH</c> otherwise.
    /// </summary>
    Task<IReadOnlyList<PartnerItemInfo>> RecordAsync(IReadOnlyList<PartnerItemRequest> items, CancellationToken ct = default);

    /// <summary>
    /// The one-call path: adds the items' control lines to <paramref name="journal"/>, posts it and records the items,
    /// in one transaction. The items must have the journal's company, source and step.
    /// </summary>
    Task<PartnerPostingResult> PostAsync(JournalRequest journal, IReadOnlyList<PartnerItemRequest> items, CancellationToken ct = default);

    /// <summary>Cancels a source's open items, and by default its journal entries too (see <see cref="PartnerReversalRequest"/>).</summary>
    Task<IReadOnlyList<PartnerItemInfo>> ReverseAsync(PartnerReversalRequest request, CancellationToken ct = default);

    /// <summary>
    /// Matches open items (see <see cref="SettlementRequest"/>). A realized FX difference, or items on different control
    /// accounts (an advance applied to an invoice), post a System journal entry with the settlement as its source.
    /// </summary>
    Task<SettlementInfo> SettleAsync(SettlementRequest request, CancellationToken ct = default);

    /// <summary>Undoes a settlement on <paramref name="date"/>: the items reopen and its journal entry is reversed.</summary>
    Task<SettlementInfo> UnapplyAsync(Guid settlementId, DateOnly date, string? reason = null, CancellationToken ct = default);

    /// <summary>
    /// Applies an open item to its partner's opposite open items, oldest due first, up to its remaining amount.
    /// Null when there is nothing to match. The source fields name the applying document.
    /// </summary>
    Task<SettlementInfo?> ApplyOldestFirstAsync(Guid entryId, DateOnly date, string? sourceType = null, Guid? sourceId = null, string? sourceNumber = null,
        CancellationToken ct = default);

    /// <summary>Suggested matches, oldest due first, without saving anything.</summary>
    Task<SettlementSuggestion> SuggestAsync(SettlementSuggestionRequest request, CancellationToken ct = default);

    /// <summary>The balance of a partner in one role, as the sum of its items (rule R1); <paramref name="asOf"/> null means now.</summary>
    Task<PartnerBalance> BalanceAsync(Guid companyId, Guid partnerId, PartnerRole role, DateOnly? asOf = null, CancellationToken ct = default);

    /// <summary>The items open at <paramref name="asOf"/> (null: now), oldest due first, with their remaining amounts at that date.</summary>
    Task<IReadOnlyList<PartnerItemInfo>> OpenItemsAsync(Guid companyId, Guid partnerId, PartnerRole role, DateOnly? asOf = null, CancellationToken ct = default);

    /// <summary>The items a document created, mirrors included (its smart button and its cancellation checks).</summary>
    Task<IReadOnlyList<PartnerItemInfo>> ItemsForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default);

    /// <summary>A customer's open balance and overdue position at <paramref name="asOf"/>, for the credit-limit check (P12).</summary>
    Task<CreditExposure> CreditExposureAsync(Guid companyId, Guid partnerId, DateOnly asOf, CancellationToken ct = default);

    /// <summary>
    /// What was collected on the customer items of <paramref name="sourceType"/> (P12 invoices) by settlements dated in the period and still
    /// applied: per item, the base amount matched against payments, advances and refunds (credit notes left out), in proportion when a
    /// settlement also took other credits. P12 pays commission on collections with it.
    /// </summary>
    Task<IReadOnlyList<SourceCollection>> CollectionsAsync(Guid companyId, string sourceType, DateOnly from, DateOnly to, CancellationToken ct = default) =>
        Task.FromResult<IReadOnlyList<SourceCollection>>([]);
}

/// <summary>A collection on one open item of a document (base currency, positive), with the item's sales rep.</summary>
public sealed record SourceCollection(Guid EntryId, string SourceType, Guid SourceId, Guid PartnerId, Guid? SalesRepId, DateOnly Date, decimal AmountBase);

/// <summary>A document's payment hold: while it is active, the document's open items cannot be settled (paid, matched, applied).</summary>
public sealed record PaymentHoldInfo(
    Guid Id,
    string SourceType,
    Guid SourceId,
    string? SourceNumber,
    Guid PartnerId,
    string Reason,
    DateTimeOffset PlacedAt,
    Guid? PlacedBy,
    DateTimeOffset? ReleasedAt,
    Guid? ReleasedBy,
    string? ReleaseReason)
{
    public bool IsActive => ReleasedAt is null;

    /// <summary>Placed by a user on the open item, not by the document's module: the two are placed and released apart.</summary>
    public bool IsManual { get; init; }
}

/// <summary>
/// Payment holds (P11 three-way match, SPEC §6 "الفاتورة تتوقف عن الدفع لحد ما تتراجع"). A hold names a source document; every item of it is
/// held: <see cref="IPartnerLedger.SettleAsync"/> refuses it with <c>BP_ITEM_ON_HOLD</c>, oldest-first application and suggestions skip it, and
/// open items say <see cref="PartnerItemInfo.OnHold"/>. Cancelling the document (its reversal) is not blocked. These are the document's own
/// holds: the ones users place on the open item itself are apart, and stay until they are released there.
/// </summary>
public interface IPaymentHolds
{
    /// <summary>Holds the source's items (idempotent: an active hold is returned as it is). Fails with <c>BP_ITEMS_NOT_FOUND</c>.</summary>
    Task<PaymentHoldInfo> PlaceAsync(string sourceType, Guid sourceId, string reason, CancellationToken ct = default);

    /// <summary>Releases the source's active hold with a reason; null when it had none.</summary>
    Task<PaymentHoldInfo?> ReleaseAsync(string sourceType, Guid sourceId, string reason, CancellationToken ct = default);

    /// <summary>The source's holds (its own and the users'), the active ones first.</summary>
    Task<IReadOnlyList<PaymentHoldInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default);
}
