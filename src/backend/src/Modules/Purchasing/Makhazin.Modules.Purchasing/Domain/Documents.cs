using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Purchasing.Domain;

// ------------------------------------------------------------------------------------------------
// The P3 documents of purchasing (ADR 0013). Lines that implement IDocumentLine are frozen with their posted document (P3's
// PostedDocumentGuard); what changes after posting (RFQ answers, order closures, bill holds) lives in rows of its own.
// ------------------------------------------------------------------------------------------------

public enum RequestOrigin
{
    Manual,

    /// <summary>A replenishment suggestion (P10 min / max).</summary>
    Replenishment,

    /// <summary>Raised by another module through <see cref="IPurchaseRequests"/>.</summary>
    Module,
}

/// <summary>A purchase request (طلب شراء داخلي): from any department; released (posted) after its approval; copied into RFQs and orders.</summary>
public sealed class PurchaseRequest : Document
{
    public Guid? RequesterId { get; set; }

    /// <summary>The requesting department as a cost center (P5 dimension).</summary>
    public Guid? CostCenterId { get; set; }

    public Guid? WarehouseId { get; set; }
    public DateOnly? NeededBy { get; set; }
    public RequestOrigin Origin { get; set; }
    public string? Description { get; set; }
    public string? SourceType { get; set; }
    public Guid? SourceId { get; set; }
    public decimal TotalQuantity { get; set; }

    /// <summary>Quantity × estimated price, in base currency, for approval rules (a purchase price: sensitive).</summary>
    public decimal EstimatedAmount { get; set; }

    public List<PurchaseRequestLine> Lines { get; set; } = [];
}

public sealed class PurchaseRequestLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }

    /// <summary>Null: a free-text line (a service or an item not in the catalogue), bought as an expense.</summary>
    public Guid? ItemId { get; set; }

    public string? Description { get; set; }
    public Guid? UnitId { get; set; }
    public decimal Quantity { get; set; }

    /// <summary>In the item's base unit; the quantity itself for a free-text line.</summary>
    public decimal BaseQuantity { get; set; }

    public Guid? SuggestedVendorId { get; set; }
    public Guid? WarehouseId { get; set; }
    public DateOnly? NeededBy { get; set; }
    public decimal? EstimatedUnitPrice { get; set; }
    public Guid? SuggestionId { get; set; }
}

public enum RfqVendorStatus
{
    Invited,
    Sent,
    Responded,
    Declined,
    Awarded,
}

/// <summary>A request for quotation (طلب عروض أسعار): lines asked of several vendors. Released (posted) to send it; quotes are recorded after.</summary>
public sealed class Rfq : Document
{
    public string? Description { get; set; }
    public DateOnly? ResponseDueDate { get; set; }
    public Guid? RequestId { get; set; }
    public decimal TotalQuantity { get; set; }
    public List<RfqLine> Lines { get; set; } = [];
}

public sealed class RfqLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid? ItemId { get; set; }
    public string? Description { get; set; }
    public Guid? UnitId { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public DateOnly? NeededBy { get; set; }
    public Guid? WarehouseId { get; set; }
    public Guid? RequestLineId { get; set; }
}

/// <summary>A vendor invited to an RFQ, with its answer's terms. Not frozen with the RFQ: answers come after it is released.</summary>
public sealed class RfqVendor : Entity, IHasTimestamps
{
    public Guid RfqId { get; set; }
    public Guid PartnerId { get; set; }
    public string? Email { get; set; }
    public RfqVendorStatus Status { get; set; }
    public DateTimeOffset? SentAt { get; set; }
    public DateTimeOffset? RespondedAt { get; set; }
    public string? CurrencyCode { get; set; }
    public Guid? PaymentTermId { get; set; }

    /// <summary>The days of credit the vendor gives (the comparison favours longer terms).</summary>
    public int PaymentDays { get; set; }

    public int? LeadTimeDays { get; set; }
    public DateOnly? ValidUntil { get; set; }
    public string? Notes { get; set; }

    /// <summary>buyer or portal (P23).</summary>
    public string Source { get; set; } = "buyer";

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>A vendor's price for one RFQ line (in the vendor's answer currency, per the line's unit).</summary>
public sealed class RfqQuote : Entity
{
    public Guid RfqId { get; set; }
    public Guid RfqVendorId { get; set; }
    public Guid RfqLineId { get; set; }
    public decimal UnitPrice { get; set; }
    public string CurrencyCode { get; set; } = "";
    public int? LeadTimeDays { get; set; }
    public decimal? MinQuantity { get; set; }
    public DateOnly? ValidUntil { get; set; }
    public string? Notes { get; set; }
    public decimal AwardedQuantity { get; set; }
    public Guid? OrderId { get; set; }
}

/// <summary>Where an order line's price came from.</summary>
public enum PriceSource
{
    Manual,
    PriceList,
    LastPrice,
    Rfq,
    Request,
}

/// <summary>
/// A purchase order (أمر شراء), in the vendor's currency. Submitted for approval (P3 rules on <c>amountBase</c>), released by posting
/// (numbered, expected receipts registered). A released order is changed by a revision: a new document with the same number and an
/// <c>-R{n}</c> suffix, approved again; posting it supersedes the old one (ADR 0013).
/// </summary>
public sealed class PurchaseOrder : Document
{
    public Guid VendorId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public Guid? WarehouseId { get; set; }
    public Guid? PaymentTermId { get; set; }
    public DateOnly? ExpectedDate { get; set; }
    public string? VendorReference { get; set; }
    public bool PricesIncludeTax { get; set; }
    public string? Description { get; set; }
    public Guid? RequestId { get; set; }
    public Guid? RfqId { get; set; }

    /// <summary>0 for the first version; each revision adds one.</summary>
    public int Revision { get; set; }

    /// <summary>The first version's id: receipts, bills and expected receipts count against it across revisions.</summary>
    public Guid RootOrderId { get; set; }

    public Guid? RevisionOfId { get; set; }
    public decimal NetTotal { get; set; }
    public decimal TaxTotal { get; set; }
    public decimal WithholdingTotal { get; set; }
    public decimal Total { get; set; }

    /// <summary>The total in base currency at the order's rate (approval rules and limits compare it).</summary>
    public decimal TotalBase { get; set; }

    public List<PurchaseOrderLine> Lines { get; set; } = [];
}

public sealed class PurchaseOrderLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }

    /// <summary>The line's id in the first version: progress (received, billed, closed) is counted on it.</summary>
    public Guid RootLineId { get; set; }

    public Guid? ItemId { get; set; }
    public string? Description { get; set; }

    /// <summary>The expense account of a free-text line (null: the item group's purchase expense, or the purpose default).</summary>
    public Guid? AccountId { get; set; }

    public Guid? UnitId { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public decimal UnitPrice { get; set; }
    public decimal? DiscountPercent { get; set; }

    /// <summary>The line's net amount before tax, in the order currency.</summary>
    public decimal NetAmount { get; set; }

    public decimal TaxAmount { get; set; }
    public decimal WithholdingAmount { get; set; }
    public Guid? TaxCategoryId { get; set; }

    /// <summary>Codes chosen on the line (comma separated), or null for the item's category.</summary>
    public string? TaxCodeIds { get; set; }

    public Guid? WithholdingTaxCodeId { get; set; }
    public bool NoWithholding { get; set; }
    public Guid? WarehouseId { get; set; }
    public DateOnly? ExpectedDate { get; set; }

    /// <summary>A stockable item: received into stock against GRNI. Other lines (services, consumables, free text) are expensed on the bill.</summary>
    public bool IsStock { get; set; }

    public PriceSource PriceSource { get; set; }
    public Guid? RequestLineId { get; set; }
    public Guid? RfqLineId { get; set; }
    public Guid? RfqQuoteId { get; set; }
    public Guid? CostCenterId { get; set; }
    public Guid? ProjectId { get; set; }

    /// <summary>The net unit price in the order currency (after the line discount), as receipts value the line.</summary>
    public decimal NetUnitPrice => Quantity == 0 ? 0 : NetAmount / Quantity;
}

/// <summary>A released order line closed short (nothing more expected): its expected receipt is released.</summary>
public sealed class OrderLineClosure : Entity, IHasTimestamps
{
    public Guid RootOrderId { get; set; }
    public Guid RootLineId { get; set; }
    public decimal ClosedBaseQuantity { get; set; }
    public string? Reason { get; set; }

    /// <summary>Closed by a receipt within the under-delivery tolerance, not by a user.</summary>
    public bool Automatic { get; set; }

    /// <summary>The receipt that closed it automatically (its cancellation removes the closure).</summary>
    public Guid? ReceiptId { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>A vendor's confirmation of an order with its delivery date (P23 portal, or entered by the buyer).</summary>
public sealed class OrderVendorConfirmation : Entity, IHasTimestamps
{
    public Guid RootOrderId { get; set; }
    public Guid OrderId { get; set; }
    public DateOnly ConfirmedDeliveryDate { get; set; }
    public string? VendorReference { get; set; }
    public string? Notes { get; set; }
    public string Source { get; set; } = "buyer";
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>
/// A goods receipt (إذن استلام, GRN) of one order. Stock lines run through the warehouse's inbound flow: one step posts with the receipt;
/// two or three steps start a flow whose completion posts the receipt with the quantities, batches and serials really received.
/// Inventory is debited against GRNI at the order's net price in base currency (the receipt's rate).
/// </summary>
public sealed class GoodsReceipt : Document
{
    public Guid VendorId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public Guid OrderId { get; set; }
    public Guid RootOrderId { get; set; }
    public Guid WarehouseId { get; set; }
    public string? VendorDeliveryNote { get; set; }
    public string? Description { get; set; }

    /// <summary>The inbound flow of the stock lines (P10), once started.</summary>
    public Guid? FlowId { get; set; }

    public int FlowSteps { get; set; } = 1;
    public decimal TotalQuantity { get; set; }

    /// <summary>The GRNI credited, in base currency (a cost: sensitive).</summary>
    public decimal TotalValueBase { get; set; }

    public List<GoodsReceiptLine> Lines { get; set; } = [];
    public List<ReceiptLot> Lots { get; set; } = [];
}

[SetBasedWrites]
public sealed class GoodsReceiptLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid OrderLineId { get; set; }
    public Guid OrderRootLineId { get; set; }
    public Guid? ItemId { get; set; }
    public string? Description { get; set; }
    public Guid? UnitId { get; set; }
    public bool IsStock { get; set; }

    /// <summary>Received, in the line's unit (for a flow: what its receive steps brought in).</summary>
    public decimal Quantity { get; set; }

    public decimal BaseQuantity { get; set; }

    /// <summary>Rejected at inspection (moved to the Damaged location; still received, to be returned to the vendor).</summary>
    public decimal RejectedBaseQuantity { get; set; }

    /// <summary>The order's net unit price in the order currency (purchase price: sensitive).</summary>
    public decimal UnitPrice { get; set; }

    /// <summary>Base currency per line unit (the cost the stock is received at).</summary>
    public decimal UnitCostBase { get; set; }

    /// <summary>The value received, in base currency: the GRNI credit of the line.</summary>
    public decimal ValueBase { get; set; }

    /// <summary>Put away to this bin (null: the default location).</summary>
    public Guid? LocationId { get; set; }

    /// <summary>The order line's expected date, kept for the on-time rating.</summary>
    public DateOnly? ExpectedDate { get; set; }

    public Guid? AccountId { get; set; }
    public Guid? CostCenterId { get; set; }
}

/// <summary>A batch (with its dates) or the serials of a receipt line. Set on the draft for one step; rewritten from the flow's receive steps otherwise.</summary>
[SetBasedWrites]
public sealed class ReceiptLot : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public Guid LineId { get; set; }
    public string? BatchNumber { get; set; }
    public DateOnly? ProductionDate { get; set; }
    public DateOnly? ExpiryDate { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public string? SerialNumbers { get; set; }

    public IReadOnlyList<string> Serials => (SerialNumbers ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

public enum BillLineKind
{
    /// <summary>Copied from a receipt line: GRNI cleared at the receipt's value, the price difference to the stock (or COGS).</summary>
    Receipt,

    /// <summary>Copied from an order line without a receipt (a service, or goods billed before they arrive).</summary>
    Order,

    /// <summary>An expense line (account, or a service item) with no order.</summary>
    Expense,
}

public enum MatchStatus
{
    /// <summary>An expense bill: nothing to match.</summary>
    NotApplicable,

    Matched,

    /// <summary>A difference above the tolerances: the bill was put on payment hold.</summary>
    Exceptions,
}

/// <summary>
/// A vendor bill (فاتورة مورد): copied from receipts or an order, or an expense bill. Posting: GRNI (receipt value) and the price difference to
/// the stock, or the expense, plus input VAT, against the vendor (less withholding). The three-way match may put it on payment hold.
/// </summary>
public sealed class VendorBill : Document
{
    public Guid VendorId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public string VendorInvoiceNumber { get; set; } = "";
    public DateOnly VendorInvoiceDate { get; set; }
    public DateOnly? DueDate { get; set; }
    public Guid? PaymentTermId { get; set; }
    public bool PricesIncludeTax { get; set; }
    public Guid? OrderId { get; set; }
    public string? Description { get; set; }
    public decimal NetTotal { get; set; }
    public decimal TaxTotal { get; set; }
    public decimal NonRecoverableTax { get; set; }
    public decimal WithholdingTotal { get; set; }
    public decimal Total { get; set; }

    /// <summary>Total − withholding: what the vendor is owed.</summary>
    public decimal Payable { get; set; }

    public decimal TotalBase { get; set; }
    public MatchStatus MatchStatus { get; set; }
    public List<VendorBillLine> Lines { get; set; } = [];
}

[SetBasedWrites]
public sealed class VendorBillLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public BillLineKind Kind { get; set; }
    public Guid? ItemId { get; set; }
    public string? Description { get; set; }
    public Guid? AccountId { get; set; }
    public Guid? ReceiptId { get; set; }
    public Guid? ReceiptLineId { get; set; }
    public Guid? OrderId { get; set; }
    public Guid? OrderLineId { get; set; }
    public Guid? OrderRootLineId { get; set; }
    public Guid? UnitId { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public decimal UnitPrice { get; set; }
    public decimal? DiscountPercent { get; set; }
    public decimal NetAmount { get; set; }
    public decimal TaxAmount { get; set; }
    public decimal NonRecoverableTax { get; set; }
    public decimal WithholdingAmount { get; set; }
    public Guid? TaxCategoryId { get; set; }
    public string? TaxCodeIds { get; set; }
    public Guid? WithholdingTaxCodeId { get; set; }
    public bool NoWithholding { get; set; }
    public Guid? CostCenterId { get; set; }
    public Guid? ProjectId { get; set; }
    public bool IsStock { get; set; }

    // Posting results (base currency).
    /// <summary>The base quantity matched to the receipt line (the rest, if any, was billed before it arrived).</summary>
    public decimal MatchedBaseQuantity { get; set; }

    /// <summary>The line's net plus its non-recoverable tax, in base currency.</summary>
    public decimal NetBase { get; set; }

    /// <summary>The receipt value cleared from GRNI.</summary>
    public decimal GrniBase { get; set; }

    /// <summary>Bill value − receipt value, posted to the stock (and COGS for what was sold) as a late cost.</summary>
    public decimal PriceDifferenceBase { get; set; }

    /// <summary>The part of the difference that comes from the rates (receipt rate vs bill rate).</summary>
    public decimal FxDifferenceBase { get; set; }

    /// <summary>Billed beyond what was received: debited to GRNI at the bill's value until the goods arrive.</summary>
    public decimal ExcessBase { get; set; }
}

public enum MatchExceptionKind
{
    /// <summary>Billed more than received (or ordered, for lines that are not received).</summary>
    Quantity,

    /// <summary>The bill's price is above the order's.</summary>
    Price,
}

/// <summary>A difference the three-way match found on a bill line above the tolerances.</summary>
public sealed class BillMatchException : Entity
{
    public Guid BillId { get; set; }
    public Guid BillLineId { get; set; }
    public MatchExceptionKind Kind { get; set; }
    public decimal Expected { get; set; }
    public decimal Actual { get; set; }
    public decimal DifferencePercent { get; set; }
    public decimal DifferenceBase { get; set; }
    public decimal TolerancePercent { get; set; }
    public decimal ToleranceAmount { get; set; }
}

public enum HoldStatus
{
    Active,
    Released,

    /// <summary>Resolved by a debit note for the difference.</summary>
    Resolved,
}

/// <summary>A bill's payment hold (the partner subledger refuses to settle it while active). Released with a reason, or resolved by a debit note.</summary>
public sealed class BillHold : Entity, IHasTimestamps
{
    public Guid BillId { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid VendorId { get; set; }
    public string Reason { get; set; } = "";
    public HoldStatus Status { get; set; }
    public DateTimeOffset PlacedAt { get; set; }
    public DateTimeOffset? ReleasedAt { get; set; }
    public Guid? ReleasedBy { get; set; }
    public string? ReleaseReason { get; set; }
    public Guid? DebitNoteId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>
/// A purchase return (مرتجع مشتريات) of goods of one receipt, at their receipt cost (fixed application to the receipt's entries) through a
/// one-step outbound flow: GRNI against Inventory. The part already billed gets a debit note draft for the vendor.
/// </summary>
public sealed class PurchaseReturn : Document
{
    public Guid VendorId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public Guid ReceiptId { get; set; }
    public Guid WarehouseId { get; set; }
    public string? Reason { get; set; }
    public Guid? FlowId { get; set; }

    /// <summary>The debit note draft made for the billed part, when posted.</summary>
    public Guid? DebitNoteId { get; set; }

    public decimal TotalQuantity { get; set; }
    public decimal TotalCostBase { get; set; }
    public List<PurchaseReturnLine> Lines { get; set; } = [];
}

public sealed class PurchaseReturnLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid ReceiptLineId { get; set; }
    public Guid ItemId { get; set; }
    public Guid UnitId { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public string? BatchNumber { get; set; }
    public string? SerialNumbers { get; set; }
    public string? Description { get; set; }

    /// <summary>The receipt's unit price (order currency; sensitive).</summary>
    public decimal UnitPrice { get; set; }

    /// <summary>The cost the goods left at (base currency), from the receipt's entries.</summary>
    public decimal CostBase { get; set; }

    /// <summary>Returned of what was not billed yet: it lowers GRNI (no debit note).</summary>
    public decimal UnbilledBaseQuantity { get; set; }

    /// <summary>Returned of what was billed: the debit note credits it.</summary>
    public decimal BilledBaseQuantity { get; set; }

    /// <summary>The cost of the unbilled part: what the return took out of GRNI for goods never billed.</summary>
    public decimal UnbilledCostBase { get; set; }

    public IReadOnlyList<string> Serials => (SerialNumbers ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

public enum DebitNoteLineKind
{
    /// <summary>Goods returned after they were billed: GRNI is credited at their cost, the bill price difference to the price variance.</summary>
    Return,

    /// <summary>A lower price on a bill line: a negative late cost on the receipt (stock and COGS), or the expense account.</summary>
    PriceDifference,

    /// <summary>Any other credit to a general-ledger account.</summary>
    Account,
}

/// <summary>A vendor debit note (إشعار خصم): what the vendor owes back (a return, a price difference), input VAT reversed.</summary>
public sealed class DebitNote : Document
{
    public Guid VendorId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public Guid? BillId { get; set; }
    public Guid? ReturnId { get; set; }

    /// <summary>The vendor's credit note number.</summary>
    public string? VendorReference { get; set; }

    public string? Reason { get; set; }
    public decimal NetTotal { get; set; }
    public decimal TaxTotal { get; set; }
    public decimal WithholdingTotal { get; set; }
    public decimal Total { get; set; }
    public decimal Payable { get; set; }
    public decimal TotalBase { get; set; }
    public List<DebitNoteLine> Lines { get; set; } = [];
}

public sealed class DebitNoteLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public DebitNoteLineKind Kind { get; set; }
    public Guid? BillLineId { get; set; }
    public Guid? ReturnLineId { get; set; }
    public Guid? ReceiptLineId { get; set; }
    public Guid? ItemId { get; set; }
    public Guid? AccountId { get; set; }
    public string? Description { get; set; }
    public decimal Quantity { get; set; }
    public decimal UnitPrice { get; set; }
    public decimal NetAmount { get; set; }
    public decimal TaxAmount { get; set; }
    public decimal WithholdingAmount { get; set; }
    public Guid? TaxCategoryId { get; set; }
    public string? TaxCodeIds { get; set; }
    public Guid? WithholdingTaxCodeId { get; set; }
    public bool NoWithholding { get; set; }

    /// <summary>A return line: the cost the goods left at, credited to GRNI.</summary>
    public decimal CostBase { get; set; }

    public Guid? CostCenterId { get; set; }
}

public enum ChargeKind
{
    Freight,
    Customs,
    Insurance,
    Other,
}

/// <summary>
/// A landed cost (تكاليف الشحن): a freight, customs or insurance bill of any vendor, with its own taxes, allocated to receipt lines. Posting: the
/// allocated amounts as late costs (Inventory for what is still in stock, COGS for what was sold) and input VAT, against the vendor.
/// </summary>
public sealed class LandedCost : Document
{
    public Guid VendorId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public string VendorInvoiceNumber { get; set; } = "";
    public DateOnly VendorInvoiceDate { get; set; }
    public Guid? PaymentTermId { get; set; }
    public AllocationMethod Method { get; set; }
    public string? Description { get; set; }
    public string? SourceType { get; set; }
    public Guid? SourceId { get; set; }
    public decimal NetTotal { get; set; }
    public decimal TaxTotal { get; set; }
    public decimal NonRecoverableTax { get; set; }
    public decimal WithholdingTotal { get; set; }
    public decimal Total { get; set; }
    public decimal Payable { get; set; }
    public decimal TotalBase { get; set; }

    /// <summary>What was allocated to the receipt lines, in base currency (the charges' net plus non-recoverable taxes).</summary>
    public decimal AllocatedBase { get; set; }

    public List<LandedCostCharge> Charges { get; set; } = [];
    public List<LandedCostTarget> Targets { get; set; } = [];
}

public sealed class LandedCostCharge : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public ChargeKind Kind { get; set; }
    public string Description { get; set; } = "";
    public decimal Amount { get; set; }
    public Guid? TaxCategoryId { get; set; }
    public string? TaxCodeIds { get; set; }
    public bool NoWithholding { get; set; }
    public decimal TaxAmount { get; set; }
    public decimal NonRecoverableTax { get; set; }
    public decimal WithholdingAmount { get; set; }
}

public sealed class LandedCostTarget : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid ReceiptId { get; set; }
    public Guid ReceiptLineId { get; set; }
    public Guid ItemId { get; set; }
    public decimal BaseQuantity { get; set; }
    public decimal ValueBase { get; set; }
    public decimal Weight { get; set; }
    public decimal Volume { get; set; }
    public decimal? ManualAmount { get; set; }
    public decimal AllocatedBase { get; set; }
}

public static class DocumentLines
{
    public static string? Codes(IReadOnlyList<Guid>? ids) => ids is { Count: > 0 } ? string.Join(',', ids.Distinct()) : null;

    public static IReadOnlyList<Guid>? Codes(string? text) =>
        string.IsNullOrWhiteSpace(text) ? null : text.Split(',', StringSplitOptions.RemoveEmptyEntries).Select(Guid.Parse).ToList();

    public static IReadOnlyList<string> Split(string? text) => (text ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}
