# Makhazin — Delivery Phases

Source: [SPEC.md](SPEC.md) (Nov 22, 2026). References such as §5.4 point to sections of SPEC.md.

---

## 1. How to read this plan

- The project is split into **55 phases (P0–P54)**, listed in build order and grouped into stages.
- **Part A (P0–P42)** builds the whole product with no third-party integrations.
- **Part B (P43–P54)** adds every external integration (tax authorities, WhatsApp, AI, payments, stores, carriers, devices, and so on) at the very end.
- Each phase states:
  - its **release tag** (MVP, V2 or V3, as SPEC §15 assigns it);
  - its **dependencies**, the phases that must be finished first;
  - its **SPEC references**;
  - its **goal**, **scope**, **rules**, **accounting impact**, **screens and reports**, and **exit criteria**.
- No durations are given. SPEC §15 ties them to team size, which is still an open question (§16).
- Every phase must also pass the global Definition of Done in section 3.

---

## 2. Integration boundary

### 2.1 What counts as an integration (built in Part B)

Anything that depends on an external party's service, credentials, certification, approval or paid usage:

- Tax authority e-invoicing: Egypt ETA e-invoice and e-receipt, and Saudi ZATCA Phase 2.
- WhatsApp Business Cloud API, including the free `wa.me` fallback, so all WhatsApp work stays in one place.
- SMS gateways and mobile push (Firebase Cloud Messaging).
- Payment gateways: Paymob, Fawry, Moyasar, Tap.
- AI / LLM provider, speech-to-text and document reading.
- E-commerce platforms: Shopify, WooCommerce, Salla, Zid.
- Shipping carriers: Bosta, Aramex, SMSA.
- Hardware and devices that need a driver, protocol or agent: connected POS scales, PLU export to scales, truck weighbridges, Bluetooth printers, vendor scanner SDKs.
- External data and government platforms: daily exchange-rate feed, Ejar (Saudi).
- The public REST API and webhooks that third parties call.

### 2.2 What stays in Part A (platform infrastructure, not an integration)

- SMTP email: needed from day one for invitations, password reset, 2FA codes and emailing PDFs.
- File storage (Azure Blob or S3-compatible), Hangfire, SignalR, and PDF and Excel generation.
- Barcode scanning with keyboard-wedge scanners and the browser or phone camera.
- Receipt printing through the browser, on 80mm thermal paper or A4.
- Bank statement import from Excel or CSV files.
- ZATCA Phase 1 invoice fields and QR code: generated locally, with no connection to ZATCA.
- Parsing weighed-item barcodes printed by a scale: pure string parsing, no device connection.

### 2.3 How Part A stays integration-ready

- Every capability that will later talk to an external party has an adapter interface with a no-op or manual implementation. Examples: `ITaxAuthorityAdapter`, `IMessageChannel`, `IPaymentGateway`, `IStoreConnector`, `IShippingCarrier`, `ILlmProvider`, `IScaleReader`.
- Posting a document writes integration events to an **outbox table** in the same transaction. Part B only adds dispatchers.
- Documents carry integration status fields from day one, for example `EInvoiceStatus = NotSent` and `MessageLog` entries.
- Notification and message templates are stored per document type and language before any external channel exists.

### 2.4 Consequence for the MVP release

The SPEC puts e-invoicing, WhatsApp and connected scales in the MVP. Under this plan they are built in Part B, so:

- The commercial **MVP release, and Gate 1, complete only after P43–P47** are done.
- **Gate 1** needs a pilot customer whose invoices are accepted by the tax authority.
- Because Part A is integration-ready (2.3), P43–P47 can be pulled forward as one block right after P18 without rework. See section 6.

---

## 3. Global rules and Definition of Done

### 3.1 Domain rules (apply to every module)

| # | Rule | SPEC |
| --- | --- | --- |
| R1 | A balance is never edited by hand. Stock and account balances are always the sum of ledger entries. | §1, §5 |
| R2 | A posted document is never edited or deleted. Corrections are made with a reversing document and a reversing entry. | §1, §4.3 |
| R3 | Document lifecycle: Draft → Pending Approval → Approved → Posted → Cancelled. This plan uses the §4.3 version, which includes Pending Approval; §1 omits it. | §1, §4.3 |
| R4 | Posting saves the document, its stock movements and its journal entry in **one database transaction**. An unbalanced entry is rejected. | §14 |
| R5 | Every posted stock or financial document creates its journal entry automatically from posting setup. Accountants never type operational entries. | §1, §8 |
| R6 | The branch is on every document and every journal line. | §3 |
| R7 | Every document stores its currency and its exchange rate at posting time. | §3 |
| R8 | Selling into negative stock is blocked by default and opens only with a permission. | §5.3 |
| R9 | Tax rates and rules live in effective-dated configuration tables, never in code. | §10.5 |
| R10 | Modules talk to each other only through the core (documents, stock movements, journal entries) and published module contracts. A module never reads another module's tables. | §3 |

### 3.2 Definition of Done (checklist for every feature)

- [ ] Permissions enforced on the API and reflected in the UI: menus, buttons and fields.
- [ ] Data scope enforced: branches, warehouses, and own customers for sales reps.
- [ ] Hidden automatically when the owning module is disabled for the tenant.
- [ ] Every create, update and status change goes to the audit log.
- [ ] Arabic (RTL) and English, with bilingual names where the SPEC asks for them.
- [ ] Follows [DESIGN.md](DESIGN.md): tokens only; light and dark; touch and desktop density; motion; and the screen checklist (§15).
- [ ] Data-entry screens fully usable with the keyboard.
- [ ] Every list exports to Excel and PDF, and supports saved filters and group-by.
- [ ] Tenant-isolation tests added for every new table and endpoint.
- [ ] Unit tests for every accounting, costing and tax rule.
- [ ] Integration tests for full cycles where the feature takes part in one.
- [ ] Meets performance budgets: most screens open in under 1 s; posting a 100-line invoice takes under 3 s.
- [ ] User-facing help text in Arabic and English.

### 3.3 Engineering standards (set in P0, used everywhere)

- **Amounts:** `decimal(19,4)` in storage, rounded per currency for display and tax.
- **Quantities:** `decimal(18,6)` in the base unit of measure.
- **Exchange rates:** `decimal(18,8)`.
- **Time:** stored in UTC and shown in the company's time zone. Document dates are date-only.
- **IDs:** sequential GUIDs. Clients and offline devices generate IDs, so sync stays idempotent.
- **Soft delete:** only for drafts and master data, through the recycle bin (P4). Posted documents are never deleted.

---

## 4. Decisions needed before or during the build

| # | Decision | Needed before | SPEC | Current lean |
| --- | --- | --- | --- | --- |
| D1 | Tenancy model: one database per tenant, or a shared database with `tenant_id` + RLS | P1 | §3, §4.9, §16 | One database per tenant. §3 (local server) and §4.9 (per-tenant restore) both require it. |
| D2 | Hosting (Azure or private servers) and data-residency needs | P0 | §16 | — |
| D3 | First market: Egypt only, or Egypt and Saudi Arabia together | P8 (CoA and tax templates), P44/P45 order | §16 | ZATCA wave 25 must integrate before **1 Feb 2027** (§10.3). |
| D4 | Costing in the MVP: weighted average only, or FIFO too | P9 | §5.4, §16 | Weighted average first; FIFO behind a setting. |
| D5 | Exact document lifecycle states | P3 | §1, §4.3 | Use §4.3 (rule R3). |
| D6 | Prices per plan, and the Starter plan price | P15, P49 | §16 | — |
| D7 | Pilot customer, preferably trading or retail | P18 | §16 | — |
| D8 | Team size and budget | Scheduling | §15, §16 | — |
| D9 | First V2 package: contracting or light manufacturing | Stage 4 order | §16 | — |
| D10 | Split V2 into two releases? | Stage 4 | §16 | — |
| D11 | Egyptian rules for issuing e-receipts offline | P13 (offline design), P44 | §3 | Confirm with the official source. |
| D12 | Signing approach for Egyptian e-invoices: local signing agent with the customer's token, or server-side HSM | P44 | §10.2 | — |
| D13 | Accountant partner program: commission or discount, and the rate | P16 (tracking), P49 (payouts) | §4.11, §16 | — |
| D14 | AI model provider and monthly usage limit per plan | P53 | §4.12, §16 | — |
| D15 | Final product name | P18 (branding, print templates) | §16 | — |
| D16 | Is an Ejar API available? | P54 | §12 | Check before any work. |

---

## 5. Phase overview

| Phase | Name | Release | Depends on |
| --- | --- | --- | --- |
| **Part A — Core system** | | | |
| *Stage 1 — Foundation* | | | |
| P0 | Engineering setup and architecture foundation | MVP | — |
| P1 | Tenancy, organization structure and subscription entitlements | MVP | P0 |
| P2 | Identity, users, roles and permissions | MVP | P1 |
| P3 | Shared document framework | MVP | P2 |
| P4 | Shared platform services | MVP | P3 |
| *Stage 2 — Finance and operations core* | | | |
| P5 | General ledger and posting engine | MVP | P4 |
| P6 | Business partners, receivables and payables | MVP | P5 |
| P7 | Treasury, banks and cheques | MVP | P6 |
| P8 | Tax engine (internal) | MVP | P5, P6 |
| P9 | Inventory core: items, warehouses, stock ledger and costing | MVP | P5, P8 |
| P10 | Inventory operations: flows, transfers, counts, replenishment, barcodes | MVP | P9 |
| P11 | Purchasing | MVP | P7, P10 |
| P12 | Sales | MVP | P7, P10 |
| P13 | Point of sale (PWA, offline) | MVP | P12 |
| *Stage 3 — MVP completion* | | | |
| P14 | Reporting framework, role dashboards, financial analysis and owner digest | MVP | P13 |
| P15 | Onboarding wizard, data migration and MVP packages | MVP | P14 |
| P16 | Accountant portal | MVP | P15 |
| P17 | Data protection: backup, restore and full export | MVP | P1, P4 |
| P18 | MVP hardening and pilot readiness | MVP | P14–P17 |
| *Stage 4 — Expansion* | | | |
| P19 | Flutter mobile app (offline) | V2 | P18 |
| P20 | Installment sales engine | V2 | P12 |
| P21 | Loyalty, promotions, coupons and gift cards | V2 | P13 |
| P22 | Recurring invoices and subscriptions engine | V2 | P12 |
| P23 | Customer and vendor portal | V2 | P11, P12 |
| P24 | Import and logistics | V2 | P11 |
| P25 | Distribution and field sales | V2 | P19 |
| P26 | CRM | V2 | P12 |
| P27 | Fixed assets | V2 | P5 |
| P28 | Projects and contracting | V2 | P11, P12, P27 |
| P29 | Real estate and property | V2 | P20, P22 |
| P30 | Service and warranty center | V2 | P12, P22 |
| P31 | Optics | V2 | P13 |
| P32 | Light manufacturing | V2 | P10 |
| P33 | Advanced finance and reporting | V2 | P14, P16 |
| P34 | V2 sector packages | V2 | P26–P32 |
| P35 | On-premise local server edition and cloud sync | V2 | P18 |
| *Stage 5 — Completion* | | | |
| P36 | Consignment goods | V3 | P12 |
| P37 | Inter-company transactions and consolidation | V3 | P5 |
| P38 | HR and payroll | V3 | P5 |
| P39 | Clinics and medical centers | V3 | P13 |
| P40 | Restaurants and cafés | V3 | P13, P32 |
| P41 | Saudi zakat and withholding tax | V3 | P8 |
| P42 | V3 sector packages | V3 | P39, P40 |
| **Part B — Integrations (last)** | | | |
| P43 | Integration framework | MVP | Part A outbox and adapters |
| P44 | Egypt e-invoice and e-receipt (ETA) | MVP | P43 |
| P45 | Saudi ZATCA Phase 2 (Fatoora) | MVP | P43 |
| P46 | WhatsApp Business | MVP | P43 |
| P47 | POS and warehouse hardware | MVP / V2 | P43 |
| P48 | SMS and mobile push | V2 | P43 |
| P49 | Payment gateways and SaaS billing | V2 | P43 |
| P50 | Public REST API and webhooks | V2 | P43 |
| P51 | E-commerce connectors | V2 | P50 |
| P52 | Shipping carriers | V2 | P43 |
| P53 | AI assistant | V2 | P43 |
| P54 | External data and government platforms | V2 | P43 |

---

# Part A — Core System (no third-party integrations)

## Stage 1 — Foundation (MVP)

### P0 — Engineering Setup and Architecture Foundation

**Release:** MVP · **Depends on:** — · **SPEC:** §3, §14

**Goal:** Set up a repository, architecture and pipeline so every later phase only adds business code.

**Scope**

- **Repository layout**
  - `src/backend/`: .NET 10 solution.
  - `src/frontend/`: Angular workspace.
  - `src/mobile/`: Flutter, created in P19.
  - `tests/` and `docs/` (including ADRs).
- **Backend: a modular monolith** (§3)
  - `Host` (Makhazin.Api): composition root, middleware, OpenAPI for internal use.
  - `BuildingBlocks`: shared kernel (base entity, value objects, domain events, Result type), EF Core base, outbox, and job helpers.
  - `Modules/<Name>/`: each module has `Domain`, `Application`, `Infrastructure` and `Contracts`. Other modules may reference only `Contracts`.
  - Command and query handlers, validation, Problem Details errors, and API versioning.
  - In-process domain events. Cross-module integration events go through the outbox.
- **Frontend**
  - Angular with standalone components, and one lazy-loaded route bundle per module (§3).
  - Makhazin's own component kit on Angular CDK (no third-party UI library), styled with the design system ported from the Doctory app ([DESIGN.md](DESIGN.md) §13, [design/tokens.css](design/tokens.css)): RTL and LTR, light and dark, touch and desktop density.
  - A runtime translation library, so the language switches without a reload.
  - App shell from DESIGN.md §7: phone bottom bar, tablet rail, ticket-stub side menu, page header with Back, and the page canvas.
  - Shared components from DESIGN.md §9 (TicketCard, StatusChip, SaveBar, SubmitButton, EmptyState, skeletons, and so on).
  - Shared UI kit:
    - data grid (filters, saved filters, group-by, export);
    - document page layout (header, lines grid, totals, status bar, smart buttons, chatter panel);
    - form controls with keyboard navigation.
  - Angular Service Worker set up as a PWA.
- **Data**
  - SQL Server and EF Core migrations.
  - Temporal tables for master data and configuration.
  - The precision standards in section 3.3.
- **Infrastructure services**
  - Hangfire, with a secured dashboard.
  - A SignalR hub.
  - A file-storage abstraction (Azure Blob or S3-compatible).
  - SMTP email sender.
  - PDF rendering and Excel read/write libraries.
  - Optional distributed cache.
- **Observability:** central Serilog logs, OpenTelemetry traces and metrics, error tracking, and health checks.
- **CI/CD:** build, lint, unit tests and integration tests (SQL Server in containers) on every push. Separate dev, test and production environments (§14). Migrations run automatically.
- **Testing harness:** unit tests, integration tests, end-to-end tests (Playwright), and a tenant-isolation test suite that runs on every release (§14).

**Exit criteria**

- [ ] An empty "hello module" runs end to end: an API endpoint and a lazy-loaded Angular page inside the DESIGN.md shell, in AR/EN, RTL/LTR, light and dark, touch and desktop.
- [ ] Playwright screenshots cover every combination above.
- [ ] The pipeline deploys to the test environment automatically.
- [ ] ADRs are written for D1 and D2.

---

### P1 — Tenancy, Organization Structure and Subscription Entitlements

**Release:** MVP · **Depends on:** P0 · **SPEC:** §3

**Goal:** Every request runs inside one tenant and company, and every module can be switched on or off per tenant.

**Scope**

- **Tenant model** (per decision D1)
  - **Database per tenant:** a connection resolver, a provisioning job (create database, migrate, seed), and a migration runner across all tenant databases.
  - **Shared database:** a `tenant_id` column on every table, SQL Server Row-Level Security through `SESSION_CONTEXT`, and an EF Core global query filter.
  - Either way: tenant resolution from the subdomain plus a JWT claim, and a way to move a large tenant to its own database.
- **Organization hierarchy:** Tenant → Companies → Branches → Warehouses (P9) → Locations (P9).
  - **Company:** legal name in Arabic and English, tax number, commercial registration, country, base currency, fiscal-year start, logo, and its own chart of accounts (P5).
  - **Branch:** code, names, address, tax registration and activity code (used later by e-invoicing), and default warehouse.
- **Subscription entitlements**
  - **Plans:** modules, user limits and a trial period.
  - **Feature flags** per tenant, enforced in three places: API authorization, menu and route visibility, and report visibility (§3).
  - Upgrading, downgrading or adding a module keeps all data (§3).
  - SaaS fee collection is manual (an activation by an admin) until P49.
- **Self-service sign-up:** create a tenant, start the trial, and create the first owner user.
- **Platform admin console (internal):** tenant list, plan assignment, suspend and reactivate, usage overview, and support access that needs tenant consent and is always audited.

**Key entities:** `Tenant`, `Company`, `Branch`, `Plan`, `PlanModule`, `Subscription`, `FeatureFlag`.

**Exit criteria**

- [ ] Two tenants with two companies each are fully isolated. Automated isolation tests pass.
- [ ] Turning off a module hides its menus, routes, permissions and reports, and blocks its API.

---

### P2 — Identity, Users, Roles and Permissions

**Release:** MVP · **Depends on:** P1 · **SPEC:** §4.1, §14

**Goal:** Secure sign-in, plus a permission model fine enough for every later screen and action.

**Scope**

- **Authentication**
  - ASP.NET Core Identity with JWT access tokens and rotating refresh tokens.
  - Sign in with email or mobile number plus password. OTP sign-in by SMS comes in P48.
  - **Two-factor authentication:** authenticator app (TOTP) or an email code. Optional for users and mandatory for admins.
  - Account lockout after failed attempts, a password policy, and password reset by email.
  - Session and device list, with "sign out everywhere".
- **Users:** invite by email, activate or deactivate, and enforce the plan's user limit. External accountants and portal users are not counted (§4.11, §4.13).
- **Roles**
  - Predefined: General Manager, Accountant, Storekeeper, Purchasing Officer, Sales Rep, Cashier.
  - Custom roles defined by the tenant.
- **Permission matrix:** screen × action. Actions are View, Create, Edit, Approve, Post, Cancel, Print and Export.
- **Data scope:** a user is limited to chosen branches and warehouses. A sales rep sees only their own customers.
- **Sensitive permissions:**
  - view cost;
  - edit price;
  - discount above X%;
  - sell into negative stock;
  - exceed the credit limit;
  - post into a closed period (P5).
- **Field-level hiding:** cost fields disappear completely without "view cost".

**Key entities:** `User`, `Role`, `Permission`, `RolePermission`, `UserScope`, `UserSession`.

**Exit criteria**

- [ ] Every predefined role is seeded with sensible defaults.
- [ ] Permission and scope tests cover the API and the UI.
- [ ] Admins cannot skip 2FA.

---

### P3 — Shared Document Framework

**Release:** MVP · **Depends on:** P2 · **SPEC:** §4.2, §4.3, §4.4

**Goal:** One reusable document engine that every module's documents build on.

**Scope**

- **Base document:**
  - number, date, branch, currency and rate, status, reference, notes;
  - dimensions (P5) and custom fields (P4);
  - created, approved, posted and cancelled — by whom and when.
- **Lifecycle state machine** (rule R3)
  - Allowed transitions are configured per document type.
  - A posted document is immutable, guarded in the domain and, optionally, by a database trigger.
  - Cancelling creates a linked reversal document and a reversal entry (rule R2).
- **Numbering series** (§4.4)
  - Configured per document type, optionally per branch and per year, for example `INV-CAI-2026-00045`.
  - Drafts carry a temporary reference. The official number is assigned at posting, inside the posting transaction, with a row lock, so invoice numbers are **gapless**.
  - Each offline device gets its own series (§3), so numbers never collide.
- **Approval engine** (§4.3)
  - Rules per document type, defined without code. Conditions include: amount > X, discount > Y%, partner, branch.
  - One approver, or an ordered chain of approvers.
  - Approve or reject with a reason, from the web or from an email link. Mobile approval comes in P19.
  - Approvals are escalated or reassigned when the approver is inactive.
- **Linked documents** (§2, §4.3)
  - A relation graph between documents, shown as smart buttons with counts (for example a PO → its receipts, bills and payments), in both directions.
  - **Copy From:** create a document from the previous one in the chain, with partial copy and remaining-quantity tracking per line.
- **Audit log** (§4.2)
  - Append-only: who, when, device and IP, and the values before and after.
  - Read-only. Nobody can delete it, including admins; deletion is also denied at database level.
- **Activity timeline (chatter):** comments, @mentions that notify the mentioned user, attachments, status changes and system events on every document.
- **Attachments:** images and PDFs on any document, with a size limit per plan.
- **Posting pipeline**
  - A single `PostDocument` flow: validate → assign number → write stock movements → write journal entry → write outbox events → commit (rule R4).
  - An idempotency key prevents double posting.

**Key entities:** `DocumentType`, `NumberSeries`, `ApprovalRule`, `ApprovalStep`, `ApprovalRequest`, `DocumentLink`, `AuditEntry`, `ActivityEntry`, `Attachment`, `OutboxMessage`.

**Exit criteria**

- [ ] A sample document passes through every state, including rejection and cancellation with a reversal.
- [ ] A concurrency test proves invoice numbers have no gaps.
- [ ] An attempt to delete from the audit log fails.

---

### P4 — Shared Platform Services

**Release:** MVP · **Depends on:** P3 · **SPEC:** §3, §4.4–§4.7, §4.9 (recycle bin), §14

**Goal:** The cross-cutting services every module uses on its screens.

**Scope**

- **Print template designer** (§4.4)
  - Per document type: logo, field selection, language (Arabic, English or bilingual), and paper size (A4 or 80mm thermal).
  - Default templates per country, including legally required tax-invoice fields.
  - Amounts in words, in Arabic and English, for invoices and cheques.
- **Document delivery:** email a document as a PDF from inside the system over SMTP. WhatsApp comes in P46.
- **Secure share links:** signed, expiring public links to a document. A customer can view a quotation and accept or reject it without signing in (§7). WhatsApp messages reuse these links later.
- **Notifications** (§4.5)
  - Delivered in the app (SignalR notification center) and by email. Push comes in P48.
  - An alert-rule registry where modules register their alerts, with per-user channel preferences.
- **Excel import framework** (§4.6)
  - Ready-made template, column mapping, preview, and a per-row error report before anything is saved.
  - Used for all master data and opening balances.
- **Export:** any list or report to Excel or PDF (§4.6).
- **Global search** across modules, plus saved filters and group-by on every list (§4.6).
- **Custom fields** (§4.7)
  - Types: text, number, date and select list, on any document or master record.
  - Custom fields appear on screens, in filters and in print templates.
- **Recycle bin:** deleted drafts and master data are kept for 30 days, then purged (§4.9).
- **Sector terminology dictionary:** per-package label overrides, for example Customer → Patient, Service item → Consultation, Project → Site (§3).
- **Localization utilities**
  - Bilingual name fields.
  - Arabic or Hindi digits, chosen per user.
  - Gregorian dates, with Hijri display for Saudi companies.
  - Light or dark theme, chosen by the user or following the device (§14).

**Exit criteria**

- [ ] A sample module uses every service: print, email, share link, import with errors, export, search, custom field, recycle bin and terminology override.

---

## Stage 2 — Finance and Operations Core (MVP)

### P5 — General Ledger and Posting Engine

**Release:** MVP · **Depends on:** P4 · **SPEC:** §8.1, §8.2, §8.5, §8.6, §2 (Business Central)

**Goal:** The accounting backbone. Every later module posts through this engine.

**Scope**

- **Chart of accounts**
  - A tree with ready Egyptian and Saudi templates that the customer can edit.
  - Each account has a type (asset, liability, equity, revenue, expense), a normal balance and bilingual names.
  - Entries post only to leaf accounts.
  - Control accounts (receivables, payables, inventory, goods received not invoiced) refuse manual entries.
- **Dimensions** (§8.1)
  - Branch, cost center, project and sales rep.
  - One entry line can be split across several cost centers by percentage.
- **Posting setup engine** (§8.2, posting-group logic)
  - Accounts are resolved from the item group × the customer or vendor group, with a company default as fallback.
  - So each business line can post to its own sales account.
- **Journal entries**
  - Manual entries for adjustments.
  - Recurring entries, for example monthly rent.
  - Auto-reversing entries, reversed on the first day of the next period (accruals).
  - Every entry is balance-checked and carries its source document type and ID.
- **Currencies** (§8.5)
  - Each company has a base currency.
  - Daily exchange rates are entered manually. The external feed comes in P54.
  - Realized FX differences are booked at payment. Open balances are revalued at period end as unrealized differences.
- **Fiscal year and periods** (§8.6)
  - Monthly periods.
  - Closing a period blocks posting into it, except with a permission.
  - **Year-end close:** net profit moves to retained earnings, and the new year opens with opening balances.
- **Opening balances:** imported from Excel (P4).
- **Reports** (§8.6):
  - journal and general ledger;
  - trial balance;
  - income statement and balance sheet;
  - cash-flow statement;
  - comparison with the previous period.

**Key entities:** `Account`, `AccountTemplate`, `Dimension`, `DimensionValue`, `PostingSetup`, `JournalEntry`, `JournalLine`, `RecurringEntry`, `FiscalYear`, `FiscalPeriod`, `Currency`, `ExchangeRate`.

**Exit criteria**

- [ ] Unit tests cover posting-setup resolution, FX revaluation and year-end close.
- [ ] An unbalanced entry can never be saved.

---

### P6 — Business Partners, Receivables and Payables

**Release:** MVP · **Depends on:** P5 · **SPEC:** §6 (vendors), §7 (customers), §8.3

**Goal:** Customer and vendor master data, and the subledger that every invoice and payment settles against.

**Scope**

- **Customer and vendor profiles**
  - Tax number or national ID, commercial registration, addresses, region, contacts.
  - Currency, payment terms, bank accounts, and the partner posting group.
  - Sales-only fields come in P12; purchasing-only fields in P11.
- **Subledger:** one ledger per customer and per vendor, tracking open items with due dates from payment terms.
- **Matching:** payments matched to invoices in full or in part. Advances stay unapplied until matched.
- **Aging:** 30, 60, 90 and over 90 days (§8.3).
- **Statements:** a partner statement in any currency, sent by email (WhatsApp comes in P46).
- **Opening balances:** open invoices per partner, imported from Excel.
- **Alert:** overdue invoice (§4.5).

**Key entities:** `Partner`, `PartnerRole`, `PartnerGroup`, `PaymentTerm`, `PartnerLedgerEntry`, `Settlement`.

**Exit criteria**

- [ ] A partial-payment and multi-invoice matching test passes.
- [ ] Aging reconciles to the receivable and payable control accounts.

---

### P7 — Treasury, Banks and Cheques

**Release:** MVP · **Depends on:** P6 · **SPEC:** §8.4

**Goal:** All cash movement: cash boxes, banks, vouchers and the full cheque lifecycle.

**Scope**

- **Cash boxes and bank accounts:** several of each, per branch and in any currency.
- **Vouchers:** receipt vouchers and payment vouchers, linked to partners, accounts or expenses, plus transfers between cash boxes and banks.
- **Simple expenses** (also used by the Starter package), and **employee custody** advances with settlement.
- **Incoming cheques:** In Safe → Deposited for Collection → Collected or Bounced, with an entry at every step.
- **Outgoing cheques:** Issued → Cleared or Cancelled.
- **Bank statement import** from Excel or CSV, with a reconciliation screen and rule-based match suggestions (amount, date, reference). AI suggestions come in P53.
- **Alert:** a cheque due date is near (§4.5).

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Collection | Cash / Bank / Notes receivable | Customer |
| Vendor payment | Vendor | Cash / Bank / Notes payable |
| Cheque deposited | Cheques under collection | Notes receivable |
| Cheque collected | Bank | Cheques under collection |
| Cheque bounced | Customer | Cheques under collection |
| Outgoing cheque cleared | Notes payable | Bank |
| Custody settled | Expenses | Employee custody |

**Reports:** cash and bank book, cheques by status and due date, open custody, reconciliation status.

**Exit criteria**

- [ ] A full cheque-lifecycle test passes, including a bounce.
- [ ] A bank reconciliation closes with matched and unmatched lines.

---

### P8 — Tax Engine (internal)

**Release:** MVP · **Depends on:** P5, P6 · **SPEC:** §10.1, §10.3 (Phase 1), §10.4, §10.5

**Goal:** Correct tax calculation on every document, with every field e-invoicing will need — but no connection to the authorities yet.

**Scope**

- **Tax types**
  - VAT: 14% in Egypt, 15% in Saudi Arabia.
  - Egyptian table tax, with a configurable base so a tax can be included in another tax's base.
  - Withholding tax (WHT).
  - Exempt and zero-rated.
  - All of them effective-dated (rule R9).
- **Tax resolution**
  - The default comes from the item's tax category.
  - A partner can override it, for example exempt or export.
- **Prices:** tax-inclusive or tax-exclusive. Line and document rounding follows the authority's method, so totals never differ by one piaster or halala.
- **VAT return report:** output tax vs. input tax for the period, produced as a draft for the accountant to review.
- **E-invoice data readiness**
  - GS1/EGS item codes, the branch's tax registration and activity code, and unit-code mapping.
  - Partner type: business, person or foreign.
  - An `EInvoiceStatus` field on sales documents.
- **Country adapter interface:** `ITaxAuthorityAdapter`, one implementation per country behind a single interface (§10.4). It ships with a "manual / none" implementation.
- **ZATCA Phase 1 (local generation):** the required invoice fields and the QR code on printed invoices.
- **Country tax-invoice print templates:** Egypt and Saudi Arabia.

**Exit criteria**

- [ ] Rounding tests match the authority's sample calculations for both countries.
- [ ] The VAT return report reconciles with the tax accounts.

---

### P9 — Inventory Core: Items, Warehouses, Stock Ledger and Costing

**Release:** MVP · **Depends on:** P5, P8 · **SPEC:** §5.1–§5.4, §5.7, §5.8 (weighed items)

**Goal:** Item master data, warehouses, a stock ledger made only of movements, and correct costing.

**Scope**

- **Item master data** (§5.1)
  - Code, Arabic and English names, tree category, group, brand and image.
  - Several barcodes per item and per unit (generation and labels come in P10).
- **Item type:** stockable, service, or consumable (stock not tracked).
- **Tracking:** none, batch/lot, or serial number.
- **Expiry:** production and expiry dates per batch, and the number of days before expiry to alert.
- **Units of measure:** a base unit, plus purchase and sales units with conversion factors (for example carton = 12 packs, ton = 1000 kg).
- **Variants:** size, color or pack size, each with its own code and stock.
- **Commercial data:** HS code, country of origin, weight and volume, and the GS1/EGS code (P8).
- **Weighed items:** sold by the kilogram or gram (§5.8).
- **Approved vendors:** per item, with the last purchase price from each (updated by P11).
- **Warehouses and locations** (§5.2)
  - Warehouses belong to branches. Locations are aisle / rack / bin.
  - Virtual locations: In Transit, Input/Receiving, Quality/Quarantine, Damaged, and Sales Rep Custody.
- **Stock ledger**
  - Every movement records: item, warehouse and location, batch or serial, quantity in the base unit, cost, and source document.
  - On-hand stock is always computed from movements.
- **Value entries:** kept separate from quantity entries (the Business Central model), so cost can be adjusted later without touching quantities.
- **Costing** (§5.4)
  - Weighted average (the default) and FIFO, set per company or per item group (decision D4).
  - Cost is calculated per company, not per warehouse, in v1.
  - When a vendor bill or freight cost arrives after receipt, the difference goes to the quantity still in stock and the rest to cost of goods sold.
- **Negative stock:** blocked by default (rule R8). If allowed by permission, the issue cost is adjusted when stock arrives.
- **Manual inventory documents:**
  - opening balance (imported from Excel);
  - scrap or damage, with approval;
  - internal issue and samples, with a cost center.

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Opening stock | Inventory | Opening balances |
| Scrap / damage | Scrap expense | Inventory |
| Internal issue / samples | Expense (cost center) | Inventory |
| Late cost adjustment | Inventory (remaining qty) + COGS (sold qty) | Goods received not invoiced / Vendor |

**Reports** (§5.7): real-time stock by warehouse and batch, stock as of a past date, item card (detailed movements), and inventory valuation.

**Exit criteria**

- [ ] Unit tests cover weighted average, FIFO layers, late cost adjustment and negative-stock cost resolution.
- [ ] Inventory valuation reconciles with the inventory account.

---

### P10 — Inventory Operations: Flows, Transfers, Counts, Replenishment and Barcodes

**Release:** MVP · **Depends on:** P9 · **SPEC:** §5.2, §5.3, §5.5, §5.6, §5.7, §5.8 (scale label formats), §5.9

**Goal:** Day-to-day warehouse work: multi-step flows, transfers, stock counts, reordering and labeling.

**Scope**

- **Multi-step flows**, set per warehouse (§5.2):
  - Receipt in 1, 2 or 3 steps: Receive → Inspect → Put away.
  - Delivery in 1, 2 or 3 steps: Pick → Pack → Ship.
- **Transfers** (§5.3)
  - Manual transfers, or transfer requests with approval.
  - Distant transfers pass through the In Transit location.
  - Because cost is per company, a transfer does not change value. When the two warehouses belong to different branches, the transfer posts a branch-dimension reclassification.
- **Stock counts** (§5.5)
  - A full count, or a cycle count by item group or location.
  - **Count session:** freeze the book quantity (snapshot) → count with a barcode scanner or phone camera (web or PWA in the MVP, Flutter in P19) → variance report → approval → automatic adjustment.
  - Blind count is optional: the counter cannot see the book quantity.
- **Replenishment** (§5.6)
  - A minimum and maximum per item per warehouse.
  - Suggestions turn into purchase requests (P11) or transfer requests.
- **Available quantity:** on hand − reserved for sales orders + expected incoming from purchase orders.
- **Issue rules**
  - FEFO (first expiry, first out) is the default for items with expiry.
  - Issuing an expired batch is blocked.
- **Barcodes and QR codes** (§5.9)
  - A barcode is generated automatically when an item has no factory barcode (an in-store EAN-13 prefix).
  - The QR payload can be:
    - the item only;
    - item + batch + expiry;
    - item + serial number.
    - One scan then identifies the batch without picking it by hand.
- **Scanning everywhere:** POS, receiving, transfers and counts, with a scanner or the phone camera.
- **Label designer:** name, price, barcode or QR, batch and expiry, size, and branch name, for thermal label printers or A4 sheets.
  - Print as many labels as the quantity, straight from a receipt or transfer.
  - Print labels in bulk for items whose price changed.
- **Scale barcode formats** (§5.8): configured per scale brand — prefix, item-code length, embedded weight or price, decimals and check digit. POS uses them in P13.
- **Alerts:** item below its reorder point, and batches close to expiry (§4.5).

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Count shortage | Inventory differences | Inventory |
| Count surplus | Inventory | Inventory differences |

**Reports** (§5.7):

- slow-moving items;
- stock aging;
- batches close to expiry;
- transfers in transit;
- batch traceability from vendor to customer, which supports product recalls.

**Exit criteria**

- [ ] 3-step receipt and 3-step delivery tests pass.
- [ ] A count session with a blind count produces correct adjustments.
- [ ] FEFO picks the right batches and blocks expired ones.

---

### P11 — Purchasing

**Release:** MVP · **Depends on:** P7, P10 · **SPEC:** §6, §8.2, §5.4

**Goal:** The full buy-to-pay cycle. Each step is copied from the one before it, with nothing typed twice.

**Scope**

1. **Purchase request:** from any department, or created automatically from replenishment suggestions (P10).
2. **Request for quotation (RFQ):** sent to several vendors by email or PDF. A comparison screen ranks them by price, lead time and payment terms. Vendors reply through the portal in P23.
3. **Purchase order:** in the vendor's currency, and routed for approval when above a threshold (P3).
4. **Goods receipt (GRN):** full or partial, with batches and expiry dates, and an over/under tolerance %. Each receipt updates the item's last purchase price per vendor.
5. **Vendor bill:** copied from the receipt or the PO. Service and expense bills need no receipt. Reading bills from a PDF comes in P53, and from the e-invoice system in P44.
6. **Payment:** cash, transfer or cheque (P7), linked to bills or recorded as an advance.

- **Three-way match:** quantity and price are compared across PO, receipt and bill. A difference above tolerance puts the bill on payment hold until it is reviewed.
- **Basic landed cost:** freight or customs bills are allocated to one or more receipts by value, quantity, weight, volume or manually. The import module (P24) extends this.
- **Vendor data:**
  - vendor price lists with validity dates and minimum order quantity;
  - vendor rating: on-time delivery, return rate and price variance.
- **Purchase returns:** linked to an earlier receipt. A return creates a stock issue and a vendor debit note.

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Goods receipt | Inventory | Goods received not invoiced |
| Vendor bill | Goods received not invoiced + Input VAT | Vendor |
| Bill price ≠ receipt price | Inventory / COGS (value entries) | Goods received not invoiced |
| Expense bill | Expense + Input VAT | Vendor |
| Purchase return + debit note | Vendor | Inventory + Input VAT |
| Advance payment | Vendor advances | Cash / Bank |
| Landed cost | Inventory (+ COGS for the sold part) | Freight vendor / Customs |

**Reports** (§6):

- open and late POs;
- purchases by vendor and by item;
- purchase price history;
- vendor payables by age.

**Exit criteria**

- [ ] An integration test passes for request → RFQ → PO → partial receipt → bill → payment.
- [ ] Three-way-match hold and release work.
- [ ] Landed cost is allocated correctly before and after partial sales.

---

### P12 — Sales

**Release:** MVP · **Depends on:** P7, P10 · **SPEC:** §7, §8.2

**Goal:** The full order-to-cash cycle, with price, discount and credit controls that protect the company from bad debt.

**Scope**

1. **Quotation:** has a validity period. It is sent as a PDF, or as a secure link the customer accepts or rejects (P4).
2. **Sales order:** reserves stock (P10) and checks the credit limit and overdue balance.
3. **Delivery:** full or partial. Batches are picked by FEFO, and a delivery note is printed.
4. **Invoice:** created from the delivery or the order. On posting, an outbox event is written for e-invoicing (P44/P45).
5. **Collection:** cash, transfer, cheque, or card (recorded only; card terminals are not integrated). Installments come in P20.

- **Direct invoice:** sale and delivery in one step, for small businesses.
- **Price lists:** wholesale, retail, distributors — per currency and with validity dates.
- **Discount rules:**
  - percentage or amount;
  - per item, item group or customer;
  - quantity deals, for example "buy 10, get 1 free".
- **Minimum price:** selling below it needs a permission or an approval.
- **Customer profile additions:** sales rep, price list, credit limit by amount and by days overdue. Exceeding the limit either blocks the order or sends it for approval, per setting.
- **Sales returns:** linked to the original invoice. A return creates a stock receipt and a credit note. Returned goods can go to an inspection location before going back to stock.
- **Sales reps:**
  - a rep on every document;
  - commission as a percentage of sales or of collections;
  - monthly targets.
- **Customer statement:** sent by email (WhatsApp comes in P46).

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Delivery | COGS | Inventory |
| Invoice | Customer | Sales + Output VAT |
| Collection | Cash / Bank / Notes receivable | Customer |
| Return (stock) | Inventory | COGS |
| Credit note | Sales returns + Output VAT | Customer |

**Reports** (§7):

- sales by customer, item, rep and region;
- margin per invoice and per item;
- receivables aging;
- sales orders not yet delivered;
- rep commission and target achievement.

**Exit criteria**

- [ ] An integration test passes for quotation → order → partial delivery → invoice → collection.
- [ ] Credit-limit block and approval work.
- [ ] Below-minimum price needs a permission.

---

### P13 — Point of Sale (PWA, offline)

**Release:** MVP · **Depends on:** P12 · **SPEC:** §3 (offline), §7 (POS), §5.8 (scale barcodes)

**Goal:** A fast cashier screen that keeps selling when the internet drops.

**Scope**

- **Cashier screen:** fast barcode scanning, touch and mouse, keyboard shortcuts, and customer lookup by mobile number.
- **Shifts (sessions)**
  - Open with a cash float, and record cash in and out during the shift.
  - Close with a cash count, a variance report and a shift report.
- **Payments:** split tender in one sale (for example cash + card), and a printed 80mm thermal receipt.
- **Returns:** linked to the original receipt, within the cashier's permissions.
- **Weighed items:** read from scale barcode labels using the P10 formats. Reading a scale connected by cable comes in P47.
- **Offline mode**
  - Items, prices, customers and rules are cached locally (IndexedDB).
  - Each device has its own numbering series.
  - A sync queue sends sales to an idempotent sync API using client-generated IDs.
- **Conflict rules** (§3)
  - The server is the source of truth for stock.
  - If offline sales push an item negative, it appears on a post-sync variance report.
- **E-receipt readiness:** every receipt carries an `EInvoiceStatus` and an outbox event, so P44 can send it when the connection is back (decision D11).
- **Posting**
  - Stock movements and tax records are written per receipt.
  - The GL entry is either per receipt or summarized per shift (a setting); per-receipt detail is always kept.

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| POS sale | Cash / Card clearing | Sales + Output VAT |
| POS sale (cost) | COGS | Inventory |
| Cash short / over at close | Cash differences | Cash (or the reverse) |

**Exit criteria**

- [ ] 30+ sales offline on two devices sync with no duplicate numbers.
- [ ] Shift close balances.
- [ ] The negative-stock variance report shows the items that went negative.

---

## Stage 3 — MVP Completion

### P14 — Reporting Framework, Role Dashboards, Financial Analysis and Owner Digest

**Release:** MVP · **Depends on:** P13 · **SPEC:** §8.7 (MVP KPIs), §11, §4.10 (content engine)

**Goal:** Every role opens on its own dashboard. Every number drills down to its report and then to the source document.

**Scope**

- **Report framework**
  - Standard filters: period, branch, warehouse, customer, item, rep.
  - Grouping, sorting, and export to Excel and PDF.
- **Saved reports:** a report saved with its filters, with optional scheduled email weekly or monthly.
- **Heavy reports:** run in the background with a notification when done, and can run on a read replica.
- **Role dashboards** (§11), with drill-down from each number:

| Role | Widgets |
| --- | --- |
| General Manager | Month sales and margin vs. last month, cash and bank liquidity, receivables and payables, inventory value, approvals waiting |
| Accountant | Due and overdue invoices, cheques due soon, invoices rejected by tax (live after P44/P45), open bank reconciliations |
| Storekeeper | Today's receipts and deliveries, items below minimum, batches close to expiry, transfers in transit |
| Purchasing | Late POs, shipments in transit (after P24), reorder suggestions |
| Sales Rep | Sales vs. target, customers with overdue balances, today's visits (after P25) |

- **Financial analysis, MVP KPIs** (§8.7). Each KPI is compared with the previous period and with the same period last year, and has a plain-language explanation and a color band for its normal range.

| Group | KPIs |
| --- | --- |
| Liquidity | Current ratio, quick ratio, available cash vs. near-term payables |
| Profitability | Gross and net margin, ROA, ROE, profitability per branch and per item group |
| Activity | Inventory turnover and days on hand, customer collection days, vendor payment days, cash conversion cycle |

  - KPIs appear on the General Manager dashboard and export to PDF for banks and investors.
- **Owner digest engine** (§4.10)
  - **Content:**
    - today's sales, invoice count and margin;
    - receipts and payments;
    - cash and bank balances;
    - top 3 items sold.
  - **Alerts in the digest:**
    - invoices due today;
    - cheques due tomorrow;
    - items below minimum;
    - batches close to expiry.
  - **Extras:** a comparison with the same weekday last week, and a link to the dashboard.
  - **Settings:**
    - recipients: the owner, and branch managers who see only their branch;
    - frequency: daily, weekly or monthly;
    - delivery time: default 9 PM;
    - which items to include.
  - The digest respects the recipient's permissions. It is delivered in the app and by email for now; WhatsApp comes in P46 and push in P48.
- **Mobile use:** the manager uses the dashboard as an installed PWA from the MVP (§1 goal 5).

**Exit criteria**

- [ ] Every dashboard widget drills down to the source documents.
- [ ] KPI values match hand-calculated test data.
- [ ] The digest is generated correctly per recipient scope.

---

### P15 — Onboarding Wizard, Data Migration and MVP Packages

**Release:** MVP · **Depends on:** P14 · **SPEC:** §1 (goals 1–2), §3, §12 (MVP packages)

**Goal:** A new customer is live in under a week.

**Scope**

- **First-login wizard:** the customer picks activity, country and company size. The system then:
  - activates the matching package;
  - loads the chart-of-accounts template and the taxes;
  - installs print templates and terminology;
  - optionally loads demo data.
- **Guided migration** using the P4 import framework:
  - items, customers and vendors;
  - opening stock with batches;
  - open receivables and payables;
  - GL opening balances;
  - cheques in the safe.
  - A go-live checklist tracks progress.
- **MVP packages**

| Package | For | Modules / settings |
| --- | --- | --- |
| Starter | Very small shops and companies wanting cheap accounting on the phone | Invoices, expenses, cash box, one warehouse, basic reports, mobile-first screens via PWA |
| Trading and Distribution | Wholesalers, distributors, importers | Full core; distribution (P25) and import (P24) added later |
| Retail | Shops, supermarkets, pharmacies | Core + POS; the pharmacy profile turns on batches and expiry; loyalty (P21) added later |

- **Upgrades:** add a module or move to a higher package at any time, with all data kept (§3).
- **Partner referral tracking:** links the tenant to the referring accountant firm (P16).

**Exit criteria**

- [ ] A tester sets up each package from scratch and posts a first invoice in under one hour, using the sample Excel files.

---

### P16 — Accountant Portal

**Release:** MVP · **Depends on:** P15 · **SPEC:** §4.11

**Goal:** Accounting firms manage all their client companies from one sign-in.

**Scope**

- **Firm account:** one sign-in, a list of client companies, and switching between them without signing out.
- **Firm dashboard**, per client:
  - last entry posted;
  - open bank reconciliations;
  - invoices rejected by tax (live after P44/P45);
  - VAT return due;
  - periods not yet closed.
- **Access control**
  - The company owner invites the accountant, sets their permissions, and can revoke access at any time.
  - Every action by the accountant is in the audit log (P3).
- **Firm team:** clients are assigned to the firm's accountants, and each accountant sees only their clients.
- **Firm tools**
  - Chart-of-accounts templates and recurring-entry templates that can be copied from one client to another.
  - A monthly-close checklist per client.
- **Billing and partners**
  - External accountants are not counted in the client's user limit.
  - Partner program: referrals are tracked; the commission or discount model depends on decision D13, and payouts come in P49.

**Exit criteria**

- [ ] One firm user manages three client tenants.
- [ ] Revoking access takes effect immediately.
- [ ] Every action is audited.

---

### P17 — Data Protection: Backup, Restore and Full Export

**Release:** MVP · **Depends on:** P1, P4 · **SPEC:** §4.9, §14

**Goal:** Customer data is never lost and can always be taken out.

**Scope**

- **Platform backups:** a full daily backup plus transaction-log backups, point-in-time restore for 30 days, and a monthly restore drill (§14).
- **Customer export:** a full export at any time, as a zip file with one Excel file per table. An optional weekly export is emailed as a secure download link.
- **Self-service restore**
  - The account owner asks, from the control panel, to restore the company to any moment in the last 30 days.
  - The restore goes into a separate copy for review, and is switched in only after approval.
  - This depends on decision D1: one database per tenant makes it practical.
- **Recycle bin:** 30 days, built in P4. Posted documents are never deleted.

**Exit criteria**

- [ ] A restore drill restores one tenant to a chosen point in time without touching other tenants.
- [ ] The export opens correctly in Excel.

---

### P18 — MVP Hardening and Pilot Readiness

**Release:** MVP · **Depends on:** P14–P17 · **SPEC:** §14, §15

**Goal:** The core is fast, secure and ready for a pilot customer.

**Scope**

- **Performance tests** against §14:
  - screens open in under 1 s;
  - posting a 100-line invoice takes under 3 s;
  - 200 concurrent users per tenant;
  - 1M stock movements per year.
- **Security**
  - HTTPS only, database encryption (TDE), and an OWASP Top 10 review plus a penetration test.
  - Account lockout, and secrets and certificates kept in Key Vault.
- **Tenant isolation:** the full isolation suite runs in CI and blocks a release if it fails.
- **Monitoring:** central logs, performance and error monitoring, and alert rules. Availability target 99.5% per month, with announced night-time maintenance windows.
- **Pilot:** migration rehearsal with the pilot customer's data (D7), user acceptance testing, Arabic user guide and help, and a support process.
- **Branding:** final product name (D15) on the UI and print templates.

**Exit criteria**

- [ ] All §14 targets met in the test environment.
- [ ] No open critical security findings.
- [ ] The pilot customer runs a full month of real operations.
- [ ] Gate 1's tax-acceptance part is met after P44/P45 (section 6).

---

## Stage 4 — Expansion (V2, core features)

### P19 — Flutter Mobile App (offline)

**Release:** V2 · **Depends on:** P18 · **SPEC:** §3, §13.1

**Goal:** One app whose screens change with the user's role, using the same Web API.

**Scope**

- **Storekeeper:**
  - barcode scanning by camera, or by a keyboard-wedge industrial scanner;
  - receiving and picking orders;
  - transfers and stock counts;
  - stock lookup by item or location.
- **Sales rep:**
  - own customers and their balances;
  - sales orders and invoices;
  - quotation PDF;
  - collection with a receipt;
  - visits with GPS location.
- **Manager:**
  - dashboard: cash, sales and receivables;
  - quick invoice and quick expense;
  - approve or reject requests (the mobile channel of the P3 approval engine);
  - in-app notifications.
- **Offline**
  - Local SQLite storage and sync when the connection returns. The server is the source of truth for stock.
  - Per-device numbering series, and idempotent sync.
- **UI:** Doctory's Flutter design, reused as [DESIGN.md](DESIGN.md) §14 describes:
  - theme, motion and shared widgets copied and renamed;
  - the icons-only bottom bar with the logo raised in the middle;
  - Arabic RTL and English, light and dark, with golden tests.
- **Deferred to Part B:** push notifications (P48), Bluetooth receipt printers and vendor scanner SDKs (P47).

**Exit criteria**

- [ ] Each role completes its main flow offline and syncs with no duplicates or lost records.

---

### P20 — Installment Sales Engine

**Release:** V2 · **Depends on:** P12 · **SPEC:** §7 (installments)

**Goal:** Sell on installments with a full schedule, collection and penalty handling. The same engine serves real estate (P29).

**Scope**

- **Installment plan on an invoice:** down payment, number of installments, frequency, and interest or admin fee (percentage or amount). The schedule is generated automatically and can be edited.
- **Customer data:** national ID, guarantor, attachments (ID image, trust receipts or promissory notes), and an installment credit limit.
- **Collection**
  - Pay a full or partial installment.
  - Early settlement with a discount.
  - Optional late penalty.
  - Rescheduling with approval.
- **Daily collection list** for the collector, on mobile (P19).
- **Reminders:** WhatsApp reminders before and after the due date come in P46. Until then, in-app reminders only.

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Installment invoice | Installment customers (own account) | Sales + Output VAT + Deferred interest |
| Interest recognized per period | Deferred interest | Interest income |
| Late penalty | Installment customers | Penalty income |

**Reports:** due and overdue installments by age, default rate, and total installment portfolio.

---

### P21 — Loyalty, Promotions, Coupons and Gift Cards

**Release:** V2 · **Depends on:** P13 · **SPEC:** §7 (loyalty)

**Goal:** Bring customers back with points, promotions, coupons and gift cards.

**Scope**

- **Points**
  - Earning rules: points per amount, with multipliers for chosen items or days.
  - Points are redeemed as a discount and expire after a set period.
  - Customer tiers, for example Silver and Gold.
- **At the POS:** the customer is identified by mobile number, and the points balance prints on the receipt. A WhatsApp balance message comes in P46.
- **Promotions:**
  - percentage or amount off;
  - buy X, get Y;
  - bundle price for a group of items;
  - time-of-day deals.
  - Every promotion has start and end dates and a list of branches.
- **Coupons:** single-use or multi-use codes, with a minimum invoice amount.
- **Gift cards:** carry a balance.

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Points earned | Sales (allocated) | Loyalty liability |
| Points redeemed / expired | Loyalty liability | Sales / Other income |
| Gift card sold | Cash | Gift-card liability |
| Gift card used | Gift-card liability | Customer |

**Reports:** each promotion's impact on sales and margin, and the most loyal customers.

---

### P22 — Recurring Invoices and Subscriptions Engine

**Release:** V2 · **Depends on:** P12 · **SPEC:** §7 (recurring)

**Goal:** Contracts that bill themselves. The same engine runs real-estate leases (P29) and maintenance contracts (P30).

**Scope**

- **Contract:** lines, value, frequency (monthly, quarterly, yearly), start and end dates, and automatic renewal.
- **Billing**
  - Invoices are generated on schedule, as drafts or posted (a setting).
  - They are emailed to the customer. WhatsApp comes in P46 and the payment link in P49.
- **Changes:**
  - changing plan mid-period, with proration;
  - pausing;
  - cancelling.

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Prepaid subscription invoiced | Customer | Deferred revenue (+ VAT) |
| Monthly recognition | Deferred revenue | Revenue |

**Reports:** monthly recurring revenue, upcoming renewals, and cancelled subscriptions.

---

### P23 — Customer and Vendor Portal

**Release:** V2 · **Depends on:** P11, P12 · **SPEC:** §4.13

**Goal:** Customers and vendors serve themselves, with no installation and without counting as users.

**Scope**

- **Access:** a secure link sent by email. OTP sign-in by mobile comes in P48.
- **Customers can:**
  - see their invoices and their status;
  - see their statement and download PDFs;
  - track orders and deliveries;
  - place new orders at their price list;
  - request returns;
  - accept quotations.
  - Online payment comes in P49.
- **Vendors can:**
  - see POs and confirm them with a delivery date;
  - upload their bills;
  - track what they are owed and when it will be paid;
  - answer RFQs.
- **Branding:** the company's logo and colors, in Arabic and English.
- **Control:** every portal request enters the system as a draft for the company to review before approval.

---

### P24 — Import and Logistics

**Release:** V2 · **Depends on:** P11 · **SPEC:** §9

**Goal:** Each import shipment gets one file holding its documents and costs, and those costs land on item cost so margins are right.

**Scope**

- **Shipment file**
  - Linked to one or more POs from the same vendor.
  - Fields: proforma invoice, Incoterm (FOB, CIF, EXW), loading and arrival ports, shipping line, bill of lading number, container numbers, and expected arrival date (ETA).
  - Statuses: Preparing → At Sea → At Port → In Clearance → Released → Received in Warehouse.
  - Attachments: commercial invoice, packing list, certificate of origin, bill of lading, health certificates and regulatory approvals.
  - Goods in transit count in expected availability, so sales can sell against their arrival.
- **Financing**
  - Letter of credit (L/C): bank, amount, cash margin, commissions, expiry date and amendments.
  - Cash against documents (CAD), direct transfer, and advance payments.
  - The exchange rate is recorded at every payment. The difference from the invoice rate goes to FX differences.
- **Customs:** declaration number, customs broker, customs value, and duties per HS code. Import VAT is input tax, not cost.
- **Expenses:** customs duties, demurrage, freight, inland transport, insurance, broker fees and inspection fees.
- **Landed cost allocation**
  - Any expense bill can be linked to the shipment file.
  - The allocation method is set per expense line: value, quantity, weight, volume or manual. Customs duties are allocated by the actual rate of each HS code.
  - A preview before posting shows unit cost before and after, and expenses as a % of shipment value.
  - Costs that arrive after part of the goods were sold are split between inventory and COGS (P9).
- **Alert:** an L/C is close to expiry.

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| L/C cash margin | L/C margin | Bank |
| Import VAT | Input VAT | Customs / Broker |
| Shipment expenses allocated | Inventory (+ COGS for the sold part) | Expense vendors / Customs |

**Reports:**

- open shipments and their status;
- detailed cost per shipment;
- expense % of value per vendor and per port;
- L/Cs close to expiry.

---

### P25 — Distribution and Field Sales

**Release:** V2 · **Depends on:** P19 · **SPEC:** §12 (distribution)

**Goal:** Run sales reps in the field, with their van as a moving warehouse.

**Scope**

- **Routes and visit plans** per rep, and visit check-in with GPS (P19).
- **Van as a warehouse:** the rep custody location (P9). Loading and unloading are transfers.
- **On-route work:** sales, returns and collections.
- **End-of-day settlement:** cash, stock and returns, with a variance report.

**Reports:** route coverage, visits vs. plan, sales per route, and rep settlement differences.

---

### P26 — CRM

**Release:** V2 · **Depends on:** P12 · **SPEC:** §12 (CRM)

**Goal:** Track sales from first contact to quotation.

**Scope**

- Leads, and opportunities on a Kanban board of stages.
- Follow-up activities.
- Turning an opportunity into a quotation (P12).

**Reports:** pipeline by stage, win/loss rate, and activities per rep.

---

### P27 — Fixed Assets

**Release:** V2 · **Depends on:** P5 · **SPEC:** §12 (fixed assets)

**Goal:** Keep an asset register with automatic depreciation.

**Scope**

- **Asset register** with categories, cost, useful life and depreciation method.
- **Depreciation:** the monthly entry is created automatically.
- **Disposal:** sell or scrap an asset, with gain or loss.
- **Employee custody** of assets.

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Depreciation | Depreciation expense | Accumulated depreciation |
| Disposal | Accumulated depreciation + Cash / Loss | Asset cost / Gain |

**Reports:** asset register, depreciation schedule, and net book value.

---

### P28 — Projects and Contracting

**Release:** V2 · **Depends on:** P11, P12, P27 · **SPEC:** §12 (contracting)

**Goal:** Know the cost and profit of every project.

**Scope**

- **Bill of quantities (BOQ)** for each project.
- **Progress billing:** progress invoices to the project owner, and progress bills from subcontractors.
- **Guarantees:** performance bonds and retention money.
- **Site supplies:** materials issued to the site, where the site is a warehouse location.
- **Equipment:** usage tracked per project.
- **Project cost and profit** through the Project dimension.
- **Terminology:** "Project" shows as "Site".

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Owner progress invoice | Customer + Retention receivable | Contract revenue + Output VAT |
| Subcontractor progress bill | Project cost + Input VAT | Subcontractor + Retention payable |

**Reports:** cost and profit per project, BOQ progress, and retention balances.

---

### P29 — Real Estate and Property

**Release:** V2 · **Depends on:** P20, P22 · **SPEC:** §12 (real estate)

**Goal:** Manage property leasing, unit sales and maintenance.

**Scope**

- **Property tree:** project or building → floor → unit.
  - Each unit has a type (apartment, shop, office), an area and a price.
  - Unit status: Vacant, Reserved, Leased, Sold, Under Maintenance.
- **Leasing** (on the P22 engine)
  - A contract with duration, value, payment frequency, refundable deposit and an annual % increase.
  - The schedule and its invoices are generated automatically, with an alert before the contract ends so it can be renewed.
- **Collection:**
  - a statement per tenant;
  - extra charges for electricity, water and services.
  - WhatsApp reminders come in P46.
- **Unit sales for developers** (on the P20 engine)
  - Reservation with a deposit.
  - A sale contract with a plan: down payment + installments + a payment on handover.
  - Post-dated cheques linked to installments (P7).
  - Transfer or cancellation of a contract, with fees.
- **Owner share:** for property managers, a management % is deducted from rent, with a monthly statement to each owner.
- **Maintenance:** a request per unit, a responsible technician, and materials from stock. The cost is charged to the owner or the tenant.
- **Deferred to Part B:** Ejar integration (P54, D16).

**Reports:**

- occupancy rate and vacant units;
- arrears by age;
- contracts close to expiry;
- profit per property.

---

### P30 — Service and Warranty Center

**Release:** V2 · **Depends on:** P12, P22 · **SPEC:** §12 (service center)

**Goal:** Track device repairs and warranties from intake to delivery.

**Scope**

- **Service ticket**
  - Customer, device, serial number or IMEI, and fault description.
  - The device's condition at intake (with photos) and the accessories received with it.
  - A printed intake receipt with a QR code that the customer uses to follow the repair.
- **Statuses:** Received → Diagnosing → Waiting for Customer Approval → Waiting for Parts → Repaired → Delivered, or Returned Unrepaired.
- **Warranty**
  - The warranty period is recorded on the item at sale. The serial number then shows whether a device is in or out of warranty.
  - In-warranty work is free, and is charged to the vendor when it is under a distributor warranty.
- **Cost:** spare parts are issued from stock to the ticket, plus technician labor, and an invoice is created. The repair itself carries a warranty period.
- **Technicians:** ticket assignment, commission per repair, and a productivity report per technician.
- **Maintenance contracts:** periodic contracts with scheduled visits, on the P22 engine.
- **Notifications:** in-app now. WhatsApp updates on every status change come in P46.

**Reports:** late tickets, average repair time, most frequent faults, and service profitability.

---

### P31 — Optics

**Release:** V2 · **Depends on:** P13 · **SPEC:** §12 (optics)

**Goal:** Prescriptions, lens workshop and sales for optical shops.

**Scope**

- **Prescription**
  - Per eye: SPH, CYL, AXIS and ADD. Plus pupillary distance (PD), lens type, date, and the doctor or examiner.
  - All prescriptions are kept in the customer file and can be compared with the previous one.
- **Items:**
  - frames (brand, model, color, size);
  - lenses (type, index, coating; stock tracked by power);
  - contact lenses with batches and expiry.
- **Workshop order**
  - Linked to the sales invoice and the deposit. It holds the frame, the lenses and the prescription.
  - Statuses: Registered → In Workshop (cutting and fitting) → Quality Check → Ready → Delivered, with an expected delivery date.
  - Works for an in-house workshop or an external lab.
- **Insurance:** the insurer's share is split on the invoice.
- **Reminders:** in-app now. WhatsApp "glasses ready", yearly eye-test reminders and contact-lens renewal reminders come in P46.

**Reports:** late workshop orders, sales by brand and lens type, and slow-moving frames.

---

### P32 — Light Manufacturing

**Release:** V2 · **Depends on:** P10 · **SPEC:** §12 (light manufacturing)

**Goal:** Simple production with correct product cost.

**Scope**

- **Bill of materials (BOM)** for each finished product.
- **Production order:** raw materials are issued and the finished product is received.
- **Production costing:** materials, labor and overhead.
- **Cutting and scrap:** for aluminum, wood and steel, with scrap calculated per cut.
- **Packing and repacking.**

**Accounting**

| Event | Debit | Credit |
| --- | --- | --- |
| Materials issued | Work in progress | Raw materials inventory |
| Finished goods received | Finished goods inventory | Work in progress |

**Reports:** production cost per order, scrap %, and material usage vs. BOM.

---

### P33 — Advanced Finance and Reporting

**Release:** V2 · **Depends on:** P14, P16 · **SPEC:** §8.6, §8.7 (V2 KPIs), §10.5, §11, §4.11 (V2)

**Goal:** Deeper finance, tax reporting and self-service reports.

**Scope**

- **Budgets:** per account or cost center, with an actual-vs-budget report (§8.6).
- **Report builder:** users pick columns, filters and grouping (§11).
- **Financial analysis, V2 KPIs** (§8.7):

| Group | KPIs |
| --- | --- |
| Leverage | Debt to equity, debt to assets |
| Horizontal and vertical analysis | Change of each line over several years; each line as % of sales or of total assets |
| Cash-flow forecast | Cash in and out for the coming weeks, from due invoices, cheques, installments and fixed expenses |
| Break-even | Monthly sales needed to cover fixed costs |

- **Egypt withholding tax, Form 41** (§10.5)
  - The transaction type and rate are set on the vendor or the item.
  - The deduction is calculated automatically on the purchase bill or at payment, and posted to its own account.
  - At the end of each quarter, a report is ready to file, with a certificate per vendor.
- **Egypt tax withheld by customers:** recorded at collection, with a statement at year end. The SPEC gives this no release tag; it is placed here.
- **Accountant portal V2** (§4.11):
  - the firm creates a new company for its client;
  - consolidated reports across all of the firm's clients.

---

### P34 — V2 Sector Packages

**Release:** V2 · **Depends on:** P26–P32 · **SPEC:** §12 (packages)

**Goal:** Ready-made packages that customers can pick in the onboarding wizard (P15).

**Scope:** for each package: module set, chart-of-accounts additions, terminology, print templates, dashboards, demo data and a wizard option.

| Package | For | Modules |
| --- | --- | --- |
| Contracting | General contractors and subcontractors | Core + Projects (P28) + Fixed assets (P27) |
| Real estate | Property managers, landlords, developers | Core + Real estate (P29), plus Contracting for developers who build |
| Service and devices | Phone and device shops, service centers | Core + POS + Service center (P30) + Installments (P20) |
| Optics | Optical shops and chains | Core + POS + Optics (P31) |
| Light manufacturing | Aluminum, furniture, printing, packing plants | Core + Light manufacturing (P32) |
| Services | Offices, maintenance firms, agencies | Core without inventory + Projects + CRM (P26) + Subscriptions (P22) |

---

### P35 — On-Premise Local Server Edition and Cloud Sync

**Release:** V2 · **Depends on:** P18 · **SPEC:** §3 (offline)

**Goal:** The same system runs inside the customer's office and keeps working without internet.

**Scope**

- **Local install:** the same ASP.NET Core application with SQL Server Express on one machine in the company. All devices use it over the local network.
- **Cloud sync when online:** backups, owner monitoring from mobile, and updates.
- **Subscription check:** about every 15 days, plus self-update when connected.
- **E-invoices:** queued while offline and sent when the connection returns (with P44/P45).
- **Requirement:** one database per tenant (D1).
- **Out of scope:** each device with its own database syncing directly with the others (§3).

---

## Stage 5 — Completion (V3)

### P36 — Consignment Goods

**Release:** V3 · **Depends on:** P12 · **SPEC:** §7 (consignment)

**Goal:** Track goods held at customers and goods held for vendors.

**Scope**

- **Consignment out (at the customer)**
  - Goods move to a location named after the customer and stay in the company's stock.
  - The customer reports what was sold; only that quantity is invoiced. The rest comes back or stays on consignment.
- **Consignment in (from the vendor)**
  - Goods are received into a consignment location with no financial liability.
  - When they are sold, a payable to the vendor is recorded for the sold quantity only.
- **Periodic count and settlement** with each party, plus a statement of the goods each party holds or is owed.

---

### P37 — Inter-Company Transactions and Consolidation

**Release:** V3 · **Depends on:** P5 · **SPEC:** §12, §15

**Goal:** Groups with several companies get mirrored transactions and consolidated statements.

**Scope**

- **Inter-company documents:** a sale in one company creates the matching purchase in the other, mapped automatically.
- **Eliminations:** inter-company balances and transactions are removed in consolidation.
- **Consolidated financial statements** across the group's companies, with currency translation.

---

### P38 — HR and Payroll

**Release:** V3 · **Depends on:** P5 · **SPEC:** §12 (HR)

**Goal:** Employees, attendance, leave and payroll for Egypt and Saudi Arabia.

**Scope**

- **Employees:** employee files, attendance, and leave.
- **Payroll calculation:**
  - Egypt: social insurance and income tax.
  - Saudi Arabia: GOSI.
- **Salary advances** and their repayment.
- **Payroll journal entry:** posted automatically, by cost center.

---

### P39 — Clinics and Medical Centers

**Release:** V3 · **Depends on:** P13 · **SPEC:** §12 (clinics)

**Goal:** Run a clinic's patients, bookings and billing.

**Scope**

- **Patient file.** Terminology: Customer → Patient, Service item → Consultation.
- **Appointment booking.**
- **Consultations and services**, each with a price.
- **Doctor shares:** each doctor's percentage of the fees.
- **Insurance claims** to insurance companies: claim documents and statements.

---

### P40 — Restaurants and Cafés

**Release:** V3 · **Depends on:** P13, P32 · **SPEC:** §12 (restaurants)

**Goal:** Run tables, the kitchen and ingredient stock.

**Scope**

- **Tables:** floor plan, open orders per table.
- **Kitchen display screen** for incoming orders.
- **Recipes:** selling a dish deducts its ingredients from stock (built on the P32 BOM logic).
- **Delivery orders.**

---

### P41 — Saudi Zakat and Withholding Tax

**Release:** V3 · **Depends on:** P8 · **SPEC:** §10.5

**Goal:** Saudi zakat and withholding-tax reports, as drafts for the accountant.

**Scope**

- **Zakat:** a draft zakat-base calculation from the balance sheet.
- **Withholding tax:** on payments to non-residents.
- **Review:** both are drafts that the accountant reviews before filing.

---

### P42 — V3 Sector Packages

**Release:** V3 · **Depends on:** P39, P40 · **SPEC:** §12

**Goal:** Ready-made packages for the V3 sectors.

**Scope**

| Package | For | Modules |
| --- | --- | --- |
| Clinics | Clinics and medical centers | Core + Clinics (P39) |
| Restaurants | Restaurants and cafés | Core + POS + Restaurants (P40) |

- Each package gets the same set as in P34: chart-of-accounts additions, terminology, print templates, dashboards, demo data and a wizard option.

---

# Part B — Integrations (built last)

### P43 — Integration Framework

**Release:** MVP · **Depends on:** the Part A outbox and adapters · **SPEC:** §3, §10.4, §14

**Goal:** One shared way to connect to any external service, so each later integration only adds its own adapter.

**Scope**

- **Connector framework:** one interface per capability (section 2.3), with configuration per tenant.
- **Credentials and certificates:** stored in Key Vault per tenant.
- **Outbox dispatcher:** Hangfire jobs with retry and backoff, and a dead-letter queue.
- **Integration log per document:** full request, response, status and number of attempts.
- **Monitoring and alerts**, for example "invoices stopped sending to the tax authority" (§14).
- **Sandbox mode per tenant**, used before going live (§10.4).
- **Inbound webhooks:** signatures verified, and replays handled safely.

---

### P44 — Egypt E-Invoice and E-Receipt (ETA)

**Release:** MVP (importing purchase e-invoices: V2) · **Depends on:** P43 · **SPEC:** §10.2, §10.4, §3, §7 (POS)

**Goal:** Every Egyptian invoice and receipt is accepted by the tax authority.

**Scope**

- **E-invoice (B2B and B2G)**
  - Signed JSON or XML is submitted. The authority validates it and returns a unique ID (UUID) before the invoice goes to the customer.
  - Credit and debit notes are submitted the same way.
- **E-receipt (B2C):** POS receipts are sent in real time, and POS devices are registered as the authority requires.
- **Signing:** depends on decision D12 — a local signing agent with the customer's token, or a server-side HSM.
- **Data:**
  - item codes (GS1/EGS) mapped per item;
  - the branch's tax registration;
  - rounding that matches the authority (P8).
- **Status flow:** Not Sent → Submitted → Accepted or Rejected (with the reason) → Cancelled.
  - An accepted invoice is never edited; corrections go through a credit note.
- **Stored per invoice:** the UUID, the QR code, the submitted file and the full response.
- **Rejected-invoices screen** with resend.
- **Certificates and tokens:** managed in one place, with alerts before they expire.
- **Offline:** invoices and receipts are queued and sent when the connection returns. Whether an invoice may be handed over before acceptance depends on decision D11.
- **V2:** received purchase e-invoices are imported as draft vendor bills (§6 step 5).
- **Where it shows up:** the Accountant dashboard (P14) and the accountant portal (P16) light up with rejected invoices.

**Exit criteria**

- [ ] All document types are accepted in the authority's test environment.
- [ ] Rejection handling and resend work.
- [ ] An offline queue drains correctly.

---

### P45 — Saudi ZATCA Phase 2 (Fatoora Integration)

**Release:** MVP · **Depends on:** P43 · **SPEC:** §10.3, §10.4

**Goal:** Saudi invoices are cleared or reported to ZATCA as Phase 2 requires.

**Scope**

- **Invoice format:** UBL 2.1 XML.
- **Device onboarding:** CSR and a certificate (CSID) for each device or branch, plus the compliance checks.
- **Signing:** a cryptographic stamp on each invoice, the invoice counter, and the previous-invoice hash chain.
- **Clearance:** a standard tax invoice (B2B) is cleared by ZATCA before it is shared with the buyer.
- **Reporting:** simplified invoices (B2C) are reported within ZATCA's deadline.
- **Also covered:**
  - credit and debit notes;
  - the Phase 2 QR code;
  - certificate renewal alerts;
  - a sandbox per tenant.
- **Deadline:** wave 25 taxpayers (taxable revenue above SAR 187,500 in any year 2022–2025) must integrate before **1 Feb 2027** (§10.3). See decision D3.

**Exit criteria**

- [ ] Onboarding passes.
- [ ] Clearance and reporting succeed in the ZATCA sandbox for every invoice type.

---

### P46 — WhatsApp Business

**Release:** MVP · **Depends on:** P43 · **SPEC:** §4.8, §4.10 (channel), §7, §12

**Goal:** Documents, reminders and reports reach customers, vendors and owners on WhatsApp, as the SPEC describes for each module.

**Scope**

- **Channel:** WhatsApp Business Cloud API, using the company's own number. Sending runs in the background through Hangfire.
- **Automatic sending on posting** (§4.8)
  - To customers: sales invoices, returns and receipt vouchers, as a PDF or a secure link (P4).
  - To vendors: POs and payment vouchers.
- **Settings:** on or off per document type and per customer or vendor (the number comes from the partner's file). Sending is either automatic or by a button.
- **Templates:** pre-approved message templates, managed per language. Meta must approve business-initiated templates.
- **Delivery log on each document:** Sent, Delivered, Read or Failed, with automatic retry.
- **Message types**, gathered from across the SPEC:
  - overdue-invoice reminders and monthly statements (§4.8);
  - the owner's daily digest on the P14 engine (§4.10);
  - installment reminders (P20);
  - loyalty-points balance (P21);
  - subscription invoices (P22);
  - lease reminders (P29);
  - service-ticket status updates (P30);
  - optics: glasses ready, eye-test reminder, contact-lens renewal (P31).
- **Cost:** Meta charges per message. Track message cost per tenant, so it can be built into plan prices (D6).
- **Free fallback for the Starter package:** a `wa.me` button opens WhatsApp with the message and link filled in, and the user taps Send.

---

### P47 — POS and Warehouse Hardware

**Release:** MVP (connected POS scale, PLU export) / V2 (the rest) · **Depends on:** P43 · **SPEC:** §5.8, §13.1

**Goal:** Connect the scales, printers and scanners that need drivers or agents.

**Scope**

- **Connected POS scale (MVP):** the weight is read straight from a USB or serial scale, using the browser's Web Serial API or a small helper agent on the cashier machine.
- **PLU export (MVP):** item prices are exported to barcode scales in each scale brand's format.
- **Truck weighbridge (V2):** gross, tare and net weight, linked to the goods receipt or delivery, with a printed weigh ticket. Used for steel, scrap, grains and animal feed.
- **Mobile printing (V2):** Bluetooth receipt printers for sales reps (P19).
- **Industrial scanners (V2):** vendor scanner SDKs in the Flutter app.

---

### P48 — SMS and Mobile Push

**Release:** V2 · **Depends on:** P43 · **SPEC:** §4.5, §13.1, §13.3, §4.13

**Goal:** Reach users and customers by SMS and push notifications.

**Scope**

- **SMS gateway:** OTP sign-in for the portal and the mobile app, and SMS notifications.
- **Push notifications** through Firebase Cloud Messaging, for the Flutter app (P19):
  - alerts;
  - approval requests;
  - the owner digest.
- **Preferences:** each user picks the notification channels they want.

---

### P49 — Payment Gateways and SaaS Billing

**Release:** V2 · **Depends on:** P43 · **SPEC:** §13.3, §4.13, §7, §1 (sales model)

**Goal:** Customers can pay online, and Makhazin can collect its own subscription fees.

**Scope**

- **Gateways:** Paymob and Fawry for Egypt; Moyasar and Tap for Saudi Arabia.
- **Payment links** on invoices, in the customer portal (P23) and on subscription invoices (P22).
- **Gateway webhooks:**
  - each confirmed payment creates a receipt voucher automatically and matches it to the invoice (P6);
  - gateway fees are posted as an expense;
  - refunds are supported;
  - a settlement reconciliation is available.
- **SaaS billing:** Makhazin's own plan subscriptions are paid online, replacing manual activation (P1).
- **Partner payouts:** pays accountant-partner commissions, if decision D13 chooses commission.

---

### P50 — Public REST API and Webhooks

**Release:** V2 · **Depends on:** P43 · **SPEC:** §13.2

**Goal:** Let stores and outside systems work with Makhazin.

**Scope**

- **REST API:** documented with OpenAPI (Swagger) and versioned.
  - API keys per tenant, each with its own scopes.
  - Rate limiting.
- **Outgoing webhooks:**
  - events: invoice posted, stock changed, payment recorded;
  - each delivery is signed and retried, with a delivery log.

---

### P51 — E-commerce Connectors

**Release:** V2 · **Depends on:** P50 · **SPEC:** §13.3

**Goal:** Online stores and Makhazin stay in sync.

**Scope**

- **Platforms:** Shopify, WooCommerce, Salla and Zid.
- **Items and stock:** item and stock-level sync from Makhazin to the store.
- **Orders:** pulled into Makhazin as sales orders, with customer mapping.
- **Order status:** fulfilment status is sent back to the store.

---

### P52 — Shipping Carriers

**Release:** V2 · **Depends on:** P43 · **SPEC:** §13.3

**Goal:** Ship deliveries and collect cash on delivery through carriers.

**Scope**

- **Carriers:** Bosta, Aramex and SMSA.
- **Shipments:** created from a delivery, with the carrier's label.
- **Tracking:** status updates from the carrier.
- **Cash on delivery:** collections are reconciled against customer invoices.

---

### P53 — AI Assistant

**Release:** V2 · **Depends on:** P43 · **SPEC:** §4.12, §6 (bill from PDF), §8.4 (bank matching)

**Goal:** An Arabic assistant that answers from the company's own numbers, reads documents and flags problems.

**Scope**

- **Questions in Arabic, by text or voice** (voice uses speech-to-text). For example:
  - "What are this month's sales?"
  - "Who are the 5 most overdue customers?"
  - "Which items run out this week?"
  - Each answer is a number with a table or chart, and a link to the original report.
- **Document reading:** a photo or PDF of a vendor bill becomes a draft purchase bill — vendor, items, quantities, prices and tax. The user reviews it before saving.
- **Suggestions:**
  - reorder quantities from sales history and seasons;
  - suggested matches in bank reconciliation (P7).
- **Anomaly detection:**
  - a discount higher than usual;
  - a duplicate invoice;
  - a purchase price above the last one;
  - a payment at an unusual time.
- **Explaining numbers:** for example "Why did profit fall this month?", answered by comparing the lines that changed.
- **Draft messages:** for example a polite collection message to a late customer. The user reviews it and sends it.
- **Safety**
  - The assistant answers only through the same report services, with the user's own permissions.
  - It never writes free queries against the database, and data is isolated per tenant.
  - It never changes data without the user's confirmation, and **never posts a document on its own**.
  - Every question is logged.
- **Technology and cost**
  - An LLM through an API (for example Claude), calling the report services as tools.
  - Usage is metered, with a monthly limit per plan (D14).

---

### P54 — External Data and Government Platforms

**Release:** V2 · **Depends on:** P43 · **SPEC:** §8.5, §13.3, §12 (Ejar)

**Goal:** Pull in outside data that saves manual entry.

**Scope**

- **Exchange rates:** a daily feed replaces manual entry (P5). Manual rates can still override it.
- **Ejar (Saudi Arabia):** lease contracts from P29 are registered on the Ejar platform. Confirm that an API is available first (D16).

---

## 6. Release map and gates

| Release | Build phases | Gate to the next release (§15) |
| --- | --- | --- |
| **MVP** | P0–P18 + P43, P44 and/or P45 (per D3), P46, the MVP part of P47 | **Gate 1:** a pilot customer runs a full month, and its invoices are accepted by the tax authority with no errors. |
| **V2** | P19–P35 + P48–P54, the V2 parts of P44 and P47 | **Gate 2:** paying monthly subscribers, with repeated requests for the new modules. |
| **V3** | P36–P42 | — |

- **Build order vs. release order.** This plan builds every integration last, as requested. The MVP release still needs P43–P47, so if the MVP must ship before V2 is built, run P43–P47 straight after P18 as one block. Part A is integration-ready (section 2.3), so this needs no rework.
- **No release starts before the previous gate is met** (§15).
- **V2 is large.** Decision D10 may split it into two releases. D9 sets which package comes first.

---

## 7. SPEC traceability

| SPEC section | Phases |
| --- | --- |
| §1 Overview, goals, principles | Section 3, P15, P14, P44/P45 |
| §2 Reference products | Patterns used across P3, P5, P9, P10, P14 |
| §3 Platform, architecture, tenancy, offline, tech stack | P0, P1, P4, P13, P15, P19, P35 |
| §4.1 Users and permissions | P2 |
| §4.2 Audit log and chatter | P3 |
| §4.3 Document lifecycle and approvals | P3 |
| §4.4 Numbering, attachments, printing | P3, P4 |
| §4.5 Notifications | P4, P48 |
| §4.6 Import, export, search | P4 |
| §4.7 Custom fields | P4 |
| §4.8 WhatsApp sending | P46 |
| §4.9 Backup and restore | P17, P4 |
| §4.10 Owner daily report | P14 (content), P46 (WhatsApp) |
| §4.11 Accountant portal | P16, P33 |
| §4.12 AI assistant | P53 |
| §4.13 Customer and vendor portal | P23, P48, P49 |
| §5.1–§5.4 Items, warehouses, movements, costing | P9 |
| §5.5–§5.7 Counts, replenishment, reports | P10 |
| §5.8 Scales | P9, P10, P13, P47 |
| §5.9 Barcodes, QR and labels | P10 |
| §6 Purchasing | P11 (+ P44 V2, P53) |
| §7 Sales and POS | P12, P13 |
| §7 Installments, loyalty, recurring, consignment | P20, P21, P22, P36 |
| §8.1–§8.2, §8.5–§8.6 Ledger, posting, currencies, closing | P5 |
| §8.3 Receivables and payables | P6 |
| §8.4 Treasury, banks, cheques | P7 |
| §8.7 Financial analysis | P14 (MVP), P33 (V2) |
| §9 Import and logistics | P24 |
| §10.1 Tax engine | P8 |
| §10.2 Egypt e-invoicing | P44 |
| §10.3 ZATCA | P8 (Phase 1), P45 (Phase 2) |
| §10.4 Integration design | P8, P43 |
| §10.5 Local tax reports | P33, P41 |
| §11 Reports and dashboards | P14, P33 |
| §12 Add-on modules and packages | P15, P24–P32, P34, P36–P42 |
| §13.1 Flutter app | P19, P47, P48 |
| §13.2 API and webhooks | P50 |
| §13.3 Ready integrations | P44–P54 |
| §14 Non-functional requirements | Section 3, P0, P17, P18 |
| §15 Phase plan | Section 6 |
| §16 Open questions | Section 4 |
