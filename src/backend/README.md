# Makhazin API (ASP.NET Core, .NET 10)

The backend of Makhazin.

| Topic | Where |
| --- | --- |
| Product scope | [SPEC.md](../../SPEC.md) |
| Delivery plan | [PHASES.md](../../PHASES.md) (this code covers P0–P13, with the *(added)* scope of P1–P3: roles, limits, duties, delegation, and decision D11: Egyptian e-receipts issued offline) |
| Architecture decisions | [docs/adr/](../../docs/adr) |

## Before the first run

1. **.NET 10 SDK** (`dotnet --version`) and a **SQL Server** you can reach. The default is the local instance `.` with Windows sign-in; change `ConnectionStrings:Platform` for another server.
2. From this folder (`src/backend/`), install the tools and set a signing key:

```bash
dotnet tool restore
dotnet user-secrets set Jwt:SigningKey "$(openssl rand -base64 48)" --project src/Makhazin.Api
```

The key is stored outside the repo. In PowerShell use `([Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(48)))` instead of `openssl`.

3. Create the catalog database and a platform administrator:

```bash
dotnet run --project src/Makhazin.Api -- migrate
dotnet run --project src/Makhazin.Api -- seed-platform-admin you@example.com --name "First Last"
```

The second command prints a temporary password once. Add `--roles support,billing,partners` for another platform team role (admin by default); afterwards an administrator manages staff at `/api/platform/staff`. Every platform account must set up two-factor sign-in on its first sign-in.

4. Run the API with `dotnet run --project src/Makhazin.Api`. It listens on http://localhost:5080 and serves:
   - the OpenAPI document at `/openapi/v1.json` (a DTO whose name another module also uses gets its module as a prefix there, for example `PurchasingReturnDto`; two types left with one name fail the document: `SchemaIds`);
   - the Scalar UI at `/scalar` (Development);
   - the Hangfire dashboard at `/hangfire` (Development, local requests only).

### Development settings

| Setting | Where things go |
| --- | --- |
| Sign-up | Uses the hidden `development` plan, which includes accounting, partners, treasury, tax, inventory, purchasing, sales, point of sale and the Samples demo module. |
| Emails | Written as `.eml` files to `src/Makhazin.Api/App_Data/mail/`: invitations, password resets, 2FA codes, approval links. |
| Files | Stored under `src/Makhazin.Api/App_Data/files/`. |
| Region | `Hosting:Region` is empty, so this one server serves every region (Egyptian and Saudi tenants alike). |
| PDFs | QuestPDF's Community licence (`Pdf:License`, [ADR 0005](../../docs/adr/0005-pdf-and-excel-libraries.md)). |

### Production image and the Azure stamps

- `docker compose up --build` (from the repository root) runs the production image (the API serving the PWA on http://localhost:8080) with SQL Server; put `MAKHAZIN_SQL_PASSWORD` and `MAKHAZIN_JWT_KEY` in a local `.env` first ([docker-compose.yml](../../docker-compose.yml)).
- The image is [deploy/api.Dockerfile](../../deploy/api.Dockerfile); one Azure stamp per region is [infra/main.bicep](../../infra/main.bicep) with its parameter files, deployed by the `deploy` job of CI once `AZURE_DEPLOY` is on ([ADR 0002](../../docs/adr/0002-hosting-and-ci.md): the configuration keys, the runbooks and the operator checklist).
- Every cloud setting is off until it is set: Key Vault (`KeyVault:Uri`), Data Protection in a blob (`DataProtection:BlobUri`, `DataProtection:KeyVaultKeyId`), files in Azure Blob Storage (`Storage:Provider=AzureBlob`), the SignalR Redis backplane (`Redis:ConnectionString`), Application Insights (`APPLICATIONINSIGHTS_CONNECTION_STRING`), Communication Services email (`Email:Mode=Acs`) and tenant databases in an elastic pool (`Tenancy:ElasticPool`).

## How it is organised

```
src/
  Makhazin.SharedKernel/       Entity base, sequential ids, ApiException + error codes, Arabic search normalization
  Makhazin.BuildingBlocks/     tenancy, shared connection + transactions, EF conventions, audit interceptor, outbox,
                               permissions, error handling, files, email, notifications contract
  Makhazin.Api/                the host: Program.cs, module list (HostSetup.Modules), commands
  Modules/<Name>/              Makhazin.Modules.<Name> (+ .Contracts): one schema and one DbContext per module
tests/
  Makhazin.UnitTests/          rules (amount in words, approvals, Arabic text, ids) and architecture tests
  Makhazin.IntegrationTests/   the real API on throwaway SQL Server databases
```

### Modules

| Module | Phase | Database | What it holds |
| --- | --- | --- | --- |
| Platform | P1 | catalog, `platform` | Tenants (each pinned to a region, [ADR 0002](../../docs/adr/0002-hosting-and-ci.md)), plans, subscriptions, feature flags, provisioning, platform console with the platform team roles (admin, support, billing, partners), support access with the owner's consent (read-only unless changes are allowed), the partner overview |
| Identity | P2 | catalog `identity` + tenant `access` | Accounts, sign-in with lockout and 2FA (mandatory for managers and every platform account), sessions and rotating refresh tokens, idle sign-out, trusted devices, invitations, the 12 core roles with the SPEC §4.1 matrix, package and external roles, several roles per user with explicit denies, the Account Owner, role limits, segregation-of-duties rules, the access review, data scope, platform staff ([ADR 0012](../../docs/adr/0012-roles-limits-and-duties.md)) |
| Organization | P1 | tenant, `org` | Companies and branches |
| Core | P3 | tenant, `core` | Audit log (append-only), outbox, number series, document lifecycle, approval engine (approval limits, the creator rule, temporary delegation, escalation to a user or a role), the default approval rules other modules register (seeded once per tenant), document links and Copy From, timeline, attachments |
| Workspace | P4 | tenant, `ws` | List engine (filters, group-by, saved filters, export), Excel import, search, custom fields, recycle bin, notifications (SignalR + email), print templates and PDFs, share links, terminology, report export |
| Accounting | P5 | tenant, `gl` | Chart of accounts (Egyptian and Saudi templates), dimensions and cost-center splits, posting setup, the append-only ledger and posting engine, manual, recurring and auto-reversing journals, currencies and daily rates, FX revaluation, fiscal years and periods, year-end close, opening balances, financial reports ([ADR 0006](../../docs/adr/0006-general-ledger.md)) |
| Partners | P6 | tenant, `bp` | Customers and vendors (one partner, one or both roles), tax-id checks per country, duplicate warnings, groups (the partner posting groups), payment terms, the open-items subledger with settlement, realized FX and unapply, aging, statements, reconciliation with the control accounts, opening balances, the overdue-invoice alert ([ADR 0007](../../docs/adr/0007-partner-subledger.md)) |
| Treasury | P7 | tenant, `tr` | Cash boxes and bank accounts (per branch, any currency, their own ledger account, users with receive and pay rights and a payment limit), receipt and payment vouchers and simple expenses on the partner subledger, transfers with cash in transit and two currencies, employee custody and its settlement, the incoming and outgoing cheque lifecycle with cheque books, bank statements from Excel or CSV, the reconciliation screen, the cheque-due alert, the cash and bank book and the treasury reports ([ADR 0008](../../docs/adr/0008-treasury.md)) |
| Tax | P8 | tenant, `tax` | Tax codes per country with effective-dated rates, GL purposes, ETA and ZATCA codes and a configurable base (VAT, table tax, withholding, zero-rated, exempt, out of scope), tax categories (the item-level default), company tax settings, partner tax profiles (treatment, specific code, withholding), the calculation engine with ETA and ZATCA rounding, the append-only tax register, the VAT return with its reconciliation to the tax accounts, e-invoice readiness per country, the country adapter interface (manual only), the ZATCA Phase 1 QR code, unit-code mapping and the tax invoice print model ([ADR 0009](../../docs/adr/0009-tax-engine.md)); since D11 the ETA e-receipt model (receipt and return receipt v1.2, canonical serialization, UUID, QR, mandatory fields, deadlines, the builder and corrections) and each company's e-receipt settings with the ERP-channel credentials encrypted ([ADR 0015 §14](../../docs/adr/0015-point-of-sale.md#14-egyptian-e-receipts-offline-d11)) |
| Inventory | P9, P10 | tenant, `inv` | Items (tree categories, groups as posting groups, brands, images, units with factors, barcodes per unit, variants as items of a template, tax category and GS1/EGS code, weighed items with the scale-barcode formats, approved vendors with the last purchase price), warehouses per branch with their default, bin and virtual locations, the append-only stock ledger (stock entries) with separate value entries, weighted-average and FIFO costing per company or item group with late costs, negative stock resolved when stock arrives and back-dated postings replayed, batches with expiry and FEFO, serials, the derived balances with their integrity check and rebuild, opening stock (also from Excel / CSV), scrap with approval, internal issue with a cost center, the stock, item card, valuation (reconciled with the inventory accounts) and expiring-batch reports, and the batch-expiry alert ([ADR 0010](../../docs/adr/0010-inventory-core.md)); since P10 the warehouse flow engine (receipts and deliveries in 1–3 steps driven by source documents), transfers direct or through In Transit with partial receipts and the branch reclassification, transfer requests with approval, count sessions (snapshot, several counters, blind counts, variance, approval, adjustment), reservations and expected receipts, FEFO / FIFO issue rules, min / max replenishment with its alert, in-store EAN-13 barcodes, GS1 QR payloads and one-scan resolution, the label designer (PDF), and the slow-moving, aging, in-transit and traceability reports ([ADR 0011](../../docs/adr/0011-inventory-operations.md)) |
| Purchasing | P11 | tenant, `pu` | Purchase requests (also from replenishment and other modules), RFQs to several vendors (emailed PDFs, answers, a weighted comparison, award into orders), purchase orders in the vendor's currency (price-list defaults, taxes, approval on the base amount, expected receipts, revisions that approve again, close short, confirmations, advances), goods receipts (tolerances, batches and serials, 1–3-step warehouse flows, Inventory / GRNI at the order price, last purchase price), vendor bills (from receipts, orders or expenses; price and FX differences as late cost, VAT, non-recoverable and withholding taxes, duplicate vendor invoice check, due dates), the three-way match with a payment hold enforced by the subledger (release with `pu.bills.releaseHold`, or resolve by a debit note), payments and advances through P7 vouchers with the creator-pays duty check, landed cost (value, quantity, weight, volume, manual) split between stock and COGS, returns at the receipt's cost and debit notes, vendor price lists (import) and rating, and the open/late orders, purchases, price history, GRNI-to-GL, holds and rating reports ([ADR 0013](../../docs/adr/0013-purchasing.md)) |
| Sales | P12 | tenant, `sa` | Quotations (validity, PDF or a share link the customer accepts or rejects with name, time, IP and browser; expired ones refused; revisions; Copy From into orders), sales orders (credit check by amount and days overdue: block, approval or `sensitive.exceedCreditLimit`, checked again at release under a per-customer lock; strict, partial or no reservations; close short), deliveries through the 1-3-step outbound flows (FEFO, expired batches refused, serials, COGS / Inventory, delivery note), invoices from deliveries or orders and direct invoices with payment on the spot (price lists, discount rules, taxes, ETA 5-decimal values, rounding, due dates, e-invoice state and the outbox event, EG / SA tax-invoice print), collections through P7 receipt vouchers, returns at the delivery's cost straight back or through inspection, credit notes (returns and price adjustments; walk-in ones refunded in cash), price lists (wholesale, retail, distributor; per currency, unit, validity and quantity breaks; minimum prices), discount rules (percent, amount, buy X get Y; priority and stacking), the minimum price and role discount limits (refused or approved), customer sales profiles, reps with commission on sales or collections and monthly targets, the own-customers scope, the pricing and POS contracts for P13, and the sales, margin, undelivered-order and commission reports ([ADR 0014](../../docs/adr/0014-sales.md)) |
| Pos | P13 | tenant, `pos` | Point of sale for the PWA (retail plan): terminals with their tenders (cash into the till's box, card into a card-clearing account) and registered devices (a key shown once, a trusted device when required, revocation with an accept-until time) each with its own number series; shifts with a float, cash in and out by reason (payout limit or a supervisor), a counted close (pending until the declared receipts arrive, or forced) with the variance to Cash differences, X/Z reports (80 mm print, PDF, Excel) and the shift-closed event; the offline bootstrap (catalog, prices and rules, taxes, customers, the cashier's limits, supervisors, numbers), the delta cursor and the idempotent ordered sync (one transaction per item, duplicates replayed, structural items rejected, business drift posted and flagged, online items refused); sales and returns posted through P12's `IPosSales` (split tender and change, discounts within the role limit or a supervisor's PIN, returns within what is left, scale labels, customers by mobile, e-receipt status and outbox per receipt), GL per receipt or one summary per shift and day; bilingual 80 mm receipts (ZATCA QR in Saudi Arabia, the e-receipt fields in Egypt) and the post-sync negative-stock report ([ADR 0015](../../docs/adr/0015-point-of-sale.md)); since D11 Egyptian e-receipts issued offline: an ETA POS serial per device (activation, deactivation), the e-receipt the till hashed checked (UUID, chain, totals, fields), stored as sent with its deadline and state, the outbox event and `IPosEReceipts` for P44, the heartbeat, the deadline, late and correction alerts, and the receipt's UUID and QR ([ADR 0015 §14](../../docs/adr/0015-point-of-sale.md#14-egyptian-e-receipts-offline-d11)) |
| Samples | P0 demo | tenant, `samples` | Sample requests and fulfilments: a demo business module that exercises everything above |

### Rules for new code

- **Tenancy:** one database per tenant ([ADR 0001](../../docs/adr/0001-tenancy-database-per-tenant.md)).
  - A tenant module's DbContext derives from `TenantDbContext` and is registered with `AddTenantDbContext<T>(schema)`.
  - All module contexts of a request share one connection (`TenantDatabase`). Wrap a multi-module write in `TenantDatabase.InTransactionAsync`, and it commits or fails together.
- **Regions ([ADR 0002](../../docs/adr/0002-hosting-and-ci.md)):** every tenant is pinned to one region (`TenantInfo.Region`, from its country through `Hosting:CountryRegions`), and a stamp serves only its own (`Hosting:Region`; empty serves all).
  - Background work walks `ITenantStore.ListActiveAsync`, which lists this stamp's tenants only; never loop over the catalog's tenant rows yourself.
  - Code that resolves a tenant outside the request pipeline (sign-in, a tenant switch) calls `TenantRegions.EnsureServed` (409 `TENANT_IN_OTHER_REGION` with the other region's URL). An ETA or ZATCA worker (P44, P45) needs no region check of its own: a stamp hands it only its own region's tenants.
  - Files go through `IFileStorage` and email through `IEmailSender`: their providers are chosen by configuration (disk or Azure Blob; pickup, SMTP or Communication Services). Never write to the disk or call SMTP yourself.
- **Module boundaries:** a module references only other modules' `.Contracts` ([ADR 0004](../../docs/adr/0004-module-layout.md)). `ArchitectureTests` enforce it.
- **Deny by default:**
  - Guard endpoints with `[HasPermission("resource", PermissionAction.X)]`; that also checks that the resource's module is enabled.
  - Use `[TenantMember]` for "any member of the tenant" and `[AllowAnonymous]` for public endpoints. The platform console uses `[PlatformAdmin]` or `[PlatformRole(PlatformRoles.Admin, PlatformRoles.Billing...)]`.
  - Code that checks a permission itself uses `IPermissionChecker` (the current user) or `IUserPermissions` (any member): both apply several roles, explicit denies, owner-only permissions and package roles the same way. Never read role rows yourself.
- **Default grants for the 12 core roles ([ADR 0012](../../docs/adr/0012-roles-limits-and-duties.md)):**
  - Next to `AddPermissions`, tag every resource with its SPEC §4.1 matrix area: `services.AddResourceAreas(ResourceArea.In(resource, AccessArea.Purchasing))`; where the matrix brackets a cell, add the facet the resource serves (`AccessFacets.Receiving` for a goods receipt, `Delivery` for a delivery, `Invoices` for a bill or invoice, `Collection`, `Vouchers`, `Receivables`, `Payables`, `Availability`; reports: `Financial`, `Sales`, `Purchasing`, `Inventory`, `Treasury`, `PointOfSale`). The matrix then gives every core role its default actions (View = view, print, export; Execute = + create, edit, post; Approve = + approve; Full = all).
  - Add what the matrix does not reach with `AddDefaultRoleGrants(role, keys)` (sensitive permissions, a screen another role needs) and take away a "without a permission" note with `AddDefaultGrantExclusions(role, keys)`, each with a comment citing SPEC §4.1.
  - A screen whose picker reads another module's list (currencies, accounts, cost centers, tax codes, partners, groups...) needs that list's view permission for every role that fills the form. The owning module grants it, and the pair goes in `RoleScreenGrantsTests`. Existing tenants receive a new default once; a tenant's own removal or deny of it sticks.
  - Mark a permission only the account owner may hold `OwnerOnly: true`; a view-only sensitive permission `ReadOnly: true` (support sessions and the auditor may hold it).
  - A sector module registers its package roles with `AddRoleDefinitions(new RoleDefinition(key, ar, en, ModuleKey: ...))` (shown only while the module is on) and external roles with `IsExternal: true` (no plan seat), with their grants as extras.
  - Existing tenants receive new defaults at the next start-up, once per role and permission; nothing is ever removed.
- **Role limits and segregation of duties:**
  - Read a user's limits with `IRoleLimits.ForCurrentUserAsync()` / `ForUserAsync(userId)` (`UserLimits.AllowsDiscount`, `AllowsApproval`, `AllowsCashPayout`; null means no limit; amounts in base currency). P12 refuses a manual discount above `MaxDiscountPercent` unless the user holds `sensitive.discountAboveLimit`, or sends the document for approval, by the company's setting.
  - Approvals need nothing: give `amount` (base currency) or `amountBase` in `ApprovalFacts` and the engine applies approval limits, the creator rule and delegation.
  - A module whose store requires an approval (`approvalRequired`) ships the rules that route it: `services.AddDefaultApprovalRules(new DefaultApprovalRule(key, type, nameAr, nameEn, fact, priority, approverRoleKey, escalateAfterHours, escalateToRoleKey))` (Core.Contracts). Core seeds each once per tenant, new and existing, after the roles exist; the tenant owns it from then on (editing, deactivating or deleting it sticks: a seed marker keeps it from coming back). Never change a key.
  - A module that pays cash calls `ITreasuryPostings.PrepareAsync` (the role's cash payout limit applies there); never bypass it with `SkipAccessCheck` for a user action.
  - A pair of duties one person should not hold is a `RoleConflictRule` of permission keys (seeded by the phase that owns the second key, or by the tenant). Assigning conflicting roles only warns; a module that must refuse at the document (P11: the creator of a purchase order does not pay its vendor) asks `IDutyConflicts`.
- **Errors:** throw `ApiException` with a code; every error is a ProblemDetails with `code`. Validation uses a FluentValidation `AbstractValidator<TRequest>` next to the request type.
- **Time:** inject `TimeProvider`. Ids come from `NewId.Next()`, the default on `Entity`.
- **Audit:** every save is audited automatically. Mark noisy entities `[NotAudited]` and secret properties `[AuditMask]`.
- **Rows a posting writes by the hundred** (document lines, ledger rows, derived balances): mark the entity `[SetBasedWrites]`. Inside a transaction, 10 or more new rows of the type (or changed rows with the same changed columns) are written after EF's own statements with one statement whose text never changes (`SetBasedWritesInterceptor`, the rows as one JSON parameter), and 10 or more audit rows of a save likewise. Guards, timestamps and audit rows are made exactly as for any row; keys, foreign keys and unique columns are never updated this way, and a type other rows of the same save point at stays with EF. Use it for plain one-table entities (no temporal table, database default, row version or concurrency token): `ArchitectureTests` refuse an opted-in type the writer cannot take. EF's batches change text with every row count and column set, and SQL Server compiling them cost more than running them (a 100-line posting spent most of its time in the compiler).
- **Lookups in a posting:** read the rows a document's lines need once, by id set (`ids.Contains(x.Id)`), never one query per line; a lookup service the same request asks again may keep what it read for the request (Sales' `SalesLookups.ItemsAsync`).
- **Documents:**
  - Inherit `Document`, map it with `ConfigureDocument()`, and register `AddDocumentType<TStore>(definition)`.
  - The Core module then provides `/api/documents/{type}/{id}/submit|approve|reject|post|cancel|links|approvals`, the timeline and attachments.
  - Posted documents are immutable (`PostedDocumentGuard`).
- **Lists and other services:** register `ListSource<TRow>`, `IImportDefinition`, `ISearchProvider`, `IRecyclable`, `IPrintModelProvider` and `CustomizableEntity` from `Workspace.Contracts`. Something printable that is not a document (a statement) registers a `PrintableDefinition` and renders through `IPrintRenderer`.
- **Imports** read Excel (`.xlsx`) and CSV (`.csv`: UTF-8 with or without a BOM, comma, semicolon or tab separated, RFC 4180 quoting, day-first dates). A definition that needs a value for the whole file (a bank statement's bank account) declares `Parameters`; the client sends them as form fields with the file, and the definition reads them from `IImportContext`.
- **Hiding sensitive fields:**
  - Cost, purchase price and margin each have their permission: `Permissions.Sensitive.ViewCost`, `ViewPurchasePrice` (a vendor's last price, purchase documents' prices) and `ViewMargin` (price minus cost, profit). The storekeeper, the sales rep and the cashier hold none of them by default.
  - Mark a DTO property `[SensitiveField(Permissions.Sensitive.ViewCost)]` and it disappears from the JSON for users without that permission; a list column sets `ListField.SensitivePermission`; a computed report's `ExportColumn` sets `SensitivePermission` and the table exporter drops the column from Excel and PDF.
  - On writes, a user who cannot see a field cannot set it either: make it nullable in the save request, check the permission, and keep the stored value (matched by line id), as `InventoryDocumentService.ApplyAsync` does for the opening unit cost and `SampleRequestsController.Apply` for a sample line's cost. An import refuses the column (`PERMISSION_DENIED` on the row).
- **Journal entries (rule R5):**
  - A posting document calls `IJournalPoster.PostAsync` from `Accounting.Contracts` inside its `OnPostingAsync`, so the entry commits with the document (rule R4). Its reversal calls `ReverseAsync`.
  - Accounts come from `IPostingSetup.ResolveAsync(company, purpose, itemGroup, partnerGroup)`, and rates from `IExchangeRates`. A module adds its own purposes with `AddPostingPurposes` and its open foreign-currency items with `AddFxRevaluationSource<T>`.
  - The contract works whatever the plan; only the accounting screens follow the `accounting` module key.
- **Customer and vendor amounts (P6, [ADR 0007](../../docs/adr/0007-partner-subledger.md)):**
  - A document with a partner amount (invoice, bill, credit or debit note, receipt, payment, advance) posts through `IPartnerLedger.PostAsync(journal, items)` from `Partners.Contracts`. It adds the control-account line (partner set, explicit base amount), posts the entry and records the open items in one transaction.
  - A document that builds its own entry calls `PrepareAsync` for the line, then `RecordAsync` after `IJournalPoster.PostAsync`. The items are checked against the entry (`BP_LEDGER_MISMATCH`).
  - Never post to a receivable, payable or advances account without its open item: the reconciliation report shows it.
  - Cancelling a document calls `ReverseAsync`. Matching calls `SettleAsync`, `ApplyOldestFirstAsync` or `UnapplyAsync`. P12's credit check reads `CreditExposureAsync`.
  - Contracts may reference other modules' contracts (never their modules), without cycles; `ArchitectureTests` check it.
- **Money in and out (P7, [ADR 0008](../../docs/adr/0008-treasury.md)):**
  - Every movement of a cash box or bank goes through `Treasury.Contracts`. A document that pays or collects inside its own posting (a P12 cash sale, a P13 shift) calls `ITreasuryPostings.PrepareAsync` for the account line (or the cheques' notes lines), posts its entry with them, then `RecordAsync`; cancelling calls `ReverseAsync` after reversing its entry.
  - A document paid or collected later gets a voucher from `ITreasuryVouchers.CreateAsync` (linked to it; posted, or submitted when an approval rule applies). P13 shifts run on `ITreasuryAccounts`.
  - Never post to a box or bank account directly: the treasury registers (cheques, custody, movements) and the negative-balance check would miss it.
- **Taxes (P8, [ADR 0009](../../docs/adr/0009-tax-engine.md)):**
  - Every document with tax calls `ITaxEngine.CalculateAsync` from `Tax.Contracts` for its taxes (resolution: item category → partner profile → line codes, with the path on each line) and records them through `ITaxLedger`: `PrepareAsync` for the tax journal lines, post the entry with them, then `RecordAsync` in the same transaction; cancelling calls `ReverseAsync`; a credit note posts with kind `CreditNote`.
  - Never compute a rate or round a tax yourself, and never post to a tax account directly: `RecordAsync` checks the entry against the prepared lines (`TAX_LEDGER_MISMATCH`), and the VAT return reconciles the register with the tax accounts.
  - Rates are effective-dated rows (rule R9), seeded per country; nothing about a rate lives in code. A module that stores tax codes or categories registers an `ITaxReferenceChecker` so they cannot be deleted while used.
  - Sales documents carry `EInvoiceStatus`, ask `IEInvoiceReadiness` what is missing before posting, and print with `ITaxInvoicePrint`. The engine and the register work whatever the plan.
  - ETA knowledge stays in `Tax.Contracts` (`EtaReceipts.cs`, pure: the PWA ports it). An ETA JSON is hashed as written: never rebuild one from columns to send it; keep the text a device or a correction produced (`EtaReceiptUuid.Seal`, `EtaReceiptCorrection.Prepare`). Read a company's e-receipt profile with `IEtaReceiptSettings.ProfileAsync`; the ERP-channel credentials are decrypted inside the Tax module only (`EtaReceiptSettingsService.CredentialsAsync`, Data Protection bound to the company).
- **Stock (P9, [ADR 0010](../../docs/adr/0010-inventory-core.md)):**
  - Every stock change goes through `IStockLedger` from `Inventory.Contracts`, inside the document's posting transaction: `PrepareAsync` (the lines checked and costed: inbound at the given cost, outbound at the current weighted average or FIFO cost, returns and reversals at the applied entry's cost, transfers in pairs), post the journal with `PreparedStockPosting.JournalLines` (Inventory against the line's counter purpose: `grni`, `cogs`, `scrap`…), then `RecordAsync` in the same scope; cancelling reverses the journal, then `ReverseAsync`. A late cost (a bill above the receipt, freight) goes through `PrepareCostAdjustmentAsync`.
  - Never write stock, cost or balance rows yourself and never post to an inventory account: `RecordAsync` checks the entry against the prepared lines (`INV_LEDGER_MISMATCH`), the ledger is append-only, and the valuation reconciles with the inventory accounts.
  - Cost adjustments (back-dated postings, late costs, negative stock resolved) are posted by the ledger in their own `inv.costAdjustment` entries; a posting holds its items' cost rows locked until its transaction ends.
  - Negative stock is refused (`INV_NEGATIVE_STOCK`) unless the warehouse (or company) allows it and the user holds `sensitive.sellNegativeStock`; a system posting that must not fail (P13 offline sync) passes `NegativeStockPolicy.Allow`.
  - Items come from `IItemCatalog` (by id, code, barcode or scale label, with units and variants), quantities convert with `UnitConversion`, batches are picked with `IStockQueries.SuggestBatchesAsync` (FEFO). Prices are not inventory's: P12 owns them. The contract works whatever the plan.
- **Warehouse operations (P10, [ADR 0011](../../docs/adr/0011-inventory-operations.md)):**
  - A document that receives or ships goods (P11 goods receipt, P12 delivery, returns) creates a flow with `IWarehouseFlows.CreateInboundAsync` / `CreateOutboundAsync` (lines with the source line key, unit and quantity, the inbound unit cost in base currency, the counter purpose `grni` / `cogs`, the partner and dimensions; `CompleteOn` for a one-step flow in one call). It never posts its stock or its GRNI / COGS lines itself: the flow's receive and ship steps post them under the document's identity (`{flow}:{step}:{n}`), the steps inside the warehouse under the flow's.
  - The document registers an `IWarehouseFlowListener` (`Handles(sourceType)`) in its own module: it hears each step and the completion with exact quantities, batches, serials and costs inside the step's transaction (throw to refuse). Cancelling the document calls `IWarehouseFlows.CancelAsync(..., reverseDone: true)`.
  - Orders reserve and expect through `IStockCommitments` (idempotent per source line; reserve checks availability under the item's lock); a flow line's `Commitment` consumes it as the goods move; release on cancel. `IStockQueries.AvailableAsync` is on hand − reserved + expected.
  - Every outflow allocates batches with `IIssueRules.AllocateAsync` (FEFO for items with expiry, FIFO otherwise, expired batches never); a batch chosen by hand goes through `CheckChoiceAsync` (override needs `sensitive.overrideIssueRule`).
  - Scans resolve with `IScanResolver` (barcodes, scale labels, GS1 strings, the `MK1` QR payload, item codes, serials); offline clients use the pure `Gs1`, `QrPayloads`, `Gtin` and `ScaleBarcodes` helpers.
  - P11 implements `IReplenishmentTarget` (suggestions to purchase request drafts, while the tenant has purchasing) and P12 `ILabelPriceSource` (the default price list's price per item and unit); without them suggestions stay recorded and labels print no price.
- **Purchasing (P11, [ADR 0013](../../docs/adr/0013-purchasing.md)):**
  - Other modules reach purchasing through `Makhazin.Modules.Purchasing.Contracts` only (it stands on Core.Contracts): `IPurchaseRequests` (demand as request drafts: P12 back-to-back, P28, P32), `IPurchaseOrders` (orders of a vendor, confirmations: P23), `IRfqResponses` (vendor answers: P23), `ILandedCosts` (receipt lines and landed cost drafts: P24). No other contract references it; P7 and P10 call back through `IVendorPaymentPolicy`, `IReplenishmentTarget` and `IWarehouseFlowListener`.
  - A posting is one tenant transaction across the modules (prepare / record of the journal, the vendor subledger, the tax ledger and the stock ledger); receipts post through the warehouse flows, bills' price and FX differences and landed costs through `PrepareCostAdjustmentAsync` on the receipt line key, returns at their receipt entry's cost (`AppliesToEntryId`).
  - A held item (`IPaymentHolds`, P6) cannot be settled from any screen (`BP_ITEM_ON_HOLD`); a module that holds a document's payment places the hold with its source and releases it with a reason.
  - Every vendor payment voucher runs the registered `IVendorPaymentPolicy` hooks with what it settled; a policy may refuse (throw) or warn (audit).
  - A document a process completes on its own authority (the receipt when its warehouse flow is done) posts with `IDocumentLifecycle.PostForProcessAsync`: no permission, branch or module check, and only for a type without approval.
  - Purchase prices and amounts are `[SensitiveField(Permissions.Sensitive.ViewPurchasePrice)]` in DTOs, list columns and report tables; writes go through `PurchasingAccess.WritablePriceAsync` (no permission: the stored or default price is kept).
- **Sales (P12, [ADR 0014](../../docs/adr/0014-sales.md)):**
  - Other modules reach sales through `Makhazin.Modules.Sales.Contracts` only (it stands on the Core, Tax and Treasury contracts; no other contract references it): `ISalesPricing` (online prices and the offline snapshot, resolved by the pure `PricingRules`, `PriceResolver` and `DiscountResolver`: P13, P21), `IPosSales` (POS sales and returns, idempotent by the client's id: P13), `ISalesEInvoices` and the `SalesDocumentIssued` outbox event (P44, P45), `ISalesInvoices` (P20, P21, P46). Inventory, Partners and Workspace call back through `ILabelPriceSource`, `IWarehouseFlowListener`, `IPartnerOwnershipScope` and `IShareLinkResponseHandler`.
  - A store that checks something at the moment of submission (credit, discount limit, minimum price) implements `IDocumentStore.OnSubmittingAsync`; a fact `approvalRequired` > 0 makes the approval mandatory (`APPROVAL_RULE_REQUIRED` when no rule of the type matches).
  - A check that must hold across concurrent postings (the credit limit) runs again inside the posting transaction under an application lock on what it protects (`sp_getapplock` on the company and the customer).
  - Deliveries, direct invoices and returns move stock only through the warehouse flows; a return names the outbound entries it comes back to (`AppliesToEntryId`), so it comes back at the original cost.
  - A document that reverses its own journal steps next to a flow's entries reverses its steps explicitly (`Step`), journal first, then the subledger with `ReverseJournal = false`, then `IWarehouseFlows.CancelAsync`.
  - Cost and margin are `[SensitiveField]` (`sensitive.viewCost` / `viewMargin`) in DTOs, list columns, report rows and export columns; a price other than the resolved one needs `sensitive.editPrice`.
- **Point of sale (P13, [ADR 0015](../../docs/adr/0015-point-of-sale.md)):**
  - POS never posts sales, stock or tax itself: every receipt goes through `IPosSales` (P12) in the same transaction as its POS rows; POS posts only cash movements and the shift's variance (`pos.shift`, `pos.cashMovement`), and the per-shift summary is Sales' `PostSummaryAsync`.
  - `Makhazin.Modules.Pos.Contracts` stands on BuildingBlocks only and holds what the PWA ports (`PosTender`, `PosCash`, `DeviceNumbering`, `SyncOrdering`, `SyncConflicts`, `PosScale`, `ShiftSummary`) and the `PosShiftClosed` event; keep these pure.
  - A sync item is processed in its own DI scope and transaction under an application lock on its client id (`pos.item:{id}`), recorded in `SyncRecords` with the hash of its canonical JSON: the same id and content replays, other content is `POS_CLIENT_ID_CONFLICT`.
  - A new rule that can refuse an item must be added to `SyncConflicts`: structural codes reject, business rules refuse online items only (offline ones post and carry a `PosFlags` flag), anything else is a retryable failure.
  - Device counters move with a conditional `ExecuteUpdate` (never through a tracked device row); the shift row is loaded `UPDLOCK`; one open shift per device is a filtered unique index.
  - A POS treasury posting passes `SkipAccessCheck` (the cashier has no treasury rights); without `sensitive.posAllShifts` a user sees only their own shifts, receipts and cash movements (`PosAccess`).
  - Egyptian e-receipts (D11, [ADR 0015 §14](../../docs/adr/0015-point-of-sale.md#14-egyptian-e-receipts-offline-d11)) apply when the company is Egyptian and its setting is on: `EReceiptProcessor.RecordAsync` runs in the sale's or return's transaction after `IPosSales`, under the device's chain lock; a new check is an `x.Rule(flag, code)` (a `SyncConflicts` business rule: online refused, offline flagged and `NeedsCorrection`). The chain is checked by receipt number, never by arrival order. A device's ETA serial is made once at registration and never changed or reused. P44 reads `PosEReceiptIssued` and `IPosEReceipts` (raw JSON unchanged) and writes back through `RecordSubmissionAsync` / `RecordCorrectionAsync`.
- **Computed reports:** turn them into an `ExportTable` and call `ITableExporter` for Excel and PDF.
- **Migrations:** every context has its own history table. Add one with:

```bash
dotnet ef migrations add <Name> --project src/Modules/<M>/Makhazin.Modules.<M> --startup-project src/Modules/<M>/Makhazin.Modules.<M> \
  --context <Context> --output-dir Infrastructure/Migrations/<Folder>
```

Tenant databases are migrated at start-up (`Tenancy:MigrateOnStartup`) and by the `migrate` command.

## Tests

```bash
dotnet test tests/Makhazin.UnitTests
dotnet test tests/Makhazin.IntegrationTests   # needs SQL Server; set MAKHAZIN_TEST_SQL for another server
```

- **Integration test setup:** the tests create a throwaway catalog (`MkIt_<run>_Platform`) and one database per test tenant, and drop them at the end. Server logs of each run are kept in `%TEMP%/makhazin-it-logs/`.
- **What they cover:**
  - tenant isolation, feature flags, suspension and support access;
  - region pinning ([ADR 0002](../../docs/adr/0002-hosting-and-ci.md)): sign-up pins Egyptian tenants to `uae-north` and Saudi ones to `ksa-east`; a stamp pinned to `uae-north` (a second test host) refuses a Saudi sign-up, a tenant moved to the other region (its requests, its sign-in with and without the tenant named) with that region's URL and leaves it out of its jobs, and serves it again once moved back; the development stamp serves both;
  - sign-in, lockout, two-factor and refresh-token reuse;
  - invitations, permissions, data scope and user limits;
  - roles, limits and duties (the added scope of P1–P3, [ADR 0012](../../docs/adr/0012-roles-limits-and-duties.md)):
    - the 12 core roles seeded with the SPEC §4.1 matrix defaults (and the SPEC's notes: the auditor only reads, no cost for the storekeeper, sales rep and cashier, the purchasing officer never pays, the general manager without the subscription);
    - two roles giving the union, an explicit deny winning at once, copying a predefined role, owner-only permissions refused on custom roles;
    - conflicting roles warning on the user, the role and the invitation, the seeded purchase-order × vendor-payment rule live since P11;
    - the access review (JSON, Excel, PDF) and readable audit entries for every change of roles, grants, limits and scope;
    - an existing tenant upgraded at start-up (twice): the Account Owner found by date, the new roles with their defaults, customised grants and denies and a custom role untouched, reset to defaults;
    - the last account owner protected, only owners managing owners;
    - a package role following its module, an external role taking no seat;
    - approval limits (the step going to an owner when nobody may approve the amount), the creator rule, a delegation (inbox, email link, on-behalf-of, the delegate's own limit, expiry);
    - the cash payout limited by the lower of the role's and the box's limit;
    - purchase price and margin hidden in responses, lists and exports;
    - idle sessions refused on refresh, trusted devices on sign-in, refresh and revocation;
    - each platform role's part of the console, read-only support unless the owner allows changes, mandatory 2FA for every platform account;
    - tenant isolation of every new table and endpoint;
  - the document lifecycle, approvals and email approval, escalation;
  - gapless numbering under 25 parallel postings, idempotent posting;
  - the append-only audit log, Copy From, attachment checks, the outbox;
  - lists and export, import, search, custom fields, the recycle bin;
  - notifications, printing, emailing and share links;
  - the general ledger:
    - the Egyptian and Saudi templates with their posting defaults;
    - a manual journal through its lifecycle, with its mirror entry on cancel;
    - unbalanced entries and invalid lines rejected, and control accounts closed to manual journals;
    - closed periods, blocked until the user holds the permission;
    - the recurring and auto-reversal jobs;
    - trial balance, statements and cash flow that balance, and a year-end close that matches the income statement;
    - FX revaluation and its cancellation;
    - opening balances, rates and accounts from Excel;
    - the posting contract working with the module switched off;
    - tenant isolation of every new table and endpoint;
    - the 100-line posting budget;
  - business partners and their subledger:
    - tax-number checks per country, duplicate warnings, search, lists with custom fields, the recycle bin, partner import, posting groups by name;
    - a partial payment and a multi-invoice (one-to-many and many-to-many) match, with oldest-first auto-apply;
    - an advance left unapplied, then matched, moving to the receivable;
    - an FX settlement posting a gain and a loss, unapplying it with its FX entry reversed, and revaluation of open items;
    - aging by due date that reconciles with the control accounts at several dates, and a difference shown down to the partner;
    - installment terms, a posting group with its own receivable account, credit exposure, and cancellation with mirrored items;
    - items that do not match their entry refused, and the subledger's triggers;
    - opening balances from Excel with their System opening entry;
    - statements with running balance, in base or partner currency, as PDF, Excel and email;
    - the overdue-invoice job;
    - branch scope and "own customers only";
    - the contract working with the module switched off, and tenant isolation of every new table and endpoint;
  - taxes:
    - the VAT return reconciling with the tax accounts, including a cancelled expense (its mirror rows), a dollar expense paid from a pound box, an exempt sale, a sale and its credit note posted through the contracts as P12 will, and a manual journal on a tax account shown as a difference until it is cancelled; Excel and PDF exports;
    - a treasury expense and a custody settlement with a tax code (inclusive and exclusive, a vendor's amount within tolerance, refused codes and amounts), posted to the code's account and recorded with the party;
    - partner treatments (export, a specific code) and vendor withholding with the resolution path, and a line override refused without `sensitive.overrideLineTax`;
    - a rate changed mid-period applied by document date, with past-dated rates, used periods and calculation fields refused once posted;
    - codes and categories in use kept from deletion, unused ones through the recycle bin, the CSV import of codes and unit codes;
    - the tax invoice for Saudi Arabia (QR code, VAT categories, seller and buyer VAT numbers) and Egypt (ETA tax types), and the readiness check of both;
    - the register refusing rows that do not match their entry, append-only rows, seeding of both countries (with the rate history) at sign-up and for a company added later, the engine and the register with the module switched off, and tenant isolation of every new table and endpoint;
  - treasury:
    - a full cheque lifecycle with a bounce (in the safe, deposited, collected or bounced), with the ledger and the customer's balance checked after each step, and outgoing cheques from a cheque book, cleared or cancelled;
    - a bank reconciliation from a CSV statement (BOM, semicolons, quoted Arabic text) with suggestions, manual match and unmatch, a bank-charges entry from a statement line, and a close with matched and unmatched lines; a CSV with a bad row and its error report;
    - a receipt settling two invoices in part plus an advance, oldest-first application, the cash book, printing, lists, search and the recycle bin;
    - a foreign-currency payment with realized FX, a dollar bill paid from a pound box, a payment made by another module through the contract under an approval rule, and cheques in the FX revaluation;
    - transfers directly, through cash in transit and between currencies, the opening-balances import, the negative-balance guard and cancellation;
    - expenses by category, custody advanced and settled with cash returned or reimbursed, and the open-custody report;
    - voucher cancellation with its reversal (settlements unapplied, cheques in the safe cancelled);
    - the cheque-due job, data scope by cash box with payment limits, the posting contract with the module switched off, and tenant isolation of every new table and endpoint.
  - inventory:
    - the valuation reconciling with the inventory account (the P9 exit criterion) at every step of: opening stock from a CSV (batches with expiry, serials, posted on import), a receipt and a delivery through the contract as P11 and P12 will post them, a late cost split between the stock left and the units sold, a delivery below zero allowed by the setting and resolved when stock arrives, a back-dated FIFO receipt revaluing a later issue, a scrap refused without an approval rule then submitted, approved and posted, an internal issue of samples with a cost center, and its cancellation at the original cost; stock as of a past date, the item card, valuation by item group, Excel and PDF exports, and the derived tables checked and rebuilt from the ledger;
    - serials received and issued once (also with negative stock allowed), a sales return at its delivery's cost, batches required with their expiry, FEFO suggestions and an expired batch refused for sale but scrapped;
    - negative stock refused without `sensitive.sellNegativeStock`, without the setting, and by a warehouse that overrides its company;
    - cost fields hidden from a storekeeper (items, documents, movements, stock, item card, entries; the valuation refused) and not writable by them (the opening cost kept by line id, the import column refused, the vendor's last price kept);
    - items with units, barcodes per unit (Arabic-Indic digits), GS1 codes checked, variants of a template, scale labels read to the item and its weight, Arabic search, a custom field in the list, the image, the recycle bin for unused items only, the items import with its errors, the last purchase price from P11, P13's offline snapshot and unit conversions;
    - a tax category kept while an item uses it; ten parallel issues against five units (five pass, the cost stays right); a 100-line receipt and a 100-line issue each posted in under three seconds;
    - warehouses by branch scope, bins, a move to the Damaged location (no entry, no longer available), printing, and an item group with its own inventory account reconciled on it;
    - the batch-expiry job (once per threshold), the stock ledger and the catalogue with the module switched off, and tenant isolation of every new table and endpoint.
  - inventory operations (P10):
    - a 3-step receipt driven through the flow contract by a test source document (receive into Receiving with batches and serials and GRNI under the source, inspect with rejects to Damaged, put away to a bin and the default location) and the source told each step and the exact quantities, a refusing source rolling a step back (exit criterion);
    - a 3-step delivery: reservations, FEFO picking across two bins skipping an expired batch, an expired batch and a non-FEFO batch refused for a storekeeper, pack, ship with COGS at the average cost, the reservations consumed, the pick list (exit criteria);
    - a blind count counted by a storekeeper who never receives a book quantity (scans of an in-store barcode, batch QR payloads with a batch the books never had, serials with one missing and one unknown, a recount, a sale before and one after a line was counted), the variance report refused to the counter, approval, the adjustment with its inventory-differences entry and the stock afterwards, and the cancellation (exit criterion);
    - one-step flows completed in one call, a short receipt closed, the over-receipt tolerance, a flow reversed on cancel;
    - transfers direct and through In Transit with a partial receipt, an over-receipt refused, the branch reclassification checked per branch on the GL, a closing receipt writing off the shortage, the in-transit report, cancellations;
    - a transfer request through approval copied into transfers up to what remains, links, the recycle bin, printing and search;
    - ten parallel reservations against five units (five pass), idempotent lines, expected receipts in availability, backorders, partial reservations, consumption and release;
    - replenishment from rules (also imported) with reservations counted, the below-reorder alert sent once until recovery (and by the daily job), conversion into a transfer request and, through the P11 hook, a purchase request draft (recorded while the plan has no purchasing);
    - one-scan resolution of EAN-13, GTIN-14, carton barcodes, GS1 strings with counts, batch QR payloads, serials, item codes and scale labels; in-store barcodes generated on creation and in bulk with their prefix rules; scale-format validation; scans on flows, transfers and counts; count lines from CSV;
    - labels as PDF by source (a flow, its source document, a transfer) and in bulk on an A4 sheet, with the price hook, a partly used sheet and the limits;
    - batch traceability from the vendor to two customers with a return, the slow-moving and aging reports with their exports;
    - cost fields hidden from a storekeeper, the contracts working with the module switched off, branch scope, tenant isolation of every new table and endpoint, and a 100-line receipt step and a 100-line count adjustment each posted within the budget.
  - purchasing:
    - the P11 exit criterion end to end: a request, an RFQ to two vendors (emailed PDFs, answers in two currencies, the weighted comparison, the award), a dollar order approved above a base-currency amount, a partial receipt in two batches, the bill with a price and a rate difference and input VAT, and the payment voucher — with the GL, GRNI, the vendor's balance, stock, cost, expected receipts and the GRNI report checked at each step;
    - a price difference holding the bill: payment refused from purchasing and from the treasury screen, release refused to the purchasing officer and done with a reason (audit, timeline), then paid; a second hold resolved by a debit note;
    - landed cost by value before a sale (all to stock) and by quantity after a partial sale (split between stock and COGS), with the preview and manual amounts checked;
    - a 3-step receipt posted by its flow with what really came (rejects to Damaged), replenishment suggestions becoming request drafts, a return before billing (GRNI) and one after (debit note at the receipt cost), the vendor rating;
    - an expense bill with VAT and Egyptian withholding from the vendor's profile, an advance applied to the order's bill, the creator of an order warned (audit, timeline) or refused when paying its vendor from either screen;
    - purchase prices hidden from a user without the permission in documents, list and report exports, and refused when typed (the price list prices the line);
    - the module switched off (API refused, a receipt flow in progress still posting, the contracts answering), tenant isolation, branch scope, and a 100-line receipt and bill each posted within the budget.
  - sales:
    - the P12 exit criterion end to end: a quotation accepted through its public link (name, IP, browser recorded; a second answer refused), the order copied from it, credit-checked and released (40 reserved), a partial delivery of 25 through a 3-step warehouse (FEFO skips the expired batch, pick, pack, ship, posted by the flow), the invoice from the delivery (sales, output VAT, the tax register, the outbox event, the e-invoice status, the PDF) and the P7 collection, with the GL, the customer's balance, stock and its valuation, cost, reservations, the open-order report and the document links checked at each step;
    - the credit limit blocking an order, then (the customer's setting) sent for approval and released after it, passed at once by `sensitive.exceedCreditLimit` (audited), and the days-overdue limit; two orders released at the same moment where only one fits the limit;
    - the seeded approval rules (ADR 0014 §17): every tenant's eight rules (type, fact, priority, the Sales Manager, 24 hours to the General Manager); a credit-limit order, a quotation with a discount above the rep's limit and an order below the minimum price each sent for approval through its rule, approved by the sales manager and posted; a deactivated rule bringing back `APPROVAL_RULE_REQUIRED`; an overdue step going to the owner without a General Manager and to the General Manager with one (the sales manager no longer deciding it); an existing tenant receiving the rules once over two upgrades, and a rule it changed (name, priority, inactive, its own approver) or deleted left alone by later upgrades;
    - selling below the minimum price refused to a rep, allowed to the sales manager, then sent for approval by the company's setting; a typed price refused without `sensitive.editPrice`; a discount above the role's limit (a line and a document discount combined) refused, then sent for approval;
    - a direct invoice paid in cash and its cancellation mirroring stock, sales, VAT and cash; a return through inspection (one unit rejected to Damaged) at the delivery's cost after the average moved, with its credit note taking back sales and VAT and settling the invoice;
    - the rep's own customers in lists, documents, prints, partners and reports, and no cost or margin in documents, report rows and exports; the rep's commission and target achievement;
    - label prices from the default price list; a POS sale and its return posted twice with the same client ids posting once, the walk-in credit note refunded in cash; the offline pricing snapshot;
    - the module switched off (API refused, a delivery flow in progress still posting, the contracts answering), tenant isolation of every new table and endpoint, branch scope, expired and superseded quotations, and a 100-line delivery and invoice each posted within the budget.
  - point of sale:
    - the P13 exit criteria: 32 sales made offline on two devices of one terminal (cash, change, split cash + card) synced at the same time, resent (duplicates replayed), reordered and sent twice at once, with every receipt posted once under its device's number and the stock, the tax register, the GL and both shifts' X reports and closes right; a shift with a float, cash, card and split sales, a cash return approved by a supervisor's PIN, cash in from the main box and out to petty expenses, closed 5 short — expected cash, the variance entry, the Z report, the GL and the shift-closed event — in both GL modes (per receipt, and one summary per shift and day with tax rows per receipt); offline sales taking an item below zero on the negative-stock report (an online one refused);
    - returns (refused without the permission, a wrong PIN refused, a supervisor's PIN accepted, more than what is left rejected, an offline one posted and flagged, the cashier given the permission), a discount above the role limit and a cash out above the payout limit (refused online, a supervisor's PIN, flagged offline), a revoked device (earlier items posted and flagged, later ones rejected, the key refused), a terminal requiring a trusted device, the cashier's own shifts and the branch scope, a forced close, scale labels, a customer made offline by mobile and found again, the e-receipt status and outbox event per receipt, the 80 mm receipt PDF, the Saudi receipt's ZATCA QR, the delta cursor, the module switched off (the sales contract still posting), tenant isolation, two opens at the same moment on one device and on a one-shift terminal, a close pending until its sale arrives, and the time budgets (a 100-line receipt; 30 receipts in one sync).
  - Egyptian e-receipts (D11): five sales and a return built and hashed offline by the till and synced in one batch (UUIDs recomputed, the chain verified by receipt number although the return was processed after later sales, the JSON stored unchanged, deadlines, the P12 documents' UUID and QR, `IPosEReceipts`, the outbox event, the chain head, the 80 mm print model and PDF, the lists, a resend); a tampered JSON, a broken chain, totals from a stale snapshot, a missing e-receipt and a business buyer without its id posted, flagged and listed for correction, a correction recorded and a misplaced one refused, the same online refused; the deadline alert at 12 h, 20 h and 24 h on a test clock, late arrivals and corrections near 96 h; a reinstalled till recovering its chain head, a return synced before its sale waiting for it, activation and deactivation of the ETA POS and a new serial for a replacement; the settings (validation, the profile, the credentials encrypted, never returned and masked in the audit), a Saudi company untouched; tenant isolation of the new tables and endpoints.
- **Unit tests** cover:
  - posting-setup resolution, balance checks and rounding, cost-center splits, FX revaluation and realized differences, the year-end close, fiscal calendars, recurrence, comparison periods and the chart templates;
  - due dates for every payment-term kind, settlement allocation (partial, many-to-many, between accounts), realized FX at settlement, oldest-first matching, aging buckets, tax-number, national-ID and phone rules;
  - the cheque state machine (every valid and invalid move) and its entries, reconciliation matching (amount, date window, reference, ambiguity), CSV reading (separators, BOM, quoting, Arabic text, dates and numbers), custody settlement, transfer FX and the voucher's account side;
  - the tax calculator: the ETA SDK sample with all twenty tax types and its 5-decimal sample, the ZATCA SDK simplified, payable-rounding and zero-rated samples (the P8 exit criterion), half-up rounding at the 0.005 boundaries, inclusive and exclusive prices, table tax inside the VAT base, withholding, document discounts, zero-rated and exempt lines, and many lines whose per-line rounding would drift; effective-dated rates, the ZATCA QR payload against the guideline example, GS1 and EGS codes, e-invoice readiness for both countries, the VAT return boxes of both countries and the register's journal sides;
  - costing (the P9 exit criterion): the weighted average with receipts at different costs, issues and a return at its delivery's cost, its rounding (the last issue takes what is left), FIFO with partial and many layers and a fixed application to a layer, a late cost split between the quantity in stock and the quantity issued (both methods, and on a FIFO layer), an issue below zero valued at the last cost and resolved by the next receipt (in a replay and forward from the saved pool), a back-dated receipt revaluing a later issue, a window replay from the sums before it matching a full replay, and 2,000 random movements of both methods without a piaster of drift; unit conversions within the base unit's decimals, the serial rules, scale labels (weight and price, check digit, Arabic-Indic digits) and FEFO;
  - inventory operations (P10): in-store EAN-13 numbers and their prefixes, GTIN lengths and stored forms, GS1 element strings and the `MK1` QR payload round trips (bracketed and raw, separators, symbology identifiers, dates, weights, counts, bad check digits), scan normalization, FEFO and FIFO across locations with expired batches, the min / max math with reservations and expected receipts, the count rules (Set and Add entries, the expected quantity with movements before and after the count, expected and counted serials), the label layout of A4 sheets and thermal rolls, the EAN-13 and Code 128 symbols, and the flow steps and their locations;
  - roles and access: the SPEC §4.1 matrix cell by cell, the levels' actions, the default grants it derives (facets, extras, exclusions, owner-only), the union of roles with explicit denies, the owner and the general manager, package roles, read-only support, the most permissive role limit, dormant conflict rules, and a delegation's period;
  - purchasing (P11): the quantity chain (remaining, over and under tolerance), tolerance resolution (company, vendor, item, vendor's item), the three-way match (quantity and price with percent and amount tolerances, never on a lower price), the bill's split between GRNI, the price difference, the FX part and an excess, landed cost allocation by value, quantity, weight, volume and manual amounts (rounding kept to the cent over 500 random spreads), the RFQ ranking with weights and expired quotes, price-list picking and overlaps, the vendor rating and the return split between unbilled and billed quantities;
  - sales (P12): price resolution (customer list, default list, item price, base-currency price converted; quantity breaks; units; validity), discount rules (specificity, priority, stacking with compounding percentages and amounts, a non-stackable rule alone, buy X get Y), line math with manual and document discounts, the minimum price and the role discount limit, the credit check by amount and by days, commission and target achievement, remaining quantities, and the return rules;
  - point of sale (P13): expected cash and the variance, split tender with change (cash last, no change on a card, short tenders), moving tenders to the server's payable, the device number series (format, parse, ownership, gaps), the sync order of a shuffled batch, the classification of refused items online and offline, the canonical hash of an item, the delta cursor, the shift totals (per tender, per tax, top items) and scale lines (weight and price labels);
  - Egyptian e-receipts (D11): the ETA serialization and UUID against five vectors computed by an independent implementation (values as written, nested objects, arrays and empty arrays, escapes, whitespace, the first receipt's empty `previousUUID`, a return's `referenceUUID`, a correction's `referenceOldUUID`), what the canonical form refuses (null, exponents, nested arrays, duplicate names), the QR against the ETA's example, the mandatory fields and the buyer-id threshold, the sums, the builder from a tax calculation and the comparison with the posted one, and the deadline and alert math;
  - hosting (ADR 0002, ADR 0005): the QuestPDF licence from `Pdf:License` (Community by default, the paid tiers, anything else refused with a clear message), region pinning (every region served by an empty or `*` stamp, one region by a pinned stamp, country to region, the other region's URL in the refusal), the file storage provider (disk by default, Azure Blob with a service URI or a connection string, missing or unknown settings refused) and blob keys, the email provider (Communication Services only when chosen), the `CREATE DATABASE` of a tenant in the elastic pool (quoted names, local or zone backups, never geo), the PWA's cache headers and request spans without query strings or full URLs;
  - the module rules, including contracts that build on contracts without cycles (the purchasing contract on Core only, referenced by no other contract; the sales contract never on purchasing, referenced by no other contract; the POS contract on BuildingBlocks only, the POS module on the sales contract).

## Not done yet

- **Deployment:** decided (D2, [ADR 0002](../../docs/adr/0002-hosting-and-ci.md): Azure, one stamp per region, Egyptian tenants in UAE North, Saudi tenants in Saudi Arabia East). The image, the Bicep template and the CI `deploy` job exist; the job stays off (`AZURE_DEPLOY`) until the operator checklist of ADR 0002 is done (subscription, PDPC licence, SQL rights, the JWT key in Key Vault, OIDC, GitHub environments, DNS). No Azure resource exists yet. Moving a tenant between stamps is a runbook (bacpac), not a tool; the global directory and the Saudi stamp are deferred.
- **Scale-out:** on the stamps the Data Protection keys live in a blob wrapped by Key Vault and the SignalR backplane can be Redis, but the in-memory caches (sessions, permissions, tenants) still need a shared cache before a stamp runs a second instance.
- **Roles, limits and duties (the added P1–P3 scope) leftovers:**
  - No package or external role is seeded: their phases register them (installment collector P20, project manager P27A, site engineer P28, leasing officer P29, service reception and technician P30, optometrist and workshop technician P31, production officer P32, HR officer P32A, student affairs officer P32B, doctor and receptionist P39, waiter and kitchen P40, dispatcher and driver P40A; external accountant P16, portal users P23, property owner P29).
  - `owner.externalAccountant` (P16) and `owner.dataRestore` (§4.9) are reserved owner-only keys; their phases register them with their screens.
  - Discount limits are stored and exposed (`IRoleLimits`); P12 enforces them on manual discounts (refused or sent for approval, by the company's setting). The purchase-order × vendor-payment rule is live since P11, which warns or refuses at the payment by the company's setting (`IDutyConflicts`; the owner breaks no rule).
  - Existing tenants keep their six built roles' grants (the cashier its treasury vouchers); `POST /api/roles/{id}/reset-defaults` applies the matrix to a role on request. Seeded roles carry no limit amounts: the tenant sets them.
  - A document no approval rule matches is approved automatically, whatever the creator rule: add an `amount >` rule to require a second approver. Since P12 a store can require an approval (`approvalRequired`): it needs a rule of the type on the matching fact (`creditExceeded`, `discountAboveLimit`, `belowMinimum`), or the submission fails with `APPROVAL_RULE_REQUIRED`. Every tenant starts with those rules (Sales Manager, 24 hours to the General Manager or the owner; [ADR 0014](../../docs/adr/0014-sales.md) §17); a tenant that deactivates or deletes one gets the refusal back for that exception.
  - Pending invitations whose roles are all external still count against the seat check until they are accepted; a support session's own log is the catalog audit, and its actions are in the tenant's audit log under the staff member's name (no tenant screen lists support sessions yet).
  - Idle activity is recorded at most every minute; the frontend's own timer signs out on time. "No shared accounts" for platform staff is a policy.
- **General ledger (P5) leftovers:**
  - Item groups in the posting setup are named and checked since P9 (the Inventory module is their `IPostingGroupSource`), like partner groups since P6.
  - Sales reps are mirrored into the sales-rep dimension by P12 (`IDimensionDirectory`); projects stay dimension values until P28.
  - A company created after sign-up gets its chart from `POST /api/accounting/templates/{key}/apply`, or at the next start-up.
  - Branch-filtered statements have no inter-branch balancing accounts.
  - Budgets and actual-vs-budget come in P33.
  - The external rate feed comes in P54.
- **Partners (P6) leftovers:**
  - Sales fields (sales rep, price list, credit limit by amount and days, credit control) live in P12's customer profile (`sa.CustomerProfiles`); the region is the partner's address. P11 keeps the vendor's purchasing data in its own tables (price lists, tolerances, rating); the vendor role keeps its currency, payment term and email.
  - P12 registers the "own customers" scope (`IPartnerOwnershipScope`): the customers whose profile rep is the user's rep record, and the partners the user created that no other rep owns.
  - A settlement matches items of one currency. A payment in another currency is recorded by its voucher (P7) in the invoice's currency.
  - Netting a partner's customer and vendor ledgers is not built.
  - Write-off of small remainders, and settlement discounts, are not built.
  - WhatsApp statements come in P46, and the customer portal in P23.
  - Deleting a partner group does not remove posting-setup rules keyed by it; deactivate the group instead.
  - Advance accounts are control accounts in the templates for new tenants only. Charts created before P6 keep them open to manual journals, and the reconciliation report shows any such posting.
- **Treasury (P7) leftovers:**
  - The employee of a custody is a simple custodian record (optionally linked to a user) until P38 brings the employee file.
  - Endorsing a cheque in the safe over to a vendor (تظهير) is not built: the endorsement is a text field of the cheque. A bounced cheque is not re-deposited; the customer pays again with a new receipt.
  - A bounce always re-opens the receivable (or the payable): when the bounced receipt was an advance, the advance and the bounce are two items to match.
  - A voucher paid by cheque has one counterpart (one partner, or one account or expense line), so a bounce or a cancellation knows where to go back.
  - Opening cheques (in the safe or issued at go-live) cannot be imported yet: their subledger import comes with P15. Box and bank opening balances import with `tr.openingBalances`.
  - Expense, account and custody lines take VAT-type codes only (VAT, zero-rated, exempt, out of scope); table tax and withholding are on the P11 bill (and P12's documents); withholding at payment time is not built.
  - Accepting a match suggestion does not collect or clear the cheque behind it: collect or clear the cheque, then match its bank line.
  - Card payments are recorded on the chosen account; P13 adds a card-clearing account (120291, purpose `cardClearing`) for POS card tenders; card-terminal integration is P47.
  - CSV numbers use a dot for decimals (`1,234.50`); a decimal comma (`1.234,50`) is not read. Dates are read day first (`02/11/2026` is 2 November).
  - The cheque-due alert goes to users who may view cheques and the cheque's branch; it does not narrow them to the users of the cheque's box.
  - Charts created before P7 have no cash-in-transit or bank-interest account: add the accounts and set the `cashInTransit` and `bankInterestIncome` purposes in the posting setup. Companies get their main cash box, main bank and expense categories at the next start-up.
- **Tax (P8) leftovers:**
  - Nothing is sent to the ETA or ZATCA: the only adapter is `manual`. Signing, submission, invoice UUIDs, the Phase 2 QR (tags 6–9), XML/JSON invoice documents and the rejected-documents screen come with P44 (ETA) and P45 (ZATCA). Egyptian e-receipts are built, hashed and stored since D11 (ADR 0015 §14); P44 submits them with the stored credentials.
  - Items carry their GS1 or EGS code (checked with `ItemCodes`), their unit (mapped with `IUnitCodeMappings`) and their `TaxCategoryId` since P9, which keeps a category in use (`ITaxReferenceChecker`); P12 puts them on its e-invoice lines (`ISalesEInvoices`).
  - Egyptian line values have 5 decimals: P12 stores them in `decimal(19,5)` and keeps the calculation result (`TaxSnapshot`) to send what was computed. A tax-inclusive ETA document can differ from the shelf price by a piaster (ETA has no payable rounding).
  - The VAT return does not fill: reverse charge on imports (Saudi box 9), corrections of earlier periods (box 14, Egyptian adjustments), the credit carried forward, and sales to government entities apart (box 1.2). Goods and services are told apart only when the document says what it supplied (expenses are services).
  - Form 41 (quarterly withholding report and certificates), the annual statement of withholding suffered and the Saudi zakat and non-resident withholding (SPEC §10.5) are V2/V3: the register already keeps the withholding rows.
  - Document-level charges (ZATCA `AllowanceCharge` with a charge indicator) are not modelled; document discounts are spread over the lines before tax.
  - The seeded Egyptian table tax (8%) and withholding rates are examples to check against the current law; the person-buyer threshold (25,000 EGP) is configurable per company.
  - Tax accounts per code (beyond the posting purposes and their item and partner group rules) are not supported.
- **Inventory (P9) leftovers:**
  - Purchase receipts, returns and landed costs post through P11 since P11; deliveries, direct invoices and sales returns post through P12 since P12 (some inventory tests still post through the contracts directly).
  - A back-dated posting replays the item synchronously: from the sums before its date for the weighted average, from the item's first entry for FIFO. Items with very long FIFO histories may need a monthly checkpoint of the pool (not built).
  - Cost adjustments land at the later of the issue's date and the trigger's date, or at the trigger's date when that period is closed; there is no separate "adjust cost" run or report of them beyond the `inv.costAdjustment` entries.
  - Items are tenant-wide; their cost is per company. Variants are items of a template (size, colour, pack size); a full attribute matrix per template is not built.
  - Prices (sales price lists, minimum prices) are P12's: P13 takes them from `ISalesPricing` (and its snapshot offline), not from the inventory POS snapshot.
  - Charts created before P9 have no account 530104 for internal use and samples: add one and set the `internalConsumption` purpose (or choose the expense account on each internal issue). Companies get their inventory settings and a main warehouse at the next start-up.
  - The Revaluation value-entry type is reserved for an inventory revaluation document (P33).
- **Inventory operations (P10) leftovers:**
  - P11 drives inbound flows, expects receipts and implements `IReplenishmentTarget`; P12 drives the outbound flows (deliveries, direct invoices) and the return flows, reserves on order release and implements `ILabelPriceSource` (the flow-engine tests still use `test.delivery`). Purchase suggestions stay recorded while the plan has no purchasing.
  - Flows tell their source through an in-transaction listener; there is no outbox event yet for an asynchronous consumer. A source with flows in two warehouses gets one flow per warehouse.
  - Transfers move directly into the destination's location: a destination with multi-step receipts does not run them through its flow. Transfers between companies are P37. The in-transit location is the source warehouse's (the goods stay on the source branch's books until received).
  - A count attributes movements during the session by their posting time against each line's last count; movements in the same instant as a count may need a recount. Counts cover the default, bin, Damaged and sales-rep-custody locations, not Receiving, Quality, Packing, Output or In Transit (they belong to open flows and transfers). Only one full count per warehouse may be open at a time.
  - Reservations are advisory: the stock ledger does not refuse an issue because of others' reservations (P12 checks availability before it reserves and delivers).
  - Labels: no ZPL output for Zebra printers (P47); QR codes are GS1 element strings in a plain QR (not FNC1 mode). Fonts come from the Workspace module's start-up registration.
  - Stock aging values quantities at the average cost; the FIFO layers' own costs are in the valuation report only. Slow-moving counts sales, POS, internal use and consumption as outbound demand (not transfers, counts or scrap).
  - Charts created before P10 already have the `inventoryDifferences` purpose (P5, account 510102). Warehouses created before P10 get the packing zone and output dock, and the tenant its label templates and barcode settings, at the next start-up.
- **Purchasing (P11) leftovers:**
  - Withholding is taken on the bill only (P7's voucher lines accept VAT-type codes); withholding at payment time is not built.
  - Returns always leave in one step (a one-step outbound flow), whatever the warehouse's delivery steps.
  - The GRNI report does not show debit-note price differences on order-kind stock lines on their own; a price difference billed before the goods arrive stays in GRNI until the receipt.
  - Charts created before P11 have no accounts 510104 (purchase price variance) and 520210 (purchased services): add them and set the `purchasePriceVariance` and `purchaseExpense` purposes in the posting setup. The FX part of a bill goes to the stock unless the company chooses the FX gain/loss accounts.
  - Vendor answers to RFQs are typed by the buyer; the vendor portal (`IRfqResponses`, `IPurchaseOrders` confirmations) is P23, imports with customs files (`ILandedCosts`) P24, and back-to-back purchasing from sales orders (`IPurchaseRequests`) is not wired by P12 yet.
  - Over-receipt beyond the tolerance needs `pu.receipts.overTolerance`: at posting for a one-step receipt, at each receive step of a multi-step flow (the receipt refuses the step).
- **Sales (P12) leftovers:**
  - Back-to-back purchase requests from a sales order (`IPurchaseRequests`) are not wired; orders have no revisions (an approved order goes back to draft with `reopen`; quotations have revisions).
  - Approvals for the credit limit, a discount above the limit or a price below the minimum go through seeded rules since 2026-11-24 (one per type and fact on quotations, orders and invoices; the Sales Manager approves, an overdue step goes after 24 hours to the General Manager, else the owner; [ADR 0014](../../docs/adr/0014-sales.md) §17). They are ordinary rules: edited, deactivated or deleted, they stay that way. The company's settings still refuse discounts and minimum prices and block the credit limit by default. With several exceptions on one document only the first rule (credit, then minimum price, then discount) names the reason.
  - Nothing is sent to the ETA or ZATCA (P44, P45): invoices and credit notes get their e-invoice state and the `SalesDocumentIssued` event; the tax invoice prints the ZATCA Phase 1 QR.
  - A customer's credit is applied to its invoice or paid back by a P7 voucher; only walk-in credit notes and POS returns (refunded from the till, `TillRefund`) carry refunds. POS sales synced from offline go below zero by policy (`AllowNegativeStock`, P13); online ones follow the stock ledger's setting.
  - Commission per item group applies to the sales basis only; there is no commission on margin and no target per item group. Price lists per branch, promotions, coupons and loyalty are P21.
  - Customer statements by email reuse P6's statement and P4's email (WhatsApp is P46).
- **Point of sale (P13) leftovers:**
  - The Angular PWA (IndexedDB cache, service worker, sync queue, cashier screen, printing) is not built; it is built against the bootstrap, delta and sync contract of ADR 0015 §5 and the pure rules in `Pos.Contracts`.
  - D11 (Egyptian e-receipts issued offline) is decided and built on the server (ADR 0015 §14); nothing is sent to the ETA (P44: token, batches, polling, corrections, late requests, ADR 0015 §14.7) or to ZATCA (P45; `Device.AuthoritySerial` is the ZATCA slot). Open: the vectors come from an independent implementation of the published rules (the ETA publishes no worked receipt with its UUID): check them against the ETA's pre-production portal first in P44; a missing e-receipt is listed for correction but its issue from the server is P44's; no correction screen (the API lists them; the data and `IPosEReceipts.RecordCorrectionAsync` are there); one RIN and one buyer threshold per company; the PWA warns the cashier itself at 12 h and 20 h (an offline till cannot be reached; the server alerts from its last queue report or its silence with a shift open).
  - The per-shift GL mode summarizes walk-in receipts only (customer receipts and receipts synced after the close post on their own); tills sell in the company's base currency.
  - An override typed offline is checked at the sync (the PIN never leaves the server) and flagged when wrong; offline items are ordered and cut off at revocation by the device's own clock.
  - Promotions, loyalty and gift cards at the till are P21; cable scales, cash drawers and card terminals are P47. Charts created before P13 have no account 120291 (card clearing): add it (or use any bank account) for the terminal's card tender.
