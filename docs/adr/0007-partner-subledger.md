# ADR 0007 — Business partners and the receivables and payables subledger

- Status: Accepted (2026-11-22)
- Phase: P6 in [PHASES.md](../../PHASES.md)

## Context

Every invoice, bill, credit note, receipt and payment of P7, P11, P12 and P13 creates an open item of a customer or a vendor, and later settles against other items. The subledger answers "what does this customer owe, since when, and against which documents". The general ledger (ADR 0006) answers "what is the receivable balance". The two must never disagree, at any date, in either currency.

## Decision

### 1. The module

- **Module** `Partners`, tenant schema `bp`, module key `partners`. It is in every seeded plan (SPEC §12: §6–§8 are the shared core; the Starter package invoices customers too).
- **A partner** is a customer, a vendor or both. Each role is a `PartnerRole` row; P11 and P12 add their purchasing and sales fields there.
  - Master data (partners, roles, addresses, contacts, bank accounts, groups, payment terms) are temporal tables.
  - The partner group is the posting group: `IPostingSetup.ResolveAsync(company, purpose, partnerGroupId: group)`.
- **Tax ids are checked per country**: Egypt's 9-digit tax registration number and 14-digit national ID (century digit and birth date); Saudi Arabia's 15-digit VAT number (starting and ending with 3), 10-digit national or iqama ID and 10-digit commercial registration. Foreign partners are not checked.
- **Duplicates** of a tax number or a phone are warnings, not errors (branches of one company share a tax number).

### 2. Open items

- **`PartnerLedgerEntry`** is one open item: company, branch, partner, role, kind, control account, source document (type, id, number, step), posting date, document date, due date, currency, rate, amount, base amount, and the remaining amount in both currencies.
- **Amounts are debit-positive**, as on the journal line: a customer invoice is positive, a receipt negative; a vendor bill negative, a payment positive.
- **Due dates come from the payment terms**: net days, end of month plus days, or installments by percentage. An installment term splits the document into one item per installment; the last one takes the rounding.
- **Advances** are items on the customer-advances or vendor-advances account (marked as control accounts in the chart templates from P6 on). They stay unapplied until matched.
- **Immutability**: everything but the remaining amount and the closing fields is fixed. An EF guard and an `AFTER UPDATE, DELETE` trigger refuse any other change; nothing is deleted. Settlement lines are append-only.

### 3. The rule that keeps the subledger and the ledger together

For every control account, partner and currency, the open items hold exactly the amounts the general ledger holds. Three mechanisms keep it true:

1. **Documents post the line the subledger builds.**
   - `IPartnerLedger.PrepareAsync` resolves the control account and builds the `JournalLineRequest`: partner set, explicit base amount.
   - The explicit base keeps the posting engine's rounding adjustment off the control line, so the item and the line carry the same base amount.
   - `RecordAsync` runs after `IJournalPoster.PostAsync`, in the same transaction. It sums the items of the source step per account, partner and currency, compares them with the entry (`IGeneralLedger.SourcePartnerTotalsAsync`), and fails with `BP_LEDGER_MISMATCH` otherwise. The whole document then rolls back.
   - `IPartnerLedger.PostAsync(journal, items)` does all three in one call. It is the path documents should use.
2. **A settlement posts whatever it changes on a control account.**
   - Each item gives up the base amount in proportion to what is applied. An item that closes gives up all of its remaining base, so it leaves the ledger at exactly its booked base amount.
   - The change per control account is minus what its items gave:
     - Between items of one account at different rates, the change is the realized FX difference.
     - Between accounts (an advance applied to an invoice), it moves the amount from one control account to the other.
   - A non-zero change posts a System entry with the settlement as its source (`bp.settlement`). The P&L side comes from `IExchangeRates.RealizedDifferenceLineAsync`.
   - A base-currency match within one account posts nothing.
   - Unapplying reverses that entry on the unapply date.
3. **Cancelling mirrors.** `ReverseAsync` reverses the document's journal (or trusts the caller to), adds a mirror item at the original amounts and closes the pair with a reversal settlement, which cannot be unapplied. Settled items are refused unless the caller asks to unapply their settlements first (a bounced cheque).

**Remaining amounts at any date** are the item amounts minus the settlements active at that date (dated on or before it, not unapplied by then). Two date rules make this history exact:
- A settlement is dated on or after each of its items.
- A settlement is dated on or after any earlier unapply of those items.

`ClosedOn` (the latest active settlement date of a closed item) lets "as of" queries skip items closed earlier. Aging, statements, balances and the reconciliation all use this one query.

**The reconciliation report** compares, per control account, the ledger balance at a date with the items' remaining base amounts at that date. Revaluation entries are shown apart, because they belong to the period-end adjustment and are reversed the next day. It also gives:
- every per-partner difference, including ledger lines with no partner;
- the number of items whose stored remaining amount does not match their settlements.

### 4. Settlement

- **Scope:** items of one company, partner, role and currency, in full or in part, one-to-many or many-to-many. The debit-side and credit-side totals must be equal.
- **Locking:** items are locked (`UPDLOCK`) for the transaction, so parallel matches of one invoice run one after the other.
- **Oldest first:** suggestions and `ApplyOldestFirstAsync` match oldest due date first, then oldest date.
- **Not in P6:**
  - Settling across currencies. A payment in another currency is recorded by its voucher in the invoice's currency (P7).
  - Netting a partner's customer and vendor ledgers.

### 5. Other modules

- **P5 extension points (Accounting.Contracts; Accounting still knows nothing of P6):**
  - `IPostingGroupSource`: the posting-setup screen lists the partner groups by name, and rule keys are checked.
  - `IGeneralLedger.PartnerBalancesAsync` and `SourcePartnerTotalsAsync`: the read side of the rule above.
- **Contracts may build on contracts.** `Partners.Contracts` references `Accounting.Contracts` (it builds journal lines). The architecture tests allow contract-to-contract references, still forbid references from contracts to modules, and check that contracts never form a cycle.
- **Period-end revaluation:** open foreign-currency items feed `IFxRevaluationSource`, grouped by control account, branch, currency and partner.
- **Data scope:**
  - Ledger rows follow the user's branches.
  - "Own customers only" goes through `IPartnerOwnershipScope`. Until P12 registers the sales-rep version, it means the partners the user created.
  - The contract itself applies no data scope; the calling document already did.
- **The overdue-invoice alert** (SPEC §4.5) is a daily Hangfire job over all tenants.
  - It tells each overdue customer invoice, debit note or vendor bill once.
  - It sends one notification per partner, to the users who hold `bp.ledger.view` and can see the items' branches.

## Consequences

- **A document cannot post a partner line the subledger does not know about**, as long as it goes through `PostAsync` or `RecordAsync`. A module that posts to a control account without the subledger shows up in the reconciliation report.
- **Settlements may post journal entries.** Closing a period therefore also closes it for FX settlements and advance applications (`GL_PERIOD_CLOSED`).
- **The partner's balance in base currency moves at settlement** by the realized difference. In the item currency it never does. Statements in base currency show the FX lines; statements in the partner's currency do not.
- **Advances are separate items on their own accounts.** Matching one to an invoice is a reclassification entry, not a netting inside one account.
