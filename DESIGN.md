# Makhazin — Design System

Makhazin uses the design of the **Doctory (el3yada) app** on both platforms: the same colours, type, shapes, navigation, motion and components. This file describes that design for Makhazin, and how to build it in:

- the **web app** (Angular, with our own components on Angular CDK);
- the **mobile app** (Flutter).

| | Where |
| --- | --- |
| Design source | `D:\freelancer\Doctory\app\lib\core\theme\` and `core\widgets\` (Flutter), plus section 12 of `D:\freelancer\Doctory\spec.md` |
| Web tokens | [design/tokens.css](design/tokens.css): every colour, font, size and motion value as CSS variables |
| Mobile tokens | Doctory's `app_theme.dart` and `motion.dart`, copied as described in section 14 |

---

## 1. What is reused and what changes

| Reused exactly as in Doctory | Adapted for Makhazin |
| --- | --- |
| Pine and mint palette: light, dark, and the graphite desktop-dark scheme | **Logo:** the el3yada mark (ع with a plus) is not reused. Makhazin gets its own mark built the same way (section 12). |
| Alexandria on touch devices; Segoe UI with the Fluent 2 type ramp on desktop | **Meaning colours:** examination blue, consultation green and allergy red become **info**, **success** and **danger**, with the same values (section 3). |
| Queue-ticket language: ticket cards with a perforated tear line, and the ticket-stub side menu | **Digits:** Doctory always shows Western digits. Makhazin follows its own SPEC §14: Arabic or Hindi digits, chosen per user. |
| Phone bottom bar with icons only and the logo raised in the middle; tablet rail; desktop side menu | **Calendar:** Gregorian, with Hijri display for Saudi companies (SPEC §14). |
| Motion tokens, curves, transitions, stagger, skeletons, pressed feedback, reduced motion | **Floating plus signs** on the brand backdrop: removed. They are medical. Once the Makhazin mark exists, they are replaced by its accent shape. |
| One Back button, always in the same place | **New ERP components** in the same language: data grid, document page, POS, dashboard (section 10). |

---

## 2. Principles (from Doctory, unchanged)

1. **Colour comes only from tokens.**
   - No component types a colour.
   - Light and dark both come from one set of named tokens.
2. **Text contrast meets WCAG AA (4.5:1)** in every theme. Each token pair is chosen for this.
3. **Colour never works alone.** A status, badge or dot always comes with a label, a count or an icon.
4. **Motion explains something:** where content came from, what changed, or that a tap registered. A screen is not finished until its motion is.
5. **One signature moment per screen, at most.**
6. **Compact sizes**, like Facebook and LinkedIn on phones, and Microsoft Teams (Fluent 2) on desktop.
7. **Arabic first:**
   - Everything mirrors in RTL: layout, arrows, chevrons, steppers and transitions.
   - Text uses no letter spacing, because it breaks Arabic joins.

---

## 3. Colour

### 3.1 Brand palette

| Name | Hex | Use |
| --- | --- | --- |
| Pine | `#0F4C45` | Primary brand colour: buttons, selection, nav bar (light), the one hero ticket per screen |
| Mint | `#7CE0C3` | Accent on pine: the selected nav item, live dots, progress. It is the primary colour in dark mode. |
| Mint ground | `#E6F2EC` | Light page background, behind white cards |
| Coral | `#FF6B5A` | Small "new" and attention marks only. Never used for text on white. |
| Ink | `#12312C` | Main text on light surfaces |
| Brand accent | `#2BB594` | The logo's accent shape and the glow on the brand backdrop |

### 3.2 Schemes

There are three schemes. All values are in [design/tokens.css](design/tokens.css), which mirrors Doctory's `AppTheme.lightScheme`, `darkScheme` and `desktopDarkScheme`.

| Role | Light | Dark (touch) | Dark (desktop, graphite) |
| --- | --- | --- | --- |
| primary / on-primary | `#0F4C45` / `#FFFFFF` | `#7CE0C3` / `#06231C` | `#7CE0C3` / `#06231C` |
| primary-container / on | `#CFE7DF` / `#0A3530` | `#12403A` / `#BFF0E1` | `#1C3631` / `#BFF0E1` |
| secondary / on | `#1F7A6C` / `#FFFFFF` | `#8FD5C4` / `#06231C` | same as dark |
| secondary-container / on | `#7CE0C3` / `#06231C` | `#1F4A43` / `#C5EDE3` | `#234640` / `#C5EDE3` |
| tertiary / on | `#B0402F` / `#FFFFFF` | `#FF9A8C` / `#4A100A` | same as dark |
| error / on | `#BA1A1A` / `#FFFFFF` | `#FFB4AB` / `#690005` | same as dark |
| surface (page) | `#E6F2EC` | `#0B1F1C` | `#141817` |
| on-surface / variant | `#12312C` / `#4C6964` | `#E3F1EC` / `#A5C4BC` | `#E7ECEA` / `#A6B0AD` |
| surface-container lowest → highest | `#FFFFFF` `#FFFFFF` `#F4FAF7` `#DCEBE4` `#D2E4DC` | `#071613` `#102824` `#132E2A` `#1A3833` `#22423C` | `#101413` `#1C2120` `#202625` `#272D2C` `#2F3634` |
| outline / outline-variant | `#6F8C86` / `#C9DED5` | `#6E8F88` / `#2C4B45` | `#7E8A87` / `#323A38` |
| nav bar / on nav bar | `#0F4C45` / `#BFE3D8` | `#22423C` / `#A5C4BC` | `#0E2D28` / `#AFCCC4` |
| nav indicator / on | `#7CE0C3` / `#0F4C45` | same | same |

**Desktop dark is graphite on purpose:** green then marks only what matters — the menu, the selection and the main action.

### 3.3 Meaning colours, mapped to Makhazin

Doctory's meaning colours keep their values under new names.

| Token | Doctory meaning | Light (bg / text) | Dark (bg / text) |
| --- | --- | --- | --- |
| `info` | Examination (blue) | `#D6E4FF` / `#0B3D91` | `#1E3A66` / `#D6E4FF` |
| `success` | Consultation (green) | `#D3F2E1` / `#0B5A33` | `#15452E` / `#C2EDD5` |
| `danger` | Allergy (red) | `#FFDAD6` / `#8C1D18` | `#5C1712` / `#FFDAD6` |
| `attention` | Unread / new dot | `#FF6B5A` | `#FF8A7D` |
| warning | (Doctory's "pending") | the `tertiary` family | the `tertiary` family |

### 3.4 Status colours

**Document lifecycle.** These use an outlined status chip (section 9), coloured exactly like Doctory's appointment statuses.

| Status | Colour | Doctory equivalent |
| --- | --- | --- |
| Draft | `outline` | Completed |
| Pending approval | `tertiary` | Pending |
| Approved | `secondary` | Checked in |
| Posted | `primary` | Confirmed |
| Cancelled / Rejected | `error` | Cancelled |

**Other statuses.** These use a filled meaning badge.

| Area | Status → token |
| --- | --- |
| E-invoice (P44/P45) | Not sent → `outline` chip · Submitted → `secondary` chip · Accepted → `success` · Rejected → `danger` · Cancelled → `outline` chip |
| Payment | Unpaid → `outline` · Partly paid → `tertiary` · Paid → `success` · Overdue → `danger` |
| Stock | In stock → `success` · Below minimum → `danger` · Near expiry → `tertiary` · Expired → `danger` · In transit → `info` |
| Cheque | In safe → `info` · Deposited → `secondary` · Collected → `success` · Bounced → `danger` |
| Sync (POS, mobile) | Offline → `attention` dot plus a label, for example "Offline · 12 sales waiting" |

---

## 4. Typography

### 4.1 Fonts

| Context | Font |
| --- | --- |
| Touch (phones, tablets, touch screens, the Flutter app) | **Alexandria** 400 / 500 / 600 / 700, SIL OFL. Self-hosted, so the offline PWA keeps it. |
| Desktop (mouse) | **Segoe UI**, the system font, as in Teams and Doctory desktop. Elsewhere it falls back to the system UI font. |
| Printed documents (PDF invoices, receipts) | **Noto Sans Arabic** for Arabic text, as in Doctory's prescription PDFs |

### 4.2 Type ramps

| Style | Touch (Alexandria) | Desktop (Segoe UI, Fluent 2) |
| --- | --- | --- |
| display L / M / S | 44 / 36 / 30 · 600 | 40 / 32 / 28 · 600 |
| headline L / M / S | 26 / 23 / **20** · 600 (screen titles) | 28 / 24 / 20 · 600 |
| title L / M / S | 18 · 600 / 15 · 500 / 13.5 · 500 | 18 / 15 / 14 · 600 |
| body L / M / S | **15** / 13.5 / 12 · 400 | 15 / **14** / 12 · 400 |
| label L / M / S | 13.5 / 12 / 11 · 500 | 14 · 600 / 12 · 600 / 11 · 400 |
| button | 14 · 600 | 14 · 600 |
| top-bar title | 18 · 600, line height 1.3 | 18 · 600 |

### 4.3 Text rules

- **Weights:** semibold (600) for headings, titles and buttons only. Body text stays regular.
- **Numbers always read LTR:** phone numbers, amounts, numeric dates, document numbers and codes, even inside Arabic text. On the web, wrap them in `<bdi dir="ltr">`.
- **Numeric columns:** tabular figures, aligned to the end side.
- **Currency:**
  - Arabic: «1,250.00 ج.م» and «1,250.00 ر.س».
  - English: "EGP 1,250.00" and "SAR 1,250.00".
- **Text people type** (names, notes, item descriptions) takes its direction from its first strong character: `dir="auto"` on the web, as Doctory does in Flutter.

---

## 5. Shape and size

| Element | Touch | Desktop |
| --- | --- | --- |
| Button (filled, outlined) | 44px pill, 14px semibold, 20px side padding, 18px icon; outlined border is 1.2px primary | 32px tall, 6px radius, 12px padding, 16px icon; outlined border is `outline` |
| Text button | 40px tall | 32px tall |
| Icon button | 48px touch target | 32px square, 20px icon, 6px radius |
| Field | 14px radius, 14×16 padding, filled with `surface-container-lowest`; border 1.2px `outline`, or 2px `primary` when focused | About 36px tall, 6px radius, 10×12 padding |
| Card | 18px radius, no shadow, `surface-container-low` | 10px radius, hairline `outline-variant` border |
| Ticket card | 20px radius | 20px radius |
| Dialog | 28px radius | 12px radius |
| Bottom sheet | 28px top corners | — |
| Menu / popup | 16px radius | 8px radius, 8px vertical padding |
| Snackbar | floating, 16px radius, `inverse-surface` | 8px radius |
| Tooltip | 10px radius, `inverse-surface`, 12px text | 6px radius, appears after 400 ms |
| Chip | pill, no border | pill, hairline `outline-variant`, 13px text |
| FAB | 18px radius, primary, elevation 2 | — |
| Scrollbar | system | 6px thick, 3px radius, `on-surface-variant` at 35% |
| Minimum touch target | 48px | — |
| Menu tile (settings and More lists) | 60px rows | compact list rows |

---

## 6. Surfaces and elevation

Everything is **flat**: cards have no shadow. Only these elements cast one:

| Element | Shadow |
| --- | --- |
| Phone bottom bar | black 12%, blur 20, y −4 |
| Desktop side menu | elevation 4, pine at 30% |
| Back button | shadow at 6%, blur 12, y 4 |
| Bottom-bar logo disc | nav bar at 28%, blur 12, y 4. When selected: a mint glow at 75%, blur 22. |

**Raised surfaces** (menus, dialogs and sheets) use `surface-container-lowest`. In desktop dark they use the lighter `surface-container-high` instead.

**Desktop page structure** (as in Teams):

| Layer | Colour | Shape |
| --- | --- | --- |
| App background | `surface` | — |
| Canvas: the rounded surface every page sits on | `surface-container-lowest` (light) or `surface-container-low` (dark) | 12px radius, hairline `outline-variant` border, 12px gutter at the end and the bottom |
| Panel: groups content on the canvas (toolbar, filter bar, board column) | `#F0F7F4` (light) or `surface-container-high` (dark) | 10px radius |
| Desktop card | one step above the canvas | hairline border |

---

## 7. Layout and navigation

### 7.1 Breakpoints

Layout follows the width. Density (section 13.1) follows the pointer.

| Width | Navigation |
| --- | --- |
| Under 600px (phone) | Bottom bar, one screen at a time |
| 600–1023px (tablet) | Navigation rail |
| 1024px and up (desktop) | Ticket-stub side menu, page canvas, and master-detail layouts |

### 7.2 Phone bottom bar

A custom component, not a stock navigation bar.

- **Bar:** full width, 64px tall, 26px top corners. It uses the nav-bar colour (pine in light) and reaches behind the system gesture area.
- **Icons only, no text labels.** Each label is the icon's tooltip and what screen readers hear.
- **Logo disc:** the logo sits in the middle in a 62px white disc. The disc rises 22px above the bar and has a 5px page-coloured border, so it looks cut into the bar.
  - It opens the dashboard (the home screen for roles without one).
  - It glows mint and grows to 1.06× while that screen is open.
  - The other items split evenly on both sides of it.
- **Selected icon:** switches from outline to filled, turns mint with a soft glow, and bounces a little (`spring-bouncy`). Nothing behind it changes: no pill and no highlight.
- **Feedback:** icons scale to 0.85 when pressed; the logo to 0.9. A tap gives a light haptic.
- **Badges:** coral, with a 2px ring in the bar colour. They pop in on a spring. A count above 99 shows "99+".
- **Hiding:** the bar hides while the keyboard is open, and slides away when scrolling down; it returns on scroll up.
- **Arabic:** the item order and the slide direction mirror.

**Suggested items per role.** The final lists are set in each module's phase.

| Role | Start side | Centre | End side |
| --- | --- | --- | --- |
| General manager | Sales, Purchases | Dashboard | Inventory, More |
| Storekeeper (P19) | Receive, Transfers | Dashboard | Counts, More |
| Sales rep (P19) | Customers, Orders | Dashboard | Collections, More |
| Cashier | — (POS is a full screen with no bottom bar) | | |

### 7.3 Tablet rail

- 96px wide, with 72px slots, a 4px gap and an 8px margin.
- Labels shown under the icons.
- The same sliding mint indicator (36px radius), filled-icon bounce and badges as the bottom bar.

### 7.4 Desktop side menu: the ticket stub

- **Shape:** a pine panel, 264px wide, that floats 12px from the window edges.
  - Outer corners have a 26px radius; inner corners 6px.
  - A perforated tear line runs 14px in from the inner edge (dashes 6px long, 5px gap, 1.5px thick, `on-nav-bar` at 32%).
  - A 9px half-circle notch sits where the tear line meets the top and the bottom.
- **Header** (`SideMenuBrand`):
  - the mark in a 52px disc (white at 7%, with a white 12% ring);
  - the product name in white (title L);
  - the current **company · branch** as a subtitle in mint.
- **Items:**
  - 44px rows with a 2px gap.
  - 22px icon, label in body M: 500 when idle and 600 when selected.
  - On hover: a white 8% tint, and the label turns white.
- **Groups:** separated by a 19px gap with a short dashed rule. For example:
  - Dashboard
  - Sales · Purchases · Inventory · POS
  - Accounting · Treasury · Tax
  - Reports
  - Settings
- **Selection:**
  - The selected item sits on a mint pill.
  - A 5.5px "punched hole" in the tear line, with a 2px mint ring, marks its row.
  - Pill and hole slide together to a new item on `spring`; with reduced motion they crossfade.
- **Footer** (`SideMenuAccount`): a 40px mint avatar with the user's initial, the name and the role, plus Profile and Log out.

### 7.5 Desktop page header and Back

- **Page header:** 48px tall, above the canvas and level with the top of the side menu.
  - Back sits at the start. It is a pill: a filled disc with the arrow, followed by the name of the section it returns to.
  - Trailing controls sit at the end: the **branch picker** (for users with more than one branch), quick settings, and notifications.
- **One Back button everywhere:**
  - A round white button with a rounded arrow that mirrors in Arabic.
  - Always at the start of the top bar.
  - It does what system Back does, so unsaved changes are still guarded.
  - Menu roots show the app's mark there instead.
- **Top bars:** flat, the same colour as the page (including when content scrolls under them), with the title aligned to the start.

---

## 8. Motion

All values are tokens: `motion.dart` in Flutter and `--mk-*` variables in [design/tokens.css](design/tokens.css). Never type a duration or curve inline.

| Token | Value | Use |
| --- | --- | --- |
| fast | 150 ms | Presses, toggles |
| normal | 250 ms | State changes, navigation bar |
| slow | 400 ms | Screen entrances, signature moments |
| exits | 100 / 160 / 260 ms | About 65% of the matching entrance |
| press | 100 ms | Pressed feedback lands within 100 ms |
| stagger | 40 ms step, first 8 items only | Lists and grids |
| loader delay | 300 ms | Faster actions show no loader |
| entrance distance | 12px | Content rises this far as it fades in |
| enter curve | `cubic-bezier(0.05, 0.7, 0.1, 1)` | Arrivals (decelerate) |
| exit curve | `cubic-bezier(0.3, 0, 0.8, 0.15)` | Exits (accelerate) |
| standard curve | `cubic-bezier(0.2, 0, 0, 1)` on the web (Flutter: `easeInOutCubicEmphasized`) | Moves between two places |
| spring | bounce 0.25 (about 2% overshoot) | Nav indicator, presses |
| spring bouncy | bounce 0.5 (about 17% overshoot) | Badges, selected icon, logo accent |

On the web, the springs are `linear()` easings sampled from Doctory's `SpringCurve`.

**Rules**

- **Entrances:** every screen enters with a short fade and a 12px rise. List and grid items stagger.
- **State changes:** loading, content, empty and error **crossfade**; they never snap.
- **Pressed feedback:** custom surfaces scale to 0.97 (cards) or lower (nav items). Material controls use a ripple.
- **Loading:** lists and cards show skeletons shaped like the content, never a centred spinner. Spinners appear only inside buttons.
- **Screen transitions:**
  - Forward and back use a horizontal shared axis, mirrored in Arabic.
  - Opening an item from a list uses a container transform where it fits.
  - Tabs use fade-through.
- **Reduced motion** (`prefers-reduced-motion`, or Flutter's `disableAnimations`):
  - entrances and decoration become a plain fade or nothing;
  - presses dim instead of scaling;
  - state changes still crossfade.
- **Performance and input:**
  - Animate only transform and opacity.
  - Animations never block input; a tap or swipe finishes them at once.
  - Hold 60 fps on a mid-range phone.

**One signature moment per screen.** Examples for Makhazin:

| Screen | Signature moment |
| --- | --- |
| Splash and login | The mark draws itself on the brand backdrop, then rises into the header while a white sheet springs up with the form. Sign in morphs into a spinner, then a check. Wrong credentials shake the form once. |
| Dashboard | The KPI counters roll to their values. |
| Posting a document | The status chip steps to Posted, and a short check plays (1.5 s at most). |
| POS | Each scanned line slides into the receipt ticket. The total rolls. Payment ends with the check. |
| Live counts (P10) | Counted quantities roll; a variance line pulses once. |

---

## 9. Shared components (ported from Doctory)

| Component | Behaviour |
| --- | --- |
| **TicketCard** | The design's signature. A top part, a 20px perforated tear line (dashes 6/5, 1.5px; 10px notches in the page colour), and a stub below it. Radius 20. **Pine for the one hero ticket on a screen**, plain card colour elsewhere. |
| **StatusChip** | Outlined pill: 1px border and label-M text, both in the status colour, padding 10×3 (section 3.4). |
| **ChangeChip** (KPIs) | An arrow icon (14px) plus the % in bold (700). `primary` when the change is better, `error` when worse, `on-surface-variant` when there is no change. "Better" depends on the metric: higher expenses are worse. |
| **Pressable** | Scales to 0.97 within 100 ms and springs back. It is a button for screen readers and keyboard users, with a 2px `primary` focus ring (mint on pine surfaces). |
| **SubmitButton** | The label morphs into a spinner while the action runs, then into a check. It keeps its size. Actions under 300 ms skip the spinner. |
| **SaveBar** | "3 changes not saved · Discard · Save". Slides up from the bottom while there are unsaved changes, sits above the bottom bar, and shakes once when a save fails. |
| **StateSwitcher** | Crossfades between loading, content, empty and error. A refresh keeps the content on screen. |
| **Skeleton** | Placeholders shaped like the content (`skeleton`, with a `skeleton-highlight` sweep). Still with reduced motion. |
| **EmptyState** | Illustration (a ticket on a mint disc, drawn from theme colours and mirrored in Arabic), title, message and the action that fills the list. Never plain text alone. |
| **StatusLayout** | Full-screen status pages (no access, subscription suspended, and so on): icon, title, message, then the actions. Centred, at most 480px wide. |
| **Badges** | Coral count or dot with a 2px ring. Pops in on a spring. |
| **Chart card** | Title, optional subtitle and legend, the chart, and an empty state when there is no data. Tapping it opens the detail. |

**Chart colours** (Doctory's `ChartColors`), all from the theme:

| Chart element | Colour |
| --- | --- |
| Two main series | `info` and `success` |
| Previous period | dashed `outline` |
| Grid | `outline-variant` |
| Labels | `on-surface-variant` |
| Highlight | `primary` |
| Warning | `error` |

---

## 10. Makhazin components in the same language

### 10.1 Data grid (lists and reports)

- **Placement:** lives on the canvas. A **panel** toolbar sits above it: search, filters, saved filters, group-by, export, and column picker.
- **Header row:** panel colour, label-M text in `on-surface-variant`.
- **Rows:** 40px on desktop and 52px on touch. Row dividers are hairline `outline-variant`.
- **Row states:**
  - hover: `on-surface` at 8%;
  - selected: `primary-container`;
  - keyboard focus: a 2px `primary` ring.
- **Cells:**
  - Numeric columns are end-aligned, tabular, and LTR-isolated.
  - The status column uses `StatusChip`.
  - The first column can be frozen.
- **States:** loading shows skeleton rows. An empty list shows `EmptyState` with its action.
- **Phones:** each row becomes a card (18px radius) with the key fields and the status chip. Tapping it opens the document with a container transform.

### 10.2 Document page

Used by invoices, orders, receipts and vouchers.

- **Header:** the page header with Back (for example "← Sales invoices") and the actions at the end. Actions change with the status: Save, Submit, Approve, Post, Print, Cancel.
- **Title row:**
  - the document number in headline S (LTR);
  - a `StatusChip`;
  - a lifecycle stepper: Draft → Pending approval → Approved → Posted. It mirrors in Arabic.
- **Smart buttons:** outlined chips with counts, for example "Deliveries 2" or "Payments 1". They open the linked documents.
- **Body:**
  - a header-fields card;
  - the lines grid;
  - the **totals as a pine TicketCard** — the hero of the screen — with the grand total in the stub.
- **Chatter** (desktop): a panel on the end side with the timeline of comments, attachments and status changes. On phones it is a tab.
- **Editing:** a draft shows the `SaveBar` while it has changes. A posted document is read-only, and its edit actions are replaced by Cancel (reversal).

### 10.3 POS

- **Density:** always touch, so 44px+ targets.
- **Layout:**
  - Items: a grid of pressable cards.
  - Cart: the **receipt ticket**. Lines above the perforation; subtotal, tax and **total** on the pine stub.
  - Pay: a large filled button.
- **Indicators:** shift status and an offline indicator (an `attention` dot plus a label) in the top bar.
- **Keyboard:** barcode input stays focused. Shortcuts are shown in tooltips.

### 10.4 Dashboards (P14)

- **Hero ticket:** one pine ticket for the role's key figure. For example, today's sales, with invoice count and margin in the stub.
- **KPI tiles:** cards with a `ChangeChip`. Chart cards below them.
- **Drill-down:** every figure opens its report, and then the source document (a chevron on the card).

---

## 11. Localization and accessibility

- **Languages:** Arabic (RTL) and English (LTR). Switching takes effect immediately and flips the whole layout. Default: the device language if it is Arabic or English, otherwise Arabic.
- **Translations:** no hard-coded strings. A missing key in either language fails the build.
- **Contrast:** all text pairs meet 4.5:1, in both themes.
- **Touch:** targets are at least 48px, and text scales with the system font size.
- **Screen readers:** icons-only navigation still has labels for screen readers; badges announce their meaning, for example "Approvals, 3 waiting".
- **Keyboard:** full keyboard use on data-entry screens (SPEC §14), with a visible focus ring on everything focusable.

---

## 12. Brand

- **Logo:** Makhazin needs its own mark. The final name is still open (PHASES.md D15). Keep el3yada's construction:
  - one Arabic letter drawn in code, in `primary`, with one accent shape in `brand-accent`;
  - an animated "write-on" with a glowing pen tip, the accent popping in on `spring-bouncy`, and a gentle pulse while it stays on screen (once on hover on desktop).
  - Until the mark exists, use a text wordmark.
- **Brand backdrop** (splash, login, language choice):
  - a pine gradient: `#15604F → #0F4C45 → #0A3732` in light, `#0F3A35 → #0B2622 → #061412` in dark;
  - soft mint and teal lights drifting on an 18 s loop;
  - text in white or mint, both 4.5:1 on pine;
  - still with reduced motion.
- **Splash:** native splash `#0F4C45` (dark `#0B2622`) with the white logo, matching the backdrop so there is no flash.
- **App icon** background: `#104D47`.

---

## 13. Web implementation (Angular) — set up in P0

### 13.1 Theme and density

- Import [design/tokens.css](design/tokens.css) globally.
- The app sets these on `<html>`:
  - `data-theme` = `light` or `dark`: from the user's choice (Light, Dark, System — the default). With System, it follows `prefers-color-scheme` live.
  - `data-density` = `desktop` when `(pointer: fine)`, otherwise `touch`. It updates live.
  - `dir` and `lang`, from the language.
- The choice of theme and language is saved on the device (so it applies before sign-in) and on the user profile.

### 13.2 Components: our own kit, no third-party UI library

Decided on 2026-11-22. PrimeNG 22 needs a PrimeUI licence key, either paid or a Community key renewed every year. We want the design to be Makhazin's own, so the web app uses no styled UI library.

- **Where the components live:** `src/frontend/src/app/shared/ui/`, with the `mk-` selector prefix.
  - They are styled only with the `--mk-*` tokens.
- **Behaviour comes from Angular CDK** (`@angular/cdk`, MIT licence, from the Angular team, no styles):
  - Overlay and Dialog, Menu and Listbox;
  - A11y: focus trap, focus monitor, live announcer, key managers;
  - Bidi, virtual scroll, drag and drop, clipboard and layout breakpoints.
- **Charts** (dashboards, from P5): Chart.js (MIT) behind our own chart card, using the chart colours from section 9.
- **Icons:** an open-licence icon set, self-hosted.
- **The kit includes:**
  - **Controls:**
    - button and icon button;
    - text, textarea, number and decimal (follows the digit setting, LTR-isolated);
    - password and OTP;
    - checkbox, radio group, switch;
    - select (filterable, async, virtualised), multiselect and autocomplete;
    - date and date-range picker (Gregorian, with a Hijri line when the tenant asks for it; a bottom sheet on touch).
  - **Overlays:** dialog, drawer and bottom sheet, confirm, menu and context menu, popover, tooltip, toast.
  - **Layout and status:** tabs, accordion, stepper, tag and chip, badge, skeleton, spinner, progress bar, file drop zone.
  - **Data grid:**
    - sort; column resize, reorder and hide; sticky header and first column;
    - selection; group rows with subtotals;
    - row actions; empty, loading and error states;
    - paging or virtual scroll;
    - keyboard navigation between cells;
    - a card list on touch.
  - **Built ourselves, as before:** bottom bar, rail, ticket-stub side menu, page header and Back, TicketCard, StatusChip, ChangeChip, SaveBar, SubmitButton, EmptyState, StatusLayout, brand backdrop and the logo mark.
- **Every component meets these rules:**
  - Keyboard and ARIA follow the WAI-ARIA Authoring Practices pattern for that widget.
  - Logical CSS properties, so RTL and LTR both work.
  - Light and dark.
  - Touch and desktop density.
  - Motion tokens, with reduced motion respected.
  - Works with Angular forms.
  - Has unit tests.
  - Appears in the dev gallery at `/dev/ui`.

### 13.3 Fonts, motion and tests

- **Fonts:** self-host Alexandria (woff2, weights 400–700) with its OFL licence. Desktop uses the Segoe UI stack from the tokens.
- **Page transitions:** Angular router view transitions, with `::view-transition-*` styled as a horizontal shared axis (mirrored under `[dir="rtl"]`) and fade-through for tabs. Reduced motion uses a fade.
- **Visual tests:** Playwright screenshots of the main screens in Arabic/English × light/dark × touch/desktop.

---

## 14. Mobile implementation (Flutter) — set up in P19

### 14.1 What to copy from Doctory

Use the same Flutter and package versions as Doctory.

| Copy from `D:\freelancer\Doctory\app\lib\` | Notes |
| --- | --- |
| `core/theme/app_theme.dart`, `motion.dart`, `page_transitions.dart` | Rename `El3yadaColors` → `MakhazinColors` and `el3yadaColors` → `makhazinColors`. Rename `examination` / `consultation` / `allergy` → `info` / `success` / `danger`, keeping their values. The desktop schemes are only needed for tablets in landscape with a mouse; the phone app uses `light()` and `dark()`. |
| `core/widgets/navigation/*` | Bottom bar, rail, nav item and badges, sliding indicator, Back button, page header, side menu |
| `core/widgets/` | `pressable`, `submit_button`, `save_bar`, `state_switcher`, `skeleton_loading`, `staggered_entrance`, `empty_state`, `status_layout`, `success_check`, `shake_on_error`, `motion_size`, `container_transform`, `brand_backdrop` (remove the plus signs) |
| `TicketCard` and `TicketPerforation` from `features/clinic_admin/presentation/widgets/clinic_admin_widgets.dart` | Move them into `core/widgets/` |
| `ChartColors` from `features/analytics/presentation/chart_parts.dart` | Uses `info` and `success` after the rename |
| `assets/fonts/` (Alexandria and Noto Sans Arabic, with their OFL files) and the `fonts:` block of `pubspec.yaml` | Same weights |

### 14.2 What to replace

| Replace | With |
| --- | --- |
| `AppLogoMark` | The Makhazin mark (section 12) |
| Splash and launcher icon images | Makhazin's |
| Splash and launcher colours | Keep `#0F4C45` / `#0B2622` (splash) and `#104D47` (icon) |

### 14.3 Tests

Golden tests of the main screens in Arabic/English × light/dark, as in Doctory.

---

## 15. Checklist for every screen

- [ ] Colours, fonts, sizes and motion come only from tokens.
- [ ] Works in Arabic/English × light/dark, and on touch and desktop.
- [ ] Has an entrance; state changes crossfade; pressed feedback is visible.
- [ ] Has at most one signature moment, and at most one pine hero ticket.
- [ ] Loading uses skeletons; the empty state has an action; errors have a retry.
- [ ] Back sits in the standard place; no screen adds its own.
- [ ] Numbers are LTR-isolated; digits follow the user's setting.
- [ ] Reduced motion is respected; contrast passes AA.
