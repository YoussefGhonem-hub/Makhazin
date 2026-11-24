# ADR 0015 — Point of sale: terminals and registered devices with their own number series, shifts with a float, cash in and out and a counted close, offline bootstrap, delta and an idempotent ordered sync, receipts posted through the sales contract, per-receipt or per-shift ledger entries, supervisor overrides, X/Z reports, the negative-stock report, and Egyptian e-receipts issued offline (D11)

- Status: Accepted (2026-11-23); §14 (D11, Egyptian e-receipts offline) added 2026-11-24
- Phase: P13 in [PHASES.md](../../PHASES.md) · builds on [ADR 0006](0006-general-ledger.md) (journal), [ADR 0008](0008-treasury.md) (cash boxes, treasury postings), [ADR 0009](0009-tax-engine.md) (offline tax calculator, register), [ADR 0010](0010-inventory-core.md) (stock ledger, negative stock), [ADR 0011](0011-inventory-operations.md) (outbound flows, scale label formats), [ADR 0012](0012-roles-limits-and-duties.md) (role limits, trusted devices) and [ADR 0014](0014-sales.md) (`IPosSales`, `ISalesPricing`, `PricingRules`)

## Context

SPEC §7 asks for a fast cashier screen that keeps selling when the internet drops: shifts with a float, cash in and out, a counted close with a variance and a shift report; split tender with change; an 80 mm receipt; returns linked to their receipt within the cashier's permissions; scale labels (§5.8); customer lookup by mobile. SPEC §3: items, prices, customers and rules cached on the device, each offline device with its own number series, a queue synced to an idempotent API by client ids, the server the source of truth for stock, offline sales that push an item negative shown on a post-sync report. Every receipt carries an e-invoice status and an outbox event for P44; how an Egyptian e-receipt is issued offline is decision D11 (§14). Stock and tax are recorded per receipt; the GL entry per receipt or summarized per shift by a setting. P12 already owns prices, discounts, the POS sale document (`sa.posSale`), its return and credit note, and their posting (`IPosSales`); P13 must not post a second way. The Angular PWA is not part of this phase's code: the server contract below is what it is built against.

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
- **ETA POS** (D11): each device is one ETA POS with its own serial, made at registration and never changed or reused, its reported model and OS, and its ETA state (Pending, Active, Deactivated with the revocation): §14.8.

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

Lists `pos.shifts`, `pos.receipts`, `pos.cashMovements`, `pos.terminals` (`/api/lists/{key}/query`, export); search group `pos.receipts` (receipt and device numbers, customer mobile digits, shift numbers); recycle bin for terminals and cash reasons; printables `pos.receipt` and `pos.shiftReport` (`PrintableDefinition.Thermal`: the default template is 80 mm, an A4 one is seeded too); alerts `pos.shiftOpenTooLong` (open longer than the setting, hourly job `pos:alerts`), `pos.largeVariance` (at the close), `pos.syncFailed` (first failure of an item), to the branch's holders of `sensitive.posAllShifts`; the e-receipt alerts `pos.eReceiptDeadline`, `pos.eReceiptLate`, `pos.eReceiptCorrectionDue` (job `pos:eReceipts`, §14.6); module gating (`pos` off: 403 `MODULE_DISABLED` on every POS endpoint and list, while `IPosSales` keeps working).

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

### 14. Egyptian e-receipts offline (D11)

Decided 2026-11-24 (PHASES §4, D11). Applies only when the company's country is **Egypt** and its e-receipt setting is on (from a date); a Saudi company's offline simplified invoices are ZATCA's (P45) and nothing below touches them.

#### 14.1 The ETA's rules

Sources: the ETA SDK [receipt issuance FAQ](https://sdk.invoicing.eta.gov.eg/receiptissuancefaq/), [document serialization approach](https://sdk.invoicing.eta.gov.eg/document-serialization-approach/), [receipt v1.2](https://sdk.invoicing.eta.gov.eg/documents/receipt-v1-2/) and [return receipt v1.2](https://sdk.invoicing.eta.gov.eg/documents/return-receipt-v1-2/); the ETA's Arabic e-receipt FAQ, 22nd edition (7 Sep 2023).

- **Offline issuance is allowed.** A receipt must reach the ETA within **24 hours** of its `dateTimeIssued` (UTC); later ones are refused unless a **Late Submission Request** (raised on the portal, with a reason, from a yearly quota; it covers receipts up to 30 days old, which must then be submitted within 48 hours; the token is refreshed after approval) covers them.
- **The UUID is computed on the device**, with no ETA call: the receipt with `previousUUID` (and a return's `referenceUUID`) in it and `uuid` "", serialized in the ETA canonical form, SHA-256, 64 hex digits. No electronic signature is required for receipts (signature validation is not deployed).
- **`previousUUID`** is the UUID of the same POS's previous receipt *or* return receipt (one chain); it is "" only on that POS's first receipt.
- **QR** (printed as an image): `{portal}/receipts/search/{uuid}/share/{dateTimeIssued}#Total:{totalAmount},IssuerRIN:{rin}`.
- **One ETA POS per device**, with a serial that never changes (to change it: deactivate the POS, add another). POS are added on the taxpayer's portal (Pending) and activated through the Authenticate POS call.
- **Returns** (`receiptType` `r`) carry `referenceUUID` = the sale's UUID (mandatory), optionally `salesIssuedDateTime`; up to 540 days after the sale.
- **Corrections**: an invalid receipt is re-issued with its content fixed, a **new UUID**, the **same `previousUUID`** and `referenceOldUUID` = the UUID first printed for the consumer; later receipts are never re-chained; submitted within **96 hours** (72 h when the old UUID was never invalidated).
- **Buyer**: a business buyer (B) always gives its RIN and name; a person (P) from a threshold up (150,000 EGP in the ETA's v1.2 example; configurable per company).

#### 14.2 What the till does (the PWA ports this)

1. **Clock**: `dateTimeIssued` comes from a clock corrected by the server's (`serverTime` in the bootstrap, the delta, the sync answer and the heartbeat), written `yyyy-MM-ddTHH:mm:ssZ` (UTC), never ahead of the server.
2. **Builds the receipt** from the same `TaxCalculator` result it prices the sale with (`EtaReceiptBuilder.Build`, `Tax.Contracts`):

| Receipt field | Value |
| --- | --- |
| `header.receiptNumber` | the device's receipt number (`T01-02-000124`, P13 series; sales and returns share it) |
| `header.previousUUID` | the device's chain head ("" for its first receipt; after a reinstall, the bootstrap's `chainHead.uuid`) |
| `header.currency` | the company's currency (`EGP`); `exchangeRate` when another |
| `documentType` | `receiptType` `s` (sale) or `r` (return), `typeVersion` `1.2` |
| `seller` | `eReceipt.seller` of the bootstrap as is (its `deviceSerialNumber` is the device's ETA serial) |
| `buyer` | `type` `P` (walk-in) — with `id` (national ID) and `name` from `buyerIdThreshold` up; `B` with the customer's RIN and name |
| `itemData[i]` | `internalCode` item code, `description` item name, `itemType`/`itemCode` the catalog item's `taxCode` (GS1/EGS), `unitType` `eReceipt.unitTypes[unit code]`, `quantity`, `unitPrice` the line's exclusive unit price (5 decimals), `totalSale` = sales total, `commercialDiscountData` [discount] when > 0, `netSale` = net, `itemDiscountData` [items discount] when > 0, `valueDifference` when ≠ 0, `taxableItems` (`taxType`, `amount`, `subType`, `rate` for percentage taxes) from the line's taxes with an ETA type, `total` = the line's payable |
| totals | `totalSales` Σ sales totals, `totalCommercialDiscount` / `totalItemsDiscount` when > 0, `extraReceiptDiscountData` when > 0, `netAmount` Σ nets, `feesAmount` 0, `totalAmount` the ETA total (Σ line totals − extra discount), `taxTotals` per tax type, `paymentMethod` `eReceipt.paymentMethods[kind]` (C cash, V card, O other; a split tender takes the largest tender's), `adjustment` 0 |
| a return's lines | each returned line credited as P12's credit note credits it: the quantity returned at the sale line's posting net per unit (6 decimals), prices before tax, no discount; `referenceUUID` the sale's UUID, `salesIssuedDateTime` the sale's |

3. **Seals it** (`EtaReceiptUuid.Seal`): writes it with `uuid` "", hashes it (§14.3), writes it again with the UUID in `header.uuid`; builds the QR (`EtaReceiptQr.FromJson`); **advances its chain head** to the new UUID, durably, before printing. An online sale the server refuses for its e-receipt (`POS_ERECEIPT_*`) is rebuilt with the same number and the same `previousUUID` (the refused UUID never enters the chain), so online the head moves when the server accepts it.
4. **Prints** the 80 mm receipt with the UUID, the QR image and the mandatory fields (§14.8), and queues the sale or return with `eReceipt: { json, uuid, qr }` — the JSON **exactly as hashed** (a string, never re-serialized).
5. **Reports its queue**: `POST /api/pos/device/heartbeat` (every few minutes while it runs) and `queue` with each sync. It warns the cashier itself at 12 h and 20 h of its oldest unsynced receipt ("use another connection"), since an offline till cannot be reached.

#### 14.3 The canonical form and the UUID (exact)

`EtaSerializer.Serialize`, `EtaReceiptUuid.Compute` (`Tax.Contracts/EtaReceipts.cs`):

- Start at the **receipt object** (not the submission wrapper). Output = for each property, **in the order written**: `"` + the name upper-cased (invariant) + `"`, then its value:
  - an **object**: its properties, the same way (no braces);
  - an **array**: nothing more for the name itself, then for each element `"` + the array's upper-cased name + `"` + the element's value (so an array of two writes the name three times; an empty array writes it once);
  - a **string**: `"` + the value escaped as Newtonsoft's `JsonConvert.ToString` writes it — `"` → `\"`, `\` → `\\`, `\b \f \n \r \t`, any other control character and U+0085, U+2028, U+2029 as `\u` + 4 lower-case hex digits, everything else as it is (UTF-8, Arabic unescaped) — + `"`. A string the writer escaped differently (`\/`, `\u0645` for م) serializes the same: the value is decoded first;
  - a **number**: `"` + its JSON token **exactly as written** + `"` (`10.00000` stays `10.00000`, `0.0` stays `0.0`); it must match `-?(0|[1-9][0-9]*)(\.[0-9]+)?` (no exponent: `TAX_ETA_NUMBER_FORMAT`);
  - `true` / `false`: as written in quotes (receipt v1.2 has no boolean field);
  - **refused**: `null` (`TAX_ETA_NULL_VALUE` — leave an absent field out), an array directly inside an array (`TAX_ETA_NESTED_ARRAY`), a name used twice in one object ignoring case (`TAX_ETA_DUPLICATE_PROPERTY`), text that is not a JSON object (`TAX_ETA_JSON_INVALID`).
- No whitespace and no separators are written; whitespace in the input does not matter.
- **UUID** = lower-case hex of SHA-256 over the UTF-8 bytes of the canonical form, written with `header.uuid` as `""` (in its place, whatever it holds). A receipt carrying its own UUID therefore hashes to that UUID.

Pseudo-code (what `eta-ref.mjs`, the independent reference the vectors come from, does; the PWA needs a JSON reader that keeps number tokens as written):

```text
serialize(obj, blankUuid, path):
  out = ""
  for (name, value) in obj.properties (as written):
    N = upper(name); out += '"' + N + '"'
    if value is array:  for item in value: out += '"' + N + '"' + valueOf(item)
    elif blankUuid and path == "header" and N == "UUID": out += '""'
    else: out += valueOf(value, blankUuid and path == "" and N == "HEADER" ? "header" : …)
valueOf: object → serialize(...); string → '"' + escape(decoded) + '"'; number → '"' + token + '"'
uuid = hex(sha256(utf8(serialize(receipt, blankUuid = true))))
```

**Test vectors** (`tests/Makhazin.UnitTests/EtaReceiptTests.cs`; the ETA publishes no worked receipt with its UUID, so they were computed with the independent JavaScript reference and checked again with PowerShell `Get-FileHash` over the canonical text):

| | Input | UUID (SHA-256) |
| --- | --- | --- |
| V1 | `{"a":"0.0","b":{"c":1.10,"d":-0.5},"items":[{"x":"y"},{"x":"z"}],"empty":[],"q":"say \"hi\"","s":"a\nb\u2028c\/d\\e \u0645"}` → `"A""0.0""B""C""1.10""D""-0.5""ITEMS""ITEMS""X""y""ITEMS""X""z""EMPTY""Q""say \"hi\"""S""a\nb\u2028c/d\\e م"` | `1d0cf81f558b1f989a9ce447711fa6f89f35d0243d2e7a02f4e7dfe8b3c01c1d` |
| V2 | the device's first sale (`previousUUID` ""), two lines (bread 2 × 10.00000 + 14% VAT; milk 20 with a 2.00 commercial discount), numbers written `10.00000`, `0.0`, an escaped `"` in an Arabic description | `c3420ab8c20f91d93b25be99217a591e1fcd42433c2d236761082255d7f45404` |
| V3 | the next sale, `previousUUID` = V2 | `90780fcdde5d2c953f96dd80c60968f58b7ee7801afefd928d5bc4e230d0ec90` |
| V4 | a return of one loaf of V2: `receiptType` `r`, `previousUUID` = V3, `referenceUUID` = V2, `salesIssuedDateTime` | `c5aba4b0aa1919f228d1fefd879512e28f8a17fc567d5eb5f61d413a1c932648` |
| V5 | V3 corrected (a named buyer): `previousUUID` = V2 still, `referenceOldUUID` = V3 (what `EtaReceiptCorrection.Prepare` builds) | `d53c88e544f54c102429d2331f7b9ceae6a659e34bd8d93a523d05453389deec` |

The full texts of V2–V5 and the canonical form of V2 are in the test file. Writing `10` instead of `10.00000` in V2, or `0` instead of `0.0`, gives another UUID (a test): **the JSON that is sent is the JSON that was hashed** — the server and P44 never rebuild it from columns.

#### 14.4 What the server does with it (`EReceiptProcessor`, in the sale's or return's sync transaction)

After `IPosSales` posted the sale (or the return's credit note), under an application lock on the device's chain (`pos.chain:{device}`):

| Check | Issue | Flag (offline) / code (online: refused) |
| --- | --- | --- |
| no `eReceipt` came | `missing` | `eReceiptMissing` / `POS_ERECEIPT_REQUIRED` |
| JSON the serializer refuses; a mandatory field missing or malformed (`EtaReceiptValidator`: lengths, UTC time, UUID forms, currency and rate, seller and address, buyer id and name — B always, P from `buyerIdThreshold` —, 1–300 lines with GS1/EGS codes, one tax of a type per line, zero fees and adjustment, the lines' and totals' sums); `deviceSerialNumber` ≠ the device's serial; `receiptNumber` ≠ the item's number; `rin` / `branchCode` ≠ the company's; sale/return type ≠ the item's kind; a return's `referenceUUID` ≠ its sale's UUID; a UUID the device already used | `json:…`, `field:{path}:{code}`, `serialMismatch`, `numberMismatch`, `rinMismatch`, `branchMismatch`, `typeMismatch`, `referenceMismatch`, `uuidDuplicate` | `eReceiptInvalid` / `POS_ERECEIPT_INVALID` |
| the UUID sent is not the canonical hash of the JSON, or not the JSON's own `header.uuid` | `uuidMismatch` | `eReceiptUuidMismatch` / `POS_ERECEIPT_UUID_MISMATCH` |
| totals, taxes per type, lines (quantity, sales total, net, total) ≠ the posting's ETA values (`TaxDocumentResult`, 5 decimals: `EtaReceiptBuilder.Compare`) | `totals:{field}` | `eReceiptTotalsMismatch` / `POS_ERECEIPT_TOTALS_MISMATCH` |
| the chain (below) is broken | `chainBroken` | `eReceiptChainBroken` / `POS_ERECEIPT_CHAIN_BROKEN` |
| it arrived after `dateTimeIssued` + 24 h | (state `Late`) | `eReceiptLate` (both) |
| `dateTimeIssued` more than 5 minutes ahead of the server; the QR sent ≠ the server's | `clockAhead`, `qrMismatch` (notes only) | — |

These are business rules in `SyncConflicts`: an **online** item is refused (the till builds the receipt again while the customer waits; nothing is posted); an **offline** item is **never refused**: it posts, carries the flags, and its e-receipt is `NeedsCorrection`.

**The chain** follows the device's receipt numbers (its sequence), not the order receipts arrive in (a batch posts sales before returns of the same shift; a till may send its queue in pieces). For a receipt at sequence *n* naming `previousUUID` *p*, among the device's own e-receipts (corrections aside):

- *p* = "" → **Verified** if none has a lower sequence, else **Broken**;
- the nearest one below *n* has UUID *p* → **Verified** (gaps are voided numbers or receipts still on the way);
- another receipt has UUID *p* (it is not the nearest below: a receipt was skipped, or *p* is later), or the receipt at *n* − 1 is here with another UUID → **Broken**;
- otherwise *p* has not arrived → **Unverified**, and checked again when it does: every stored receipt re-checks the device's next one above it (Unverified → Verified, or → Broken: flagged on its receipt, `NeedsCorrection`).

**Stored** (`pos.EReceipts`, not audited: an immutable copy): the receipt and its P12 document (`sa.posSale` / the return's `sa.creditNote`), company, branch, terminal, device, the POS serial, the receipt number, the chain sequence, `uuid`, `previousUUID`, `referenceUUID`, `referenceOldUUID`, `dateTimeIssued`, the time received, **`submitBy`** (`dateTimeIssued` + 24 h), `arrivedLate`, the state, the chain status, the issues, the QR, `totalAmount` (`decimal(19,5)`), the **raw JSON unchanged**, P44's attempts / submission UUID / long id / message, and the correction lineage (`correctionOfId`, `correctedById`). States: **Pending** → (P44) Submitted → Valid / Invalid / Rejected; **NeedsCorrection**; **Late** (needs a Late Submission Request first); **Corrected** (replaced). The P12 document's e-invoice state becomes `Pending` with the UUID and the QR (`ISalesEInvoices.RecordStatusAsync`), the receipt's `EInvoiceStatus` `Pending`, and the outbox gets **`PosEReceiptIssued`** (§14.7).

A **return of a sale not on the server yet** (made offline, still queued or failed) is `Failed` with `POS_ORIGINAL_NOT_SYNCED` when made offline (retried, never rejected; the sale's own sync lets it through); online it stays `POS_RECEIPT_NOT_FOUND` (rejected).

#### 14.5 The contract

Bootstrap and delta (§5.1–5.2) gain three sections; the catalog's items gain their `taxCode`:

```jsonc
{ …,
  "serverTime": "2026-11-24T07:59:12.5Z",
  "eReceipt": {                                 // a configuration section (null in a delta when unchanged; null with the others present: e-receipts are off)
    "typeVersion": "1.2", "environment": "PreProduction", "portalUrl": "https://preprod.invoicing.eta.gov.eg", "enabledFrom": "2026-11-01",
    "seller": { "rin": "123456789", "companyTradeName": "…", "branchCode": "0",
                "branchAddress": { "country": "EG", "governate": "القاهرة", "regionCity": "مدينة نصر", "street": "…", "buildingNumber": "12", "postalCode": "11371" },
                "deviceSerialNumber": "MKZ-3F9A0C51D2E47B86", "activityCode": "4711" },
    "posState": "Pending", "currencyCode": "EGP", "buyerIdThreshold": 150000, "submissionHours": 24, "correctionHours": 96, "alertHours": [12, 20, 24],
    "unitTypes": { "PCS": "EA", … }, "paymentMethods": { "Card": "V", "Cash": "C", "Other": "O" },
    "taxTypes": [ { "taxCodeId": "…", "code": "VAT14", "taxType": "T1", "subType": "V009" } ],
    "issues": [ { "field": "seller.branchCode", "code": "TAX_ETA_REQUIRED" } ] },
  "chainHead": { "uuid": "…", "receiptNumber": "T01-02-000123", "sequence": 123, "dateTimeIssued": "…" } | null,   // always: the device's last e-receipt
  "catalog": { "changed": [ { …, "taxCode": { "type": "EGS", "code": "EG-123456789-BREAD" } } ], … },
  "device": { …, "etaSerial": "MKZ-…", "etaModel", "etaOsVersion", "etaState": "Pending", "etaActivatedAt", "heartbeatAt", "pendingReceipts", "oldestPendingIssuedAt" } }
```

Sync (§5.3): a sale and a return carry `"eReceipt": { "json": "{\"header\":{…}}", "uuid": "…64 hex…", "qr": "https://…" }`; the request may carry `"queue": { "pending": 3, "oldestIssuedAt": "…" }` (what the till still holds after this batch). The results' `data` gain `"eReceipt": { "id", "uuid", "state": "Pending|NeedsCorrection|Late", "chainStatus": "Verified|Unverified|Broken", "submitBy", "issues": [] }`, the response `"chainHead"`.

Heartbeat: `POST /api/pos/device/heartbeat { "pending": 3, "oldestIssuedAt": "…", "posModelFramework": "Makhazin PWA / Chrome 131", "posOsVersion": "Windows 11", "appVersion" }` → `{ "serverTime", "revoked", "etaSerial", "etaState", "alertLevel": 0|12|20|24, "submitBy", "chainHead" }` (a revoked device may still report: it has a queue to drain).

Endpoints: `GET /api/pos/e-receipts?companyId&state&deviceId&from&to&take` (oldest first), `GET /api/pos/e-receipts/needs-correction?companyId` (NeedsCorrection and ETA-Invalid), `GET /api/pos/e-receipts/{id}` (with the raw JSON) — `pos.sales` View, branch scope, a cashier their own receipts' only; `POST /api/pos/devices/{id}/eta/activate` (`pos.terminals` Edit); `GET /api/pos/receipts/{id}` gains `eReceipt`, the print model `eReceipt` (§14.8). Tax: `GET/PUT /api/tax/e-receipts/settings?companyId`, `GET /api/tax/e-receipts/profile?companyId&branchId`, `PUT/DELETE /api/tax/e-receipts/credentials?companyId` (`tax.setup` View / Edit).

#### 14.6 Alerts (`pos:eReceipts`, every 15 minutes, every tenant)

To the branch's supervisors (holders of `sensitive.posAllShifts` there: the branch manager) and the account owners, each once:

- **`pos.eReceiptDeadline`** at **12 h, 20 h and 24 h** of a device's oldest unsynced receipt — by its last queue report (heartbeat or sync); for a device with an open shift that reported an empty queue and went silent, by its last contact (what it sold since is at least that old). A new oldest starts the levels again.
- **`pos.eReceiptLate`** for receipts that reached the server after their deadline (per device): a portal Late Submission Request (≤ 30 days old) is needed.
- **`pos.eReceiptCorrectionDue`** for receipts NeedsCorrection or Invalid within a day of their 96-hour limit (per branch).

#### 14.7 P44: what it does with this

- **Read**: `PosEReceiptIssued` (outbox: e-receipt id, receipt, the P12 document, company, branch, device, POS serial, receipt number, the UUIDs, `dateTimeIssued`, received, `submitBy`, state, issues, the raw JSON) and `IPosEReceipts` (`ListAsync` by company, states, device and time, oldest first; `FindAsync`). The `SalesDocumentIssued` of a POS sale or its credit note still comes first, unchanged (status `NotRequired`, authority `manual`): P44 sends the **e-receipt**, not that document, and writes its answer back with `ISalesEInvoices.RecordStatusAsync`.
- **Token**: `POST /connect/token` on the ETA's identity host, client credentials with the company's ERP-channel client id and secret (`EtaReceiptSettingsService.CredentialsAsync`, decrypted in the Tax module), the POS's `posserial`, `pososversion`, `posmodelframework` (the device's) and the pre-shared key headers; the token lasts 3,600 s. A device whose `etaState` is Pending is activated once (Authenticate POS) and then marked Active.
- **Submit** `POST /api/v1/receiptsubmissions` the stored JSON **unchanged**, `Pending` ones oldest first before their `submitBy`: 1–500 receipts and ≤ 1.5 MB per batch (ERP channel: several POS in one batch), ≤ 300 lines a receipt; a sale before its return; 202 → `submissionUUID`, accepted and rejected documents; 422 DuplicateSubmission → wait `Retry-After`. Record each attempt (`RecordSubmissionAsync`: Submitted, then Valid / Invalid / Rejected with the ETA's message).
- **Poll** `GET /api/v1/receiptsubmissions/{id}/details` until the batch is Valid or Invalid; update each receipt.
- **Correct** NeedsCorrection and Invalid ones: `EtaReceiptCorrection.Prepare(rawJson, firstPrintedUuid, fix)` (content fixed, new UUID, the same `previousUUID`, `referenceOldUUID` = the first UUID printed), `RecordCorrectionAsync` (checked; the original becomes Corrected, the correction Pending with `submitBy` = issued + 96 h), then submit it like any other. A `missing` e-receipt has nothing printed to correct: P44 issues it from the posting as the device's POS (the rules for that are P44's to settle with the ETA).
- **Late**: `Late` ones (and any past `submitBy`) wait for an approved Late Submission Request, the token is refreshed, then they are submitted (they get the ETA's late flag); older than 30 days: escalate to the tax advisor.
- A `clockAhead` receipt is submitted once its `dateTimeIssued` has passed.

#### 14.8 Settings, devices and printing

- **Company settings** (`tax.EReceiptSettings`, temporal; Tax module, ADR 0009): enabled, from a date, the environment (Production / PreProduction) and the QR's portal (default `https://invoicing.eta.gov.eg` / `https://preprod.invoicing.eta.gov.eg`), the RIN (default: the branch's registration, else the company's tax number), the activity code of branches without one, the buyer-id threshold (150,000 EGP). The ETA's ERP-channel **client id and secret** are encrypted with ASP.NET Data Protection (purpose `Makhazin.Tax.EtaCredentials` bound to the company), audit-masked, never returned (`hasCredentials`, a hint of the client id); P44 alone decrypts them. Nothing secret is seeded. The ETA branch code and the address are the branch's (P1). `IEtaReceiptSettings.ProfileAsync(company, branch)` resolves what a till's receipts carry and what the branch misses.
- **Devices**: each registered device gets its **ETA POS serial** (`MKZ-` + 16 random hex digits, unique in the tenant, existing devices got theirs in the migration), never changed and never reused (a revoked device keeps it, deactivated; a replacement is a new device with a new serial and a new chain); the model / framework and OS version it reports (registration, heartbeat); its ETA state Pending → Active (`POST /api/pos/devices/{id}/eta/activate`, an administrator now, P44 through the ETA later) → Deactivated (revocation).
- **Printing**: the till prints offline from its own data; `GET /api/pos/receipts/{id}/print-model` (a reprint) gives `authorityId` = the UUID, `authorityQr` = the QR string (the PDF draws it), and `eReceipt` with what the device printed (from its stored JSON): RIN, trade name, address, branch code, activity code, POS serial, receipt number, `dateTimeIssued` (UTC), the buyer's id and name, the payment method code, a return's `referenceUUID`, the state. Mandatory on the 80 mm roll (ETA FAQ; Executive Regulation): seller name, address and RIN; receipt serial; date and time; branch; buyer name and national ID from the threshold; each item's description, quantity and value; the exchange rate when not EGP; each tax's type and amount; the total; the payment method; the UUID and the QR image.

#### 14.9 Changes to other modules (D11)

- **Tax**: `Tax.Contracts/EtaReceipts.cs` (the receipt v1.2 records, `EtaReceiptJson`, `EtaSerializer`, `EtaReceiptUuid`, `EtaReceiptQr`, `EtaReceiptValidator`, `EtaReceiptDeadlines`, `EtaReceiptBuilder`, `EtaReceiptCorrection`, `EtaReceiptProfile`, `IEtaReceiptSettings`), errors `TAX_ETA_*`; the `EReceiptSettings` table (migration `EtaReceiptSettings`) and its API.
- **Sales**: `PosSaleDetail.TaxResult` and `PosReturnResult.TaxResult` (the posted calculation, to compare the e-receipt with). Nothing else: `SalesDocumentIssued` is unchanged (backward compatible).
- **Inventory**: `CatalogItem.TaxCode` (the GS1/EGS code in the offline catalog).
- **POS**: `Device` ETA columns, the `EReceipts` table (migration `EtaReceipts`), `PosEReceiptIssued`, `IPosEReceipts`, the e-receipt flags, states and codes, `POS_ORIGINAL_NOT_SYNCED`.

## Consequences

- The PWA is a thin client of two pure libraries it ports from the contracts (pricing, tax, tender, numbering, ordering, scale) and three endpoints (bootstrap, delta, sync); everything that changes books happens on the server, once, per client id.
- A receipt is a P12 document: everything sales does (reports, margin, e-invoice, returns) sees POS sales without a POS branch; P45 sends Saudi POS receipts from the same `SalesDocumentIssued` event, while P44 sends an Egyptian receipt's e-receipt as the device hashed it (`PosEReceiptIssued`, §14).
- An Egyptian e-receipt is the device's, not the server's: the server never rebuilds it (its UUID is the hash of the text as written), so a receipt it disagrees with is posted (the money and goods moved) and corrected later with the ETA's own mechanism (`referenceOldUUID`), never refused offline.
- The variance and summary entries hang on the shift (`pos.shift`), so the shift's GL is one drill-down.

## Not done (open items)

- **The PWA client** (Angular, IndexedDB cache, service worker, sync queue, keyboard and touch UI, receipt printing via the print model or ESC/POS): not in this code. The server contract above, the pure rules in the contracts and the tests' `Till` driver (`tests/Makhazin.IntegrationTests/PosFixtures.cs`) are what it is built against; the POS endpoints are in the OpenAPI snapshot (`src/frontend/openapi/v1.json`).
- **D11** is decided (§14): the till issues and prints the e-receipt offline; nothing is sent to the ETA before P44 (§14.7: token, batches, polling, corrections, late requests). Open: the ETA publishes no worked receipt with its UUID (the vectors are the independent reference's, §14.3) — check them against the ETA's pre-production portal (or its toolkit's UUID call) first thing in P44; whether a missing e-receipt is issued afterwards from the server as the device's POS; the ETA's exact escaping of control characters in strings (Newtonsoft's is assumed; the PWA should keep them out of receipts); per-branch thresholds or several RINs per company; a correction screen (the data and `IPosEReceipts.RecordCorrectionAsync` are there).
- ZATCA Phase 2 (XML, signing, the device's CSID — `Device.AuthoritySerial` is the slot) is P45; the Phase 1 QR is printed now.
- An offline supervisor override cannot be verified on the device (no PIN data leaves the server): it is verified at the sync and flagged when wrong.
- Promotions, loyalty points and gift cards at the till are P21; cable scales, cash drawers and card terminals P47.
- Per-shift mode summarizes walk-in receipts only; mixed currencies at one till are not supported (the till sells in the company's base currency).
- Device clock trust: offline items are ordered and cut off at revocation by the device's own times.
- **Time budget**: a 100-line receipt posts in about 1.2–1.4 s on a development machine (asserted under 3 s, PHASES §3.2). It used to take about 5.5 s, nearly all of it SQL Server compiling statements whose text changed with the line count (EF's 42-row batches and IN lists); the lines, flow rows, ledger rows, balances and audit rows of a long document are now written set-based with one statement per table (`[SetBasedWrites]`, README), and the items are read once. A 3-line receipt syncs in about 170 ms (30 in about 5 s), saved exactly as before.
