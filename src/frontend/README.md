# Makhazin web

Angular 22 + PrimeNG 22, Arabic first. The design system is [DESIGN.md](../../DESIGN.md); every
colour, font, size and motion value comes from [design/tokens.css](../../design/tokens.css), which
`angular.json` loads directly.

## Scripts

| Script | What it does |
| --- | --- |
| `npm start` | Dev server on http://localhost:4200; `/api` and `/hubs` go to the API at `$MAKHAZIN_API`, default http://localhost:5080 (`proxy.conf.js`) |
| `npm run build` | Checks the translations, then a production build |
| `npm test` | Unit tests (Vitest, through `ng test`) |
| `npm run lint` | Checks the translations, then ESLint (angular-eslint) |
| `npm run e2e` | Playwright: behaviour checks and screenshots of the main screens in Arabic/English × light/dark × touch/desktop, with the API mocked (`e2e/mock-api.ts`) |
| `npm run e2e:update` | Re-records the screenshots in `e2e/baselines/<platform>/` (win32 is committed; CI on Linux records its own set on the first run and uploads it as the `e2e-baselines-linux` artifact) |
| `npm run api:types` | Regenerates `src/app/core/api/schema.d.ts` from `openapi/v1.json` |
| `npm run i18n:check` | Fails when a key is missing from `src/assets/i18n/ar.json` or `en.json`, or the code uses a key neither has |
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
