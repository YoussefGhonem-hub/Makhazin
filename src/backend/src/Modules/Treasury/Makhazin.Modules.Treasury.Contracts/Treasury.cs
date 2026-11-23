using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Partners.Contracts;

namespace Makhazin.Modules.Treasury.Contracts;

// ------------------------------------------------------------------------------------------------
// Treasury (SPEC §8.4, ADR 0008): cash boxes and bank accounts, receipt and payment vouchers, transfers,
// expenses, employee custody and the cheque lifecycle. P11 pays bills and P12 collects invoices through
// ITreasuryVouchers, or records a payment inside their own posting through ITreasuryPostings; P13 POS
// runs its shifts on cash boxes (ITreasuryAccounts).
// ------------------------------------------------------------------------------------------------

public enum TreasuryAccountKind
{
    CashBox,
    BankAccount,
}

/// <summary>How money moves. A card payment is recorded only (no terminal integration) and lands on the chosen account.</summary>
public enum PaymentMethod
{
    Cash,
    BankTransfer,
    Cheque,
    Card,
}

/// <summary>Money into the account (a receipt) or out of it (a payment).</summary>
public enum TreasuryDirection
{
    Receipt,
    Payment,
}

/// <summary>
/// An incoming cheque (ADR 0008): received <see cref="InSafe"/> (notes receivable), <see cref="Deposited"/> at a bank for
/// collection (cheques under collection), then <see cref="Collected"/> (bank) or <see cref="Bounced"/> (the payer owes
/// again). <see cref="Cancelled"/> only when the receipt that brought it is cancelled while it is still in the safe.
/// </summary>
public enum IncomingChequeStatus
{
    InSafe,
    Deposited,
    Collected,
    Bounced,
    Cancelled,
}

/// <summary>An outgoing cheque: <see cref="Issued"/> (notes payable until it clears), then <see cref="Cleared"/> (bank) or <see cref="Cancelled"/>.</summary>
public enum OutgoingChequeStatus
{
    Issued,
    Cleared,
    Cancelled,
}

/// <summary>The counterpart of a voucher line.</summary>
public enum VoucherLineKind
{
    /// <summary>A customer or vendor: the line becomes an open item of the partner subledger and may settle invoices.</summary>
    Partner,

    /// <summary>A general-ledger account (not a control account).</summary>
    Account,

    /// <summary>An expense category, mapped to its expense account.</summary>
    Expense,

    /// <summary>An employee's custody: an advance on a payment, cash given back on a receipt.</summary>
    Custody,
}

/// <summary>The P3 document types of the Treasury module.</summary>
public static class TreasuryDocumentTypes
{
    public const string Receipt = "tr.receipt";
    public const string Payment = "tr.payment";
    public const string Expense = "tr.expense";
    public const string Transfer = "tr.transfer";
    public const string CustodySettlement = "tr.custodySettlement";
}

/// <summary>Journal sources of the entries the Treasury module posts outside its documents.</summary>
public static class TreasurySourceTypes
{
    /// <summary>A step of an incoming cheque (deposited, collected, bounced).</summary>
    public const string IncomingCheque = "tr.chequeIn";

    /// <summary>A step of an outgoing cheque (cleared, cancelled).</summary>
    public const string OutgoingCheque = "tr.chequeOut";

    /// <summary>An entry made from a bank statement line (bank charges, interest).</summary>
    public const string StatementLine = "tr.statementLine";

    /// <summary>Opening balances of cash boxes and banks imported from Excel or CSV, with their System opening entry.</summary>
    public const string OpeningBalances = "tr.openingBalances";
}

/// <summary>The journal steps of a cheque (ADR 0006: one source posts each step once).</summary>
public static class ChequeSteps
{
    public const string Deposited = "deposited";
    public const string Collected = "collected";
    public const string Bounced = "bounced";
    public const string Cleared = "cleared";
    public const string Cancelled = "cancelled";
}

public static class TransferSteps
{
    /// <summary>The second entry of a transfer through cash in transit: the money arrives.</summary>
    public const string Received = "received";
}

public sealed record TreasuryAccountInfo(
    Guid Id,
    TreasuryAccountKind Kind,
    string Code,
    string NameAr,
    string NameEn,
    Guid CompanyId,
    Guid BranchId,
    string CurrencyCode,
    Guid GlAccountId,
    bool IsActive,
    bool AllowNegativeBalance,
    string? BankName,
    string? AccountNumber,
    string? Iban);

/// <summary>An account's balance (rule R1: the sum of its ledger lines) in its own currency and in base currency.</summary>
public sealed record TreasuryBalance(Guid AccountId, string CurrencyCode, DateOnly AsOf, decimal Balance, decimal BalanceBase);

/// <summary>
/// What the current user may do with an account. They see it when its branch is in their data scope and either they hold
/// <c>sensitive.allTreasuryAccounts</c> or the account lists them; receiving, paying and the payment limit come from that listing.
/// </summary>
public sealed record TreasuryAccountAccess(Guid AccountId, bool CanView, bool CanReceive, bool CanPay, decimal? PaymentLimit, bool IsCustodian);

/// <summary>Cash boxes and bank accounts for other modules (P13 shifts run on a cash box; P11/P12 pick where money goes).</summary>
public interface ITreasuryAccounts
{
    Task<TreasuryAccountInfo?> FindAsync(Guid accountId, CancellationToken ct = default);

    /// <summary>The accounts of the tenant, active ones only; with <paramref name="usableOnly"/> only those the current user may see (data scope and box assignment).</summary>
    Task<IReadOnlyList<TreasuryAccountInfo>> ListAsync(Guid? companyId = null, Guid? branchId = null, TreasuryAccountKind? kind = null, bool usableOnly = true,
        CancellationToken ct = default);

    Task<TreasuryAccountAccess> AccessAsync(Guid accountId, CancellationToken ct = default);

    /// <summary>The balance up to and including <paramref name="asOf"/> (null: every posted line). No sensitive permission is checked: the caller decides what to show.</summary>
    Task<TreasuryBalance> BalanceAsync(Guid accountId, DateOnly? asOf = null, CancellationToken ct = default);
}

/// <summary>One cheque of a payment made or received by cheque.</summary>
public sealed record ChequeDetails
{
    /// <summary>The cheque number. Required for an incoming cheque; for an outgoing one null takes the next leaf of the cheque book.</summary>
    public string? Number { get; init; }

    public required DateOnly DueDate { get; init; }

    /// <summary>In the document currency.</summary>
    public required decimal Amount { get; init; }

    /// <summary>Incoming: the bank the cheque is drawn on.</summary>
    public string? BankName { get; init; }

    /// <summary>Incoming: who signed the cheque (it may differ from the customer when the cheque was endorsed to us).</summary>
    public string? Drawer { get; init; }

    /// <summary>Outgoing: the payee written on the cheque.</summary>
    public string? Payee { get; init; }

    /// <summary>The endorsement on the back, as written (for example "endorsed by Al Amal Trading to us").</summary>
    public string? Endorsement { get; init; }

    /// <summary>Outgoing: the cheque book; null uses the bank account's active book.</summary>
    public Guid? ChequeBookId { get; init; }

    public string? Notes { get; init; }
}

/// <summary>
/// Money moving into or out of a cash box or bank inside another document's posting (a P12 cash sale, a P13 shift's cash in or
/// out, a P11 bill paid on the spot). <see cref="Direction"/> is seen from the account: a receipt debits it.
/// </summary>
public sealed record TreasuryMovementRequest
{
    public required Guid AccountId { get; init; }
    public required TreasuryDirection Direction { get; init; }
    public PaymentMethod Method { get; init; } = PaymentMethod.Cash;
    public required Guid CompanyId { get; init; }

    /// <summary>The document's branch (rule R6). The account's own line carries the account's branch.</summary>
    public required Guid BranchId { get; init; }

    public required DateOnly Date { get; init; }
    public required string SourceType { get; init; }
    public required Guid SourceId { get; init; }
    public string? SourceNumber { get; init; }
    public string Step { get; init; } = "";

    /// <summary>An outside reference put on the account line: a transfer number, a card approval code (bank reconciliation matches on it). Null: the source number.</summary>
    public string? Reference { get; init; }

    /// <summary>The document currency and rate (rule R7).</summary>
    public required string CurrencyCode { get; init; }

    public required decimal ExchangeRate { get; init; }

    /// <summary>The amount in the document currency (positive).</summary>
    public required decimal Amount { get; init; }

    /// <summary>The base amount of the counterpart lines; null means amount × rate. The account line takes exactly this base amount.</summary>
    public decimal? AmountBase { get; init; }

    /// <summary>The amount in the account's currency when that is neither the document currency nor the base currency.</summary>
    public decimal? AccountAmount { get; init; }

    /// <summary>Required with <see cref="PaymentMethod.Cheque"/>; they add up to <see cref="Amount"/>.</summary>
    public IReadOnlyList<ChequeDetails>? Cheques { get; init; }

    /// <summary>The payer or payee. A cheque that bounces (or an outgoing one that is cancelled) re-opens this partner's balance.</summary>
    public Guid? PartnerId { get; init; }

    public PartnerRole? PartnerRole { get; init; }

    /// <summary>For cheques without a partner: the account a bounce or cancellation goes back to.</summary>
    public Guid? CounterAccountId { get; init; }

    public string? Description { get; init; }

    /// <summary>Skips the current user's box permissions (receive, pay, payment limit): a system posting or a reversal.</summary>
    public bool SkipAccessCheck { get; init; }
}

/// <summary>
/// A movement ready to post: add <see cref="Lines"/> to the document's journal (the account line, or one notes receivable / payable
/// line per cheque), post it, then call <see cref="ITreasuryPostings.RecordAsync"/> in the same transaction.
/// </summary>
public sealed record PreparedTreasuryMovement(
    TreasuryMovementRequest Request,
    IReadOnlyList<JournalLineRequest> Lines,
    decimal AmountBase,
    decimal AccountAmount,
    decimal AccountRate,
    IReadOnlyList<ChequeDetails> Cheques);

public sealed record RecordedCheque(Guid Id, TreasuryDirection Direction, string Number, DateOnly DueDate, decimal Amount, string CurrencyCode);

/// <summary>
/// The treasury side of another document's posting. Call <see cref="PrepareAsync"/> and <see cref="RecordAsync"/> inside the
/// document's posting transaction (rule R4). Like the posting engine, it works whatever the plan.
/// </summary>
public interface ITreasuryPostings
{
    /// <summary>
    /// Checks the account (active, same company, the user may receive or pay, the payment limit) and builds its journal lines:
    /// the account line in its own currency with the counterpart's base amount, or for cheques one notes receivable (incoming) or
    /// notes payable (outgoing) line per cheque. Outgoing cheques get their numbers from the cheque book here.
    /// </summary>
    Task<PreparedTreasuryMovement> PrepareAsync(TreasuryMovementRequest request, CancellationToken ct = default);

    /// <summary>
    /// After the journal is posted: registers the cheques (in the safe, or issued) and refuses a payment that would take a cash
    /// box below zero (<c>TR_INSUFFICIENT_BALANCE</c>) unless the account allows it.
    /// </summary>
    Task<IReadOnlyList<RecordedCheque>> RecordAsync(IReadOnlyList<PreparedTreasuryMovement> movements, CancellationToken ct = default);

    /// <summary>
    /// The source is being cancelled: its cheques must still be in the safe (incoming) or issued (outgoing) and are marked
    /// cancelled, and the accounts it paid into are checked against going below zero. The caller reverses its own journal.
    /// </summary>
    Task<IReadOnlyList<RecordedCheque>> ReverseAsync(string sourceType, Guid sourceId, DateOnly date, CancellationToken ct = default);
}

/// <summary>A line of a voucher made by another module.</summary>
public sealed record VoucherLineDraft
{
    public required VoucherLineKind Kind { get; init; }

    /// <summary>In the voucher currency (positive), before tax unless <see cref="AmountIncludesTax"/>.</summary>
    public required decimal Amount { get; init; }

    /// <summary>
    /// The tax code of an account or expense line (P8): a VAT, zero-rated, exempt or out-of-scope code of the company's country. The
    /// tax is worked out from the code unless <see cref="TaxAmount"/> gives it (the amount on the vendor's receipt).
    /// </summary>
    public Guid? TaxCodeId { get; init; }

    public decimal? TaxAmount { get; init; }

    /// <summary><see cref="Amount"/> includes the tax: the line keeps the net and the tax apart, and adds up to the amount paid.</summary>
    public bool AmountIncludesTax { get; init; }

    public Guid? PartnerId { get; init; }
    public PartnerRole? Role { get; init; }

    /// <summary>A customer advance received or a vendor advance paid: the item goes to the advances account and is not applied.</summary>
    public bool IsAdvance { get; init; }

    /// <summary>The open items (invoices, bills) the line settles and how much of each, in the voucher currency.</summary>
    public IReadOnlyList<SettlementAllocation>? Allocations { get; init; }

    /// <summary>Without allocations: applies the line to the partner's oldest open items when the voucher posts.</summary>
    public bool AutoApply { get; init; }

    public Guid? AccountId { get; init; }
    public Guid? ExpenseCategoryId { get; init; }
    public Guid? CustodianId { get; init; }
    public Guid? CostCenterId { get; init; }
    public string? Description { get; init; }
}

/// <summary>A receipt, payment or expense voucher to create (P11 paying a bill, P12 collecting an invoice).</summary>
public sealed record VoucherDraftRequest
{
    /// <summary><see cref="TreasuryDocumentTypes.Receipt"/>, <see cref="TreasuryDocumentTypes.Payment"/> or <see cref="TreasuryDocumentTypes.Expense"/>.</summary>
    public required string TypeKey { get; init; }

    public required Guid TreasuryAccountId { get; init; }

    /// <summary>Null: cash for a cash box, a bank transfer for a bank account.</summary>
    public PaymentMethod? Method { get; init; }

    public required DateOnly Date { get; init; }

    /// <summary>Null: the account's branch.</summary>
    public Guid? BranchId { get; init; }

    /// <summary>Null: the account's currency.</summary>
    public string? CurrencyCode { get; init; }

    /// <summary>Null: the rate table on <see cref="Date"/> (stored on the voucher, rule R7).</summary>
    public decimal? ExchangeRate { get; init; }

    public decimal? AccountAmount { get; init; }
    public required IReadOnlyList<VoucherLineDraft> Lines { get; init; }
    public IReadOnlyList<ChequeDetails>? Cheques { get; init; }

    /// <summary>Received from / paid to, as printed (defaults to the partner's name).</summary>
    public string? PartyName { get; init; }

    public string? Description { get; init; }
    public string? Reference { get; init; }
    public string? Notes { get; init; }

    /// <summary>The document the voucher pays or collects (a bill, an invoice): linked to it and found by <see cref="ITreasuryVouchers.ForSourceAsync"/>.</summary>
    public string? SourceType { get; init; }

    public Guid? SourceId { get; init; }
    public string? SourceNumber { get; init; }
}

public sealed record VoucherInfo(
    Guid Id,
    string TypeKey,
    DocumentStatus Status,
    string DisplayNumber,
    string? Number,
    DateOnly Date,
    Guid CompanyId,
    Guid BranchId,
    Guid TreasuryAccountId,
    PaymentMethod Method,
    string CurrencyCode,
    decimal ExchangeRate,
    decimal Amount,
    decimal AmountBase,
    string? SourceType,
    Guid? SourceId,
    string? SourceNumber);

/// <summary>Vouchers for other modules' documents. They act as the current user: treasury permissions, data scope and approval rules apply.</summary>
public interface ITreasuryVouchers
{
    /// <summary>
    /// Creates a draft voucher, checked as the voucher screen checks it, and links it to its source document. With
    /// <paramref name="post"/> it is posted through the document lifecycle; when an approval rule applies it is submitted instead.
    /// </summary>
    Task<VoucherInfo> CreateAsync(VoucherDraftRequest request, bool post = false, CancellationToken ct = default);

    Task<VoucherInfo?> FindAsync(Guid voucherId, CancellationToken ct = default);

    /// <summary>The vouchers made for a document (its "payments" smart button).</summary>
    Task<IReadOnlyList<VoucherInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default);
}

/// <summary>A document whose open items a vendor payment settled.</summary>
public sealed record SettledSource(string SourceType, Guid SourceId, string? SourceNumber);

/// <summary>
/// A payment voucher to a vendor, posted by <see cref="PaidBy"/>, and the documents (bills) it settled. <see cref="SourceType"/> and
/// <see cref="SourceId"/> are the voucher's own source (a purchase order an advance was paid for).
/// </summary>
public sealed record VendorPaymentContext(Guid VoucherId, string? VoucherNumber, Guid CompanyId, Guid VendorId, Guid? PaidBy, IReadOnlyList<SettledSource> Settled,
    string? SourceType = null, Guid? SourceId = null);

/// <summary>
/// A rule another module applies to every payment voucher that pays a vendor, inside its posting transaction (P11: the person who created a
/// purchase order does not pay its vendor, SPEC §4.1). Throwing refuses the payment; a warning is the policy's own business (audit, timeline).
/// Registered with <c>services.AddScoped&lt;IVendorPaymentPolicy, ...&gt;()</c>; none means no rule.
/// </summary>
public interface IVendorPaymentPolicy
{
    Task CheckAsync(VendorPaymentContext payment, CancellationToken ct = default);
}

/// <summary>The error codes of the Treasury module. Each comes back as the ProblemDetails <c>code</c>.</summary>
public static class TreasuryErrorCodes
{
    // Accounts
    public const string AccountNotFound = "TR_ACCOUNT_NOT_FOUND";
    public const string AccountInactive = "TR_ACCOUNT_INACTIVE";
    public const string WrongAccountKind = "TR_WRONG_ACCOUNT_KIND";
    public const string InvalidGlAccount = "TR_INVALID_GL_ACCOUNT";
    public const string GlAccountTaken = "TR_GL_ACCOUNT_TAKEN";
    public const string AccountInUse = "TR_ACCOUNT_IN_USE";
    public const string NoAccess = "TR_NO_ACCESS";
    public const string PaymentLimit = "TR_PAYMENT_LIMIT";
    public const string InsufficientBalance = "TR_INSUFFICIENT_BALANCE";
    public const string CurrencyMismatch = "TR_CURRENCY_MISMATCH";

    // Vouchers
    public const string InvalidMethod = "TR_INVALID_METHOD";
    public const string InvalidLine = "TR_INVALID_LINE";
    public const string InvalidAllocation = "TR_INVALID_ALLOCATION";
    public const string ChequesRequired = "TR_CHEQUES_REQUIRED";
    public const string ChequeTotal = "TR_CHEQUE_TOTAL";
    public const string ChequeCounterpart = "TR_CHEQUE_COUNTERPART";
    public const string CategoryNotFound = "TR_CATEGORY_NOT_FOUND";
    public const string CustodianNotFound = "TR_CUSTODIAN_NOT_FOUND";

    // Cheques
    public const string ChequeNotFound = "TR_CHEQUE_NOT_FOUND";
    public const string InvalidChequeTransition = "TR_INVALID_CHEQUE_TRANSITION";
    public const string ChequeInProcess = "TR_CHEQUE_IN_PROCESS";
    public const string ChequeNumberTaken = "TR_CHEQUE_NUMBER_TAKEN";
    public const string ChequeBookNotFound = "TR_CHEQUE_BOOK_NOT_FOUND";
    public const string ChequeBookExhausted = "TR_CHEQUE_BOOK_EXHAUSTED";
    public const string ChequeNumberOutOfRange = "TR_CHEQUE_NUMBER_OUT_OF_RANGE";
    public const string ChequeDate = "TR_CHEQUE_DATE";

    // Transfers and custody
    public const string SameAccount = "TR_SAME_ACCOUNT";
    public const string NotInTransit = "TR_NOT_IN_TRANSIT";
    public const string CustodyExceeded = "TR_CUSTODY_EXCEEDED";
    public const string InvalidCustodySettlement = "TR_INVALID_CUSTODY_SETTLEMENT";

    // Bank statements and reconciliation
    public const string StatementNotFound = "TR_STATEMENT_NOT_FOUND";
    public const string StatementLineNotFound = "TR_STATEMENT_LINE_NOT_FOUND";
    public const string ReconciliationNotFound = "TR_RECONCILIATION_NOT_FOUND";
    public const string ReconciliationOpen = "TR_RECONCILIATION_OPEN";
    public const string ReconciliationClosed = "TR_RECONCILIATION_CLOSED";
    public const string ReconciliationDate = "TR_RECONCILIATION_DATE";
    public const string ReconciliationDifference = "TR_RECONCILIATION_DIFFERENCE";
    public const string MatchUnbalanced = "TR_MATCH_UNBALANCED";
    public const string AlreadyMatched = "TR_ALREADY_MATCHED";
    public const string MatchNotFound = "TR_MATCH_NOT_FOUND";
    public const string LineNotInReconciliation = "TR_LINE_NOT_IN_RECONCILIATION";
}
