# ADR 0013 — Purchasing: requests, RFQs, orders with revisions, receipts through the warehouse flows, bills with a three-way match and payment hold, landed cost, returns and debit notes

- Status: Accepted (2026-11-23)
- Phase: P11 in [PHASES.md](../../PHASES.md) · builds on [ADR 0003](0003-document-lifecycle.md) (documents), [ADR 0006](0006-general-ledger.md) (journal), [ADR 0007](0007-partner-subledger.md) (vendor subledger), [ADR 0008](0008-treasury.md) (payment vouchers), [ADR 0009](0009-tax-engine.md) (taxes), [ADR 0010](0010-inventory-core.md) (stock ledger) and [ADR 0011](0011-inventory-operations.md) (warehouse flows, commitments, replenishment), [ADR 0012](0012-roles-limits-and-duties.md) (roles and duty conflicts)

## Context

SPEC §6 asks for the full purchase cycle: purchase requests (also from reorder points), RFQs to several vendors with a comparison, purchase orders in the vendor's currency with approval, goods receipts with batches and serials and tolerances, vendor bills with taxes and a three-way match that holds payment, payments and advances, landed cost, returns and debit notes, vendor price lists and rating, and the purchasing reports. Every money effect already has an owner: the journal (P5), the vendor's subledger (P6), the treasury voucher (P7), the tax engine and ledger (P8), the stock ledger and its late cost (P9), the warehouse flows and the expected receipts (P10). P11 must compose them — one tenant transaction per posting, prepare/record — and add no second ledger. Exit criteria: request → RFQ → order → partial receipt → bill → payment with the GL, GRNI, the vendor balance, stock and cost right at each step; a three-way-match difference holds the bill and blocks its payment until it is released; landed cost lands in the stock before a sale and splits between stock and COGS after a partial one.

## Decision

### 0. Where it lives

A new module **Purchasing** (module key `purchasing`, schema `pu`, `PurchasingDbContext`, migration `Purchasing`), in the **standard** and **development** plans (the shared core of SPEC §12). Permissions are `pu.*`; errors are `PU_*` (`PurchasingErrorCodes`). Its contract project `Makhazin.Modules.Purchasing.Contracts` references **Core.Contracts only**, and no other contract references it: P7 and P10 call purchasing back through hooks Purchasing implements (`IVendorPaymentPolicy`, `IReplenishmentTarget`, `IWarehouseFlowListener`) — the architecture tests check both.

| Document | Type key | Prefix | Posting means |
| --- | --- | --- | --- |
| Purchase request | `pu.request` | PR | released (no money) |
| Request for quotation | `pu.rfq` | RFQ | released: can be sent and answered |
| Purchase order | `pu.order` | PO | released: expected receipts in the stock, approval on `amountBase` |
| Goods receipt (GRN) | `pu.receipt` | GRN | stock in at the order price; Inventory / GRNI |
| Vendor bill | `pu.bill` | BILL | GRNI cleared, price difference, taxes, the vendor's payable; three-way match |
| Purchase return | `pu.return` | PRT | stock out at the receipt cost; GRNI (unbilled part) |
| Debit note | `pu.debitNote` | DN | the vendor's debit: returns after billing, price differences, other credits |
| Landed cost | `pu.landedCost` | LC | a vendor's charges spread on receipt lines as late cost |

All are P3 documents (draft → [approval] → posted → cancelled by a posted reversal), numbered per type and year, frozen once posted, with Copy From links (`IDocumentLinks`), a timeline, custom fields, attachments, lists, search, print models, the recycle bin for drafts and email. The receipt type has no approval.

### 1. Requests and RFQs

- A request names items (or free-text needs), quantities, the warehouse, the date needed and a suggested vendor. Origins: manual, **replenishment** (P10's `IReplenishmentTarget`: buy suggestions become request drafts in the caller's transaction; while purchasing is off nothing is created and P10 keeps them recorded), or another module through `IPurchaseRequests` (P12 back-to-back, P28/P32 later).
- Remaining = requested − linked onward (RFQ or order lines, through Core's line links), so a request is consumed once.
- An RFQ goes to several vendors; on send each vendor gets an email with its own bilingual PDF (vendors without email are refused with `PU_RFQ_NO_EMAIL`). Answers are typed by the buyer (`PUT …/vendors/{vendorId}/response`) or come from the vendor portal later (`IRfqResponses`, P23): currency, per-line price, lead time, minimum quantity, validity, payment days.
- **Comparison** per line: price in base currency at today's rate (cheapest = 1, others min/price), lead time ((min + 1)/(days + 1)), payment terms (longest credit = 1), weighted by the company's weights (default 60/25/15, overridable per call, normalised); expired quotes rank last with 0; a vendor's score is the average over all lines. **Award** (per line or whole vendor) creates one order draft per vendor at the quoted prices in the quote's currency (price source `Rfq`).

### 2. Orders

- In the vendor's currency at the day's rate (or a given one); prices default from the **vendor price list** (valid on the date, the line's unit and currency, the highest minimum quantity reached), else the vendor's last purchase price (P9's approved vendors), else typed. Taxes come from `ITaxEngine` (VAT, non-recoverable, withholding from the vendor's profile), lines may be stock, service or expense (an account).
- **Approval** uses P3's rules with the facts `amount`, `amountBase` and `amountDocument`; the rule compares the base amount, so a USD order and an EGP order meet the same threshold.
- **Release** (posting) books the **expected receipt** in the stock (`IStockCommitments.ExpectAsync`, source `pu.order`, the root order id, the root line id): available-to-promise and replenishment see it at once. It is idempotent: requested − consumed.
- **Change after approval** = **revision**: `POST /orders/{id}/revise` creates a draft `PO-…-R2` (same root order and root line ids); posting it (with approval again) supersedes the previous version (cancelled with a reason, its Copy From links moved), and re-books the expected quantities. Receipts already made stay on the root lines, so a revision can never order less than was received. `reopen` sends an approved order back to draft.
- **Close short** (`POST /orders/{id}/close`) records a closure per line (who, when, why) and releases what was still expected; a receipt that closes short does the same.
- Vendor confirmations (date, reference) are recorded on the order (`IPurchaseOrders.RecordConfirmationAsync` for P23, or the buyer).

### 3. Receipts (GRN)

- **Copy From** an order: what remains to receive (ordered − received − closed). Quantity tolerance per company, vendor, item or vendor-item (most specific wins): over the over-receipt % needs `pu.receipts.overTolerance` (`PU_OVER_TOLERANCE`); under the under-receipt % the remainder closes automatically.
- **Valued at the order's net price** (with non-recoverable taxes) converted at the receipt date's rate (the order's rate if none): the stock entry carries that `UnitCost` and the journal is **Inventory against GRNI** (`grni` purpose) under the receipt's identity. Non-stock lines (services) post nothing at receipt; they are matched by quantity only.
- **Batches and serials** per line (lots), checked against the item's tracking; the **last purchase price** (P9) is updated in the order currency.
- **The warehouse flows (P10)** run every receipt: in a one-step warehouse, posting creates and completes a flow (`CompleteOn`) — one stock and journal posting; in a 2- or 3-step warehouse posting is refused (`PU_RECEIPT_IN_WAREHOUSE_FLOW`) and the storekeeper starts the flow (`POST /receipts/{id}/start-flow`); the receipt's **`IWarehouseFlowListener`** records each step (received quantities, lots, value, rejects) inside the step's transaction and **posts the receipt (number, links, commitments, last price) when the flow completes** — through Core's new `IDocumentLifecycle.PostForProcessAsync` (no permission, branch or module check, types without approval only), because the storekeeper finishing the put-away may not hold `pu.receipts.post` and the plan may have dropped purchasing meanwhile. Each receive step also checks the over-receipt tolerance (the flow itself accepts generously), refusing the step without `pu.receipts.overTolerance`. The external step's journal is the receipt's (P10 posts it under the source identity), so the GL drills to the GRN. A rejected quantity at inspection stays received (it went to Damaged); a vendor return sends it back.
- Cancelling a receipt reverses its flow (`reverseDone`), restores the expected quantities and is refused once it was billed or returned.

### 4. Bills and the three-way match

- **Kinds of line**: from a receipt line (Copy From receipts, one vendor and currency), from an order line not received (services, or goods billed before they arrive), or an expense line (account; an expense bill has no order at all).
- **Posting a receipt line** (`BillMath.Split`): the matched quantity clears **GRNI at the receipt's value**; the difference between the bill value in base currency and that value is a **late cost on the receipt line** (`IStockLedger.PrepareCostAdjustmentAsync`, keyed by the receipt line: stock still held gets it, the sold part goes to COGS); by setting `billFxDifference = FxGainLoss` the rate part goes to the realised FX accounts instead and the stock keeps the receipt's rate. A quantity billed beyond the receipt stays in GRNI at the bill value until the goods come. Order-kind stock lines go to GRNI, others to their account (`purchaseExpense` purpose by item or vendor group).
- **Taxes** through `ITaxLedger` (input VAT, non-recoverable into the cost or expense, **withholding** from the vendor's profile or the line, Egypt's W-codes) — recorded with the bill for the tax returns. The vendor's payable is the balancing line (`IPartnerLedger`, kind Invoice, due date from the payment term or given), in the bill's currency.
- The **vendor invoice number** is unique per vendor (posted and draft bills, cancelled ones excluded): `PU_DUPLICATE_VENDOR_INVOICE`.
- **Three-way match** per order line (`ThreeWayMatch.Check`): quantity billed against received (stock lines; other lines against received, else ordered) and the bill's price against the order's, each with a % tolerance (company / vendor / item override) and an **amount tolerance** (a materiality floor in base currency). A lower price or quantity never holds. Exceptions are stored on the bill (kind, expected, actual, %, base difference, tolerance).

### 5. Payment hold

A bill with exceptions posts (the liability is real) but is **held**: a `BillHold` row (purchasing's workflow: status Active / Released / Resolved, reason, who released it and why, the debit note that resolved it) and a **`PaymentHold` in the partner subledger** (P6: `IPaymentHolds.PlaceAsync / ReleaseAsync / ForSourceAsync`). The subledger is where it is enforced, so no screen can get around it: `SettleAsync` refuses an allocation to a held source (`BP_ITEM_ON_HOLD`), oldest-first and suggested allocation skip held items, open items carry `OnHold`, and P7's voucher refuses to allocate to one at draft time. The purchasing pay screen refuses at once (`PU_BILL_ON_HOLD`), as does applying advances.

- **Release**: `POST /bills/{id}/release-hold` with a reason, behind the sensitive permission **`pu.bills.releaseHold`** (finance manager, branch manager, GM; not the purchasing officer), audited and on the bill's timeline.
- **Resolve**: a debit note for the difference against the bill resolves the hold and settles against the bill.
- Alerts: `pu.billOnHold` when placed, `pu.billDue` before the due date, `pu.lateOrder` for late orders (daily job `pu:alerts`).

### 6. Payments and advances

Bills are paid through **P7's `ITreasuryVouchers`** (a posted payment voucher allocated to their open items, oldest due first) — box rights, payment limits, cash payout limits, approval rules and cheques are the treasury's. **Advances** to an order's vendor are P7 advance lines (`IsAdvance`, vendor advances account) with the order as source; **apply advances** settles them against a bill (`IPartnerLedger.SettleAsync`).

**Segregation of duties** (SPEC §4.1 "اللي يعمل أمر الشراء مايدفعش للمورد"): P7 calls every registered `IVendorPaymentPolicy` when a vendor payment voucher posts, with the sources it settled. Purchasing's policy finds whether the payer created any version of an order behind those bills (or the advance's order) and whether the tenant's duty rule `pu.orders.create × tr.payments.post` applies to them (`IDutyConflicts`; the owner and holders of the Account Owner role are exempt, as in the access review). The company's policy then **warns** (default: the payment goes through, the warning is returned, the audit log gets `CreatorPaidVendor` and the bills' timeline `creatorPaid`) or **refuses** (`PU_CREATOR_CANNOT_PAY`) — whichever screen made the voucher.

### 7. Landed cost

A landed cost document is a vendor's invoice (freight, customs, insurance, other) with its taxes, spread on chosen **receipt lines** by value, quantity, weight, volume or manual amounts (`LandedCostAllocation.Spread`: largest remainder, the total kept to the cent). Posting makes one **late cost per receipt line** (`PrepareCostAdjustmentAsync`, no counter: the vendor line balances): the part on stock still held raises its cost, the part on what was already sold goes to COGS — so before a sale it is all stock, after a partial sale it splits by the quantities. A preview shows unit cost before and after per line. `ILandedCosts` lets P24 (import/customs) create the same document from its own records.

### 8. Returns and debit notes

- A return is made from a receipt (`POST /receipts/{id}/return`): lines name the receipt line, batch or serials; it can never exceed received − returned (`PU_RETURN_EXCEEDS_RECEIVED`). It leaves **at the receipt's cost** (`AppliesToEntryId` on the receipt's stock entry, a one-step outbound flow with counter `grni`).
- The quantity **not yet billed** lowers GRNI and the order's billable quantity — nothing else. The quantity **already billed** creates a **debit note draft** at the bill's price and taxes (line kind Return): posting it debits the vendor, credits GRNI at the goods' cost, the price difference to the purchase price variance, and reverses the input VAT (tax kind CreditNote).
- Other debit notes: a **price difference** on a bill line (a negative late cost on its receipt line, or GRNI / the expense), or an account line (rebates). Against a bill it settles with it and resolves its hold. It may not exceed the bill (`PU_DEBIT_NOTE_EXCEEDS_BILL`).

### 9. Vendor price lists, rating and reports

- Price lists per vendor, item, unit, currency, minimum quantity and validity (no overlaps for the same minimum), importable from Excel/CSV (`pu.priceLists`).
- **Vendor rating** per period: on-time (received by the expected date + grace), return rate, price variance against the reference price; score = 50% on time + 30% (1 − return rate) + 20% price.
- Reports, JSON and xlsx/pdf: open and late orders, purchases by vendor or item, price history, **GRNI reconciled to the GL** (per vendor and order: received − billed − returned + notes, against the GRNI account balance; `isReconciled`), bills on hold, vendor rating. **Vendor aging is P6's** (`/api/partners/reports/aging?role=Vendor`), not duplicated.

### 10. Access

Resources `pu.requests`, `pu.rfqs`, `pu.orders`, `pu.receipts`, `pu.bills`, `pu.returns`, `pu.debitNotes`, `pu.landedCosts` (document actions), `pu.priceLists` (CRUD), `pu.setup`, `pu.reports`; sensitive `pu.bills.releaseHold`, `pu.receipts.overTolerance`. Areas: purchasing (Purchasing area), receipts and returns also on Receiving (the storekeeper receives without prices), bills also on Accounting & Treasury → Payables. The purchasing officer does not post bills, debit notes or landed costs, nor change the settings; the accountant and finance post them; the treasurer reads bills to pay them. **Purchase prices and amounts** carry `sensitive.viewPurchasePrice` on every DTO, list column, report and export column, and the **write rule** applies: a user without it cannot type a price (it stays the default) — the storekeeper receives and counts without seeing a price. Data scope: a user sees the documents of their branches (`BRANCH_OUT_OF_SCOPE` on create).

### 11. Posting setup and charts

Two new posting purposes: `purchaseExpense` (by item group, by vendor group) and `purchasePriceVariance` (by item group). The EG and SA chart templates gain `510104` purchase price variance and `520210` purchased services and supplies; existing tenants map the two purposes to accounts of their choice in the posting setup before the first bill that needs them.

### 12. Changes to other modules

- **Core**: `IDocumentLifecycle.PostForProcessAsync` (above); posting keeps a number the document already carries (`Number ??=`: an order revision is `PO-…-R2`).
- **Partners**: `PaymentHold` table and `IPaymentHolds`; settlement and oldest-first skip held items; `PartnerItemInfo.OnHold`; `BP_ITEM_ON_HOLD`; `IPartnerDirectory.FindByCodesAsync` (price-list import). Migration `PaymentHolds`.
- **Treasury**: `IVendorPaymentPolicy` called when a payment voucher posts; allocation to a held item refused at draft time.
- **Identity**: `IDutyConflicts.ForUserAsync` returns nothing for the owner or a holder of the Account Owner role (as the access review and role warnings already did).
- **Inventory**: `IItemVendors.UpdateLastPurchasePricesAsync` (one call per receipt); a flow step consumes its lines' commitments in one query (performance of a 100-line receipt).
- **Accounting**: purposes `purchaseExpense`, `purchasePriceVariance`; template accounts 510104 and 520210. **Platform**: purchasing in the standard and development plans.

## Consequences

- P12 reuses the patterns as they are: sales order with commitments, delivery through the outbound flows and the listener, invoice with taxes and the customer subledger; `IPurchaseRequests` gives it back-to-back purchasing.
- P23 (vendor portal) uses `IPurchaseOrders` (orders of a vendor, confirmations) and `IRfqResponses` (answers); P24 (imports) uses `ILandedCosts`.
- The hold is a subledger feature, so P12/P13 could hold customer items the same way later.
- Each posting is one tenant transaction across Purchasing, Accounting, Partners, Tax, Inventory and Treasury; a failure anywhere rolls everything back.

## Not done (open items)

- Withholding at payment time (P7's voucher lines take VAT-type codes only): withholding is on the bill.
- Returns always leave in one step (no outbound flow for a multi-step warehouse yet).
- The GRNI report does not show debit-note price differences on order-kind stock lines separately; a price difference billed before the goods arrive stays in GRNI until they do.
- Existing tenants' charts lack 510104 / 520210 (set the purposes manually); the FX-to-gain/loss option is per company only.
- The vendor portal, EDI and automatic email intake of vendor answers are P23.
