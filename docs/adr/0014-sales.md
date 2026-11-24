# ADR 0014 — Sales: quotations accepted by link, orders with credit control and reservations, deliveries through the warehouse flows, invoices with taxes and e-invoice readiness, direct and POS sales, returns through inspection, credit notes, price lists, discount rules, minimum prices, reps and commissions

- Status: Accepted (2026-11-23); seeded approval rules added on 2026-11-24 (§17)
- Phase: P12 in [PHASES.md](../../PHASES.md) · builds on [ADR 0003](0003-document-lifecycle.md) (documents and approvals), [ADR 0006](0006-general-ledger.md) (journal), [ADR 0007](0007-partner-subledger.md) (customer subledger), [ADR 0008](0008-treasury.md) (receipt vouchers, treasury postings), [ADR 0009](0009-tax-engine.md) (taxes, e-invoice readiness), [ADR 0010](0010-inventory-core.md) (stock ledger), [ADR 0011](0011-inventory-operations.md) (warehouse flows, reservations, labels), [ADR 0012](0012-roles-limits-and-duties.md) (role limits, own-customers scope) and [ADR 0013](0013-purchasing.md) (the same document patterns on the buy side)

## Context

SPEC §7 asks for the sales cycle: quotation (validity, PDF or a link the customer accepts) → sales order (reservation, credit limit by amount and by days) → delivery (full or partial, FEFO) → invoice (price lists, discounts, taxes, e-invoice) → collection, with direct invoices, returns through inspection and credit notes; price lists (wholesale, retail, distributors; per currency, validity, unit, quantity breaks), discount rules (percent or amount, per item, group or customer, buy X get Y), a minimum price, discount limits per role, sales reps with commissions and targets, and the sales reports. Every effect already has an owner — the journal (P5), the customer subledger (P6), the treasury (P7), the tax engine and register (P8), the stock ledger (P9) and the warehouse flows, reservations and labels (P10). P12 composes them, one tenant transaction per posting (prepare/record), and adds no second ledger. P13 (POS), P20 (installment sales), P21 (promotions and loyalty), P44/P45 (ETA and ZATCA e-invoicing) and P46 (WhatsApp) build on its contracts. Exit criteria: quotation → order → partial delivery → invoice → collection with the GL, the customer's balance, stock, cost, reservations and the tax register right at each step; the credit limit blocks or sends for approval; selling below the minimum price needs the permission or an approval.

## Decision

### 0. Where it lives

A new module **Sales** (module key `sales`, schema `sa`, `SalesDbContext`, migration `Sales`), in the **standard** and **development** plans (§12: the shared core). Permissions `sa.*`, errors `SA_*` (`SalesErrorCodes`). The contract project `Makhazin.Modules.Sales.Contracts` references Core, Tax and Treasury contracts (and BuildingBlocks for the outbox event); the module references only other modules' `.Contracts`. Inventory and Partners call Sales back through hooks it implements (`ILabelPriceSource`, `IWarehouseFlowListener`, `IPartnerOwnershipScope`), Workspace through `IShareLinkResponseHandler`, Tax through `ITaxReferenceChecker`.

| Document | Type key | Prefix | Approval | Posting means |
| --- | --- | --- | --- | --- |
| Quotation | `sa.quotation` | QT | yes | released: can be sent and answered; a revision supersedes the previous version |
| Sales order | `sa.order` | SO | yes | released: credit check under the customer's lock, reservations |
| Delivery note | `sa.delivery` | DLV | no | stock out (COGS / Inventory) through the outbound flow, reservations consumed |
| Sales invoice | `sa.invoice` | INV | yes | Customer / Sales + Output VAT; tax register; e-invoice state and event; a direct invoice also ships |
| POS sale | `sa.posSale` | POS | no | a direct invoice made by P13 through `IPosSales` (simplified tax invoice) |
| Sales return | `sa.return` | SR | no | stock back at the delivery's cost (Inventory / COGS), optionally through inspection; makes the credit-note draft |
| Credit note | `sa.creditNote` | CN | yes | Sales returns (or Sales discounts) + Output VAT / Customer, applied to the invoice |

All are P3 documents (draft → [approval] → posted → cancelled by a posted reversal), numbered per type and year, frozen once posted, with Copy From links, a timeline, custom fields, attachments, lists, search, bilingual print models, the recycle bin for drafts and email. What changes after posting lives in separate rows: the customer's answer (`QuotationResponse`), short closures (`OrderLineClosure`), the e-invoice status (`EInvoiceState`). A collection is not a sales document: it is a P7 receipt voucher (§9).

### 1. Customer profile (why a Sales table, not the partner)

SPEC §7 puts "the rep, the price list, the credit limit by amount and days" on the customer. They live in **`sa.CustomerProfiles`** (one row per partner): rep, price list, credit limit (amount, its currency: null = each company's base), max overdue days, credit control (Inherit / None / Block / Approval), notes. Reasons: the price list and the rep are Sales records (a Partners column would point into a module it may not reference); the profile is meaningless when sales is off; Partners already carries what every module needs (groups, payment terms, the region/address, tax profile, the default `SalesRepId` dimension on open items). The **region** stays the partner's address (P6) — the sales-by-region report reads it — so no copy can drift. `GET/PUT /api/sales/customers/{partnerId}/profile`, `GET …/credit` (the live position).

### 2. Settings (per company)

`sa.Settings`: credit control (default **Block**), default max overdue days, discount-limit action and below-minimum action (**Refuse** or **Approval**), invoice before delivery (stock lines of an order), reservation policy (**Strict** / Partial / None), post discounts separately (gross sales + sales discounts, else net), default prices-include-tax, quotation validity days (14), quotation-expiry alert days (3), late-delivery grace days, returns to inspection by default. `GET/PUT /api/sales/settings?companyId=`.

### 3. Price resolution

`PriceResolver` (pure, in the contract): **(1)** the document's price list (by default the customer's), **(2)** the default list of the document's currency (the company's before an all-companies one), **(3)** the item's own sales price in that currency, **(4)** its base-currency price ÷ the document's rate. A list qualifies when active, in the currency and valid on the date. Inside a list the item's line **in the line's unit with the highest minimum quantity reached** wins (quantity breaks; latest start date on a tie), else a base-unit line × the unit factor (its minimum compared in base units). The **minimum price** is the winning line's, else the item price's. Kinds: wholesale, retail, distributor, other. Every line keeps its `PriceSource` (Manual, PriceList, DefaultPriceList, ItemPrice, ItemPriceConverted, Copied, Free, None).

- **Typing a different price** than the resolved one needs `sensitive.editPrice` (`PERMISSION_DENIED`); a line without a resolvable price is typed freely (services).
- **Copied lines** (quotation → order → invoice) keep the promised price and discounts (`Copied`) and are not re-checked against limits: they were checked (or approved) where they were made.
- `GET /api/sales/pricing/resolve?companyId&itemId&quantity&date[&unitId&currencyCode&customerId&priceListId&exchangeRate]` answers one line; `GET /api/sales/pricing/snapshot?companyId&date` the offline snapshot.

### 4. Discount rules and stacking

A rule: percent, amount (per base unit, in a currency) or **free goods** (buy X get Y of the same item or `FreeItemId`); the product side is an item, an item group or all; the customer side a customer, a customer group or all; validity, minimum quantity (base units), priority, stackable, active. `DiscountResolver` (pure):

1. Matching rules (company, dates, both sides, minimum quantity, an amount rule in the document's currency, a deal's buy quantity reached) are ordered by **priority** (lower first), then **specificity** (item 2 / group 1 / all 0 + customer 2 / group 1 / all 0, the narrowest first), then **benefit**.
2. If the first is **not stackable** it applies **alone**. Otherwise it and every other stackable rule apply: **percentages compound** (1 − Π(1 − p)), **amounts add** after them, and the **first free-goods rule** gives `floor(qty / buy) × free` as a **free line** (`IsFree`, `FreeOfLineId`, price source `Free`, value 0, not discountable).
3. The user's **manual discount** (line %, then the document %) comes after the rules. A line's net unit price = list × (1 − rules%) − amount, then × (1 − line%) × (1 − document%).

### 5. Discount limits and minimum price

At save and again at submit (`IDocumentStore.OnSubmittingAsync`, §12): the **manual discount** of each line, combined with the document discount (`1 − (1 − line)(1 − doc)`), against the user's role limit (`IRoleLimits.MaxDiscountPercent`; `sensitive.discountAboveLimit` passes); the **net unit price** against the **minimum price** (`sensitive.sellBelowMinimum`, new, granted to the sales manager and the branch manager). Rule discounts are company policy and do not count against the user's limit. Per company setting: **Refuse** → 403 `SA_DISCOUNT_ABOVE_LIMIT` / `SA_BELOW_MINIMUM_PRICE` with the lines; **Approval** → the document is saved with `discountAboveLimit` / `belowMinimum` set and **must** be approved: the approval fact `approvalRequired` is 1, so without a matching approval rule of the type the submission fails with `APPROVAL_RULE_REQUIRED` (it is never approved automatically). Every tenant starts with the matching rules (§17). Facts: `amount`, `amountBase`, `amountDocument`, `discountPercent` (the largest manual), `discountAboveLimit`, `belowMinimum`, `creditExceeded`, `lines`, `approvalRequired`.

### 6. Credit control and locking

`CreditCheck.Evaluate` (pure): **exposure** = the customer's open balance (P6 `CreditExposureAsync`, base currency) + **released orders not yet invoiced** (their remaining base value, this order excluded) + **this document** (an invoice less what it collects on the spot); it exceeds when exposure > limit (limit in its currency → base at today's rate) or when the oldest overdue item is later than the max days. It applies to orders and to invoices not made from an order (an order's invoice was checked with its order) — direct and POS invoices of a known customer included.

- **At submit**: Ok → on; exceeded → with `sensitive.exceedCreditLimit` the status is **Overridden** (audited `CreditLimitOverridden`); else by the customer's control (Inherit = the company's): **Block** → 409 `SA_CREDIT_LIMIT_EXCEEDED` (details: exposure, limit, available, days), **Approval** → `CreditStatus.ApprovalRequired`, fact `creditExceeded` = 1 and `approvalRequired` = 1.
- **At posting**, inside the posting transaction, `sp_getapplock('sa.credit:{company}:{customer}', Exclusive, Transaction)` serialises every posting of that customer's orders and invoices, then the position is **evaluated again** with what committed meanwhile. An approval or an override stands for its own excess; an Ok document that now exceeds is refused. So two orders (or invoices) released at the same moment can never both use the last of the limit (tested). Reservations of the last units are P10's (its commitment lock and availability check).

### 7. Quotations

Priced like any sales document; `validUntil` (default: date + validity days). Released (posted) to send it: email with the PDF (P4) or a **share link** (purpose Approval). The public page shows it; `POST /api/public/share/{token}/respond` accepts or rejects once, and Sales' `IShareLinkResponseHandler` (new Workspace hook, §12) runs **in the response's transaction**: the quotation must be released, current and — to accept — **not expired in the company's time zone** (410 `SA_QUOTATION_EXPIRED`, the link stays unanswered); it records a `QuotationResponse` (accepted, name, comment, IP, user agent, time, source `link`) and alerts the creator (`sa.quotationAnswered`). A user can record an answer by phone (`POST /quotations/{id}/response`, source `user`). **Revisions**: `POST /quotations/{id}/revise` makes a draft `QT-…-R1` (same root); posting it cancels the previous version (`SA_QUOTATION_SUPERSEDED` on its link). **Copy From** to an order: `POST /quotations/{id}/order` (what remains of each line, at the quoted prices; refused once expired).

### 8. Orders, deliveries and reservations

- **Release** (posting) reserves the stock lines (`IStockCommitments.ReserveAsync`, keyed by order line) by the company's policy: Strict (all or `INV_INSUFFICIENT_AVAILABLE`), Partial (what is available, the rest is a backorder), None. `reopen` sends an approved order back to draft; `close` closes lines short (who, when, why) and releases their reservation; cancelling (no delivery or invoice on it, `SA_ORDER_HAS_DOCUMENTS`) releases them.
- **Deliveries** are copied from a released order (`POST /orders/{id}/delivery`, one warehouse) up to ordered − delivered (drafts too) − closed; they carry no prices (the storekeeper's document). A delivery must fit in on hand − **others'** reservations (`SA_INSUFFICIENT_AVAILABLE`; P10 reservations are advisory). It ships through P10's **outbound flow**: in a one-step warehouse, posting creates and completes it (`CompleteOn`); in a 2/3-step warehouse posting is refused (`SA_DELIVERY_IN_WAREHOUSE_FLOW`), `POST /deliveries/{id}/start-flow` hands it to the warehouse (pick FEFO → pack → ship) and **`SalesFlowListener` posts the delivery when the flow completes** (`IDocumentLifecycle.PostForProcessAsync`) with what really shipped. FEFO, expired batches refused, serials (given or the oldest) are the flow's; each flow line consumes its order line's reservation (`CommitmentRef`). The journal is **COGS / Inventory** at the issue cost under the delivery's identity; the lines get their cost and lots. Cancelling reverses the flow (not once invoiced) and reserves again.
- **Undelivered orders** report and the `sa.lateDelivery` alert (expected date + grace).

### 9. Invoices, direct invoices and collection

- **Standard invoice**: from deliveries (`POST /invoices/from-deliveries`, one customer and currency; invoiced once per delivery line), from an order (`POST /orders/{id}/invoice`: services, and stock lines only when "invoice before delivery" is on), or typed — **typed stock lines are refused** (`SA_STOCK_NEEDS_DELIVERY`: goods would never leave; make it direct). Its cost comes from the delivery lines (margin).
- **Direct invoice** (`direct: true`): sale and delivery in one step — a one-step outbound flow per warehouse inside the invoice's posting (FEFO, serials, expired refused, COGS / Inventory); **payments** taken on the spot (cash, card, transfer) through `ITreasuryPostings`.
- **Posting** (`InvoicePosting`): Sales by item group and cost center (gross with Sales discounts when the setting says so), Output VAT and the other taxes from `ITaxEngine` / `ITaxLedger.PrepareAsync` (tax kind Invoice or SimplifiedInvoice), the rounding remainder to the `rounding` purpose, and the **Customer** open item as the balancing line (`IPartnerLedger.PrepareAsync`, kind Invoice, due date from the payment term, rep on the item). Payments are a second journal step `payment` (Cash/Bank / Customer, a Payment item settled against the invoice). A walk-in customer must pay in full (`SA_WALK_IN_MUST_PAY`) and the cash lines balance the main entry. ETA line values are stored as computed (`decimal(19,5)`); the tax result is kept as `TaxSnapshot` JSON.
- **E-invoice**: an `EInvoiceState` row per issued invoice / credit note (status from P8's readiness per country: NotRequired / Pending / …, authority, QR payload for SA) and the **`SalesDocumentIssued`** outbox event in the same transaction. `GET /invoices/{id}/einvoice` shows readiness and status. A document accepted by the authority cannot be cancelled (`SA_EINVOICE_ACCEPTED`); it takes a credit note.
- **Cancelling** reverses the main and `payment` steps explicitly, the subledger without a second journal, the tax rows, the treasury movements, and the flow (`IWarehouseFlows.CancelAsync`); refused when returns or credit notes exist (`SA_INVOICE_HAS_RETURNS`).
- **Collection** = a **P7 receipt voucher**: `POST /api/sales/collections` (customer, date, box or bank, invoices with amounts or oldest first, an advance part) creates and posts a `tr.receipt` through `ITreasuryVouchers` (box rights, limits, cheques stay P7's); `GET /collections/open-invoices?customerId=`. Receivables aging and statements (also by email) are P6's, not duplicated.

### 10. Returns, inspection and credit notes

- A return is made from a posted invoice (`POST /invoices/{id}/return`): lines name the invoice line (batch / serials), never more than invoiced − returned (`SA_RETURN_EXCEEDS_INVOICED`). Goods come back **at the cost they left at**: each line is applied to its delivery's (or direct invoice's) outbound stock entries, batch by batch, less earlier returns (`AppliesToEntryId`), through an **inbound flow** whose receive step posts **Inventory / COGS** at that cost. Straight back: a one-step flow at posting. **Through inspection** (`toInspection` or the setting): posting is refused, `POST /returns/{id}/start-flow` starts a 3-step flow (Receiving → **Quality**: accepted / rejected → put away; rejects go to **Damaged**) and its completion posts the return with the rejected quantities recorded.
- Posting the return makes a **credit note draft** (`creditNoteId` on the return) at the invoice line's **net price** and taxes. Credit notes are also typed for **price adjustments** on invoice lines or free amounts (`POST /api/sales/credit-notes`). Posting: **Sales returns** (returns) or **Sales discounts** (adjustments) by item group and customer group + **Output VAT** taken back (tax kind CreditNote) / **Customer**, applied to the invoice's open items; its own e-invoice state and event (`OriginalDocumentId`). Never above what remains of the invoice (`SA_CREDIT_NOTE_EXCEEDS_INVOICE`).
- A **walk-in** sale's return (POS or cash, no customer) makes a credit note without a customer: it carries **refunds** (cash box or bank, the whole amount, `SA_WALK_IN_MUST_PAY` otherwise) and posts Sales returns + Output VAT against Cash / Bank (`ITreasuryPostings`, direction Payment). A customer's credit is never refunded on the note (`SA_REFUND_WALK_IN_ONLY`): it settles the invoice, or a P7 payment voucher pays it back.

### 11. Reps, commissions, targets, reports, alerts

- **Reps** (`sa.Reps`): code, names, the user who is the rep, branch, contact, commission basis (**Sales** or **Collections**) and %, optional per-item-group rates (sales basis), monthly **targets** per company (net sales, base currency; also imported). Each rep is mirrored as a value of P5's sales-rep dimension (`IDimensionDirectory`) put on journal lines; the rep is on every document (default from the customer) and on the customer's open items.
- **Commission** = % of net sales (credit notes deducted) or of **collections** (Partners' new `CollectionsAsync`, below); achievement = net sales / target.
- **Reports**, JSON + xlsx/pdf: sales by customer, item, item group, rep, region, branch (`/reports/sales?groupBy=`), margin per invoice (`/reports/invoice-margins`) and per item (the sales report), undelivered orders (`/reports/open-orders`), commissions and targets (`/reports/commissions`). **Cost and margin** are `[SensitiveField]` (`sensitive.viewCost` / `viewMargin`) in DTOs, list columns, report rows and export columns: hidden, not zeroed.
- **Alerts** (daily job `sa:alerts`): quotation expiring (to its creator / rep), order not delivered on time, overdue invoice (to the customer's rep: P6 alerts the finance side), quotation answered.

### 12. Access

Resources `sa.quotations`, `sa.orders`, `sa.deliveries`, `sa.invoices`, `sa.returns`, `sa.creditNotes`, `sa.collections` (document actions), `sa.priceLists`, `sa.discounts`, `sa.reps` (CRUD), `sa.setup` (settings, customer credit), `sa.reports`; sensitive `sensitive.sellBelowMinimum` (plus the existing `editPrice`, `discountAboveLimit`, `exceedCreditLimit`, `viewCost`, `viewMargin`). Areas: Sales; deliveries also the Delivery facet, invoices Invoices + Accounting & Treasury → Receivables, returns Invoices + Delivery, collections Collection + Vouchers, setup also Settings → Financial, reports Sales + Financial. Defaults: the **sales rep** creates quotations, orders and invoices for **own customers** but no price lists, discounts, reps or settings, and does not post deliveries, returns or credit notes; the storekeeper delivers and receives returns without prices; the accountant reads orders, deliveries and lists; the treasurer reads and prints invoices. **Own customers** (`SalesOwnershipScope : IPartnerOwnershipScope`): customers whose profile rep is the user's rep record, plus partners the user created that no other rep owns — applied to partners (P6), every sales list, document, print, report and the customer picker. Branch scope as everywhere (`BRANCH_OUT_OF_SCOPE`).

### 13. P4 services

Lists (`sa.quotations`, `sa.orders`, `sa.deliveries`, `sa.invoices`, `sa.returns`, `sa.creditNotes`, `sa.priceLists`, `sa.discounts`, `sa.reps`), search group `sa.documents` (numbers, customer references), imports (`sa.priceLists` lines, `sa.discounts`, `sa.targets`), custom fields and timeline on the documents, price lists and reps, recycle bin for drafts and soft-deleted masters, bilingual print models (quotation, order, **delivery note**, **tax invoice** EG / SA with the ZATCA QR, POS receipt, return, credit note), email of every printable, numbering per type.

### 14. Contracts for P13, P20, P21, P44–P46 and later

All in `Makhazin.Modules.Sales.Contracts`; they answer whatever the plan (module gating stops the screens, not the contracts).

```csharp
// Pricing (P13 online and offline, P21 promotions on top of the rule discounts, price check screens)
public interface ISalesPricing
{
    Task<ResolvedPrice> ResolveAsync(PriceRequest request, CancellationToken ct = default);
    Task<PricingSnapshot> SnapshotAsync(Guid companyId, DateOnly? date = null, CancellationToken ct = default);
}
public sealed record PriceRequest(Guid CompanyId, Guid ItemId, decimal Quantity, DateOnly Date, Guid? UnitId = null, string? CurrencyCode = null,
    Guid? CustomerId = null, decimal? ExchangeRate = null, Guid? PriceListId = null);
public sealed record ResolvedPrice(Guid ItemId, Guid UnitId, decimal Quantity, string CurrencyCode, decimal? ListPrice, PriceSource Source, Guid? PriceListId,
    bool PricesIncludeTax, decimal? MinimumPrice, decimal RuleDiscountPercent, decimal RuleDiscountAmount, decimal? NetUnitPrice,
    IReadOnlyList<Guid> DiscountRuleIds, decimal FreeBaseQuantity, Guid? FreeItemId);
// The pure resolvers the server and the offline till share:
public static class PriceResolver    { public static PriceResult Resolve(IReadOnlyList<PriceListInfo> lists, IReadOnlyList<ItemPriceInfo> itemPrices, PriceQuery q); }
public static class DiscountResolver { public static DiscountResult Resolve(IReadOnlyList<DiscountRuleInfo> rules, DiscountQuery q); }
public static class PricingRules     { public static SalesPriceResult Resolve(PricingSnapshot snapshot, SalesPriceQuery q); }
public static class SalesLineMath    { /* AfterRules, NetUnitPrice, LineDiscount, ManualPercent, EffectiveUnitPrice, Compound */ }
public static class CreditCheck      { public static CreditCheckResult Evaluate(CreditPolicy policy, CreditPosition position); }

// POS posting (P13): idempotent by the client's id, which becomes the document's id
public interface IPosSales
{
    Task<PosSaleResult> PostSaleAsync(PosSaleRequest request, CancellationToken ct = default);
    Task<PosReturnResult> PostReturnAsync(PosReturnRequest request, CancellationToken ct = default);
}
public sealed record PosSaleRequest(Guid ClientId, Guid BranchId, Guid WarehouseId, DateOnly Date, IReadOnlyList<PosSaleLine> Lines, IReadOnlyList<PosPayment> Payments,
    Guid? CustomerId = null, string? BuyerName = null, string? BuyerTaxNumber = null, bool PricesIncludeTax = true, decimal? DocumentDiscountPercent = null,
    string? ClientReference = null, string? DeviceId = null, DateTimeOffset? IssuedAt = null, Guid? SalesRepId = null, string? Notes = null);
public sealed record PosSaleResult(Guid InvoiceId, string Number, DocumentStatus Status, decimal Total, decimal Paid, bool AlreadyPosted, EInvoiceStatus EInvoiceStatus);
public sealed record PosReturnRequest(Guid ClientId, Guid InvoiceId, DateOnly Date, IReadOnlyList<PosReturnLine> Lines, string? Reason = null,
    IReadOnlyList<PosPayment>? Refunds = null);
public sealed record PosReturnResult(Guid ReturnId, string Number, Guid? CreditNoteId, bool AlreadyPosted);

// E-invoicing (P44 Egypt ETA, P45 ZATCA Phase 2): the outbox event, the document to sign and send, the status back
public sealed record SalesDocumentIssued(string TypeKey, Guid DocumentId, string Number, TaxDocumentKind Kind, Guid CompanyId, Guid BranchId, Guid? CustomerId,
    string CurrencyCode, decimal ExchangeRate, decimal Total, decimal TaxTotal, DateTimeOffset IssuedAt, EInvoiceStatus Status, string Authority,
    Guid? OriginalDocumentId, string? OriginalNumber) : IIntegrationEvent;
public interface ISalesEInvoices
{
    Task<SalesEInvoiceDocument?> FindAsync(string typeKey, Guid id, CancellationToken ct = default);
    Task RecordStatusAsync(string typeKey, Guid id, EInvoiceStatusUpdate update, CancellationToken ct = default);
    Task<IReadOnlyList<SalesEInvoiceRef>> InStatusAsync(Guid companyId, EInvoiceStatus status, int take = 200, CancellationToken ct = default);
}
public sealed record EInvoiceStatusUpdate(EInvoiceStatus Status, string? AuthorityId = null, string? QrPayload = null, string? Message = null, string? RawResponse = null);

// Invoices of a customer (P20 installment plans on an invoice, P21 loyalty points, P46 WhatsApp invoices and statements, P23 the customer portal)
public interface ISalesInvoices
{
    Task<SalesInvoiceInfo?> FindAsync(Guid invoiceId, CancellationToken ct = default);
    Task<IReadOnlyList<SalesInvoiceInfo>> ForCustomerAsync(Guid customerId, DateOnly? from = null, DateOnly? to = null, CancellationToken ct = default);
}
```

Sales also implements P10's `ILabelPriceSource` (shelf labels print the default list's price of each item and unit, tax-inclusive or not; items without a price print none).

- **Idempotency**: a POS sale uses the device's `ClientId` as the invoice id: a second call with the same id returns the posted sale (`AlreadyPosted = true`) without posting again; a concurrent duplicate is caught by the primary key (`DbUpdateException` → the existing one, else `SA_CLIENT_ID_CONFLICT`). Returns the same way: the return posts at once (stock back at the sale's cost) and its credit note draft carries the till's refunds for the supervisor to post. POS sales are walk-in (pay in full) or for a customer (credit-checked), prices trusted from the till (`TrustPrices`: the till resolved them offline), simplified tax invoice for a walk-in.
- **Since P13** ([ADR 0015](0015-point-of-sale.md) §13) the POS records carry more optional fields (the receipt number, the shift, deferred journal, negative stock, adjust to payable, rule discounts and free lines; returns with their own number, warehouse, a posted credit note refunded from the till) and `IPosSales.PostSummaryAsync` posts the per-shift summary.

### 15. Posting summary

| Event | Debit | Credit |
| --- | --- | --- |
| Delivery (or direct invoice's shipment) | COGS (`cogs`, by item group) | Inventory (issue cost) |
| Invoice | Customer (balancing, open item) · Sales discounts (if separate) · rounding | Sales (`sales`, by item group and customer group) · Output VAT and other taxes |
| Payment on the invoice (step `payment`) | Cash / Bank (`ITreasuryPostings`) | Customer (Payment item settled with the invoice) |
| Walk-in cash sale | Cash / Bank (in the main entry) | Sales · Output VAT |
| Return (receive step) | Inventory (the delivery's cost) | COGS |
| Credit note | Sales returns (`salesReturns`) or Sales discounts · Output VAT | Customer (applied to the invoice), or Cash / Bank for a walk-in refund |
| Collection (P7 voucher) | Cash / Bank | Customer |

### 16. Changes to other modules

- **Core**: `IDocumentStore.OnSubmittingAsync(Document, ct)` (default no-op) called in the submit transaction and before a one-step post, then the facts are read; the fact `IDocumentStore.ApprovalRequiredFact` (`approvalRequired`) > 0 without a matching rule fails with `APPROVAL_RULE_REQUIRED` (`CoreErrorCodes.ApprovalRuleRequired`) instead of auto-approving.
- **Partners**: `IPartnerLedger.CollectionsAsync(companyId, sourceType, from, to)` and `SourceCollection` (collections per source item and rep, for commission on collections). `CreditExposureAsync` (already exposed for P12) is used as is.
- **Workspace**: `IShareLinkResponseHandler` (+ `AddShareLinkResponseHandler<T>()`) called inside the response's transaction; the share link records the responder's **IP and user agent** (`ResponderIp`, `ResponderUserAgent`; migration `ShareLinkResponder`).
- **BuildingBlocks**: `ModuleKeys.Sales`. **Platform**: sales in the standard and development plans. **Api**: the module registered.
- **Tests**: the integration host no longer stands in for `ILabelPriceSource` (Sales implements it; the P10 label test creates its price list through the API).

### 17. Seeded approval rules (added 2026-11-24)

The approval path of §5 and §6 works out of the box: every tenant starts with **one approval rule per document type and exception fact**, so a document the company's setting sends for approval no longer fails with `APPROVAL_RULE_REQUIRED` until someone writes rules by hand.

| Type | Facts (each its own rule: conditions are AND-ed, a rule tests one fact) |
| --- | --- |
| `sa.quotation` | `belowMinimum`, `discountAboveLimit` (a quotation is never credit-checked) |
| `sa.order` | `creditExceeded`, `belowMinimum`, `discountAboveLimit` |
| `sa.invoice` | `creditExceeded` (invoices not made from an order), `belowMinimum`, `discountAboveLimit` |

POS sales, deliveries and returns have no approval; credit notes raise none of the facts.

- **Each rule**: the condition *fact > 0*; names "تجاوز حد الائتمان | Credit limit exceeded", "سعر أقل من الحد الأدنى | Price below the minimum", "خصم فوق حد الدور | Discount above the role's limit" (they appear in the approval email and the inbox); **priority 10, 11 and 12**, ahead of the tenant's own rules (100 by default, such as an amount threshold): the engine applies the first matching active rule, so a document with an exception goes to the exception's rule (and the approver's approval limit still applies). With several exceptions the credit rule wins, then the minimum price.
- **One step for the Sales Manager role** (SPEC §4.1: "اعتماد أوامر البيع", price lists and discounts), **escalating after 24 hours to the General Manager** ("اعتماد المستندات اللي فوق الحدود"): the step model gains `EscalateToRoleId` (rule step and request step, migration `DefaultApprovalRules`), resolved when the step escalates to the role's earliest active holder who may approve the amount; with no such holder the step goes to the account owner, as before. A Sales Manager who cannot approve an amount routes the step the same way at once (approval limits). The submitter never approves their own exception (`AllowSelfApproval = false`).
- **The company's settings do not change**: discounts and minimum prices are still refused by default and the credit check follows the customer's control (Block by default); the rules only route what a company sends for approval. The rules are seeded whatever the plan, like the number series.
- **New tenants** get them from `DefaultApprovalRulesSeeder` (Core, `ITenantSeeder` order 40, after the roles of Identity's seeder, order 20). Sales registers them with `AddDefaultApprovalRules` (Core contract `DefaultApprovalRule`); a later module adds its own the same way.
- **Existing tenants** get them at the next start-up (the tenant upgrade runs the idempotent seeders, as the roles scope did for the Account Owner). Each rule is created **once**: a seed marker (`core.SeedMarkers`, key `approval-rule:{type}:{fact}`) is written with it, so a rule the tenant **edited, deactivated or deleted is never touched or created again**. A rule whose role is missing waits for a later start-up. The rule carries its `SeedKey` (in the API's `ApprovalRuleDto`), for information only.
- **Not protected**: unlike the seeded segregation-of-duties rule (`SYSTEM_RULE`: it keeps its permissions and cannot be deleted, because it encodes a SPEC rule), a seeded approval rule is an **ordinary rule**: SPEC §4.3 leaves approval routing to the tenant ("قواعد اعتماد يعملها العميل"). Deactivating or deleting it brings back `APPROVAL_RULE_REQUIRED` for that exception, which is the tenant's choice.
- Core and Identity: `ITenantUserDirectory.RoleIdAsync(roleKey)` (the seeder finds the roles by key) and `UsersInRoleAsync` ordered by joining date.

## Consequences

- P13 sells with `ISalesPricing` (online) or the snapshot + `PricingRules.Resolve` (offline), posts with `IPosSales` (idempotent) and prints labels through `ILabelPriceSource`; P44/P45 (and P21, P46) consume `SalesDocumentIssued`, read `ISalesEInvoices.FindAsync` and write back with `RecordStatusAsync`.
- Every posting is one tenant transaction across Sales, Accounting, Partners, Tax, Treasury and Inventory; a failure anywhere rolls everything back.
- The credit lock is per customer and company: postings of different customers never wait for each other.

## Not done (open items)

- **Back-to-back** purchase requests from an order (`IPurchaseRequests`) are not wired yet; neither are order revisions (quotations have revisions; an approved order goes back to draft with `reopen`).
- POS negative-stock policy: since P13 ([ADR 0015](0015-point-of-sale.md)) a sale made offline goes below zero by policy (`PosSaleRequest.AllowNegativeStock`) and shows on the POS negative-stock report; an online one follows the stock ledger's company setting.
- Commission rates per item group apply to the sales basis only; no commission on margin; target per item group not built.
- The tax invoice print shows the ZATCA Phase 1 QR; the Phase 2 XML, signing and clearance are P45, the ETA submission P44 (states stay `Pending` until then where e-invoicing is mandatory).
- Customer statements by email reuse P6’s statement and P4’s email; no sales-specific statement (WhatsApp is P46).
- Price lists per branch, customer-specific item prices outside a list, and promotions by time of day are not built.
