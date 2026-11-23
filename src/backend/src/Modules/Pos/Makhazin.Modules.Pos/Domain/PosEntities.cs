using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Pos.Domain;

// ------------------------------------------------------------------------------------------------
// The pos schema (ADR 0015). Setup (settings, terminals with their payment methods, cash reasons), devices with their number series, shifts
// with their counts, receipts (POS's own register of every sale and return, with lines, tenders and taxes), cash movements, the sync log, the
// supervisors' PINs and the negative-stock events. The sales, stock, tax, treasury and journal effects live in their modules.
// ------------------------------------------------------------------------------------------------

/// <summary>A company's POS settings (the defaults until saved).</summary>
public sealed class PosSettings : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid CompanyId { get; set; }

    /// <summary>Per receipt (default) or one summary per shift and day at the close (the per-receipt detail is always kept).</summary>
    public PosGlMode GlMode { get; set; } = PosGlMode.PerReceipt;

    /// <summary>Tills may keep selling without a connection (the snapshot and the sync). Off: the PWA refuses to sell offline.</summary>
    public bool AllowOffline { get; set; } = true;

    /// <summary>The "shift left open" alert after this many hours.</summary>
    public int ShiftAlertHours { get; set; } = 12;

    /// <summary>The "large variance" alert above this cash variance (base currency, either way).</summary>
    public decimal VarianceAlertAmount { get; set; } = 50m;

    /// <summary>How many customers a till caches (the most recently changed); the rest are found online by mobile number.</summary>
    public int CustomerCacheLimit { get; set; } = 5000;

    public string? ReceiptHeaderAr { get; set; }
    public string? ReceiptHeaderEn { get; set; }
    public string? ReceiptFooterAr { get; set; }
    public string? ReceiptFooterEn { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>
/// A terminal (register): a branch and a warehouse, a cash box, the tenders it takes (each into a treasury account), and its devices. Master
/// data: soft delete through the recycle bin while it has no shift.
/// </summary>
public sealed class Terminal : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public const string EntityType = "pos.terminal";

    /// <summary>Upper-case letters and digits (the devices' number prefixes start with it).</summary>
    public string Code { get; set; } = "";

    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid WarehouseId { get; set; }

    /// <summary>The treasury cash box of the drawer (P7): the cash tender, the float, cash in and out, the variance.</summary>
    public Guid CashBoxId { get; set; }

    /// <summary>Its devices must run on a session opened on a trusted device of the branch (ADR 0012, SPEC §4.1).</summary>
    public bool RequiresTrustedDevice { get; set; }

    /// <summary>One open shift at a time across its devices (checked online; an offline open on a second device is accepted and flagged).</summary>
    public bool OneShiftAtATime { get; set; } = true;

    public bool IsActive { get; set; } = true;
    public string? Notes { get; set; }
    public List<TerminalPaymentMethod> PaymentMethods { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>A tender a terminal takes (cash, card, a wallet...) and the treasury account it lands on (the card-clearing bank account for cards).</summary>
public sealed class TerminalPaymentMethod : Entity
{
    public Guid TerminalId { get; set; }

    /// <summary>The key the till sends with a tender (<c>cash</c>, <c>card</c>, <c>wallet</c>...).</summary>
    public string Key { get; set; } = "";

    public PosPaymentKind Kind { get; set; }
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid TreasuryAccountId { get; set; }
    public int SortOrder { get; set; }
    public bool IsActive { get; set; } = true;
}

/// <summary>
/// A device (a browser install of the PWA) registered to a terminal: its number prefix (<c>{terminal}-{nn}</c>), the hash of its key, the highest
/// numbers it used, its revocation (items made before <see cref="AcceptUntil"/> still sync).
/// </summary>
public sealed class Device : Entity, IHasTimestamps
{
    public Guid TerminalId { get; set; }
    public int Sequence { get; set; }

    /// <summary>The number prefix, unique in the tenant (<c>T01-02</c>).</summary>
    public string Code { get; set; } = "";

    public string Name { get; set; } = "";

    /// <summary>SHA-256 of the device key (shown once at registration).</summary>
    [AuditMask]
    public string KeyHash { get; set; } = "";

    /// <summary>The trusted device (Identity) it was registered on, when the terminal requires one.</summary>
    public Guid? TrustedDeviceId { get; set; }

    /// <summary>The device's registration at the tax authority (P44: ETA POS serial).</summary>
    public string? AuthoritySerial { get; set; }

    public DateTimeOffset RegisteredAt { get; set; }
    public Guid? RegisteredBy { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    public Guid? RevokedBy { get; set; }
    public string? RevokeReason { get; set; }

    /// <summary>A revoked device's items made (by its clock) up to this time are still accepted; later ones are refused (default: the revocation time).</summary>
    public DateTimeOffset? AcceptUntil { get; set; }

    public DateTimeOffset? LastSeenAt { get; set; }
    public DateTimeOffset? LastSyncAt { get; set; }
    public long LastReceiptSeq { get; set; }
    public long LastShiftSeq { get; set; }
    public long LastCashSeq { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public bool IsRevoked => RevokedAt is not null;
}

/// <summary>
/// A shift (session) of a device: opened with a float by a cashier, closed with a count per tender. Its id is the client's id (made offline or
/// not). One open shift per device (a filtered unique index).
/// </summary>
public sealed class Shift : Entity, IHasTimestamps, IHasRowVersion
{
    public const string EntityType = "pos.shift";

    public string Number { get; set; } = "";
    public Guid TerminalId { get; set; }
    public Guid DeviceId { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid CashierId { get; set; }
    public PosShiftStatus Status { get; set; }

    /// <summary>The company's ledger mode when it opened (it keeps it to the end).</summary>
    public PosGlMode GlMode { get; set; }

    public string CurrencyCode { get; set; } = "EGP";
    public decimal OpeningFloat { get; set; }

    /// <summary>When the device opened it (its clock) and when the server learned of it.</summary>
    public DateTimeOffset OpenedAt { get; set; }

    public DateTimeOffset OpenSyncedAt { get; set; }
    public bool OpenedOffline { get; set; }
    public DateTimeOffset? ClosedAt { get; set; }
    public DateTimeOffset? CloseSyncedAt { get; set; }
    public DateTimeOffset? FinalizedAt { get; set; }

    /// <summary>The user who closed it (the cashier at the till, or a supervisor who forced it).</summary>
    public Guid? ClosedBy { get; set; }

    public bool Forced { get; set; }

    /// <summary>Items the close declared that the server had not received (JSON array of client ids), while <see cref="PosShiftStatus.Closing"/>.</summary>
    public string? MissingItems { get; set; }

    /// <summary>The close's declared item ids (JSON: receipts and cash movements), to finish it when the last one arrives.</summary>
    public string? DeclaredItems { get; set; }

    /// <summary>The counts the close carried (JSON: method key → counted), kept until it is finalized.</summary>
    public string? DeclaredCounts { get; set; }

    public int VoidedReceipts { get; set; }
    public decimal VoidedAmount { get; set; }
    public decimal CashVariance { get; set; }

    /// <summary>When the "shift left open" alert went out (once per shift).</summary>
    public DateTimeOffset? OpenAlertSentAt { get; set; }

    public string? Flags { get; set; }
    public string? Notes { get; set; }
    public string? CloseNotes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>The count of one tender at a shift's close: expected (from the receipts and movements), counted, variance (posted to cash differences).</summary>
public sealed class ShiftCount : Entity
{
    public Guid ShiftId { get; set; }
    public string MethodKey { get; set; } = "";
    public PosPaymentKind Kind { get; set; }
    public Guid TreasuryAccountId { get; set; }
    public decimal Expected { get; set; }
    public decimal Counted { get; set; }
    public decimal Variance { get; set; }
}

/// <summary>
/// A receipt: POS's register of a sale or a return made at a till (its id is the client's id, which is also the sales document's id). The
/// figures are the posted ones (Sales computed them); the flags say what drifted offline or what a supervisor approved.
/// </summary>
public sealed class Receipt : Entity, IHasTimestamps
{
    public const string EntityType = "pos.receipt";

    public PosReceiptKind Kind { get; set; }
    public string Number { get; set; } = "";

    /// <summary>The number the device printed when the server had to give another one (<see cref="PosFlags.NumberReassigned"/>).</summary>
    public string? DeviceNumber { get; set; }

    public Guid ShiftId { get; set; }
    public Guid DeviceId { get; set; }
    public Guid TerminalId { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid CashierId { get; set; }
    public Guid? CustomerId { get; set; }
    public string? CustomerMobile { get; set; }
    public string? BuyerName { get; set; }
    public string? BuyerTaxNumber { get; set; }

    /// <summary>A return: the sale it returns.</summary>
    public Guid? OriginalReceiptId { get; set; }

    /// <summary>A return: its credit note (posted with the refund).</summary>
    public Guid? CreditNoteId { get; set; }

    public string? CreditNoteNumber { get; set; }
    public DateOnly Date { get; set; }

    /// <summary>When the till made it (its clock); <see cref="IHasTimestamps.CreatedAt"/> is when the server stored it.</summary>
    public DateTimeOffset MadeAt { get; set; }

    public bool Offline { get; set; }
    public string CurrencyCode { get; set; } = "EGP";
    public decimal Gross { get; set; }
    public decimal Discount { get; set; }
    public decimal ManualDiscount { get; set; }
    public decimal? DocumentDiscountPercent { get; set; }
    public decimal Net { get; set; }
    public decimal Tax { get; set; }
    public decimal Total { get; set; }

    /// <summary>What the customer handed over, the change, and what pays the sale (a return: what was refunded).</summary>
    public decimal Tendered { get; set; }

    public decimal Change { get; set; }
    public decimal Paid { get; set; }

    /// <summary>The till's own total (the payable it computed), when it differed from the server's (<see cref="PosFlags.TotalAdjusted"/>).</summary>
    public decimal? DeviceTotal { get; set; }

    public bool JournalDeferred { get; set; }
    public EInvoiceStatus EInvoiceStatus { get; set; }

    /// <summary>Comma-separated <see cref="PosFlags"/>.</summary>
    public string? Flags { get; set; }

    public Guid? OverrideBy { get; set; }
    public string? OverrideKind { get; set; }
    public bool OverrideVerified { get; set; }
    public int VoidedLines { get; set; }
    public decimal VoidedAmount { get; set; }
    public string? Reason { get; set; }
    public List<ReceiptLine> Lines { get; set; } = [];
    public List<ReceiptPayment> Payments { get; set; } = [];
    public List<ReceiptTax> Taxes { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public IReadOnlyList<string> FlagList => (Flags ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries);
}

/// <summary>
/// A receipt line. <see cref="SalesLineId"/> is the sales document's line (a return names it to come back to). Not audited: an immutable copy of the
/// sales line, which is (the receipt itself is audited).
/// </summary>
[NotAudited]
[SetBasedWrites]
public sealed class ReceiptLine : Entity
{
    public Guid ReceiptId { get; set; }
    public int LineNo { get; set; }
    public Guid SalesLineId { get; set; }
    public Guid ItemId { get; set; }
    public Guid UnitId { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public decimal UnitPrice { get; set; }

    /// <summary>The server's current price when the sale was posted (null: none resolved).</summary>
    public decimal? ListPrice { get; set; }

    public decimal RuleDiscountPercent { get; set; }
    public decimal RuleDiscountAmount { get; set; }
    public decimal? ManualDiscountPercent { get; set; }
    public decimal DiscountAmount { get; set; }
    public decimal Net { get; set; }
    public decimal Tax { get; set; }
    public decimal Total { get; set; }
    public bool IsFree { get; set; }
    public string? Barcode { get; set; }

    /// <summary>The weight read from a scale label (or a connected scale, P47).</summary>
    public decimal? ScaleWeight { get; set; }

    /// <summary>A return: the sale's receipt line it returns.</summary>
    public Guid? OriginalLineId { get; set; }

    public bool PriceChanged { get; set; }
}

/// <summary>A tender (a sale) or a refund (a return) of a receipt, by the terminal's payment method (not audited: the receipt and its treasury movement are).</summary>
[NotAudited]
public sealed class ReceiptPayment : Entity
{
    public Guid ReceiptId { get; set; }
    public int LineNo { get; set; }
    public string MethodKey { get; set; } = "";
    public PosPaymentKind Kind { get; set; }
    public Guid TreasuryAccountId { get; set; }
    public decimal Tendered { get; set; }

    /// <summary>What pays the sale (the cash after the change) or what was refunded.</summary>
    public decimal Amount { get; set; }

    public string? Reference { get; set; }
}

/// <summary>A tax code of a receipt (Sales computed it; not audited: a copy of the tax register's rows).</summary>
[NotAudited]
public sealed class ReceiptTax : Entity
{
    public Guid ReceiptId { get; set; }
    public Guid? TaxCodeId { get; set; }
    public string Code { get; set; } = "";
    public decimal Rate { get; set; }
    public decimal BaseAmount { get; set; }
    public decimal TaxAmount { get; set; }
}

/// <summary>A cash in or out during a shift with its reason; posted at once, or at the close when the ledger is summarized per shift.</summary>
public sealed class CashMovement : Entity, IHasTimestamps
{
    public const string EntityType = "pos.cashMovement";

    public string Number { get; set; } = "";
    public Guid ShiftId { get; set; }
    public Guid DeviceId { get; set; }
    public Guid TerminalId { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid CashierId { get; set; }
    public PosCashDirection Direction { get; set; }
    public Guid ReasonId { get; set; }
    public decimal Amount { get; set; }
    public string? Notes { get; set; }
    public DateOnly Date { get; set; }
    public DateTimeOffset MadeAt { get; set; }
    public bool Offline { get; set; }
    public string? Flags { get; set; }
    public Guid? OverrideBy { get; set; }
    public bool OverrideVerified { get; set; }
    public bool Posted { get; set; }
    public DateTimeOffset? PostedAt { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

public enum CashCounterKind
{
    /// <summary>Another cash box or bank (a float top-up from the main box, a deposit to it): a transfer, not a payout of the business.</summary>
    TreasuryAccount,

    /// <summary>A general-ledger account (a small expense paid from the drawer, other income).</summary>
    GlAccount,
}

/// <summary>Why cash goes in or out of a drawer, and where its other side posts.</summary>
public sealed class CashReason : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public const string EntityType = "pos.cashReason";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid CompanyId { get; set; }

    /// <summary>In, Out, or null for both.</summary>
    public PosCashDirection? Direction { get; set; }

    public CashCounterKind CounterKind { get; set; }

    /// <summary>A treasury account id or a GL account id, by <see cref="CounterKind"/>.</summary>
    public Guid CounterAccountId { get; set; }

    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>A user's POS PIN (a supervisor approves at a till with it): PBKDF2-SHA256 with a salt.</summary>
public sealed class PosPin : IHasTimestamps
{
    public Guid UserId { get; set; }

    [AuditMask]
    public string Hash { get; set; } = "";

    [AuditMask]
    public string Salt { get; set; } = "";

    public int FailedAttempts { get; set; }
    public DateTimeOffset? LockedUntil { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>The sync log: one row per client id, the hash of its content and its outcome (an accepted item's result is replayed on a resend).</summary>
[NotAudited]
public sealed class SyncRecord
{
    public Guid ClientId { get; set; }
    public PosSyncKind Kind { get; set; }
    public Guid DeviceId { get; set; }
    public Guid? ShiftId { get; set; }
    public string Hash { get; set; } = "";
    public PosItemStatus Status { get; set; }
    public string? Code { get; set; }
    public string? Result { get; set; }
    public int Attempts { get; set; }
    public bool Offline { get; set; }
    public DateTimeOffset FirstReceivedAt { get; set; }
    public DateTimeOffset LastReceivedAt { get; set; }
    public Guid? ReceivedBy { get; set; }
}

/// <summary>An item a receipt took below zero in its warehouse (SPEC §3: "بيظهر في تقرير فروقات بعد المزامنة").</summary>
[NotAudited]
public sealed class NegativeStockEvent : Entity
{
    public Guid ReceiptId { get; set; }
    public string ReceiptNumber { get; set; } = "";
    public Guid ShiftId { get; set; }
    public Guid DeviceId { get; set; }
    public Guid TerminalId { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid ItemId { get; set; }

    /// <summary>The receipt's quantity of the item (base units), the warehouse's stock right after it, and the part that was not there.</summary>
    public decimal Quantity { get; set; }

    public decimal OnHandAfter { get; set; }
    public decimal ShortQuantity { get; set; }
    public bool Offline { get; set; }
    public DateOnly Date { get; set; }
    public DateTimeOffset MadeAt { get; set; }
    public DateTimeOffset SyncedAt { get; set; }
}
