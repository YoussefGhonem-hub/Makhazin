# Makhazin web

Angular 22 on our own `mk-` component kit (no styled UI library), Arabic first. The design system is [DESIGN.md](../../DESIGN.md); every
colour, font, size and motion value comes from [design/tokens.css](../../design/tokens.css), which
`angular.json` loads directly.

## Scripts

| Script | What it does |
| --- | --- |
| `npm start` | Dev server on http://localhost:4200; `/api` and `/hubs` go to the API at `$MAKHAZIN_API`, default http://localhost:5080 (`proxy.conf.js`) |
| `npm run build` | Checks the translations, then a production build |
| `npm test` | Unit tests (Vitest, through `ng test`) |
| `npm run lint` | Checks the translations, then ESLint (angular-eslint) |
| `npm run e2e` | Playwright: behaviour checks and screenshots of the main screens in Arabic/English × light/dark × touch/desktop, with the API mocked (`e2e/mock-api.ts`). The dev server runs on port 4377; set `PW_PORT` to use another, so that two worktrees running at once each test their own code (`reuseExistingServer` would otherwise share one server) |
| `npm run e2e:update` | Re-records the screenshots in `e2e/baselines/<platform>/` (win32 is committed; CI on Linux records its own set on the first run and uploads it as the `e2e-baselines-linux` artifact) |
| `npm run api:types` | Regenerates `src/app/core/api/schema.d.ts` from `openapi/v1.json` |
| `npm run i18n:check` | Fails when a key is missing in either language of any catalog (core and modules), a key is defined in two catalogs, a module catalog has keys outside its namespace, a catalog is not registered, the code uses a key no catalog has, or a module uses another module's keys |
| `npm run icons` | Regenerates the bundled icon set (`scripts/icons.mjs`) |

## Layout

- `src/app/core`: API clients and types, auth (tokens, single-flight refresh, interceptor), session
  and permissions (`*mkCan`, route guards), i18n (translations, digits, dates, money), theme
  (`data-theme`, `data-density`, `dir`, `lang`), errors.
- `src/app/shared`: the UI kit (`shared/ui`, see below), the data grid and the document page.
- `src/app/shell`: bottom bar, rail, ticket-stub side menu, page header with Back, top bar.
- `src/app/features`: auth, home, account, settings, platform console, samples.

## UI kit

The app has its own component kit in `src/app/shared/ui` (selectors start with `mk-`). There is no
styled third-party UI library: `@angular/cdk` (pinned to the `@angular/core` version) supplies
behaviour only — overlays and dialogs, menus, focus handling and the live announcer, bidi, virtual
scrolling, drag and drop. Every look comes from the `--mk-*` tokens in `design/tokens.css`, with
logical CSS properties (Arabic and English), light and dark, both densities (`data-density` touch /
desktop) and the motion tokens (`prefers-reduced-motion` respected). Keyboard and ARIA follow the
WAI-ARIA Authoring Practices; every form control works with Angular forms (ControlValueAccessor).

| Area | Components |
| --- | --- |
| Buttons | `button[mkButton]` (filled, tonal, outlined, text, danger; `sm`, `block`, `loading`), `button[mkIconButton]` (label required, tooltip), `[mkTooltip]` |
| Text | `input[mkInput]`, `textarea[mkInput]` (`autosize`), `mk-number-input`, `mk-password-input`, `mk-otp-input` |
| Choice | `mk-checkbox`, `mk-switch`, `mk-radio-group` (also segmented), `mk-select` (single, `multiple`, `filter`, `clearable`, `search` for server options, virtual scroll for long lists, `<ng-template mkOption>`), `mk-autocomplete` |
| Dates | `mk-calendar`, `mk-date-picker`, `mk-date-range-picker` (Hijri line for Saudi companies, a bottom sheet on touch) |
| Overlays | `mk-dialog` (dialog, drawer, bottom sheet on touch), `mk-confirm-host` + `ConfirmService`, `[mkMenuTriggerFor]` / `[mkMenu]` / `[mkMenuItem]`, `mk-menu-list`, `mk-menu-button`, `[mkContextMenuTriggerFor]`, `mk-popover`, `Toaster` + `mk-toast-host` |
| Layout and status | `mk-tabs`, `mk-accordion`, `mk-stepper`, `mk-chip`, `mk-status-chip`, `mk-badge`, `mk-skeleton`, `mk-spinner`, `mk-progress-bar`, `mk-file-drop`, `mk-paginator`, `mk-empty-state`, `mk-state-switcher` |
| Data | `mk-data-grid` (`shared/data-grid`): sort, filter row, saved filters, group rows with subtotals, column resize / reorder / hide, sticky header and first column, row selection, row actions, keyboard cell navigation, export, pages or virtual scroll, cards on phones |

Icons are Lucide (ISC licence), compiled into the bundle by `npm run icons`. In development,
`/dev/ui` shows every component in every state.

## Stage 2 building blocks

Shared by every module screen (P5–P13); each has unit tests and a section in `/dev/ui`.

| Block | Where | Use |
| --- | --- | --- |
| Pickers | `shared/pickers` (`MK_PICKERS`) | `mk-partner-picker` (`role`), `mk-item-picker` (search, a typed code, a hardware scanner; `(picked)`, `(scanned)`, `(notFound)`, `purpose`, `scanButton`, `scan(code)`), `mk-unit-picker` (`itemId` or `units`), `mk-account-picker` (postable only; `all`, `noControl`, `types`), `mk-warehouse-picker` (`branchId`), `mk-location-picker` (`warehouseId`, `kinds`), `mk-treasury-account-picker` (`kind`, `purpose: 'receive' \| 'pay'`, `currency`), `mk-tax-code-picker` (`multiple`, `date`, `kinds`), `mk-currency-picker`, `mk-exchange-rate` (`currency`, `date`: fills the day's rate, editable, 1 and locked in the base currency), `mk-dimension-picker` (`kind`), `mk-sales-rep-picker`, `mk-user-picker`. All are form controls whose value is the id (the code for currencies, an id list for several tax codes); they show `code · name` in the current language, plain text with `readonly`, and open with a search when you type on them. `[mkScanner]` hears a scanner anywhere on a page. |
| Lookups | `shared/lookups/lookups.ts` | The cache behind the pickers: one request per list per company (5 minutes, per tenant); searches remember the records they return. After a master-data change: `lookups.invalidate('accounts')`. |
| Line editor | `shared/lines` | `<mk-line-editor [lines] [columns] [newLine] [context] [onItem] [serverErrors] [readonly] [records]>`: columns per document (`LineColumn[]`; `itemLineColumns()`, `accountLineColumns()`, `itemLineForm()`, `accountLineForm()` and `oneSided()` in `line-presets.ts`), computed cells and sticky totals (debit / credit balance), Tab and Enter along the row and a new line after the last, arrows between cells, Ctrl+Enter / Ctrl+D / Ctrl+Delete, `onItem` fills unit, price and tax, per-line errors (`serverErrorPaths(error)`), cards on phones, custom cells (`<ng-template mkLineCell="field">`). Live server taxes: `taxPreview(request)` (`POST /api/tax/calculate`). |
| Totals panel | `shared/document/document-totals.ts` | `<mk-document-totals mkDocTotals [currency] [baseCurrency] [exchangeRate] [subtotal] [discount] [taxes] [extras] [total] [hero]>`: subtotal, discount, net, each tax code, the total in the pine stub, withholding and payable, the base-currency equivalent. `totalsFromTaxResult(result, i18n)` maps the tax engine's answer. |
| Formatting | `core/i18n/format.ts`, pipes | `mkMoney: 'SAR'` and `mkAmount: currency` (the currency's decimals: 2, KWD 3, JPY 0; the API's list is registered by the lookups), `mkQty` (up to 6 decimals, no trailing zeros; `mkQty: unitDecimals`), `mkRate` (8 decimals), `roundTo(value, decimals)`; all follow the user's digits. |
| Report frame | `shared/report/report-page.ts` | `<mk-report-page gridId url [columns] [filters] [params] [paramNames] [rowsOf]>`: period / as-of / company / branch filters plus `[mkReportFilter]` fields, `[mkReportSummary]`, the client grid (group-by, subtotals, a totals row, saved filters on the device, custom `mkCell` templates), Excel and PDF from `<url>/export` with the same filters, Print, skeleton / empty / error. |
| Settings frame | `shared/forms` | `settingsForm(form, { load, apply, save, canEdit })` + `<mk-settings-page [settings]>`: skeleton, conflict banner, read-only note, the SaveBar with the changed-field count, Ctrl+S, the browser's warning on close. `unsavedChangesGuard` + `HasUnsavedChanges` for any route. |
| Sensitive fields | `shared/security/sensitive.ts`, `core/session/permission-keys.ts` | `SENSITIVE.viewCost / viewMargin / viewPurchasePrice / viewTreasuryBalances`. The backend leaves those properties out of its JSON for users without the permission. A grid or line column with `sensitive: SENSITIVE.viewCost` is dropped (also when no row carries the field); a field uses `*mkSensitive="SENSITIVE.viewMargin; of: doc; field: 'marginBase'"`; code uses `SensitiveFields.shown(...)`. Never show a blank instead. |
| Permissions | `core/session` | `perm(resource, action)`; `*mkCan="['sa.orders.view', 'sa.invoices.view']; module: 'sales'"` (any of); route data and nav entries take `anyOf`. |
| Grid | `shared/data-grid` | New: `totals` (a totals row over every filtered row of a client list), `currency` on money columns, `sensitive` on columns. |

## Module screen recipe (Stage 2)

Every Stage 2 module has its folder and its registry lines, so work on one module touches **only
its own files**. `<m>` is `accounting`, `partners`, `treasury`, `tax`,
`inventory`, `purchasing`, `sales` or `pos` (`access` for the roles-scope additions).

| What | Your file | Registered in (already done) |
| --- | --- | --- |
| Translations | `src/app/features/<m>/i18n/{ar,en}.json`, one top-level key `<m>` | `core/i18n/catalogs.ts` |
| Permission keys and module key | `features/<m>/<m>.access.ts` (from the backend catalog, `src/backend/src/Modules/<M>/…/<M>Module.cs`) | — |
| Menu | `features/<m>/<m>.nav.ts` (`NavContribution[]`) | `shell/nav.registry.ts` |
| Routes and screens | `features/<m>/<m>.routes.ts`, mounted at `/<m>` behind the tenant guard; the module's settings at `/<m>/settings…` | `app.routes.ts` |
| POS till (full screen, no shell) | `features/pos/till/till.routes.ts`, mounted at `/pos/till`; its guards live there | `app.routes.ts` |
| API client | `core/api/api-<m>.ts` (`<M>Api extends ApiClient`; keep the lookup methods the pickers call) | — |
| Types | `core/api/api-<m>.types.ts` (`export type X = S['X'];`), never `api-types.ts` | — |
| e2e mocks | `e2e/mocks/<m>.ts` (`ModuleMock`: module, permissions, handler) | `e2e/mocks/index.ts` |
| e2e specs | `e2e/<m>.spec.ts` | none (Playwright finds `*.spec.ts`) |
| Screenshots | `toHaveScreenshot(moduleShot('<m>', 'screen'))` writes `e2e/baselines/<platform>/<project>/<m>/screen.png` | — |
| Icons | `scripts/icons.mjs`, inside your module's `// <m>: start … end` block, then `npm run icons` | — |

A module beyond these needs two JSON files and one `catalog('<m>', …)` line; `<m>.nav.ts` and one
line in `nav.registry.ts`; one mount in `app.routes.ts`; `e2e/mocks/<m>.ts` and one line in
`e2e/mocks/index.ts`.

**Never edit** (shared): `src/assets/i18n/*.json`, `core/api/api.ts`, `api-types.ts`,
`app.routes.ts`, `shell/*`, `shared/**`, `features/settings/**` (except the access work),
`e2e/mock-api.ts`, `e2e/fixtures.ts`, `e2e/mocks/lookups.ts`, other screens' baselines. If a shared
block lacks something, build it in your own folder and report it; do not fork the shared one.

### Rules for every screen

- **Translations:** your namespace and the core keys only (the check fails on another module's
  keys). Your error codes go in `<m>.errors.CODE`, field codes in `<m>.validation.CODE`, alerts in
  `<m>.alerts.<alertKey>` (`sales.alerts.sa.invoiceOverdue`), audit actions in
  `<m>.audit.actions.<Action>`, import codes in `<m>.imports.codes.CODE`: the core finds them after
  its own (`I18n.find`). Arabic is Modern Standard Arabic in the tone of `src/assets/i18n/ar.json`.
- **Menu:** ids prefixed with the module (`salesInvoices`); each entry has `module`,
  `tenant: true` and `permission` or `anyOf`. Groups and positions: `operations` (sales 10,
  purchasing 20, inventory 30, pos 40, partners 50), `finance` (accounting 10, treasury 20, tax 30),
  `reports` (the same positions), `settings` (100 + the position). The nav file imports only types
  and `<m>.access.ts` (the shell loads every menu at start).
- **Routes:** every route `canMatch: [permissionGuard]` with
  `data: { permission | anyOf, module: <M>_MODULE, titleKey, back?, menu? }`; detail pages set
  `back` and `menu`; forms add `canDeactivate: [unsavedChangesGuard]` and implement
  `hasUnsavedChanges()`.
- **Permissions in the UI:** `*mkCan="perm(SALES.invoices, 'post'); module: SALES_MODULE"` (or the
  literal key) on buttons and sections; `session.can(...)` in code. Data scope (branches,
  warehouses, own customers) is the API's; never filter it in the browser.
- **Sensitive data:** columns with `sensitive: SENSITIVE.x`, fields with `*mkSensitive`; give the
  server lines to the line editor as `[records]`, so a column the server left out hides.
- **Keyboard:** data entry works without a mouse: `form[mkEnterNext]` in header forms, the line
  editor for lines, pickers open by typing, Ctrl+S saves through the SaveBar. Shortcuts are listed
  in tooltips.
- **Design:** tokens only (`--mk-*`), logical properties, light and dark, touch and desktop density,
  `mk-enter` entrances, skeletons, empty states with an action, errors with Retry; numbers in
  `<bdi dir="ltr">`; at most one pine hero ticket (the totals).

### Patterns per screen type

- **List page** (a server list key such as `sa.invoices`):
  `protected readonly list = listSource<Row>('sa.invoices', { columns: { number: { mobile: 'title' } } });`
  and `<mk-page>` + `<mk-data-grid gridId="sa.invoices" [source]="list" (rowClick)="open($event)">`,
  with the New button in `[mkGridActions]` behind `*mkCan`. Search, filters, saved filters,
  group-by and Excel / PDF export come from the list engine (P4); the server drops sensitive columns.
- **Master data form** (an item, a partner): `<mk-page>` + `<form [formGroup] mkEnterNext>` with
  `<mk-form-layout>`, `<mk-form-section>` and `<mk-field>`, `dirtyCounter(form)` and
  `<mk-save-bar>`, `applyServerErrors(form, error)`, the row version on save and the
  `CONCURRENCY_CONFLICT` banner (as in `features/settings/companies/company-form.page.ts`), custom
  fields with `<mk-custom-fields>`.
- **Document page** (an invoice, a voucher): `<mk-document-page [number] [status]>` with
  `<mk-document-actions mkDocActions [typeKey] [resource] [module] …>`, smart buttons
  (`<mk-document-links mkSmartButtons>`), the header form (`mkDocHeader`), `<mk-line-editor mkDocLines>`,
  `<mk-document-totals mkDocTotals>`, approvals and custom fields in `mkDocBelow`, attachments and
  `<mk-chatter>` in `mkChatter`. Only a draft is editable; Submit and Post save first
  (`[beforeAction]`). Put save errors on the lines with `[serverErrors]="serverErrorPaths(error)"`
  and `applyServerErrors(form, error)`. Follow `features/samples/sample-request.page.ts`.
- **Settings page** (`/<m>/settings`): `settingsForm(this.form, { load, apply, save, canEdit })` and
  `<mk-settings-page [settings]="settings">` around the form sections; the route adds
  `canDeactivate: [unsavedChangesGuard]` and the page
  `hasUnsavedChanges = () => this.settings.hasUnsavedChanges()`.
- **Report page:** `<mk-report-page gridId="<m>.reports.<name>" url="/api/<m>/reports/<name>" [columns] [filters] [params]>`;
  money columns carry `currency` (the company's base currency), sensitive ones `sensitive`; extra
  filters are `[mkReportFilter]` fields whose values feed `params`.
- **Dialogs:** `<mk-dialog [(visible)] [header] width="32rem">` with a form and
  `<ng-container mkDialogFooter>` (Cancel, then the action as `mk-submit-button`); `kind="drawer"`
  for side panels (a bottom sheet on phones); `ConfirmService.ask({ titleKey, messageKey, danger })`
  before destructive actions. See `features/samples/copy-from-dialog.ts`.

### Tests per module

- Unit tests next to the code for every rule the screen computes (prices, rounding, balances).
- `e2e/<m>.spec.ts`: turn the module on with `prepare({ signedIn: true, modules: ['<m>'] })`
  (`grant` and `revoke` change permissions, for example `revoke: ['sensitive.viewCost']`), answer
  your endpoints in `e2e/mocks/<m>.ts` (`ok(route, body)`, `fail(route, 409, 'CODE')` from
  `e2e/mocks/respond.ts`), and reuse the picker data of `e2e/mocks/lookups.ts` (customers and
  vendors p1–p5, items i1–i6 with barcodes and a scale label, accounts, warehouses w1–w2, cash and
  banks t1–t3, tax codes tx1–tx4, currencies and rates, cost centers, reps).
- One screenshot per main screen (list, document, settings, report) in all 8 projects with
  `moduleShot('<m>', '<screen>')`; behaviour tests once per language
  (`test.skip(combo.density !== 'desktop' || combo.theme !== 'light', …)`). Record your own
  baselines with `npx playwright test e2e/<m>.spec.ts --update-snapshots` (win32 is committed; CI
  records Linux).
- Stage 1 screenshots never change when a module is added: the modules are off unless a test turns
  them on.

### Merging the module branches

Generated files may conflict: for `icons.generated.ts`, keep both sides of `scripts/icons.mjs` and
run `npm run icons`; for `openapi/v1.json` and `schema.d.ts`, regenerate from the merged backend
(`npm run api:types`) instead of merging by hand.

### Links between modules

A module links to another module's screens by route; it does not rebuild them.

| From | To | Contract |
| --- | --- | --- |
| A posted purchase bill ("Pay") or sales invoice ("Collect") | Treasury voucher | `/treasury/payments/new` or `/treasury/receipts/new` with `?partner=<id>&sourceType=<type>&sourceId=<id>`. The voucher pre-allocates the partner's open item with that source; an item on payment hold is shown and not allocated. The source types are `pu.bill`, `sa.invoice` and `sa.posSale`. |
| A journal panel on any document | Accounting | `/accounting/entries/:entryId`, linked only with `gl.reports.view`. |
| A purchase receipt in a multi-step warehouse | Inventory | `/inventory/flows/:flowId`, linked with `inv.flows.view`. |
| Vendor and customer pages | Partners | `/partners/:id` (master record), `/partners/:id/statement`, and `/partners/reports/aging?role=Customer\|Vendor` for aging. |
| Partner page | Sales and purchasing | `/sales/customers/:partnerId` and `/purchasing/vendors/:partnerId`. |
| Reorder suggestions | Purchasing | Inventory turns suggestions into purchase requests; request lines that came from one link back to `/inventory/replenishment`. |
