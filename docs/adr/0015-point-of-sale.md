# ADR 0015 — Point of sale: terminals and registered devices with their own number series, shifts with a float, cash in and out and a counted close, offline bootstrap, delta and an idempotent ordered sync, receipts posted through the sales contract, per-receipt or per-shift ledger entries, supervisor overrides, X/Z reports and the negative-stock report

- Status: Accepted (2026-11-23)
- Phase: P13 in [PHASES.md](../../PHASES.md) · builds on [ADR 0006](0006-general-ledger.md) (journal), [ADR 0008](0008-treasury.md) (cash boxes, treasury postings), [ADR 0009](0009-tax-engine.md) (offline tax calculator, register), [ADR 0010](0010-inventory-core.md) (stock ledger, negative stock), [ADR 0011](0011-inventory-operations.md) (outbound flows, scale label formats), [ADR 0012](0012-roles-limits-and-duties.md) (role limits, trusted devices) and [ADR 0014](0014-sales.md) (`IPosSales`, `ISalesPricing`, `PricingRules`)

## Context

SPEC §7 asks for a fast cashier screen that keeps selling when the internet drops: shifts with a float, cash in and out, a counted close with a variance and a shift report; split tender with change; an 80 mm receipt; returns linked to their receipt within the cashier's permissions; scale labels (§5.8); customer lookup by mobile. SPEC §3: items, prices, customers and rules cached on the device, each offline device with its own number series, a queue synced to an idempotent API by client ids, the server the source of truth for stock, offline sales that push an item negative shown on a post-sync report. Every receipt carries an e-invoice status and an outbox event for P44 (decision D11). Stock and tax are recorded per receipt; the GL entry per receipt or summarized per shift by a setting. P12 already owns prices, discounts, the POS sale document (`sa.posSale`), its return and credit note, and their posting (`IPosSales`); P13 must not post a second way. The Angular PWA is not part of this phase's code: the server contract below is what it is built against.

## Decision

### 0. Where it lives

A new module **Pos** (module key `pos`, schema `pos`, `PosDbContext` order 120, migration `PointOfSale`), in the new public **retail** plan (`باقة التجزئة`: the core modules + `pos`) and the **development** plan; the standard plan does not include it (SPEC §12: POS is a retail add-on). Permissions `pos.*` and two sensitive ones, errors `POS_*` (`PosErrorCodes`, ProblemDetails `code` or an item result's `code`).

- `Makhazin.Modules.Pos.Contracts` references only SharedKernel and BuildingBlocks (no module references it yet): the error codes, the enums, the flags, the **pure rules the PWA ports** (`PosTender.Settle`, `PosCash.Expected/Variance`, `DeviceNumbering`, `SyncOrdering.Order`, `SyncConflicts.Classify`, `PosScale.Line`, `ShiftSummary.Aggregate`) and the `PosShiftClosed` outbox event.
- The module references the Accounting, Partners, Treasury, Tax, Inventory, Sales, Core, Identity, Organization and Workspace contracts. Sales, stock, tax and treasury effects of a receipt are **always** posted by Sales through `IPosSales` (P12) in the same tenant transaction as the POS rows (prepare/record); POS posts only its own entries: cash movements, the shift's variance and (per-shift mode) nothing else — the summary is posted by Sales too.

Tables: `Settings` (per company, temporal), `Terminals` (+ `TerminalPaymentMethods`, temporal, soft delete), `Devices`, `Shifts` (+ `ShiftCounts`), `Receipts` (+ `ReceiptLines`, `ReceiptPayments`, `ReceiptTaxes`), `CashMovements`, `CashReasons` (temporal, soft delete), `Pins`, `SyncRecords` and `NegativeStockEvents` (not audited: logs; receipt lines, payments and taxes are not audited either: immutable copies of the audited sales document, the receipt header is). Quantities `decimal(19,6)`, money `decimal(19,4)`, unit prices `decimal(19,6)`.

### 1. Settings (per company)

`GlMode` (**PerReceipt** / PerShift), `AllowOffline` (true), `ShiftAlertHours` (12), `VarianceAlertAmount` (50, base currency), `CustomerCacheLimit` (5,000 customers in the snapshot), receipt header and footer (Arabic and English). `GET/PUT /api/pos/settings?companyId=`.

### 2. Terminals, payment methods and cash reasons

A terminal: code (upper letters and digits, ≤ 10, unique in the tenant, fixed once it has devices), names, branch, warehouse (of the branch), **cash box** (a P7 cash box of the company: the till), `RequiresTrustedDevice`, `OneShiftAtATime`, active. Its payment methods: a key (`cash`, `card`, …), kind **Cash / Card / Other**, names, the P7 treasury account it posts to, order, active. Exactly one active Cash method, on the terminal's cash box; a card method on a bank account (a card-clearing account: the chart templates add `120291 مدفوعات البطاقات تحت التسوية` with the new posting purpose `cardClearing`). A terminal moves to another branch only while it has no shifts, and is deleted only without shifts.

A cash reason: code, names, company, direction (In / Out / both), the counter — a **treasury account** (a transfer between boxes, e.g. a float top-up from the main box) or a **GL account** (leaf, active, not a control account: petty expenses). Cash in/out at a till always names a reason (§3 "بسبب").

### 3. Devices

A device is registered on a terminal by a user with `pos.terminals` Edit (`POST /api/pos/terminals/{id}/devices {name, authoritySerial?}`): it gets the next sequence on the terminal (≤ 99), its code **`{terminal}-{seq:00}`** (`T01-02`, unique in the tenant) and a random **device key** shown once (only its SHA-256 is stored, audit-masked). When the terminal requires a trusted device the registering session must be bound to a P2 trusted device of the terminal's branch (ADR 0012); the device remembers it, and every later call must come from a session bound to that same trusted device (`POS_TRUSTED_DEVICE_REQUIRED`).

- **Number series**: receipts (sales and returns share one running number) `T01-02-000123`, shifts `T01-02-S0007`, cash movements `T01-02-C0003`. Two devices never make the same number, so numbers made offline never collide; the server keeps the high-water marks (`LastReceiptSeq`, …) moved only forward with a single `UPDATE … WHERE seq < @n` and returns them with every bootstrap and sync. A receipt whose number is taken by another document (it cannot happen through the series, only through a restore) gets the next number of the series, flagged `numberReassigned`. `GET /api/pos/devices/{id}` shows the device, its next numbers, the **gaps** in its receipt series and its last 50 sync records.
- **Calls**: the device sends `X-Pos-Device: {deviceId}` and `X-Pos-Key: {key}` with the user's bearer token (`POS_DEVICE_REQUIRED` 400; `POS_DEVICE_NOT_FOUND`, `POS_DEVICE_KEY_INVALID`, `POS_DEVICE_REVOKED`, `POS_TERMINAL_INACTIVE`, `POS_TRUSTED_DEVICE_REQUIRED` 403). The device must be in the user's branch scope.
- **Revocation** (`POST /api/pos/devices/{id}/revoke {reason, acceptUntil?}`): the device's key stops working for the bootstrap and everything online at once; its sync still answers so that what it made **before** the cut-off (`acceptUntil`, default the revocation time, compared with the item's `createdAt`) is posted (flagged `deviceRevoked`) and what it made after is rejected (`POS_DEVICE_REVOKED`); the sync response says `revoked: true` so the PWA wipes its cache. A device's `createdAt` is its own clock: a revoked device that lies about it is the residual risk, bounded by `acceptUntil` and visible in the sync records.

### 4. Shifts

- **Open** (a sync item, online or offline): the client's id becomes the shift's id; number of the device's series; opening float ≥ 0; the cashier (the syncing user by default) active and holding `pos.shifts` Create. **One open shift per device** (filtered unique index `IX_Shifts_DeviceId_Open`, plus an application lock per device): a second open is structural (`POS_SHIFT_ALREADY_OPEN`). `OneShiftAtATime` terminals refuse a second device's open online (`POS_TERMINAL_SHIFT_OPEN`, under a terminal lock); offline it is accepted and flagged `concurrentShift`. The shift records its GL mode at opening.
- **Cash in / out** (sync item `CashMovement`): number of the device's series, a reason of the right direction, amount > 0. A cash out above the cashier's `CashPayoutLimit` (ADR 0012) needs a supervisor (§6) online (`POS_CASH_PAYOUT_LIMIT`), is flagged offline. Posted at once in per-receipt mode, at the close in per-shift mode (`pos.cashMovement` source): Till / counter (a P7 transfer when the counter is a treasury account, else a GL line).
- **Close** (sync item `ShiftClose`): the counts per tender (cash required; a tender not counted is taken as expected), and the ids of **every receipt and cash movement the till made in the shift**. If some have not arrived the shift becomes **Closing** and the item answers `Pending` (`POS_CLOSE_WAITING`, `data.missing`); each later item of the shift tries to finish it, and resending the close answers its current state. A supervisor with `pos.shifts` Approve can **force-close** a shift (`POST /api/pos/shifts/{id}/force-close {reason, counts?}`) with what arrived. Items of a closed shift still post on their own (flagged `afterShiftClose`, outside the count).
- **Finalize** (one transaction): per-shift mode posts the summary (§8) and the held cash movements; then the totals; then one entry `pos.shift` step `close` with, per counted tender, its account against **Cash differences** (`cashDifferences`, 540103): short → Cash differences / Till, over → Till / Cash differences (through `ITreasuryPostings`); `ShiftCounts`, status Closed, the `PosShiftClosed` event, and the large-variance alert.
- **Expected cash** = float + cash sales − cash refunds + cash in − cash out (`PosCash.Expected`); variance = counted − expected. Non-cash tenders: expected = their sales − refunds.
- **X / Z report** (`GET /api/pos/shifts/{id}/report`): X while open (live), Z once closed — counts and totals of sales and returns (gross, discounts, net, tax, total), per tender (float, sales, refunds, in, out, expected, counted, variance), per tax code, cash in/out, voided lines and receipts (declared by the till), overrides, flagged receipts, the top items. Print (`/report/print?templateId=`: the 80 mm template by default, A4 available) and export (`/report/export?format=xlsx|pdf&lang=`).

### 5. Offline: bootstrap, delta, sync

#### 5.1 Bootstrap (`GET /api/pos/device/bootstrap`)

```jsonc
{
  "generatedAt": "…", "cursor": "<opaque>", "isDelta": false,
  "device":  { "id", "terminalId", "code": "T01-02", "name", "sequence", "registeredAt", "revokedAt", "acceptUntil", "trustedDeviceId", "lastSyncAt", … },
  "numbers": { "prefix": "T01-02", "nextReceipt": 124, "nextShift": 8, "nextCashMovement": 4,
               "receiptFormat": "T01-02-{seq:000000}", "shiftFormat": "T01-02-S{seq:0000}", "cashMovementFormat": "T01-02-C{seq:0000}" },
  "terminal": { "id", "code", "nameAr", "nameEn", "companyId", "branchId", "warehouseId", "cashBoxId", "requiresTrustedDevice", "oneShiftAtATime",
                "paymentMethods": [{ "key": "cash", "kind": "Cash", "nameAr", "nameEn", "treasuryAccountId", "sortOrder", "isActive" }] },
  "company":  { "id", "code", "nameAr", "nameEn", "country": "EG", "baseCurrency": "EGP", "currencyDecimals": 2, "timeZone" },
  "seller":   { "nameAr", "nameEn", "vatNumber", "commercialRegistration", "branchCode", "branchNameAr", "branchNameEn", "activityCode", "taxBranchCode", "street", … },
  "settings": { "glMode": "PerReceipt", "allowOffline": true, "shiftAlertHours": 12, "receipt": { "headerAr", "headerEn", "footerAr", "footerEn" } },
  "cashier":  { "userId", "displayName", "maxDiscountPercent": 10, "cashPayoutLimit": 100, "canReturn": false, "canDiscountAboveLimit": false,
                "canOverride": false, "seesAllShifts": false, "permissions": ["pos.sales.create", …] },
  "supervisors": [{ "userId", "displayName" }],          // holders of sensitive.posOverride in the branch with a PIN set; no PIN data
  "cashReasons": [{ "id", "code", "nameAr", "nameEn", "direction": "Out", "counterKind", … }],
  "openShift":   { "id", "number", "cashierId", "openedAt", "openingFloat", "status", "glMode" } | null,
  "catalog":  { /* P9 CatalogSnapshot: changed items with units, barcodes, scale code, tax category, group; scaleFormats; removed ids */ },
  "pricing":  { /* P12 PricingSnapshot: price lists, item prices, discount rules — resolved with PricingRules.Resolve */ },
  "taxes":    { "rules": { /* rounding */ }, "rates": [ /* TaxCalculationTax of the day */ ], "categories": [ /* with sales codes */ ], "defaultCategoryId" },
  "customers": [{ "id", "code", "nameAr", "nameEn", "mobile", "phone", "taxNumber", "partnerGroupId", "isActive" }],
  "customersTruncated": false
}
```

The till prices a line with `PricingRules.Resolve(pricing, query)` and taxes the receipt with `TaxCalculator.Calculate` (the same code the server runs), reads scale labels with the catalog's `scaleFormats` (`ScaleBarcodes.TryParse`, then `PosScale.Line`), and checks limits with `cashier`. The most recent customers (by change) up to the setting's limit; a customer not in the cache is found online by mobile (`GET /api/pos/device/customers?phone=`).

#### 5.2 Delta (`GET /api/pos/device/delta?cursor=`)

The same shape with `isDelta: true`: `catalog.changed` holds only items changed since the cursor (inactive ones with `isActive: false`, dropped by the till), `customers` only customers changed since; `pricing`, `taxes` and the configuration sections (`terminal`, `company`, `seller`, `settings`, `cashier`, `supervisors`, `cashReasons`) are **null when unchanged** and complete when changed (they are small; their hash is in the cursor). `device`, `numbers` and `openShift` always come. The cursor is opaque base64url JSON (`{v, catalog, customers, pricing, taxes, config}`); an unreadable or old-version cursor answers a full snapshot (`isDelta: false`). The catalog time in the cursor is the snapshot's time less 5 seconds (an item committed late is not lost; one changed within the overlap may come twice, which the till treats as an upsert). When more customers changed than the cache holds, `customersTruncated` is true and the till finds the rest online.

#### 5.3 Sync (`POST /api/pos/device/sync`)

```jsonc
{ "items": [
  { "kind": "ShiftOpen",    "clientId": "…", "createdAt": "2026-11-20T08:03:00+02:00", "sequence": 1, "offline": true,
    "shiftOpen": { "number": "T01-02-S0008", "openingFloat": 500, "cashierId": null, "notes": null } },
  { "kind": "Customer",     "clientId": "…", "createdAt": "…", "sequence": 2, "customer": { "name": "أحمد علي", "mobile": "01012345678" } },
  { "kind": "Sale",         "clientId": "…", "createdAt": "…", "sequence": 3, "offline": true,
    "sale": { "shiftId": "…", "number": "T01-02-000124", "date": "2026-11-20", "total": 114.00, "pricesIncludeTax": true,
              "lines": [{ "itemId", "quantity": 10, "unitPrice": 11.4, "unitId", "ruleDiscountPercent": 0, "ruleDiscountAmount": 0, "discountRuleIds": [],
                          "discountPercent": null, "isFree": false, "barcode", "scaleWeight", "batchNumber", "serialNumbers", "description" }],
              "tenders": [{ "methodKey": "cash", "amount": 200, "reference": null }],
              "documentDiscountPercent": null, "customerId": null, "customerMobile": null, "buyerName": null, "buyerTaxNumber": null,
              "override": { "supervisorId": "…", "pin": "2468" } | null, "voidedLines": 0, "voidedAmount": 0, "notes": null } },
  { "kind": "Return",       "clientId": "…", "return": { "shiftId", "number": "T01-02-000125", "date", "originalReceiptId", "lines": [{ "lineNo": 1, "quantity": 5 }],
                                                          "refunds": [{ "methodKey": "cash", "amount": 57 }], "total": 57, "reason", "override" } },
  { "kind": "CashMovement", "clientId": "…", "cashMovement": { "shiftId", "number": "T01-02-C0004", "direction": "Out", "reasonId", "amount": 30, "date", "notes", "override" } },
  { "kind": "ShiftClose",   "clientId": "…", "shiftClose": { "shiftId", "counts": [{ "methodKey": "cash", "counted": 672 }], "receiptIds": [ … ], "cashMovementIds": [ … ],
                                                              "voidedReceipts": 0, "voidedAmount": 0, "notes": null } }
] }
```

Response:

```jsonc
{ "serverTime": "…", "revoked": false, "numbers": { /* as in the bootstrap */ },
  "results": [ { "clientId", "kind", "status": "Accepted|Duplicate|Pending|Refused|Rejected|Failed", "code": null, "message": null, "details": null,
                 "flags": ["negativeStock", "offline"…], "data": { /* per kind */ } } ] }
```

`data`: Sale `{receiptId, number, total, tax, paid, tendered, change, paymentAdjustment, journalDeferred, eInvoiceStatus, negativeStockItems}`; Return `{receiptId, number, creditNoteId, creditNoteNumber, total, tax, refunded, refundAdjustment, eInvoiceStatus}`; ShiftOpen `{shiftId, number, glMode, openingFloat}`; ShiftClose `{shiftId, number, status, cashExpected, cashCounted, cashVariance, missing}`; CashMovement `{id, number, posted}`; Customer `{customerId, code, nameAr, existing}`. Results come back in the order sent.

- **Batch**: ≤ 500 items (`POS_BATCH_TOO_LARGE`, 400). The batch is **processed in a fixed order whatever order it came in** (`SyncOrdering.Order`): customers first; then shift by shift in the order the shifts were opened; inside a shift its open, sales, returns, cash movements, its close; ties by the device's sequence, time, position.
- **One transaction per item**, in its own DI scope (fresh contexts; the tenant and the user carried over): one bad item never rolls back the others.
- **Idempotency**: the client's id is the document's id (shift, receipt = sales invoice or credit note, cash movement, customer). Each item is processed under an application lock on its client id; its outcome is kept in `SyncRecords` with the SHA-256 of its canonical JSON. The same id with the same content answers **Duplicate** with the stored result (nothing posted again, even when the two copies arrive at once); with other content or another kind **Rejected** `POS_CLIENT_ID_CONFLICT`. Refused, rejected and failed outcomes are recorded too (attempts counted) but a later send is processed again.
- **Conflict rules** (`SyncConflicts.Classify`): the server is the source of truth for stock and posts what happened.
  - **Structural** → `Rejected` (never retry unchanged): device/key/revocation/trusted device, malformed payload (`POS_MALFORMED`), client id conflict, unknown or other device's shift (`POS_SHIFT_NOT_FOUND`, `POS_SHIFT_DEVICE_MISMATCH`), number not of the device's series (`POS_NUMBER_INVALID`), unknown tender (`POS_PAYMENT_METHOD_UNKNOWN`), unknown original receipt or line (`POS_RECEIPT_NOT_FOUND`, `POS_LINE_NOT_FOUND`), a second open shift, a return above what is left (`SA_RETURN_EXCEEDS_INVOICED`), unknown item or unit.
  - **Business rules** — discount above the limit, return without permission, cash out above the limit, wrong supervisor PIN, tenders that do not cover a walk-in sale (`POS_TENDER_INVALID`), negative stock (`INV_NEGATIVE_STOCK`), credit limit, inactive customer or blocked item, a second shift on a one-shift terminal: an **online** item (`offline: false`, the customer is still at the counter) is `Refused` with the code and nothing is stored; an **offline** item is **never refused for business drift**: it is posted and flagged (`discountAboveLimit`, `returnWithoutPermission`, `cashPayoutAboveLimit`, `overrideUnverified`, `negativeStock`, `priceChanged`, `totalAdjusted`, `concurrentShift`, `cashierInactive`, `afterShiftClose`, `deviceRevoked`), the sale posting with `AllowNegativeStock` and lenient master-data checks.
  - **Anything else** (a closed period, missing posting setup, a deadlock victim or a lock timeout) → `Failed` (`POS_SYNC_FAILED` for a database error, else the module's code): the till keeps the item and sends it again; the first failure raises the `pos.syncFailed` alert.
- **Tender drift**: the server re-prices nothing (prices are trusted from the till, P12 `TrustPrices`) but recomputes tax; when its payable differs from the till's total by rounding, the cash tender (else the last) is moved to the payable (`AdjustToPayable`, flag `totalAdjusted`, `paymentAdjustment` in the result).

### 6. Sales, returns and supervisor overrides

- **Sale** → `IPosSales.PostSaleAsync` with the client id, the receipt number, the shift, the terminal's warehouse, lines as priced by the till (list price, rule discounts and their ids, free lines, manual discount %), payments mapped to the terminal's treasury accounts (change taken off the cash tender: `PosTender.Settle`, cash last-first; no change on a card: a card above the due is `POS_TENDER_INVALID`). Walk-in sales pay in full; a known customer (an id, a customer item's client id, or a mobile matching one) may leave a balance (P12 credit check). The receipt row keeps the lines with barcode, scale weight, price-changed flag, payments (tendered and applied), taxes, flags, override, the device number and the `EInvoiceStatus` (P12 state + `SalesDocumentIssued` outbox event per receipt, kind `SimplifiedInvoice` for a walk-in).
- **Return** → `IPosSales.PostReturnAsync` with `PostCreditNote: true`: linked to a receipt (by id; lines by their line number, which the till knows even for a sale it has not synced) within what is left (P12), refunded per tender from the till (`TillRefund`), the credit note posted in the same transaction. A cashier needs `pos.returns.create` (§4.1: not granted to the cashier by default) or a supervisor override. `GET /api/pos/device/receipts/lookup?number=` answers a receipt with what is left per line.
- **Discount limit**: a manual line or receipt discount above the cashier's `MaxDiscountPercent` (rule discounts are policy, they do not count) needs `sensitive.discountAboveLimit` or a supervisor override.
- **Supervisor override**: a user with `sensitive.posOverride` sets a 4–8 digit POS PIN (`PUT /api/pos/pin`; PBKDF2-SHA256, 100,000 iterations, salted; 5 wrong PINs lock it 15 minutes). At the till the supervisor picks their name and types the PIN; the item carries `{supervisorId, pin}`, checked at the sync: active, PIN right, `sensitive.posOverride` + the permission of the action (`pos.returns.create`, `sensitive.discountAboveLimit` or within their own limit), branch in scope. Online a failure refuses the item (`POS_OVERRIDE_INVALID`, counts towards the lockout); offline it posts with `overrideUnverified`. `POST /api/pos/device/supervisor/verify {supervisorId, pin, action, amount?}` lets the till check while online. The PIN never leaves the server and is never stored on an item.
- **Customers**: by mobile online (`GET /api/pos/device/customers?phone=`; Egyptian and Saudi forms normalized) or created at the till (`POST /api/pos/device/customers {name, mobile, clientId}` online, a `Customer` sync item offline): an existing customer with the mobile is reused (`existing: true`), else a person customer is made (Partners `IQuickCustomers`, idempotent by id).
- **Receipt print**: `GET /api/pos/receipts/{id}/print-model` (bilingual model) and `/print?templateId=` (80 mm PDF by default; `pos.receipt` printable with an A4 template too). Saudi Arabia: "فاتورة ضريبية مبسطة / Simplified tax invoice" (returns "إشعار دائن مبسط") with the ZATCA Phase 1 QR (seller, VAT number, time, total, VAT) when the branch has a VAT number; Egypt: "إيصال بيع إلكتروني / E-receipt" with the seller's registration, branch code and, once P44 has it, the authority's id and QR. Header and footer from the settings.

### 7. Scale labels

The catalog snapshot carries P10's label formats; the till reads a label (`ScaleBarcodes.TryParse`) to an item by its scale code and a weight or a price; `PosScale.Line(isPrice, value, unitPrice)` gives the quantity (3 decimals) and amount (a price label: the weight the price buys at the unit price). The line carries the label (`barcode`) and the weight (`scaleWeight`), kept on the receipt line. A cable-connected scale is P47.

### 8. Posting

| Event | Debit | Credit | Who / when |
| --- | --- | --- | --- |
| POS sale (walk-in) | Till (cash) · Card clearing (card) · other tender's account | Sales · Output VAT (· Sales discounts if separate) | Sales, per receipt, or in the shift summary |
| POS sale (cost) | COGS | Inventory | Sales' outbound flow, **always per receipt** |
| POS sale to a customer | Customer (open item; paid part settled) | Sales · Output VAT | Sales, always per receipt |
| POS return (walk-in) | Sales returns · Output VAT | Till / tender account | Sales (credit note), per receipt or in the summary |
| POS return (stock) | Inventory | COGS | Sales' return flow, per receipt |
| Cash in | Till | Main box (transfer) / GL account | POS, at once (per receipt) or at the close (per shift) |
| Cash out | Expense account / other box | Till | the same |
| Cash short / over at close | Cash differences / Till | Till / Cash differences | POS, step `close` of the shift |

- **Per receipt**: each receipt's own entry (`sa.posSale` / `sa.creditNote`), tax register rows and treasury movements.
- **Per shift**: walk-in receipts are posted with their stock, cost, tax calculation and e-invoice state but their GL entry and treasury movements are **deferred** (`JournalDeferred`); at the close Sales posts (`IPosSales.PostSummaryAsync`) **one entry per date** under the shift (`pos.shift`, steps `sales:yyyyMMdd` and `returns:yyyyMMdd`): sales by item group and cost center, discounts if separate, the tax lines merged per account and **tax register rows per receipt** (line key = receipt id, so the register keeps per-receipt detail), one treasury movement per (account, tender). Receipts to a customer always post per receipt (their open items). Receipts that arrive after the close post per receipt. A deferred or summarized receipt cannot be cancelled on its own (`SA_POS_SUMMARIZED`). The summary marks its receipts (`JournalDeferred = false`, `SummaryStep`) with a set-based update in the same transaction: they are posted documents, which rule R2 keeps from tracked changes. The per-receipt detail (lines, payments, taxes) stays in `pos.Receipts*` and Sales whatever the mode.
- Treasury postings of POS processes pass `SkipAccessCheck` (the cashier has no treasury screens: ADR 0012).

### 9. Negative-stock report

When a synced sale takes an item below zero in its warehouse (only offline items can: online ones are refused), each line is recorded (`NegativeStockEvents`: item, warehouse, terminal, device, shift, receipt, quantity, on hand after, short quantity, offline, time). `GET /api/pos/reports/negative-stock?companyId&from&to[&terminalId&itemId&offlineOnly=true]` answers the rows and, per item, the receipts, total short quantity and the stock now; `/export?format=xlsx|pdf`. The cost is resolved by P9 when stock arrives.

### 10. Access (SPEC §4.1)

Resources `pos.terminals` (View/Create/Edit/Delete), `pos.shifts` (View/Create/Edit/Approve/Print/Export), `pos.sales`, `pos.returns`, `pos.cashMovements` (View/Create/Print/Export), `pos.setup` (View/Edit), `pos.reports` (View/Print/Export); sensitive `sensitive.posOverride` (approve at a till with a PIN) and `sensitive.posAllShifts` (see every shift of the branches in scope). The §4.1 POS column: owner and general manager full; branch manager full + override + all shifts; finance manager, accountant, treasurer, sales manager and auditor view (+ all shifts); **cashier execute**: sells, opens and closes their own shift, cash in/out, reports facet `pos` — no terminals, setup or returns (by default). Without `sensitive.posAllShifts` a user sees **only their own shifts**, receipts and cash movements ("ورديته بس"), everywhere (lists, search, reports, prints): others answer 404. Branch scope applies to terminals, devices, shifts and receipts. Areas: Point of sale; setup also under Settings (financial); reports under Reports (facets `pos`, `financial`, `treasury`).

### 11. P4 services

Lists `pos.shifts`, `pos.receipts`, `pos.cashMovements`, `pos.terminals` (`/api/lists/{key}/query`, export); search group `pos.receipts` (receipt and device numbers, customer mobile digits, shift numbers); recycle bin for terminals and cash reasons; printables `pos.receipt` and `pos.shiftReport` (`PrintableDefinition.Thermal`: the default template is 80 mm, an A4 one is seeded too); alerts `pos.shiftOpenTooLong` (open longer than the setting, hourly job `pos:alerts`), `pos.largeVariance` (at the close), `pos.syncFailed` (first failure of an item), to the branch's holders of `sensitive.posAllShifts`; module gating (`pos` off: 403 `MODULE_DISABLED` on every POS endpoint and list, while `IPosSales` keeps working).

### 12. Concurrency

- Two devices syncing at once share nothing but the terminal (locked only for one-shift opens) and the stock ledger's own locks.
- The same item twice at once: the application lock on the client id serializes them; the second answers Duplicate.
- The same shift touched by two batches: the shift row is read `UPDLOCK` in each item's transaction; the device counters move with a conditional `UPDATE` (no row-version conflicts on the device row).
- Two opens on one device: the unique filtered index and the device lock; two opens on a one-shift terminal: the terminal lock.

### 13. Changes to other modules

- **Sales** (P12): `IPosSales` extended — `PosSaleLine` rule discounts, rule ids and free lines; `PosSaleRequest.Number`, `PosShiftId`, `DeferJournal`, `AllowNegativeStock`, `AdjustToPayable`; `PosSaleResult.Detail` (lines, taxes, totals, payments); `PosReturnRequest.Number`, `PosShiftId`, `WarehouseId`, `PostCreditNote`, `DeferJournal`, `IssuedAt`; `PosReturnResult` totals, lines, taxes, refunds; `PostSummaryAsync(PosSummaryRequest)` → `PosSummaryResult`; errors `SA_NUMBER_TAKEN`, `SA_POS_SUMMARIZED`. Invoices and credit notes gained `PosShiftId`, `JournalDeferred`, `SummaryStep` (credit notes `TillRefund`; migration `PosShiftSummary`). Lenient checks (inactive customer, blocked item) and negative stock only for POS postings that ask. A customer's till refund pays out of the till (`refund` step).
- **Core**: `IDocumentLifecycle.PostApprovedByProcessAsync(typeKey, id)` posts a draft of a type with approval as a process (the POS credit note).
- **Inventory**: `FlowRequest.NegativeStock` (a one-step outbound flow may go below zero by policy; batches short from the requested or last batch); `CatalogItem.GroupId` (offline group discount rules); `StockQuery.ItemIds` (the stock of a receipt's items in one query).
- **Partners**: `IPartnerDirectory.FindCustomersByPhoneAsync`, `CustomersChangedAsync` (+ `PartnerChange`), `IQuickCustomers.CreateAsync(QuickCustomerRequest)`.
- **Tax**: `ITaxEngine.DefaultCategoryAsync(companyId)`.
- **Accounting**: posting purpose `cardClearing`, template account 120291 (EG and SA).
- **Workspace**: `PrintableDefinition.Thermal` (80 mm default template).
- **BuildingBlocks** `ModuleKeys.Pos`; **Platform** the retail plan and `pos` in development; **Api** the module registered.

## Consequences

- The PWA is a thin client of two pure libraries it ports from the contracts (pricing, tax, tender, numbering, ordering, scale) and three endpoints (bootstrap, delta, sync); everything that changes books happens on the server, once, per client id.
- A receipt is a P12 document: everything sales does (reports, margin, e-invoice, returns) sees POS sales without a POS branch; P44/P45 send POS receipts from the same `SalesDocumentIssued` event.
- The variance and summary entries hang on the shift (`pos.shift`), so the shift's GL is one drill-down.

## Not done (open items)

- **The PWA client** (Angular, IndexedDB cache, service worker, sync queue, keyboard and touch UI, receipt printing via the print model or ESC/POS): not in this code. The server contract above, the pure rules in the contracts and the tests' `Till` driver (`tests/Makhazin.IntegrationTests/PosFixtures.cs`) are what it is built against; the POS endpoints are in the OpenAPI snapshot (`src/frontend/openapi/v1.json`).
- **D11** (Egyptian rules for issuing e-receipts offline): open. Every receipt carries its `EInvoiceStatus` and the outbox event; whether an Egyptian e-receipt may be handed over before the ETA accepts it, and the offline e-receipt UUID/QR, wait for D11 and P44. The receipt prints the authority's id and QR once P44 records them.
- ZATCA Phase 2 (XML, signing, the device's CSID — `Device.AuthoritySerial` is the slot) is P45; the Phase 1 QR is printed now.
- An offline supervisor override cannot be verified on the device (no PIN data leaves the server): it is verified at the sync and flagged when wrong.
- Promotions, loyalty points and gift cards at the till are P21; cable scales, cash drawers and card terminals P47.
- Per-shift mode summarizes walk-in receipts only; mixed currencies at one till are not supported (the till sells in the company's base currency).
- Device clock trust: offline items are ordered and cut off at revocation by the device's own times.
- **Time budget**: a 100-line receipt posts in about 1.2–1.4 s on a development machine (asserted under 3 s, PHASES §3.2). It used to take about 5.5 s, nearly all of it SQL Server compiling statements whose text changed with the line count (EF's 42-row batches and IN lists); the lines, flow rows, ledger rows, balances and audit rows of a long document are now written set-based with one statement per table (`[SetBasedWrites]`, README), and the items are read once. A 3-line receipt syncs in about 170 ms (30 in about 5 s), saved exactly as before.
