# ADR 0009 — Tax engine: effective-dated codes, one calculator with each authority's rounding, and a register that reconciles with the tax accounts

- Status: Accepted (2026-11-23)
- Phase: P8 in [PHASES.md](../../PHASES.md)

## Context

Every sales, purchase and POS document of P11–P13 carries tax, and both target countries mandate e-invoicing (SPEC §10). The authorities recompute every e-invoice, so a total that is one piaster or halala off is a rejected document. Tax rates change by law and must never live in code (rule R9). The VAT return is the accountant's monthly deliverable: it must come from the documents and agree with the general ledger. P8 builds all of this before any sales or purchase document exists, so P7's expenses are the first taxed documents and everything else is a contract for the phases that follow.

## Decision

### 1. The module

- **Module** `Tax`, tenant schema `tax`, module key `tax`, permissions `tax.codes`, `tax.categories`, `tax.setup`, `tax.register`, `tax.reports` and `sensitive.overrideLineTax`. The Accountant gets all of them by default; purchasing officers and sales reps see codes and categories.
- **It is in every seeded plan** (SPEC §12: the core, §4–§8 and §10, is shared by every package).
- **The screens follow the plan; the contract does not.** `ITaxEngine`, `ITaxLedger` and the other contracts work when the module is switched off, like the posting engine: a taxed document must post whatever the plan. The calculation, rates, readiness and calculation endpoints are `[TenantMember]` for the same reason (sales reps and cashiers type taxed documents).
- **Master data** (codes, rates, categories, company settings, partner tax profiles, unit codes) are temporal tables with audit; codes and categories have the recycle bin and custom fields. The register is append-only (trigger and save guard).

### 2. Codes, rates, categories and resolution

- **A tax code belongs to a country** (tenant-wide, like partners and items): VAT, zero-rated, exempt, out of scope, table tax, withholding or another tax. It holds:
  - the posting purposes on sales and on purchases (`outputVat`/`inputVat`, `tableTax`, `withholdingTaxReceivable`/`withholdingTaxPayable`); the account comes from the company's posting setup, by item group and partner group. A null purchase purpose means the tax is not recoverable and stays in the line's cost (the Egyptian table tax on purchases);
  - the authority codes: ETA tax type and subtype (T1/V009, T2/Tbl01, T4/W004…), ZATCA category (S, Z, E, O) and exemption reason (VATEX-SA-…);
  - **the configurable base**: a calculation order, *compound base* (the base adds the earlier taxes marked *included in later bases* and the line's value difference) and *included in later bases*. ETA's T1 (VAT on net + table tax + taxable fees) and T2 (table tax on net + T3 + fees) are just configurations.
- **Rates are effective-dated rows** (R9). A new rate closes the open period the day before. Once a posted document used a code, a new rate must start after the last such document (`TAX_RATE_PAST_DATED`), the periods it used never change (`TAX_RATE_IN_USE`), and neither do its calculation fields (`TAX_CODE_IN_USE`). A code in use (register, categories, profiles, settings, or another module through `ITaxReferenceChecker`) cannot be deleted.
- **Seeding per country** at sign-up and at every start-up for companies without tax settings (and on a company's first calculation): Egypt — VAT 14% (13% before 2017-07-01), 5%, export (zero), exempt, non-taxable, table tax 8% (example) and fixed amount, WHT W001–W004/W006/W010 at 1%, 3% and 5%; Saudi Arabia — VAT 15% (5% before 2020-07-01), zero-rated exports, transport, medicines, metals, education and healthcare to citizens, exempt financial services, life insurance and real estate, out of scope. Unit codes map Makhazin units to ETA unit types and UN/ECE Rec 20.
- **Tax categories** are the item-level default (P9 stores `TaxCategoryId`). A category lists codes per country and, optionally, per direction (exempt on purchases, standard on sales); one VAT treatment per country and direction.
- **Partner tax profiles live in the Tax module**, keyed by partner: sales and purchase treatment (exempt, zero-rated, export, out of scope) or a specific code, and the withholding code on purchases (Egypt Form 41 transaction type) or that the customer deducts. They point at tax codes, so keeping them in Partners would make Partners depend on Tax's data (or carry unchecked ids). The partner's e-invoicing identity — type B/P/F, tax number, national ID, structured address — already lives on the partner (P6) and stays there.
- **Resolution, per line:** the item's category (or the company's default category) → the partner's treatment or code (it replaces the line's non-withholding codes; a treatment resolves to the company's exempt, zero-rated, export or out-of-scope code) → the line's own codes (changing resolved codes needs `sensitive.overrideLineTax`) → withholding (the line's, else the partner's). Each step is returned with the line (`Resolution`), so the screen can explain where a tax came from.

### 3. The calculator (the algorithm the PWA ports)

`TaxCalculator.Calculate(TaxCalculationInput)` in `Tax.Contracts` is pure: no database, no clock, decimals only. `ITaxEngine` resolves the codes and rates and calls it. Rounding is half away from zero ("half-up" for both authorities). The company's country picks the rules (`TaxRoundingRules.For`):

| | Line values (sales total, discount, net) | Each tax of a line | Document tax |
| --- | --- | --- | --- |
| Egypt (ETA) | 5 decimals | currency decimals, on the already-rounded earlier taxes | sum of the line taxes |
| Saudi Arabia (ZATCA) | currency decimals | currency decimals (KSA-11) | per VAT category and rate: the category's taxable amount × rate, rounded (BR-CO-17), not the sum of the lines |
| Other countries | currency decimals | currency decimals | sum of the line taxes |

Steps:

1. **Unit price.** With tax-inclusive prices, the line's non-withholding taxes are linear in the net amount: `taxes(N) = f·N + g` (g = fixed amounts). `f` and `g` are found by running the line's taxes on N = 1 and N = 0 exactly; the exclusive unit price is `(P − g/q) / (1 + f)`, rounded to 5 decimals (ETA unit values) or 6 (ZATCA does not limit prices). An inclusive discount amount is divided by `1 + f`.
2. **Sales total** = round(quantity × unit price, line decimals); **line discount** = round(sales total × percent, line decimals), or the amount.
3. **Document discount** (before tax): a percentage of the lines' nets, or an amount, split by the lines' nets; each share rounded to the line decimals, the largest line takes the remainder. Inclusive: split in gross terms, then each share taken out of its line's taxes. **Net** = sales total − discount (never negative).
4. **Taxes in calculation order.** Base: withholding → net (ETA: net − items discount); compound → net + value difference + the earlier taxes marked included; else net. Amount: zero-rated, exempt and out-of-scope → 0; a given amount (a fixed T3, a vendor's amount) → as given; per unit → rate × quantity; else base × rate / 100; each rounded to the tax decimals.
5. **ZATCA with tax-inclusive prices:** when the line does not come back to its shelf price (net + VAT ≠ rounded gross) by at most one minor unit, the last percentage tax takes the difference, so KSA-12 equals the shelf price (the SDK sample "Standard Invoice with Payable Rounding Adjustment").
6. **Line totals:** total = net + taxes − items discount; payable = total − withholding.
7. **Document:** per code and rate, the base and the line amounts; the document amount is their sum, except ZATCA's per-category rule (several codes of one category and rate share the category's amount by base). Category subtotals (S, Z, E, O with the exemption reason), ETA tax-type totals (`taxTotals`, withholding included), and the authority total (ETA `totalAmount` = Σ line payable − extra discount; else net + taxes − discounts, the ZATCA `TaxInclusiveAmount`).
8. **Posting figures** in the currency's decimals, always satisfying `Total = NetTotal + TaxTotal − ItemsDiscount − ExtraDiscount + RoundingAdjustment` and `Payable = Total − Withholding`. Each line's `PostingNet` is its net rounded to the currency (the largest line takes the remainder, so they add up to `NetTotal`). `Total` is the rounded sum of the line totals for ETA (5-decimal line values) and for ZATCA inclusive prices (the shelf prices); the difference is `RoundingAdjustment` (ZATCA `PayableRoundingAmount`), posted to the `rounding` purpose by the document.

The exit-criterion tests reproduce the authorities' own samples: the ETA SDK's document with all twenty tax types on two lines (Postman collection R3.0, "Submit Debit Note"), its 5-decimal XML sample, and the ZATCA SDK's simplified invoice, payable-rounding and zero-rated samples (SDK R3.4.8). The ETA publishes no comparison tolerance; its sample rounds each tax to 2 decimals on the rounded earlier ones, which is what Egypt's rules do. ZATCA's schematron accepts a category VAT within (number of lines × 0.01) of the line VAT; a test with 100 lines shows the engine stays within it.

### 4. The register and posting

- A posting document calls `ITaxLedger.PrepareAsync(TaxPostingRequest)`: per line, the account from the posting setup and the journal line (output tax a credit, input tax a debit, withholding the other way round; a credit note flips them), with its base amount fixed (document rate, rounded to the base currency). The document adds the lines to its own entry, posts it, then calls `RecordAsync` in the same transaction (R4) — the same pattern as `IPartnerLedger` and `ITreasuryPostings`. A tax that is not recoverable has no journal line: the document keeps it in the line's cost (`PreparedTaxPosting.NonRecoverable`).
- **`RecordAsync` checks the entry:** per tax account, the source step's posted lines must equal the prepared ones (`IGeneralLedger.SourceAccountTotalsAsync`, new in P8), else `TAX_LEDGER_MISMATCH`; a source step records once (`TAX_ALREADY_RECORDED`). A document must therefore never post its own lines to a tax account.
- **A register row** keeps company, branch and its tax registration, direction, document kind, source, dates, partner (name and tax number), code, rate, category, authority codes, exemption reason, import flag, supply kind (goods, services, capital goods), currency and rate, base and tax in both currencies, the account and the debit-positive amount it posted there. Zero-rated and exempt lines are recorded with their base: the VAT return needs them.
- **Cancelling** calls `ReverseAsync`: mirror rows with negative amounts under the reversing document; the caller reverses its own entry. A credit note is a document of kind `CreditNote`: negative rows, journal the other way round.
- **P7 now uses it:** an account or expense line of a receipt, payment or expense voucher, and a custody settlement line, may carry a VAT-type code. The tax comes from the engine (company country rules, one line at a time, since each expense is its own vendor receipt) or from the vendor's receipt when within half a percent of it; an inclusive amount is split so that net + tax is what was paid. Posting records one register row per taxed line.

### 5. The VAT return

- `GET /api/tax/reports/vat-return` (JSON, Excel, PDF), a draft: the country's boxes from the register (base currency), totals per code and rate, output, input and net tax, and **the reconciliation**: for every account the register posted to in the period and the company's tax accounts, the register's posted amount against the ledger's movement for the period (`BalanceAsync(to) − BalanceAsync(from − 1)`). `IsReconciled` is the P8 exit criterion; a manual journal on a tax account shows as a difference until it is reversed.
- **Saudi Arabia:** boxes 1–16. Box 1 standard-rated sales; 2 private healthcare and education to citizens (VATEX-SA-HEA/EDU); 3 other zero-rated domestic sales; 4 exports (zero-rated codes marked export); 5 exempt; 7 standard-rated purchases; 8 imports with VAT paid at customs (register rows marked import); 10 zero-rated and 11 exempt purchases; 13 and 16 the net. Not filled: box 9 (reverse charge), 14 (corrections of earlier periods), 15 (credit carried forward), and sales to government entities apart (1.2).
- **Egypt** (form 10, Decree 403/2023): sales by VAT rate split into goods and services, zero-rated (exports), exempt; table tax by rate and fixed amount; inputs local and imported for goods, services and capital goods, exempt and zero-rated purchases; the summary; withholding deducted from vendors and by customers. Not filled: the credit brought forward and adjustments of earlier periods. A line that does not say what it supplied counts as goods.
- A user limited to some branches asks for one of them (`TAX_ALL_BRANCHES_REQUIRED` otherwise); a return can also be filtered by tax registration.

### 6. E-invoicing readiness (nothing is sent in P8)

- **Seller:** the branch has its tax registration number and activity code (P1) and now its building number, district and the authority's branch code (`TaxBranchCode`, ETA `branchID`); `IOrganizationDirectory.TaxProfileAsync` returns them with the company's tax number.
- **`IEInvoiceReadiness.CheckAsync`** lists the missing or invalid mandatory fields of a document for its country. Egypt (ETA invoice v1.0): issuer registration (9 digits), activity code, branch ID, address (governorate, city, street, building); receiver by type — B: tax number and address; P: national ID (14 digits) from the company's threshold (25,000 EGP by default, configurable); F: foreign tax ID and country; each line's GS1 or EGS code, mapped unit and ETA tax type and subtype. Saudi Arabia (Phase 1, Implementation Resolution Annex 2): seller name and VAT number (15 digits, starting and ending with 3), national address for a standard invoice; buyer name, address and VAT number for a standard invoice; one VAT category per line, an exemption reason for Z/E/O, the buyer's national ID for education or healthcare to citizens.
- **`EInvoiceStatus`** (NotRequired, Pending, Submitted, Accepted, Rejected, Cancelled) is defined for P12 and P13 documents.
- **`ITaxAuthorityAdapter`** (SPEC §10.4): one implementation per country behind one interface, picked by the company's settings and country (`ITaxAuthorityAdapters.ForCompanyAsync`). P8 ships `manual` only: documents are `NotRequired` and nothing leaves the system. P44 (ETA) and P45 (ZATCA) add theirs.
- **ZATCA Phase 1 QR:** `ZatcaQr.Build` writes tags 1–5 as TLV (one-byte tag and length, UTF-8 values) in Base64; the guideline's example is a test. `ITaxQrRenderer` draws the PNG with QRCoder (MIT), referenced by the Tax module only.
- **Egyptian e-receipts issued offline (D11):** the ETA receipt and return receipt v1.2 model, their canonical serialization and UUID, the QR, the mandatory-field validator (with the buyer-id threshold), the deadlines, the builder from a `TaxCalculator` result and the correction (`Tax.Contracts/EtaReceipts.cs`, pure, ported by the PWA), the company's e-receipt settings with the ERP-channel credentials encrypted (`tax.EReceiptSettings`, `IEtaReceiptSettings`, `/api/tax/e-receipts`), and how a till issues them: [ADR 0015 §14](0015-point-of-sale.md#14-egyptian-e-receipts-offline-d11).
- **Tax invoice print:** `ITaxInvoicePrint.BuildAsync` builds the print model of a tax invoice for the seller's country — bilingual titles (tax invoice, simplified tax invoice, e-receipt, credit and debit notes), seller and buyer tax numbers and addresses, a column per tax, totals per tax with withholding and payable, a VAT category table (Saudi) or a tax summary with ETA types (Egypt), the amount in words, and the QR code for Saudi Arabia. The P4 print model gains optional extra tables and a QR image (Workspace). The `tax.invoice` printable has default templates; P12 registers its own print provider for sales invoices with this builder. `POST /api/tax/print/preview` renders a synthetic document.

### 7. The contract for later phases (`Makhazin.Modules.Tax.Contracts`)

- **P9 items:** store `TaxCategoryId`; `ITaxCategories` (`FindAsync`, `ListAsync`, `CodesAsync`), `ItemCodes` (GS1 check digit, EGS `EG-{registration}-{code}`), `ItemTaxCode`; implement `ITaxReferenceChecker.UsesTaxCategoryAsync`; map units with `IUnitCodeMappings`.
- **P11 bills, P12 invoices and credit notes:** `ITaxEngine.CalculateAsync(TaxDocumentRequest)` → `TaxDocumentResult`; post with `ITaxLedger.PrepareAsync` / `RecordAsync` / `ReverseAsync` (`TaxPostingLine.From(result)`); `IEInvoiceReadiness`, `ITaxAuthorityAdapters`, `EInvoiceStatus`, `ITaxInvoicePrint`.
- **P13 POS:** `ITaxEngine.RulesAsync` and `RatesOnAsync` give what the PWA caches; `TaxCalculator` is the algorithm to mirror client side (§3); in Egypt the e-receipt rules of `EtaReceipts.cs` too (D11, ADR 0015 §14).
- The contract references the Accounting, Partners and Workspace contracts; no contract references Tax's except the module projects that use it (Treasury). The architecture tests check for cycles.

## Consequences

- **The register and the tax accounts cannot drift silently:** every row is checked against its entry when recorded, and the VAT return reconciles them per account for any period.
- **Egyptian line values have 5 decimals.** P12 must store them as `decimal(19,5)` (or keep the calculation result) to send what was computed; the posting figures have 2.
- **A tax-inclusive ETA document may differ from the shelf price by a piaster** when its lines' rounding adds up: ETA has no payable-rounding field, so the document's total is the computed one. ZATCA documents keep the shelf price with the payable rounding amount.
- **Rates resolve on the document date only.** A document typed before a rate change and posted after it keeps the tax it was saved with (the draft is recalculated on save).
- **Tax codes are tenant-wide per country**; a group with companies in both countries keeps two sets of codes, and categories carry the lines of each country.
- **The first calculation of a company created after sign-up writes its tax settings** (and seeds its country): two simultaneous first calculations of one new company could conflict once; companies are seeded at start-up otherwise.

## Sources

- ETA SDK, "Document validation rules": https://sdk.invoicing.eta.gov.eg/document-validation-rules/ ; "Invoice v1.0": https://sdk.invoicing.eta.gov.eg/documents/invoice-v1-0/ ; code tables (tax types, subtypes, unit types): https://sdk.invoicing.eta.gov.eg/codes/ ; sample documents: Postman collection "Egyptian eInvoicing SDK" R3.0, https://sdk.invoicing.eta.gov.eg/files/Egyptian%20eInvoicing%20SDK.postman_collection.json
- ZATCA, "E-Invoicing XML Implementation Standard" v1.2 (2023-05-19), §9–§11: https://zatca.gov.sa/ar/E-Invoicing/SystemsDevelopers/Documents/20230519_ZATCA_Electronic_Invoice_XML_Implementation_Standard_%20vF.pdf ; "E-invoicing Detailed Technical Guidelines" v2 §6 (QR): https://zatca.gov.sa/en/E-Invoicing/Introduction/Guidelines/Documents/E-invoicing-Detailed-Technical-Guideline.pdf ; Implementation Resolution, Annexes 1–2; SDK R3.4.8 samples (mirror): https://github.com/amnahid/zatca-sdk/tree/main/Data/Samples ; VAT return boxes: "Guideline for Retail Sector under VAT Provisions", Issue 3.
- Egypt VAT return: Minister of Finance Decree 403/2023 (form 10).
- Secondary: the ETA person-buyer threshold of 25,000 EGP for invoices (ETA announcement reported by Arab Finance, May 2024); configurable per company.
