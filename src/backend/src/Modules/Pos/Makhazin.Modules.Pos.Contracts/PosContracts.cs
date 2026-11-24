using Makhazin.BuildingBlocks.Data;

namespace Makhazin.Modules.Pos.Contracts;

// ------------------------------------------------------------------------------------------------
// P13 point of sale (SPEC §3 offline, §7 POS, §5.8 scale barcodes; ADR 0015). Terminals and their registered devices with their own number
// series, shifts, the offline bootstrap, delta and sync, receipts and the shift reports. Its sales post through the sales contract
// (IPosSales); this contract holds what the PWA client ports and what other phases may listen to: the error codes, the pure rules (tender and
// change, expected cash and variance, the device number series, the sync order and the classification of a refused item, the shift totals,
// scale lines) and the shift-closed event.
// ------------------------------------------------------------------------------------------------

/// <summary>The error codes of the POS module. Each comes back as the ProblemDetails <c>code</c>, or as an item result's <c>code</c> in a sync.</summary>
public static class PosErrorCodes
{
    // Setup
    public const string TerminalNotFound = "POS_TERMINAL_NOT_FOUND";
    public const string TerminalInactive = "POS_TERMINAL_INACTIVE";
    public const string DuplicateCode = "POS_DUPLICATE_CODE";
    public const string InvalidCode = "POS_INVALID_CODE";
    public const string CashBoxRequired = "POS_CASH_BOX_REQUIRED";
    public const string PaymentMethodsInvalid = "POS_PAYMENT_METHODS_INVALID";
    public const string WarehouseMismatch = "POS_WAREHOUSE_MISMATCH";
    public const string TerminalInUse = "POS_TERMINAL_IN_USE";
    public const string CashReasonNotFound = "POS_CASH_REASON_NOT_FOUND";
    public const string InvalidCashReason = "POS_INVALID_CASH_REASON";
    public const string PinInvalid = "POS_PIN_INVALID";

    // Devices (structural: a sync from them is rejected)
    public const string DeviceRequired = "POS_DEVICE_REQUIRED";
    public const string DeviceNotFound = "POS_DEVICE_NOT_FOUND";
    public const string DeviceKeyInvalid = "POS_DEVICE_KEY_INVALID";

    /// <summary>The device was revoked: items it made after the revocation (or after its accept-until time) are refused; earlier ones still sync.</summary>
    public const string DeviceRevoked = "POS_DEVICE_REVOKED";

    /// <summary>The terminal requires a trusted device of its branch (ADR 0012) and the session was not opened on one (or on another).</summary>
    public const string TrustedDeviceRequired = "POS_TRUSTED_DEVICE_REQUIRED";

    public const string TooManyDevices = "POS_TOO_MANY_DEVICES";

    // Sync (structural)
    public const string Malformed = "POS_MALFORMED";

    /// <summary>A client id already used with other content (or by another kind of item).</summary>
    public const string ClientIdConflict = "POS_CLIENT_ID_CONFLICT";

    public const string BatchTooLarge = "POS_BATCH_TOO_LARGE";
    public const string ShiftNotFound = "POS_SHIFT_NOT_FOUND";

    /// <summary>The item names a shift of another device.</summary>
    public const string ShiftDeviceMismatch = "POS_SHIFT_DEVICE_MISMATCH";

    /// <summary>A number that is not of the device's series (its prefix and kind).</summary>
    public const string NumberInvalid = "POS_NUMBER_INVALID";

    public const string PaymentMethodUnknown = "POS_PAYMENT_METHOD_UNKNOWN";
    public const string ReceiptNotFound = "POS_RECEIPT_NOT_FOUND";
    public const string LineNotFound = "POS_LINE_NOT_FOUND";

    /// <summary>The device already has an open shift (one open shift per device: ADR 0015).</summary>
    public const string ShiftAlreadyOpen = "POS_SHIFT_ALREADY_OPEN";

    /// <summary>A close (or a forced close) of a shift that is not open any more.</summary>
    public const string ShiftNotOpen = "POS_SHIFT_NOT_OPEN";

    // Business rules: an online item is refused with them; an offline one is accepted and flagged
    /// <summary>The terminal allows one open shift at a time and another device of it has one open.</summary>
    public const string TerminalShiftOpen = "POS_TERMINAL_SHIFT_OPEN";

    public const string ShiftClosed = "POS_SHIFT_CLOSED";

    /// <summary>A manual discount above the cashier's role limit (<c>MaxDiscountPercent</c>) without a valid supervisor override.</summary>
    public const string DiscountAboveLimit = "POS_DISCOUNT_ABOVE_LIMIT";

    /// <summary>A return by a cashier without <c>pos.returns.create</c> and without a valid supervisor override (SPEC §4.1).</summary>
    public const string ReturnNotAllowed = "POS_RETURN_NOT_ALLOWED";

    /// <summary>A cash out above the cashier's cash payout limit without a valid supervisor override.</summary>
    public const string CashPayoutLimit = "POS_CASH_PAYOUT_LIMIT";

    /// <summary>The supervisor's PIN is wrong, or the supervisor may not approve this (no <c>sensitive.posOverride</c>, a limit of their own).</summary>
    public const string OverrideInvalid = "POS_OVERRIDE_INVALID";

    /// <summary>The tenders do not cover a walk-in sale, or a card tender is above what is due (no change on a card).</summary>
    public const string TenderInvalid = "POS_TENDER_INVALID";

    /// <summary>The item could not be posted for a reason on the server's side (a closed period, missing posting setup): sent again later.</summary>
    public const string SyncFailed = "POS_SYNC_FAILED";

    /// <summary>A shift close stored and waiting for the items it declared (an item result with status <c>Pending</c>).</summary>
    public const string CloseWaiting = "POS_CLOSE_WAITING";

    /// <summary>
    /// A return names a sale the server has not received yet (made offline and still in the till's queue, or failed): retried, never rejected,
    /// so the return posts once its sale is in (D11: the return's e-receipt names the sale's UUID).
    /// </summary>
    public const string OriginalNotSynced = "POS_ORIGINAL_NOT_SYNCED";

    // Egyptian e-receipts (D11, ADR 0015 §14): business rules — an online item is refused, an offline one posts and is flagged
    /// <summary>The company issues e-receipts and the sale or return came without its ETA receipt.</summary>
    public const string EReceiptRequired = "POS_ERECEIPT_REQUIRED";

    /// <summary>The ETA receipt is not valid JSON for the ETA serialization, misses mandatory fields, or names another serial, number, RIN or branch.</summary>
    public const string EReceiptInvalid = "POS_ERECEIPT_INVALID";

    /// <summary>The UUID the device sent is not the SHA-256 of its receipt's canonical form.</summary>
    public const string EReceiptUuidMismatch = "POS_ERECEIPT_UUID_MISMATCH";

    /// <summary>The receipt's <c>previousUUID</c> is not the UUID of the device's receipt before it (by receipt number).</summary>
    public const string EReceiptChainBroken = "POS_ERECEIPT_CHAIN_BROKEN";

    /// <summary>The receipt's totals or taxes are not what the sale posted (ETA rounding).</summary>
    public const string EReceiptTotalsMismatch = "POS_ERECEIPT_TOTALS_MISMATCH";

    /// <summary>Activating a revoked device at the ETA, or recording a correction of a receipt that has no e-receipt.</summary>
    public const string EReceiptNotFound = "POS_ERECEIPT_NOT_FOUND";
}

/// <summary>Sensitive permissions of the point of sale (SPEC §4.1: "المرتجع والخصم بإذن المشرف").</summary>
public static class PosPermissions
{
    /// <summary>Approve at a till with one's PIN: a discount above the cashier's limit, a return, a cash out above the payout limit.</summary>
    public const string Override = "sensitive.posOverride";

    /// <summary>See every shift (and its receipts) of the branches in scope; without it a user sees only their own shifts ("ورديته بس").</summary>
    public const string AllShifts = "sensitive.posAllShifts";
}

/// <summary>Journal and stock sources the POS module posts under.</summary>
public static class PosSourceTypes
{
    /// <summary>A shift: its close (variance, step <c>close</c>), its summary (<c>sales:yyyyMMdd</c>, <c>returns:yyyyMMdd</c>).</summary>
    public const string Shift = "pos.shift";

    /// <summary>A cash in or out during a shift.</summary>
    public const string CashMovement = "pos.cashMovement";
}

/// <summary>How a terminal's tender is booked: cash into its box, card into a card-clearing bank account, other (a wallet, a transfer) into a bank.</summary>
public enum PosPaymentKind
{
    Cash,
    Card,
    Other,
}

/// <summary>Whether a company's POS sales post their own entry per receipt or one summary per shift and day at the close (ADR 0015).</summary>
public enum PosGlMode
{
    PerReceipt,
    PerShift,
}

public enum PosShiftStatus
{
    Open,

    /// <summary>Its close arrived, but items it declared are not synced yet: it finishes when they arrive (or a supervisor forces it).</summary>
    Closing,

    Closed,
}

public enum PosReceiptKind
{
    Sale,
    Return,
}

public enum PosCashDirection
{
    In,
    Out,
}

/// <summary>What one sync item is. The server processes them in this order within a shift (customers before all).</summary>
public enum PosSyncKind
{
    Customer,
    ShiftOpen,
    Sale,
    Return,
    CashMovement,
    ShiftClose,
}

/// <summary>The outcome of one sync item.</summary>
public enum PosItemStatus
{
    /// <summary>Posted now (possibly with flags).</summary>
    Accepted,

    /// <summary>Already posted by an earlier sync with the same content: the stored result, nothing posted again.</summary>
    Duplicate,

    /// <summary>A shift close stored and waiting for the items it declared (they finish it when they arrive).</summary>
    Pending,

    /// <summary>An online item refused by a business rule (the till fixes it: a supervisor, another tender...). Nothing stored.</summary>
    Refused,

    /// <summary>Structurally wrong: wrong tenant or device, revoked device, malformed, a client id reused with other content. Never retry unchanged.</summary>
    Rejected,

    /// <summary>The server could not post it now (a closed period, missing setup): keep it and send it again later.</summary>
    Failed,
}

/// <summary>Flags an accepted item carries: what drifted while the till was offline, or what a supervisor approved.</summary>
public static class PosFlags
{
    /// <summary>A line's price differs from the server's current resolution (the till's snapshot was older).</summary>
    public const string PriceChanged = "priceChanged";

    /// <summary>The sale took an item below zero in its warehouse (see the negative-stock report).</summary>
    public const string NegativeStock = "negativeStock";

    /// <summary>A manual discount above the cashier's limit (with or without a valid override).</summary>
    public const string DiscountAboveLimit = "discountAboveLimit";

    public const string ReturnWithoutPermission = "returnWithoutPermission";
    public const string CashPayoutAboveLimit = "cashPayoutAboveLimit";

    /// <summary>A supervisor approved it with a valid PIN.</summary>
    public const string Overridden = "overridden";

    /// <summary>An override was given but the PIN or the supervisor's rights did not check out (offline items only).</summary>
    public const string OverrideUnverified = "overrideUnverified";

    /// <summary>The server's payable differed from the till's total: the tenders were moved to it.</summary>
    public const string TotalAdjusted = "totalAdjusted";

    /// <summary>The device's receipt number was taken by another document: the server gave the next number of its own series.</summary>
    public const string NumberReassigned = "numberReassigned";

    /// <summary>Made by a device after its revocation was ordered but before its accept-until time.</summary>
    public const string DeviceRevoked = "deviceRevoked";

    /// <summary>Arrived after its shift was closed: posted on its own (not in the shift's summary or count).</summary>
    public const string AfterShiftClose = "afterShiftClose";

    /// <summary>A shift opened while another device of a one-shift terminal had one open.</summary>
    public const string ConcurrentShift = "concurrentShift";

    /// <summary>Made offline (synced later).</summary>
    public const string Offline = "offline";

    public const string CashierInactive = "cashierInactive";

    // D11 (ADR 0015 §14): the receipt's e-receipt needs a correction (NeedsCorrection), or arrived late.
    /// <summary>The company issues e-receipts and none came with the receipt.</summary>
    public const string EReceiptMissing = "eReceiptMissing";

    /// <summary>The e-receipt is not valid (JSON, mandatory fields, serial, number, RIN, branch, return reference).</summary>
    public const string EReceiptInvalid = "eReceiptInvalid";

    public const string EReceiptUuidMismatch = "eReceiptUuidMismatch";
    public const string EReceiptChainBroken = "eReceiptChainBroken";
    public const string EReceiptTotalsMismatch = "eReceiptTotalsMismatch";

    /// <summary>It reached the server after its 24-hour deadline: it needs a portal Late Submission Request (P44).</summary>
    public const string EReceiptLate = "eReceiptLate";
}

/// <summary>The ETA state of a stored e-receipt (P13 sets the first three; P44 the others).</summary>
public enum EReceiptState
{
    /// <summary>Waiting for P44 to submit it (before its deadline).</summary>
    Pending,

    /// <summary>It cannot be submitted as it is (a wrong UUID, a broken chain, totals that are not the posting's, a missing field): a correction is issued.</summary>
    NeedsCorrection,

    /// <summary>It arrived after its deadline: a portal Late Submission Request must cover it before P44 submits it.</summary>
    Late,

    Submitted,
    Valid,
    Invalid,
    Rejected,

    /// <summary>A correction replaced it (<c>referenceOldUUID</c>); it is not submitted again.</summary>
    Corrected,
}

/// <summary>Whether an e-receipt's <c>previousUUID</c> is its device's receipt before it (by receipt number).</summary>
public enum EReceiptChainStatus
{
    Verified,

    /// <summary>The receipt it names has not reached the server yet: checked again when it does.</summary>
    Unverified,

    Broken,
}

/// <summary>A device's ETA POS registration: added Pending, Active once the ETA activated it (an admin now, P44 through the ETA later), Deactivated when revoked.</summary>
public enum EtaPosState
{
    Pending,
    Active,
    Deactivated,
}

/// <summary>
/// An e-receipt was stored (D11, outbox, in the receipt's transaction): everything P44 submits — the device's JSON exactly as hashed, its UUID, the
/// chain, the POS serial and the deadline. <see cref="SalesDocumentType"/> / <see cref="SalesDocumentId"/> name the P12 document (the POS sale or the
/// return's credit note) whose <c>SalesDocumentIssued</c> event came before it: P44 sends the e-receipt, not that document.
/// </summary>
/// <param name="State">The <see cref="EReceiptState"/> name; <paramref name="Issues"/> say why it needs a correction.</param>
/// <param name="CorrectionOfId">A correction: the e-receipt it replaces.</param>
public sealed record PosEReceiptIssued(Guid EReceiptId, Guid ReceiptId, PosReceiptKind Kind, string SalesDocumentType, Guid SalesDocumentId, Guid CompanyId, Guid BranchId,
    Guid DeviceId, string PosSerial, string ReceiptNumber, string? Uuid, string? PreviousUuid, string? ReferenceUuid, string? ReferenceOldUuid, DateTimeOffset DateTimeIssued,
    DateTimeOffset ReceivedAt, DateTimeOffset SubmitBy, string State, IReadOnlyList<string> Issues, string? RawJson, Guid? CorrectionOfId = null) : IIntegrationEvent;

/// <summary>A stored e-receipt as P44 reads it (<see cref="RawJson"/> is what it submits, unchanged).</summary>
/// <param name="CorrectBy">When its correction must be submitted (96 h after it was issued).</param>
public sealed record PosEReceiptInfo(Guid Id, Guid ReceiptId, PosReceiptKind Kind, string SalesDocumentType, Guid SalesDocumentId, Guid CompanyId, Guid BranchId, Guid DeviceId,
    string PosSerial, EtaPosState PosState, string ReceiptNumber, long? ChainSequence, string? Uuid, string? PreviousUuid, string? ReferenceUuid, string? ReferenceOldUuid,
    DateTimeOffset DateTimeIssued, DateTimeOffset ReceivedAt, DateTimeOffset SubmitBy, DateTimeOffset CorrectBy, bool ArrivedLate, EReceiptState State,
    EReceiptChainStatus ChainStatus, IReadOnlyList<string> Issues, string? QrPayload, int Attempts, string? SubmissionUuid, string? StatusMessage, Guid? CorrectionOfId,
    Guid? CorrectedById, string? RawJson);

public sealed record PosEReceiptQuery(Guid CompanyId, IReadOnlyList<EReceiptState>? States = null, Guid? DeviceId = null, DateTimeOffset? IssuedFrom = null,
    DateTimeOffset? IssuedTo = null, int Take = 500, bool IncludeJson = true);

/// <summary>What the ETA answered for an e-receipt (P44): its new state, the submission's UUID, the ETA's long id, the message.</summary>
public sealed record PosEReceiptSubmission(EReceiptState State, string? SubmissionUuid = null, string? LongId = null, string? Message = null);

/// <summary>
/// The stored e-receipts for P44 (D11): oldest first by issue time, the device's JSON unchanged. P44 submits <c>Pending</c> ones before their
/// deadline (batches of ≤ 500 or ≤ 1.5 MB), raises a Late Submission Request for <c>Late</c> ones, and issues a correction for <c>NeedsCorrection</c>
/// and ETA-<c>Invalid</c> ones (<see cref="RecordCorrectionAsync"/>). Works whatever the plan; no permission is checked (P44 runs as the system).
/// </summary>
public interface IPosEReceipts
{
    Task<IReadOnlyList<PosEReceiptInfo>> ListAsync(PosEReceiptQuery query, CancellationToken ct = default);

    Task<PosEReceiptInfo?> FindAsync(Guid id, CancellationToken ct = default);

    /// <summary>Records a submission attempt and the ETA's answer (attempts counted).</summary>
    Task RecordSubmissionAsync(Guid id, PosEReceiptSubmission submission, CancellationToken ct = default);

    /// <summary>
    /// Stores a correction of <paramref name="originalId"/> built with <c>EtaReceiptCorrection.Prepare</c>: its UUID must be its canonical hash, its
    /// <c>previousUUID</c> the original's and its <c>referenceOldUUID</c> the first UUID printed for the consumer (<c>POS_ERECEIPT_INVALID</c>
    /// otherwise). The original becomes <c>Corrected</c>; the correction is <c>Pending</c> with its 96-hour deadline, and its event is written.
    /// </summary>
    Task<PosEReceiptInfo> RecordCorrectionAsync(Guid originalId, string rawJson, CancellationToken ct = default);
}

/// <summary>
/// A shift was closed and its count posted (outbox, in the close's transaction): P14 dashboards, P21 loyalty and P44 e-receipts can listen.
/// </summary>
public sealed record PosShiftClosed(Guid ShiftId, string Number, Guid TerminalId, Guid DeviceId, Guid CompanyId, Guid BranchId, Guid CashierId, DateTimeOffset OpenedAt,
    DateTimeOffset ClosedAt, int Sales, int Returns, decimal NetSales, decimal CashVariance, string CurrencyCode) : IIntegrationEvent;
