# ADR 0005 — PDF and Excel libraries

- Status: Accepted (2026-11-22). Licence decision added on 2026-11-24 (with decision D2, [ADR 0002](0002-hosting-and-ci.md)).

## Decision

| Need | Library | Licence |
| --- | --- | --- |
| PDF (printed documents, list exports, labels, receipts) | QuestPDF **2026.9.2** | **Community** (QuestPDF License **v3.0, effective 6 July 2026**), set once at start-up from `Pdf:License` |
| Excel (import templates, imports, exports, error reports) | ClosedXML | MIT |
| Arabic in PDFs | Noto Sans Arabic, with Alexandria for Latin, embedded in the Workspace module | SIL OFL (licence files next to the fonts) |

- QuestPDF shapes Arabic text and lays pages out right to left (`ContentFromRightToLeft`).
- Tests cover A4, A5 and 80mm thermal output.
- Fonts are bundled and system fonts are off, so PDFs look the same on Windows and in the Linux container.

## The QuestPDF licence

### Which licence, and why we qualify

- The licence bundled with a version governs that version: 2026.5.0 and older carry the legacy "Community MIT" text, 2026.6.x carries v2.0, **2026.7.0 and later carry v3.0** ([2026.9.2 licence](https://www.nuget.org/packages/QuestPDF/2026.9.2/license)). Pinning an older version brings no advantage.
- **Community ($0)** covers organisations with **annual gross revenue under USD 1M in the last completed fiscal year, consolidated across the entities under common control**; in the first fiscal year, a good-faith annualised estimate. Non-USD revenue converts at a central-bank average rate. Public-sector bodies and publicly traded companies are excluded at any revenue ([licence guide](https://www.questpdf.com/license/guide.html)).
- **Whose revenue counts:** the entity that owns or controls the application or receives its main business benefit. For Makhazin that is the company that runs Makhazin. **Tenants are end users**: their revenue does not count, however large. Exception: a deployment owned by a client (a dedicated or on-premise install the client owns) follows that client's eligibility.
- **Deployment**: no per-server, per-tenant or per-document fee; SaaS is allowed on every tier. We may not offer a competing general-purpose PDF library or service ([Community licence](https://www.questpdf.com/license/community.html)).
- **No key, no online check**: eligibility is self-certified. QuestPDF may ask for written confirmation at most once every 12 months.
- **Paid tiers** ([pricing](https://www.questpdf.com/pricing.html)), both per company with unlimited developers, perpetual for every version released during the paid 12-month update term:
  - **Professional, $1,999 a year** (+ tax): one legal entity;
  - **Enterprise, $4,999 a year** (+ tax): also the affiliates under more than 50% control, and support terms.
- Crossing the threshold opens a **90-day transition** from the end of the fiscal period in which it was exceeded (or the date of a merger or acquisition). Nothing is charged retroactively.

### Yearly self-certification record

Kept here, once a year, after each fiscal year closes (and on any trigger below). The licensed legal entity is the company that owns and runs Makhazin.

| Fiscal year | Licensed entity | Consolidated gross revenue (local currency) | FX rate to USD (central-bank average, source) | Revenue in USD | Under USD 1M? | Recorded on, by |
| --- | --- | --- | --- | --- | --- | --- |
| 2026 (first year: annualised estimate) | *(legal name)* | | | | | |

### Upgrade triggers

| Trigger | Action |
| --- | --- |
| Consolidated gross revenue **≥ USD 1M** in a completed fiscal year | Buy **Professional** ($1,999 a year) **within 90 days** of that fiscal year's end |
| The company is **acquired** or **listed** on an exchange | Buy within 90 days of the event (Enterprise if the group has affiliates) |
| A **second legal entity** of the group has developers working on Makhazin | **Enterprise**, or one Professional per entity |
| A **public-sector or listed client will own a dedicated deployment** | That deployment needs its own (the client's) licence |

### How to switch

No code change: set the configuration and restart.

- On a stamp: the app setting `Pdf__License=Professional` (or `Enterprise`); locally `"Pdf": { "License": "Professional" }`.
- `PdfLicensing` (Workspace) is the only place that sets `QuestPDF.Settings.License`: it reads `Pdf:License` (`Community` | `Professional` | `Enterprise`, default `Community`) when the module registers, **refuses any other value at start-up** with a clear message, and the start-up log states the licence in force once. Printing, exports, labels and receipts all render under it.

### Alternatives considered

| Option | Verdict |
| --- | --- |
| **HTML → PDF through Chromium** (Playwright, PuppeteerSharp; MIT) | Excellent Arabic shaping, but every server must run a headless Chromium: heavier images, more memory per render, a browser to patch |
| **SkiaSharp + HarfBuzz** (MIT) | Shapes a single text run only: no bidi, line breaking or layout; we would rebuild QuestPDF |
| **Typst** (Apache-2.0) | A separate Rust process, and templates in a new language |
| **PDFsharp / MigraDoc** | **Rejected**: no Arabic letter joining and no right-to-left layout |

Keeping QuestPDF on Community at 2026.9.2 costs nothing today and the upgrade path is a configuration change.

## Consequences

- Before go-live (P18) and then every year, fill the self-certification record above; check the triggers whenever the company's structure or revenue changes.
- Fonts are bundled, so PDFs never depend on installed fonts; the container installs only `libfontconfig1` for QuestPDF's Skia library ([ADR 0002](0002-hosting-and-ci.md) §4).
