# ADR 0005 — PDF and Excel libraries

- Status: Accepted (2026-11-22)

## Decision

| Need | Library | Licence |
| --- | --- | --- |
| PDF (printed documents, list exports) | QuestPDF | Community licence, set in code (`PdfFonts.EnsureRegistered`) |
| Excel (import templates, imports, exports, error reports) | ClosedXML | MIT |
| Arabic in PDFs | Noto Sans Arabic, with Alexandria for Latin, embedded in the Workspace module | SIL OFL (licence files next to the fonts) |

- QuestPDF shapes Arabic text and lays pages out right to left (`ContentFromRightToLeft`).
- Tests cover A4, A5 and 80mm thermal output.

## Consequences

- **The QuestPDF Community licence is free only while the company's annual gross revenue is under USD 1M.** Above that, a Professional licence must be bought. Before go-live (P18), check the company's revenue against this limit.
- Fonts are bundled, so PDFs look the same on Windows and Linux hosts and never depend on installed fonts.
