# ADR 0006 — General ledger, posting contract, FX and year-end close

- Status: Accepted (2026-11-22)
- Phase: P5 in [PHASES.md](../../PHASES.md)

## Context

Every later module posts through the general ledger (rule R5), from inside its own document-posting transaction (rule R4). The ledger must stay correct for years: balances are always sums of lines (R1), posted entries never change (R2), every line has a branch (R6), and every document keeps its currency and rate (R7).

## Decision

### 1. The ledger

- **Module** `Accounting`, tenant schema `gl`, module key `accounting`.
- **`JournalEntry` and `JournalLine` are append-only.**
  - An EF save guard and an `INSTEAD OF UPDATE, DELETE` trigger reject every change.
  - Corrections are reversing entries: mirror lines with debit and credit swapped, at the original base amounts.
- **Every entry stores:**
  - its source document type, id and number;
  - a `Step`, for sources that post several entries (a cheque: deposited, collected, bounced);
  - its kind: Standard, Opening, Closing or Revaluation;
  - its origin: System or Manual.
- **Uniqueness:** a unique index on (source type, source id, step), ignoring reversals, makes each step post once.
- **Every line stores both currencies:**
  - the transaction amount, its currency and rate;
  - the base amount, rounded to the base currency's decimals.
- **Lines copy the company, date and kind from their entry.** The report index (company, account, date, including branch, cost center, kind, currency and all four amounts) then covers every balance and statement query.
- **Entry numbers come from a SQL sequence.**
  - They can skip a value when a posting rolls back.
  - The gapless official numbers belong to the documents (P3): a gapless ledger counter would serialize every posting of the company.
  - Manual journals are documents (`gl.journal`, series `JV`), so they get gapless numbers.

### 2. The posting contract (`Makhazin.Modules.Accounting.Contracts`)

```csharp
public interface IJournalPoster
{
    Task<PostedJournal> PostAsync(JournalRequest request, CancellationToken ct = default);
    Task<IReadOnlyList<PostedJournal>> ReverseAsync(JournalReversalRequest request, CancellationToken ct = default);
}
```

- **The request:**
  - company, date, source type, id, number and step;
  - currency and rate;
  - origin and kind;
  - lines with account, branch, debit, credit, optional line currency and rate, optional explicit base amounts, cost center (or a percentage split), project, sales rep, partner and reference.
- **Transactions:** the poster joins the scope's shared transaction (`TenantDatabase`), or opens its own.
- **The engine rejects, with a coded `ApiException`:**
  - an entry that does not balance in base currency, or in the transaction currency when every line shares one (`GL_UNBALANCED`);
  - a group account, an inactive account, or an account of another company;
  - a control account on a manual entry (`GL_CONTROL_ACCOUNT`);
  - a missing or foreign branch (`GL_BRANCH_REQUIRED`, `GL_UNKNOWN_BRANCH`);
  - a missing currency or rate (`GL_CURRENCY_REQUIRED`, `GL_RATE_REQUIRED`);
  - a closed period, unless the user holds `sensitive.postClosedPeriod` (`GL_PERIOD_CLOSED`);
  - an unknown dimension value, or a split that does not add up to 100%.
- **Rounding:** when one currency balances but per-line rounding to base leaves at most one minor unit per line, the difference goes to the largest converted line on the short side.
- **Cost-center splits:** each share is rounded and the remainder goes to the last share, in both currencies.
- **Zero lines are skipped**, for example a zero tax.
- **Fiscal years:** a posting into a date without a fiscal year creates the year and its twelve monthly periods, under a key-range lock, so parallel postings never create it twice.
- **Locks:** the period is read with a shared lock held to commit, so a period cannot be closed under a running posting.
- **Module gating:** the contract does not check the plan's modules. R5 needs it always; only the accounting screens and endpoints follow the `accounting` key.

### 3. Posting setup

```csharp
public interface IPostingSetup
{
    Task<Guid> ResolveAsync(Guid companyId, string purpose, Guid? itemGroupId = null, Guid? partnerGroupId = null, CancellationToken ct = default);
    Task<Guid?> TryResolveAsync(Guid companyId, string purpose, Guid? itemGroupId = null, Guid? partnerGroupId = null, CancellationToken ct = default);
}
```

- **Resolution order:** item group + partner group, then item group only, then partner group only, then the company default. With no match the call fails with `GL_POSTING_SETUP_MISSING`.
- **Caching:** rules are read once per company per scope.
- **Purposes are strings.**
  - P5 declares the list in `PostingPurposes`: sales, returns, COGS, inventory, GRNI, receivable, payable, VAT, cash and bank, cheques, FX, retained earnings, opening balances, rounding and others.
  - Later phases add their own with `services.AddPostingPurposes(...)`.
- **Item and partner group ids belong to P9 and P6.** The ledger stores them without a foreign key.
- **Templates:** template accounts carry a system role, which is a purpose key. Applying a template sets the company defaults. The seeder adds a default for a purpose that gained a template role later.

### 4. Currencies and FX

```csharp
public interface IExchangeRates
{
    Task<string> BaseCurrencyAsync(Guid companyId, CancellationToken ct = default);
    Task<decimal?> FindRateAsync(Guid companyId, string currencyCode, DateOnly date, CancellationToken ct = default);
    Task<decimal> GetRateAsync(Guid companyId, string currencyCode, DateOnly date, CancellationToken ct = default);
    Task<int> DecimalsAsync(string currencyCode, CancellationToken ct = default);
    Task<JournalLineRequest?> RealizedDifferenceLineAsync(Guid companyId, Guid branchId, decimal difference, CancellationToken ct = default);
}

public interface IFxRevaluationSource
{
    string Key { get; }
    Task<IReadOnlyList<FxOpenItem>> OpenItemsAsync(Guid companyId, DateOnly asOf, CancellationToken ct);
}
```

- **Rates:**
  - A rate is base units per one foreign unit, per company, per day, stored as `decimal(18,8)`.
  - The lookup takes the latest rate on or before the date.
- **Realized differences:**
  - `FxMath.Realized` gives the difference at settlement: a receivable gains when the rate rises, and a payable loses.
  - P6 books it with `RealizedDifferenceLineAsync`. That line is base-only, so the settled item leaves at its original base amount.
- **Period-end revaluation** does two things:
  1. **Foreign-currency accounts** (an account with a fixed currency, such as a USD bank) are adjusted to the closing rate for good. A later movement at a new rate is corrected by the next revaluation.
  2. **Open items** from the `IFxRevaluationSource`s (P6 receivables and payables, P7 cheques) are revalued by an entry that is reversed the next day. The realized difference at settlement then still starts from the original rate. Accounts a source reports on are left out of the first pass.
- **Runs:**
  - One run per company and date.
  - Cancelling a run posts the mirror of each of its entries at that entry's own date.

### 5. Periods and year-end close

- **Fiscal years** follow the company's start month and have monthly periods.
- **Closed periods:** closing a period blocks posting into it except with `sensitive.postClosedPeriod`. That sensitive permission is now declared by the Accounting module, with the same key.
- **The year-end close is one closing entry**, dated the last day of the year (kind Closing). It brings every profit-and-loss balance to zero per branch and puts the net into retained earnings on the same branch.
- **Opening balances are computed, not posted.**
  - Balance-sheet accounts are not touched. Because every balance is a sum of all lines up to a date (R1), the new year's opening balances are simply the balances on its first day.
  - No opening entry is posted, so no balance is ever counted twice.
- **The income statement and the cash flow leave Closing entries out**, so a closed year still shows its profit.
- **The balance sheet includes them.** Profit not yet closed shows as its own equity line, so the balance sheet balances before and after the close.
- **Rules for closing:**
  - All earlier years must be closed first.
  - Closing closes every period of the year.
- **Closing again** after a posting into the closed year (with the permission) posts only the new difference.
- **Reopening** reverses the closing entries. A later year must not be closed.

### 6. Journals

- **`gl.journal` is a P3 document**, with the number series `JV`, optional approval, and reversal on cancel. The reversal is the mirror of the original ledger entry.
- **Drafts are validated like postings**, except for the period, so an unbalanced journal is never saved.
- **Missing rates** are taken from the rate table when the draft is saved, and stored on the document (R7).
- **Recurring entries** are templates. An hourly Hangfire job, over all tenants, creates and posts a journal on each due date.
  - It acts as the template's user, so their permissions and data scope apply.
  - When an approval rule matches, the journal is submitted instead of posted.
  - Missed dates are caught up, up to 36 runs.
- **Auto-reversing journals** get a scheduled reversal on the first day of the next period (or a chosen date).
  - An hourly job posts an approved mirror journal linked to the original, which never changes.
  - Cancelling the original is refused once the reversal is posted.
- **Opening balances** import from Excel into a draft Opening journal per company and date.
  - Any difference goes to the opening-balances account.
  - Control accounts are refused: their balances come from the subledger imports (P6, P9).

## Consequences

- **Reports are aggregates over one covering index**, with no stored balances to keep in sync.
- **A 100-line entry posts well under the 3-second budget**, and an integration test guards it.
- **Branch-filtered statements** show that branch's lines only. Entries that span branches can leave a single branch's balance sheet unbalanced; inter-branch balancing accounts are not in P5.
- **Ledger entry numbers may have gaps.** Auditors use the documents' gapless numbers.
- **New companies:** a company created after sign-up gets its chart from `POST /api/accounting/templates/{key}/apply`, or at the next start-up (the seeder fills every company that has no chart).
