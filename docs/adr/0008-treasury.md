# ADR 0008 — Treasury: vouchers on the partner subledger, and the cheque state machine

- Status: Accepted (2026-11-22)
- Phase: P7 in [PHASES.md](../../PHASES.md)

## Context

Every amount of money the company receives or pays goes through a cash box or a bank (SPEC §8.4). Most of it settles a customer's or a vendor's open items (ADR 0007), and in Egypt much of it is cheques: a cheque received is not money until the bank collects it, and it can come back unpaid months after the invoices it paid were closed. P11, P12 and P13 will pay and collect through the same rules, inside their own postings. The treasury must keep the general ledger, the partner subledger and its own registers (cheques, custody) in step, with no balance ever typed by hand (R1).

## Decision

### 1. The module

- **Module** `Treasury`, tenant schema `tr`, module key `treasury`. It is in every seeded plan (SPEC §12: the core, §4–§8, is shared by every package; the Starter package lists "خزينة").
- **A treasury account** is a cash box or a bank account, of a branch, in any currency. It posts to **its own leaf account** of the chart (unique per company): the cash and bank book is that account's ledger, and its balance is that account's balance (R1). A foreign-currency box or bank posts to an account **fixed to that currency**, which the P5 period-end revaluation adjusts.
- **Users of an account** (custodian, cashier) carry their rights on it: receive, pay, and a cash payment limit (SPEC §4.1 "حد صرف نقدي").
- **Data scope by account:** a user sees an account when its branch is in their data scope and either they hold `sensitive.allTreasuryAccounts` or the account lists them. A cashier therefore sees only their boxes. Vouchers, transfers, cheques, statements and reconciliations follow the account they belong to (404 otherwise). `sensitive.viewTreasuryBalances` shows balances (the fields disappear from the JSON without it) and opens the cash and bank book.
- **Cash boxes never go below zero** unless the account allows an overdraft (banks do by default): the posting is checked after its entry is written, with the account row locked for the transaction, and refused with `TR_INSUFFICIENT_BALANCE` (the whole posting rolls back).
- **Master data** (accounts, their users, cheque books, expense categories, custodians, settings) are temporal tables. The custody subledger and the cheque history are append-only (trigger and save guard).

### 2. Vouchers post through the partner subledger

Receipt vouchers (`tr.receipt`, `RV`), payment vouchers (`tr.payment`, `PV`) and simple expenses (`tr.expense`, `EXP`) are P3 documents (numbering, approval rules on the base amount, posted reversal on cancel). The **header is the treasury side** (account, method, cheques); **the lines are the counterparts**: a partner, a ledger account (not a control account), an expense category, or an employee's custody.

- **One journal entry** per voucher, source = the voucher, System origin:
  - the treasury side, built by `ITreasuryPostings.PrepareAsync`: the account line in **the account's own currency at the counterparts' exact base amount**, or for cheques one notes-receivable (incoming) or notes-payable (outgoing) line per cheque;
  - the counterpart lines; a tax amount on a line (zero until P8 fills it) posts to the VAT account.
- **Partner lines** become partner items through `IPartnerLedger.PostAsync(journal, items)`, which adds the control lines and checks the items against the entry (`BP_LEDGER_MISMATCH`). The item kind follows direction and role: a receipt from a customer is a `Payment` (or an `Advance` on the advances account), from a vendor a `Refund`; a payment to a vendor is a `Payment` (or an `Advance`), to a customer a `Refund`.
- **Then each partner line settles** what it was allocated to (`SettleAsync`, one settlement per line, the voucher as its source), or the oldest open items (`ApplyOldestFirstAsync`) when asked. Allocations are checked on the draft: same partner, role, company and currency, the opposite side, at most what is open. **Realized FX comes from P6**: a voucher in the invoice's currency at today's rate settles an item booked at an older rate, and P6 posts the difference. A voucher may be in a currency other than its account's (a dollar invoice paid from a pound box): the account line then carries the base amount, or the amount given for a third currency with the rate it implies (R7: stored on the voucher).
- **Cancelling a voucher** posts its reversal document: `IPartnerLedger.ReverseAsync(UnapplySettlements: true)` unapplies the voucher's settlements (the invoices reopen, P6 reverses any FX entry) and mirrors its items and its entry; custody entries are mirrored; cheques still in the safe or issued are cancelled. A voucher whose cheque already moved (deposited, collected, cleared, cancelled) cannot be cancelled (`TR_CHEQUE_IN_PROCESS`): the cheque's own steps handle it.

**Transfers** (`tr.transfer`) post the source account out and the target in, each at its own rate; the base difference is realized FX (`RealizedDifferenceLineAsync`). Through cash in transit (default when the branches differ) the first entry moves the money into transit and a receipt step (`received`) brings it in. **Custody** is a subledger per employee and currency: payment-voucher lines advance it, receipt-voucher lines and custody settlements (`tr.custodySettlement`: expense lines, cash given back, or the overspend paid to the employee) take it off; a settlement never takes more than is open. There is no HR module before P38, so the employee is a simple custodian record.

### 3. The cheque state machine

```
incoming:  InSafe ──deposit──▶ Deposited ──collect──▶ Collected
             │                     └──────bounce────▶ Bounced
             └── (receipt cancelled) ──▶ Cancelled
outgoing:  Issued ──clear──▶ Cleared
             └────cancel───▶ Cancelled
```

| Step | Debit | Credit | Journal step |
| --- | --- | --- | --- |
| Received (the voucher) | Notes receivable | Customer | voucher entry |
| Deposited | Cheques under collection | Notes receivable | `deposited` |
| Collected | Bank | Cheques under collection | `collected` |
| Bounced | Customer (new debit item) | Cheques under collection | `bounced` |
| Issued (the voucher) | Vendor | Notes payable | voucher entry |
| Cleared | Notes payable | Bank | `cleared` |
| Cancelled (outgoing) | Notes payable | Vendor (new credit item) | `cancelled` |

- **Each step posts under the cheque as source** (`tr.chequeIn` / `tr.chequeOut`) with its step key, so the ledger's unique (source, step) index posts each step once, and the event is kept in the append-only cheque history with its entry.
- **Every step posts at the cheque's own base amount**, fixed when it was received or issued. A cheque never makes an FX difference of its own: the foreign-currency bank it is collected into is revalued at period end (P5), and open foreign-currency cheques feed `IFxRevaluationSource` (`tr.cheques`; reversed the next day).
- **A bounce re-opens the payer's balance with a new item**, not by unapplying the receipt: a `DebitNote` due on the bounce date, posted through `IPartnerLedger.PostAsync`. The invoices the receipt settled stay settled (they were paid by the cheque as notes receivable); the customer now owes the bounced amount. A cancelled outgoing cheque likewise gives the vendor a new credit item (`Other`).
- **One counterpart per cheque voucher:** lines of a single partner and role, or a single account or expense line, so a bounce or a cancellation knows what to debit or credit.
- **Outgoing cheques** take their number from the bank account's cheque book (the next free leaf, under a row lock) unless one is written; a leaf of a bank account is used once, cancelled or not. **A post-dated cheque's liability stays on notes payable until it clears** — a cheque dated today too: the bank is credited only when the cheque is presented.

### 4. Bank statements and reconciliation

- Statements are imported through the P4 import engine, which now reads **CSV** as well as Excel (UTF-8 with or without a BOM, comma, semicolon or tab detected from the header, RFC 4180 quoting, day-first dates). Definitions may declare **upload parameters**: the statement's bank account is one.
- The **book side** is the ledger lines of the bank's account (`IGeneralLedger.AccountLinesAsync`, new in P7), in the account's currency. Matches pair statement lines and ledger lines with equal totals (one or more each). **Suggestions** are one-to-one: same signed amount, and either a reference of one found in the other (cheque or voucher number, within 31 days) or dates within the window (3 days); a pair with an equal rival is left to the user.
- **Reconciled** means: statement balance + unmatched book lines = book balance + unmatched statement lines. A reconciliation closes only when that difference is zero; closing locks its matches and keeps every line (matched or outstanding) as it stood. A statement line the books lack (bank charges, interest) is booked from the screen and matched at once.

### 5. The contract for later phases (`Makhazin.Modules.Treasury.Contracts`)

- `ITreasuryPostings` — `PrepareAsync`, `RecordAsync`, `ReverseAsync`: the treasury side of another document's own posting (a P12 cash sale, a P13 shift's cash in and out, a P11 bill paid on the spot), in the caller's transaction. It works whatever the plan, like the posting engine.
- `ITreasuryVouchers` — `CreateAsync(draft, post)`, `FindAsync`, `ForSourceAsync`: a receipt or payment voucher for a document, linked to it, posted through the lifecycle (or submitted when an approval rule applies), acting as the current user.
- `ITreasuryAccounts` — `FindAsync`, `ListAsync`, `AccessAsync`, `BalanceAsync`: cash boxes for P13 shifts and the accounts a user may use.
- The contract references the Accounting, Partners and Core contracts only; no contract references Treasury's (the architecture tests check for cycles).

## Consequences

- **The three ledgers cannot drift:** partner items are checked against the voucher's entry (P6), cheque steps post their own entries, custody is the sum of its entries, and balances are always read from the ledger.
- **A bounced cheque shows on the customer's statement as its own line**, which keeps the history readable (the payment, then the bounce) but leaves an unapplied advance and the bounce as two items to match when the bounced receipt was an advance.
- **Statement imports and reconciliations scale with the account's ledger lines**: the book side reads every line not reconciled before (after the first reconciliation's start date), which is fine for the volumes of an SME bank account.
- **Existing tenants** get the main cash box, the main bank and the expense categories at the next start-up; their charts lack the new cash-in-transit and bank-interest accounts until they add them to the posting setup.
