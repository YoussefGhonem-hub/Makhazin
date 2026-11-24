using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;

namespace Makhazin.Modules.Sales.Contracts;

// ------------------------------------------------------------------------------------------------
// The e-invoice event and documents (P44 ETA, P45 ZATCA; P21 loyalty and P46 WhatsApp listen to the event too)
// ------------------------------------------------------------------------------------------------

/// <summary>
/// Written to the outbox in the posting transaction of every invoice, POS sale and credit note (SPEC §10.4 "الإرسال في الخلفية"). It names the
/// document; the full e-invoice (buyer, lines with item and unit codes, the 5-decimal ETA values, taxes) comes from
/// <see cref="ISalesEInvoices.FindAsync"/>. Subscribe with <c>AddIntegrationEventHandler&lt;SalesDocumentIssued, THandler&gt;</c>.
/// </summary>
/// <param name="Kind">Invoice (B2B tax invoice), SimplifiedInvoice (B2C, e-receipt) or CreditNote.</param>
/// <param name="Authority">The company's adapter when posted (<c>manual</c> until P44/P45).</param>
/// <param name="Status">The e-invoice status the document started with (NotRequired with the manual adapter, Pending with one that submits).</param>
/// <param name="OriginalDocumentId">The invoice a credit note corrects.</param>
public sealed record SalesDocumentIssued(string TypeKey, Guid DocumentId, string Number, TaxDocumentKind Kind, Guid CompanyId, Guid BranchId, Guid? CustomerId,
    string CurrencyCode, decimal ExchangeRate, decimal Total, decimal TaxTotal, DateTimeOffset IssuedAt, EInvoiceStatus Status, string Authority,
    Guid? OriginalDocumentId = null, string? OriginalNumber = null) : IIntegrationEvent;

/// <summary>A line of an e-invoice: the item's GS1/EGS code and the authority's unit code, and the line values the tax engine computed (ETA: 5 decimals).</summary>
public sealed record SalesEInvoiceLine(int LineNo, Guid? ItemId, string Description, ItemCodeType? ItemCodeType, string? ItemCode, string? UnitCode, decimal Quantity,
    decimal UnitPrice, decimal SalesTotal, decimal Discount, decimal NetTotal, decimal TaxTotal, decimal Total);

/// <summary>Everything an adapter sends: the seller's company and branch, the buyer, the lines, the taxes (the posting's own calculation) and the status.</summary>
public sealed record SalesEInvoiceDocument(string TypeKey, Guid Id, string Number, TaxDocumentKind Kind, DateOnly Date, DateTimeOffset IssuedAt, Guid CompanyId,
    Guid BranchId, Guid? CustomerId, EInvoiceParty? Buyer, string CurrencyCode, decimal ExchangeRate, IReadOnlyList<SalesEInvoiceLine> Lines, TaxDocumentResult Taxes,
    Guid? OriginalDocumentId, string? OriginalNumber, EInvoiceStatus Status, string? AuthorityId, string? QrPayload, string? Message);

/// <summary>What the authority answered (P44/P45): the status, its document id (UUID), the QR payload and the full reply kept with the document.</summary>
public sealed record EInvoiceStatusUpdate(EInvoiceStatus Status, string? AuthorityId = null, string? QrPayload = null, string? Message = null, string? RawResponse = null);

public sealed record SalesEInvoiceRef(string TypeKey, Guid Id, string Number, TaxDocumentKind Kind, DateOnly Date, EInvoiceStatus Status, string? Message);

/// <summary>The e-invoice side of sales documents. Works whatever the plan (no permission is checked: adapters run as the system).</summary>
public interface ISalesEInvoices
{
    /// <summary>A posted invoice, POS sale or credit note as an e-invoice; null for another type or a draft.</summary>
    Task<SalesEInvoiceDocument?> FindAsync(string typeKey, Guid id, CancellationToken ct = default);

    /// <summary>Records the authority's answer (the posted document itself never changes; its e-invoice state does).</summary>
    Task RecordStatusAsync(string typeKey, Guid id, EInvoiceStatusUpdate update, CancellationToken ct = default);

    /// <summary>The documents of a company in a status (the rejected-documents screen, the queue to resend), oldest first.</summary>
    Task<IReadOnlyList<SalesEInvoiceRef>> InStatusAsync(Guid companyId, EInvoiceStatus status, int take = 200, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// Posted invoices for later phases (P20 installment plans, P21 loyalty, P46 WhatsApp)
// ------------------------------------------------------------------------------------------------

public sealed record SalesInvoiceLineInfo(Guid LineId, int LineNo, Guid? ItemId, string? Description, Guid? UnitId, decimal Quantity, decimal BaseQuantity, decimal UnitPrice,
    decimal NetAmount, decimal TaxAmount, decimal Total, bool IsFree);

public sealed record SalesInvoiceInfo(Guid Id, string TypeKey, string DisplayNumber, string? Number, DocumentStatus Status, DateOnly Date, Guid CompanyId, Guid BranchId,
    Guid? CustomerId, Guid? SalesRepId, string CurrencyCode, decimal ExchangeRate, decimal NetTotal, decimal TaxTotal, decimal Total, decimal Payable, decimal TotalBase,
    decimal Paid, DateOnly? DueDate, TaxDocumentKind Kind, IReadOnlyList<SalesInvoiceLineInfo> Lines);

public interface ISalesInvoices
{
    /// <summary>An invoice or POS sale (no data scope applied: callers check theirs).</summary>
    Task<SalesInvoiceInfo?> FindAsync(Guid invoiceId, CancellationToken ct = default);

    /// <summary>A customer's posted invoices (not cancelled) dated in the period.</summary>
    Task<IReadOnlyList<SalesInvoiceInfo>> ForCustomerAsync(Guid customerId, DateOnly? from = null, DateOnly? to = null, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// POS (P13): idempotent posting by the client's id (offline sync)
// ------------------------------------------------------------------------------------------------

/// <summary>
/// A POS line: the scanned item, its quantity and its price as the till priced it (with <see cref="PricingRules.Resolve"/> on the snapshot,
/// offline or not). <see cref="UnitPrice"/> is the list price before discounts; the rule discounts the till applied come with it
/// (<see cref="RuleDiscountPercent"/>, <see cref="RuleDiscountAmount"/> per unit, <see cref="DiscountRuleIds"/>) and are not resolved again;
/// <see cref="DiscountPercent"/> is the cashier's manual line discount; <see cref="IsFree"/> marks a free line of a quantity deal (value 0).
/// </summary>
public sealed record PosSaleLine(Guid ItemId, decimal Quantity, decimal UnitPrice, Guid? UnitId = null, decimal? DiscountPercent = null, string? BatchNumber = null,
    IReadOnlyList<string>? SerialNumbers = null, IReadOnlyList<Guid>? TaxCodeIds = null, string? Description = null, decimal RuleDiscountPercent = 0,
    decimal RuleDiscountAmount = 0, IReadOnlyList<Guid>? DiscountRuleIds = null, bool IsFree = false);

/// <summary>A tender of the sale (split tender: cash + card) into a cash box or bank (card terminals are recorded only).</summary>
public sealed record PosPayment(Guid TreasuryAccountId, decimal Amount, PaymentMethod Method = PaymentMethod.Cash, string? Reference = null);

/// <summary>
/// A POS sale. <see cref="ClientId"/> is generated by the device when the sale is made (a sequential GUID): it becomes the document's id, so
/// sending the same sale twice (a sync retry) returns the first result and posts nothing. <see cref="ClientReference"/> is the device's own
/// receipt reference, <see cref="DeviceId"/> the device. Without a customer the sale must be paid in full (walk-in).
/// </summary>
/// <param name="Number">The receipt number the device printed (its own series, P13): it becomes the document's official number. Null takes the
/// next number of the <c>sa.posSale</c> series. A number another sale already has fails with <c>SA_NUMBER_TAKEN</c>.</param>
/// <param name="PosShiftId">The P13 shift the sale was made in (kept on the document, for the shift summary).</param>
/// <param name="DeferJournal">The company summarizes the POS ledger per shift: a walk-in sale ships its goods (COGS per receipt), keeps its tax
/// result and its e-invoice state and event, but posts no sales entry, tax-register rows or cash movements now; <see cref="IPosSales.PostSummaryAsync"/>
/// posts them for the shift. A sale to a customer always posts its own entry (the customer's open item).</param>
/// <param name="AllowNegativeStock">A sale made offline and synced later: never refused for stock (<c>NegativeStockPolicy.Allow</c>), not
/// refused for an item blocked for sale or a customer made inactive since, and not credit-checked (it already happened).</param>
/// <param name="AdjustToPayable">The tenders are what the till took: when they differ from the payable the tax engine computes (a rate or a tax
/// category changed since the till cached them), the first cash tender (else the last one) is moved to match, and the difference is returned
/// (<see cref="PosSaleDetail.PaymentAdjustment"/>), never refused.</param>
public sealed record PosSaleRequest(Guid ClientId, Guid BranchId, Guid WarehouseId, DateOnly Date, IReadOnlyList<PosSaleLine> Lines, IReadOnlyList<PosPayment> Payments,
    Guid? CustomerId = null, string? BuyerName = null, string? BuyerTaxNumber = null, bool PricesIncludeTax = true, decimal? DocumentDiscountPercent = null,
    string? ClientReference = null, string? DeviceId = null, DateTimeOffset? IssuedAt = null, Guid? SalesRepId = null, string? Notes = null, string? Number = null,
    Guid? PosShiftId = null, bool DeferJournal = false, bool AllowNegativeStock = false, bool AdjustToPayable = false);

/// <summary>The posted sale. <see cref="Detail"/> is given when this call posted it (null for <see cref="AlreadyPosted"/>).</summary>
public sealed record PosSaleResult(Guid InvoiceId, string Number, DocumentStatus Status, decimal Total, decimal Paid, bool AlreadyPosted, EInvoiceStatus EInvoiceStatus,
    PosSaleDetail? Detail = null);

/// <summary>A posted line: the price the till sent, the list price the server resolved (null: none), the line's discount, net, tax and total.</summary>
public sealed record PosSaleLineResult(Guid LineId, int LineNo, Guid ItemId, Guid UnitId, decimal Quantity, decimal BaseQuantity, decimal UnitPrice, decimal? ListPrice,
    decimal DiscountAmount, decimal NetAmount, decimal TaxAmount, decimal LineTotal, bool IsFree);

/// <summary>One tax code of a document: its base and amount (document currency).</summary>
public sealed record PosTaxTotal(Guid? TaxCodeId, string Code, decimal Rate, decimal BaseAmount, decimal TaxAmount);

/// <summary>The figures of a posted POS sale (document currency): what P13 keeps on its receipt for the shift report.</summary>
/// <param name="JournalDeferred">Its sales entry waits for the shift summary (<see cref="PosSaleRequest.DeferJournal"/>).</param>
/// <param name="PaymentAdjustment">What <see cref="PosSaleRequest.AdjustToPayable"/> added to the tenders (negative: took off) to meet the payable.</param>
/// <param name="TaxResult">The calculation the sale posted (ETA 5-decimal line values): P13 compares the device's e-receipt with it (D11).</param>
public sealed record PosSaleDetail(string CurrencyCode, decimal GrossTotal, decimal DiscountTotal, decimal NetTotal, decimal TaxTotal, decimal Total, decimal Payable,
    bool JournalDeferred, IReadOnlyList<PosSaleLineResult> Lines, IReadOnlyList<PosTaxTotal> Taxes, decimal PaymentAdjustment = 0, IReadOnlyList<PosPayment>? Payments = null,
    TaxDocumentResult? TaxResult = null);

public sealed record PosReturnLine(Guid InvoiceLineId, decimal Quantity, string? BatchNumber = null, IReadOnlyList<string>? SerialNumbers = null);

/// <summary>A return at the till of lines of a POS sale or invoice, idempotent by <see cref="ClientId"/> (the return's id).</summary>
/// <param name="Refunds">What the till pays back (cash box or bank, amount): put on the credit note draft, refunded when it is posted.</param>
/// <param name="Number">The device's number of the return receipt: the official number of the return and of its credit note.</param>
/// <param name="WarehouseId">Where the goods come back (null: the sale's warehouse).</param>
/// <param name="PostCreditNote">The till refunded at once (P13): the credit note is posted in the same call, approved by the till (the cashier's
/// return permission or the supervisor's override), its refund booked; a customer's credit note may then carry a refund (step <c>refund</c>). A walk-in
/// note's refunds are moved (the first cash one, else the last) to its payable when the till computed another amount (<see cref="PosReturnResult.RefundAdjustment"/>).</param>
/// <param name="DeferJournal">As <see cref="PosSaleRequest.DeferJournal"/>: a walk-in credit note's entry waits for the shift summary.</param>
public sealed record PosReturnRequest(Guid ClientId, Guid InvoiceId, DateOnly Date, IReadOnlyList<PosReturnLine> Lines, string? Reason = null,
    IReadOnlyList<PosPayment>? Refunds = null, string? Number = null, Guid? PosShiftId = null, Guid? WarehouseId = null, bool PostCreditNote = false,
    bool DeferJournal = false, DateTimeOffset? IssuedAt = null);

/// <summary>A returned line with its credit (document currency).</summary>
public sealed record PosReturnLineResult(Guid InvoiceLineId, Guid ItemId, Guid? UnitId, decimal Quantity, decimal BaseQuantity, decimal NetAmount, decimal TaxAmount,
    decimal LineTotal);

/// <summary>
/// The posted stock return and its credit note: a draft (a customer's credit, or a walk-in sale's refund for the supervisor to post), or posted
/// with its refund when <see cref="PosReturnRequest.PostCreditNote"/>. The totals are the credit note's; <see cref="TaxResult"/> is its calculation
/// (the device's return e-receipt is compared with it, D11).
/// </summary>
public sealed record PosReturnResult(Guid ReturnId, string Number, Guid? CreditNoteId, bool AlreadyPosted, string? CreditNoteNumber = null,
    DocumentStatus? CreditNoteStatus = null, decimal Total = 0, decimal TaxTotal = 0, decimal NetTotal = 0, decimal Refunded = 0, bool JournalDeferred = false,
    EInvoiceStatus EInvoiceStatus = EInvoiceStatus.NotRequired, IReadOnlyList<PosReturnLineResult>? Lines = null, IReadOnlyList<PosTaxTotal>? Taxes = null,
    decimal RefundAdjustment = 0, IReadOnlyList<PosPayment>? Refunds = null, TaxDocumentResult? TaxResult = null);

/// <summary>
/// The deferred entries of a POS shift (P13, ledger summarized per shift): its walk-in sales and credit notes posted with
/// <c>DeferJournal</c>. They are posted under the shift's identity (<see cref="SourceType"/>, <see cref="SourceId"/>), one entry per document
/// date and kind: step <c>sales:yyyyMMdd</c> (Cash / Card clearing against Sales and Output VAT) and <c>returns:yyyyMMdd</c> (Sales returns and
/// Output VAT against the refunds). The tax register keeps one row per receipt and code (the row's line key is the receipt's id, its reference
/// the receipt number); the treasury one movement per account and method.
/// </summary>
public sealed record PosSummaryRequest(string SourceType, Guid SourceId, string SourceNumber, IReadOnlyList<Guid> SaleIds, IReadOnlyList<Guid> CreditNoteIds,
    string? Description = null);

/// <param name="Kind"><c>sales</c> or <c>returns</c>.</param>
public sealed record PosSummaryEntry(string Step, DateOnly Date, string Kind, int Documents, decimal NetTotal, decimal TaxTotal, decimal Total);

public sealed record PosSummaryResult(IReadOnlyList<PosSummaryEntry> Entries);

/// <summary>
/// The POS side of sales (P13). It acts on its own authority, as a process (no sales permission is checked and the cash goes through the
/// treasury without the box rights of the user: P13 checks its own), in one transaction per call: the sale's stock (one-step outbound flow),
/// its journal, taxes, payments and e-invoice event.
/// </summary>
public interface IPosSales
{
    Task<PosSaleResult> PostSaleAsync(PosSaleRequest request, CancellationToken ct = default);

    Task<PosReturnResult> PostReturnAsync(PosReturnRequest request, CancellationToken ct = default);

    /// <summary>
    /// Posts the deferred entries of a shift's sales and credit notes (those still waiting; the others are skipped), in the caller's transaction.
    /// A deferred or summarized document cannot be cancelled (<c>SA_POS_SUMMARIZED</c>): a return corrects it.
    /// </summary>
    Task<PosSummaryResult> PostSummaryAsync(PosSummaryRequest request, CancellationToken ct = default);
}
