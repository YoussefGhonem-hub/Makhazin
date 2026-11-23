using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Sales.Domain;

// ------------------------------------------------------------------------------------------------
// The P3 documents of sales (ADR 0014). Lines implementing IDocumentLine freeze with their posted document; what changes after posting
// (a quotation's answer, order closures, an e-invoice's status) lives in rows of its own.
// ------------------------------------------------------------------------------------------------

/// <summary>Where a document stands against the customer's credit limit, decided when it was submitted (or posted in one step).</summary>
public enum CreditStatus
{
    /// <summary>Not checked (a quotation, an invoice of an order, a draft).</summary>
    NotChecked,

    Ok,

    /// <summary>Exceeded and sent for approval: once approved it may be released.</summary>
    ApprovalRequired,

    /// <summary>Exceeded, passed by a user holding <c>sensitive.exceedCreditLimit</c> (audited).</summary>
    Overridden,
}

/// <summary>The priced documents (quotation, order, invoice): the customer, the pricing defaults, the discounts and the exceptions found.</summary>
public abstract class PricedDocument : Document
{
    /// <summary>Null only for a walk-in POS sale paid in full.</summary>
    public Guid? CustomerId { get; set; }

    public Guid? PartnerGroupId { get; set; }
    public Guid? SalesRepId { get; set; }
    public Guid? PriceListId { get; set; }
    public Guid? PaymentTermId { get; set; }
    public Guid? WarehouseId { get; set; }
    public bool PricesIncludeTax { get; set; }

    /// <summary>A manual discount on the whole document, in percent (spread over the lines before tax).</summary>
    public decimal? DocumentDiscountPercent { get; set; }

    /// <summary>The customer's own reference (its purchase order number): searchable.</summary>
    public string? CustomerReference { get; set; }

    public string? Description { get; set; }

    /// <summary>Quantity × list price before any discount.</summary>
    public decimal GrossTotal { get; set; }

    public decimal DiscountTotal { get; set; }
    public decimal NetTotal { get; set; }
    public decimal TaxTotal { get; set; }
    public decimal WithholdingTotal { get; set; }

    /// <summary>Net + taxes: what the customer owes before withholding.</summary>
    public decimal Total { get; set; }

    /// <summary>Total − withholding: what the customer pays.</summary>
    public decimal Payable { get; set; }

    /// <summary>The total in base currency at the document's rate (approval rules, limits and the credit check compare it).</summary>
    public decimal TotalBase { get; set; }

    /// <summary>The largest manual discount of a line (line and document discounts together), in percent.</summary>
    public decimal MaxManualDiscountPercent { get; set; }

    /// <summary>A manual discount above the limit of the user who last saved or submitted it, without <c>sensitive.discountAboveLimit</c>.</summary>
    public bool DiscountAboveLimit { get; set; }

    /// <summary>A line sells below its minimum price, and the user lacks <c>sensitive.sellBelowMinimum</c>.</summary>
    public bool BelowMinimum { get; set; }

    /// <summary>
    /// The document must be approved whatever the tenant's amount rules say (a discount above the limit, a price below the minimum or a credit
    /// limit exceeded, with the company's action set to approval): the store gives the fact <c>approvalRequired</c>.
    /// </summary>
    public bool ApprovalRequired { get; set; }

    public CreditStatus CreditStatus { get; set; }
    public decimal? CreditExposureBase { get; set; }
    public decimal? CreditLimitBase { get; set; }
    public int CreditOverdueDays { get; set; }
}

/// <summary>A priced line: item (or free text), unit, quantity, the price and where it came from, rule and manual discounts, taxes and the values.</summary>
public abstract class PricedLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }

    /// <summary>Null: a free-text service line (sold to the item group's sales account, or the default).</summary>
    public Guid? ItemId { get; set; }

    public string? Description { get; set; }
    public Guid? UnitId { get; set; }
    public decimal Quantity { get; set; }

    /// <summary>In the item's base unit (the quantity itself for a free-text line).</summary>
    public decimal BaseQuantity { get; set; }

    /// <summary>The price per unit (in the document's price basis).</summary>
    public decimal UnitPrice { get; set; }

    /// <summary>The price the resolution gave (null: none): a different price needs <c>sensitive.editPrice</c>.</summary>
    public decimal? ListPrice { get; set; }

    public PriceSource PriceSource { get; set; }
    public Guid? PriceListId { get; set; }
    public decimal? MinimumPrice { get; set; }

    /// <summary>The discount rules' percentages compounded, and their amount per unit (after the percentage).</summary>
    public decimal RuleDiscountPercent { get; set; }

    public decimal RuleDiscountAmount { get; set; }

    /// <summary>The rules applied (comma separated ids).</summary>
    public string? DiscountRuleIds { get; set; }

    /// <summary>The manual line discount in percent (the user's limit applies to it with the document's).</summary>
    public decimal? DiscountPercent { get; set; }

    /// <summary>A free line of a quantity deal (a 100% discount), made from the line <see cref="FreeOfLineId"/> by <see cref="FreeRuleId"/>.</summary>
    public bool IsFree { get; set; }

    public Guid? FreeOfLineId { get; set; }
    public Guid? FreeRuleId { get; set; }
    public Guid? TaxCategoryId { get; set; }

    /// <summary>Codes chosen on the line (comma separated), or null for the item's category.</summary>
    public string? TaxCodeIds { get; set; }

    public bool IsStock { get; set; }
    public Guid? WarehouseId { get; set; }
    public Guid? CostCenterId { get; set; }

    /// <summary>The line's discounts (rules, manual and its share of the document's), the net amount before tax and the taxes, in the document currency.</summary>
    public decimal DiscountAmount { get; set; }

    public decimal NetAmount { get; set; }
    public decimal TaxAmount { get; set; }
    public decimal WithholdingAmount { get; set; }
    public decimal LineTotal { get; set; }

    /// <summary>The tax engine's line values at the authority's precision (ETA: 5 decimals): what an e-invoice sends.</summary>
    public decimal EtaSalesTotal { get; set; }

    public decimal EtaDiscount { get; set; }
    public decimal EtaNetTotal { get; set; }
    public decimal EtaTotal { get; set; }

    /// <summary>The price the customer really pays per unit is below <see cref="MinimumPrice"/>.</summary>
    public bool BelowMinimum { get; set; }

    /// <summary>The manual discount of the line with the document's (the user's discount limit compares it).</summary>
    public decimal ManualDiscountPercent { get; set; }
}

/// <summary>A quotation (عرض سعر): valid until a date; released (posted) to send it; answered by the customer; revised; copied into orders.</summary>
public sealed class SalesQuotation : PricedDocument
{
    public DateOnly ValidUntil { get; set; }

    /// <summary>0 for the first version; each revision adds one (number <c>-R{n}</c>).</summary>
    public int Revision { get; set; }

    public Guid RootQuotationId { get; set; }
    public Guid? RevisionOfId { get; set; }
    public List<QuotationLine> Lines { get; set; } = [];
}

public sealed class QuotationLine : PricedLine
{
}

/// <summary>A customer's answer to a released quotation: through the share link (name, time, address) or recorded by a user.</summary>
public sealed class QuotationResponse : Entity, IHasTimestamps
{
    public Guid QuotationId { get; set; }
    public bool Accepted { get; set; }
    public string Name { get; set; } = "";
    public string? Comment { get; set; }
    public string? IpAddress { get; set; }
    public string? UserAgent { get; set; }
    public DateTimeOffset RespondedAt { get; set; }
    public Guid? ShareLinkId { get; set; }

    /// <summary><c>link</c> (the customer's share link) or <c>user</c> (recorded by the salesperson).</summary>
    public string Source { get; set; } = "link";

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>A sales order (أمر بيع): credit-checked, approved when needed, released (posted) to reserve its stock lines; delivered and invoiced.</summary>
public sealed class SalesOrder : PricedDocument
{
    public Guid? QuotationId { get; set; }
    public DateOnly? ExpectedDate { get; set; }
    public List<SalesOrderLine> Lines { get; set; } = [];
}

public sealed class SalesOrderLine : PricedLine
{
    public Guid? QuotationLineId { get; set; }
    public DateOnly? ExpectedDate { get; set; }

    /// <summary>The per-unit total in base currency (credit exposure of what is not invoiced yet).</summary>
    public decimal UnitTotalBase => BaseQuantity == 0 ? 0 : LineTotal / BaseQuantity;
}

/// <summary>A released order line closed short (nothing more will be delivered or invoiced): its reservation is released.</summary>
public sealed class OrderLineClosure : Entity, IHasTimestamps
{
    public Guid OrderId { get; set; }
    public Guid OrderLineId { get; set; }
    public decimal ClosedBaseQuantity { get; set; }
    public string? Reason { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>
/// A delivery (إذن تسليم) of an order's lines from one warehouse, through its outbound flow (P10): one step posts with the delivery; two or three
/// steps (pick, pack, ship) post it when the flow completes. COGS against Inventory at the issue cost; FEFO batches; serials. No prices.
/// </summary>
public sealed class Delivery : Document
{
    public Guid CustomerId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public Guid? SalesRepId { get; set; }
    public Guid OrderId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid? FlowId { get; set; }
    public int FlowSteps { get; set; } = 1;
    public string? ShippingAddress { get; set; }
    public string? Carrier { get; set; }
    public string? Description { get; set; }
    public decimal TotalQuantity { get; set; }

    /// <summary>The cost of the goods delivered, in base currency (a cost: sensitive).</summary>
    public decimal TotalCostBase { get; set; }

    public List<DeliveryLine> Lines { get; set; } = [];
    public List<DeliveryLot> Lots { get; set; } = [];
}

[SetBasedWrites]
public sealed class DeliveryLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid OrderLineId { get; set; }
    public Guid ItemId { get; set; }
    public Guid? UnitId { get; set; }
    public string? Description { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }

    /// <summary>A batch chosen by hand (checked against FEFO; null: FEFO picks).</summary>
    public string? BatchNumber { get; set; }

    /// <summary>Serials chosen (newline separated; null: the oldest in stock).</summary>
    public string? SerialNumbers { get; set; }

    public Guid? LocationId { get; set; }

    /// <summary>The issue cost in base currency, as the flow shipped it.</summary>
    public decimal CostBase { get; set; }

    public IReadOnlyList<string> Serials => (SerialNumbers ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

/// <summary>What left for a line: a batch with its expiry, or serials, with the quantity and cost (written from the flow's ship step).</summary>
[SetBasedWrites]
public sealed class DeliveryLot : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public Guid LineId { get; set; }
    public string? BatchNumber { get; set; }
    public DateOnly? ExpiryDate { get; set; }
    public string? SerialNumbers { get; set; }
    public decimal BaseQuantity { get; set; }
    public decimal CostBase { get; set; }
}

/// <summary>Which invoice a row is.</summary>
public enum InvoiceKind
{
    /// <summary>From deliveries or an order (or typed): no stock of its own.</summary>
    Standard,

    /// <summary>Sale and delivery in one step (فاتورة مباشرة): its stock lines leave through a one-step flow with the invoice.</summary>
    Direct,

    /// <summary>A POS sale (P13): direct, numbered per device, idempotent by its client id.</summary>
    Pos,
}

/// <summary>
/// A sales invoice (فاتورة بيع, also <c>sa.posSale</c>): Customer against Sales and Output VAT (and Customer against Cash for what is paid on the
/// spot); due date from the payment terms; the e-invoice status in <see cref="EInvoiceState"/>; the outbox event on posting.
/// </summary>
public sealed class SalesInvoice : PricedDocument
{
    public InvoiceKind Kind { get; set; }
    public Guid? OrderId { get; set; }
    public DateOnly? DueDate { get; set; }
    public Guid? FlowId { get; set; }

    /// <summary>Invoice (B2B tax invoice) or SimplifiedInvoice (B2C, e-receipt).</summary>
    public TaxDocumentKind TaxKind { get; set; } = TaxDocumentKind.Invoice;

    /// <summary>A walk-in buyer's name and tax number (a POS sale without a customer).</summary>
    public string? BuyerName { get; set; }

    public string? BuyerTaxNumber { get; set; }

    /// <summary>When it was issued (ZATCA prints it and puts it in the QR code).</summary>
    public DateTimeOffset? IssuedAt { get; set; }

    /// <summary>POS: the device's id and its own receipt number (the document's id is the client's id).</summary>
    public string? DeviceId { get; set; }

    public string? ClientReference { get; set; }

    /// <summary>POS: the P13 shift the sale was made in.</summary>
    public Guid? PosShiftId { get; set; }

    /// <summary>
    /// POS, ledger summarized per shift: the sales entry, tax-register rows and cash movements wait for the shift summary
    /// (<c>IPosSales.PostSummaryAsync</c>); the goods and their COGS left with the sale.
    /// </summary>
    public bool JournalDeferred { get; set; }

    /// <summary>POS: the journal step of the shift summary that carries the sale (<c>sales:yyyyMMdd</c>), once posted.</summary>
    public string? SummaryStep { get; set; }

    /// <summary>Paid on the spot (document currency).</summary>
    public decimal PaidAmount { get; set; }

    /// <summary>The cost of the goods sold, in base currency (margin: sensitive).</summary>
    public decimal CostTotalBase { get; set; }

    /// <summary>The tax engine's result at posting (JSON): the e-invoice and the tax invoice print use it as it was computed.</summary>
    public string? TaxSnapshot { get; set; }

    public List<SalesInvoiceLine> Lines { get; set; } = [];
    public List<InvoicePayment> Payments { get; set; } = [];
}

[SetBasedWrites]
public sealed class SalesInvoiceLine : PricedLine
{
    public Guid? OrderLineId { get; set; }
    public Guid? DeliveryLineId { get; set; }

    /// <summary>A direct invoice: the batch chosen, and the serials (newline separated).</summary>
    public string? BatchNumber { get; set; }

    public string? SerialNumbers { get; set; }

    /// <summary>The cost of the goods of the line, in base currency (from its delivery, or its own shipment for a direct invoice).</summary>
    public decimal CostBase { get; set; }

    public IReadOnlyList<string> Serials => (SerialNumbers ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

/// <summary>A payment taken with the invoice (cash, transfer, card recorded) into a cash box or bank (P7).</summary>
public sealed class InvoicePayment : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid TreasuryAccountId { get; set; }
    public PaymentMethod Method { get; set; }
    public decimal Amount { get; set; }
    public string? Reference { get; set; }
}

/// <summary>The e-invoice state of a posted invoice or credit note (it changes after posting, so it is not on the frozen document).</summary>
public sealed class EInvoiceState : Entity, IHasTimestamps
{
    public string DocumentType { get; set; } = "";
    public Guid DocumentId { get; set; }
    public Guid CompanyId { get; set; }
    public TaxDocumentKind Kind { get; set; }
    public EInvoiceStatus Status { get; set; }
    public string Authority { get; set; } = "manual";
    public string? AuthorityId { get; set; }
    public string? QrPayload { get; set; }
    public string? Message { get; set; }
    public string? RawResponse { get; set; }

    /// <summary>What the readiness check found missing at posting (JSON), for a company whose adapter does not submit yet.</summary>
    public string? Missing { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>
/// A sales return (مرتجع مبيعات) of lines of one invoice, back into stock at their delivery's cost (fixed application) through an inbound flow:
/// one step, or three with inspection first (Receiving → Quality, rejects to Damaged → stock). Its posting makes the credit note draft.
/// </summary>
public sealed class SalesReturn : Document
{
    public Guid InvoiceId { get; set; }
    public Guid CustomerId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public Guid? SalesRepId { get; set; }
    public Guid WarehouseId { get; set; }
    public bool ToInspection { get; set; }
    public Guid? FlowId { get; set; }
    public int FlowSteps { get; set; } = 1;
    public string? Reason { get; set; }

    /// <summary>The credit note draft made at posting.</summary>
    public Guid? CreditNoteId { get; set; }

    public decimal TotalQuantity { get; set; }
    public decimal TotalCostBase { get; set; }
    public List<SalesReturnLine> Lines { get; set; } = [];
}

public sealed class SalesReturnLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid InvoiceLineId { get; set; }
    public Guid ItemId { get; set; }
    public Guid? UnitId { get; set; }
    public string? Description { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public string? BatchNumber { get; set; }
    public string? SerialNumbers { get; set; }

    /// <summary>The cost the goods came back at (base currency), from the delivery's entries.</summary>
    public decimal CostBase { get; set; }

    /// <summary>Rejected at inspection (moved to the Damaged location; still returned and credited).</summary>
    public decimal RejectedBaseQuantity { get; set; }

    public IReadOnlyList<string> Serials => (SerialNumbers ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

public enum CreditNoteLineKind
{
    /// <summary>Goods returned (a return's line): to sales returns, at the invoice's price and taxes.</summary>
    Return,

    /// <summary>A lower price on an invoice line, or an allowance: to sales discounts.</summary>
    PriceAdjustment,
}

/// <summary>
/// A credit note (إشعار دائن): Sales returns (or discounts) and Output VAT against the customer, applied to its invoice; for a walk-in sale (a
/// POS or cash sale without a customer) against the cash refunded instead.
/// </summary>
public sealed class CreditNote : Document
{
    /// <summary>Null for the return of a walk-in sale: the credit is refunded (<see cref="Refunds"/>).</summary>
    public Guid? CustomerId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public Guid? SalesRepId { get; set; }
    public Guid? InvoiceId { get; set; }
    public Guid? ReturnId { get; set; }
    public string? Reason { get; set; }
    public bool PricesIncludeTax { get; set; }
    public TaxDocumentKind InvoiceKind { get; set; } = TaxDocumentKind.Invoice;
    public decimal NetTotal { get; set; }
    public decimal TaxTotal { get; set; }
    public decimal WithholdingTotal { get; set; }
    public decimal Total { get; set; }
    public decimal Payable { get; set; }
    public decimal TotalBase { get; set; }

    /// <summary>The cost of the returned goods (base currency): margin reports take it off the invoice's.</summary>
    public decimal CostTotalBase { get; set; }

    public DateTimeOffset? IssuedAt { get; set; }
    public string? TaxSnapshot { get; set; }

    /// <summary>What was refunded in cash or by card: walk-in credit notes, and a customer's when the till paid it back (<see cref="TillRefund"/>).</summary>
    public decimal RefundedAmount { get; set; }

    /// <summary>
    /// P13: the return was made at a till that paid the refund at once: the note is posted by the POS contract (its treasury movements need no
    /// box rights of the user), and a customer's note carries the refund in a step of its own (<c>refund</c>).
    /// </summary>
    public bool TillRefund { get; set; }

    /// <summary>POS: the P13 shift the return was made in.</summary>
    public Guid? PosShiftId { get; set; }

    /// <summary>POS, ledger summarized per shift: a walk-in note's entry, tax rows and refunds wait for the shift summary.</summary>
    public bool JournalDeferred { get; set; }

    /// <summary>POS: the journal step of the shift summary that carries the note (<c>returns:yyyyMMdd</c>), once posted.</summary>
    public string? SummaryStep { get; set; }

    public List<CreditNoteLine> Lines { get; set; } = [];
    public List<CreditNoteRefund> Refunds { get; set; } = [];
}

/// <summary>A refund of a walk-in credit note, from a cash box or bank.</summary>
public sealed class CreditNoteRefund : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid TreasuryAccountId { get; set; }
    public PaymentMethod Method { get; set; }
    public decimal Amount { get; set; }
    public string? Reference { get; set; }
}

public sealed class CreditNoteLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public CreditNoteLineKind Kind { get; set; }
    public Guid? InvoiceLineId { get; set; }
    public Guid? ReturnLineId { get; set; }
    public Guid? ItemId { get; set; }
    public string? Description { get; set; }
    public Guid? UnitId { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public decimal UnitPrice { get; set; }
    public decimal? DiscountPercent { get; set; }
    public Guid? TaxCategoryId { get; set; }
    public string? TaxCodeIds { get; set; }
    public decimal NetAmount { get; set; }
    public decimal TaxAmount { get; set; }
    public decimal WithholdingAmount { get; set; }
    public decimal LineTotal { get; set; }
    public decimal EtaSalesTotal { get; set; }
    public decimal EtaDiscount { get; set; }
    public decimal EtaNetTotal { get; set; }
    public decimal EtaTotal { get; set; }
    public decimal CostBase { get; set; }
}

public static class DocumentLines
{
    public static string? Codes(IReadOnlyList<Guid>? ids) => ids is { Count: > 0 } ? string.Join(',', ids.Distinct()) : null;

    public static IReadOnlyList<Guid>? Codes(string? text) =>
        string.IsNullOrWhiteSpace(text) ? null : text.Split(',', StringSplitOptions.RemoveEmptyEntries).Select(Guid.Parse).ToList();

    public static string? Join(IReadOnlyList<string>? values) => values is { Count: > 0 } ? string.Join('\n', values.Select(v => v.Trim()).Where(v => v.Length > 0)) : null;

    public static IReadOnlyList<string> Split(string? text) => (text ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}
