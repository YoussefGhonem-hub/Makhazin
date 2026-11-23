namespace Makhazin.Modules.Accounting.Contracts;

/// <summary>The five account types (SPEC §8.1). The type sets the default normal balance.</summary>
public enum AccountType
{
    Asset,
    Liability,
    Equity,
    Revenue,
    Expense,
}

public sealed record AccountInfo(
    Guid Id,
    Guid CompanyId,
    string Code,
    string NameAr,
    string NameEn,
    AccountType Type,
    bool IsGroup,
    bool IsControl,
    bool IsActive,
    string? CurrencyCode,
    string? SystemRole);

/// <summary>Sums of ledger lines (rule R1). <see cref="Debit"/> and <see cref="Credit"/> are in the transaction currency.</summary>
public sealed record LedgerBalance(decimal DebitBase, decimal CreditBase, decimal Debit, decimal Credit)
{
    /// <summary>Debit minus credit, in base currency.</summary>
    public decimal BalanceBase => DebitBase - CreditBase;

    public decimal Balance => Debit - Credit;
}

public sealed record LedgerEntryInfo(
    Guid EntryId,
    long EntryNumber,
    DateOnly Date,
    JournalEntryKind Kind,
    string SourceType,
    Guid SourceId,
    string? SourceNumber,
    string Step,
    Guid? ReversalOfEntryId,
    decimal TotalDebitBase,
    int LineCount);

/// <summary>Read access to the chart of accounts and the ledger, for other modules (reconciliations, drill-down).</summary>
public interface IGeneralLedger
{
    Task<AccountInfo?> FindAccountAsync(Guid accountId, CancellationToken ct = default);

    Task<AccountInfo?> FindAccountByCodeAsync(Guid companyId, string code, CancellationToken ct = default);

    /// <summary>
    /// The balance of an account up to and including <paramref name="asOf"/>: P6 reconciles aging with the
    /// receivable account, P9 the stock valuation with the inventory account.
    /// </summary>
    Task<LedgerBalance> BalanceAsync(Guid companyId, Guid accountId, DateOnly asOf, Guid? branchId = null, string? currencyCode = null, CancellationToken ct = default);

    /// <summary>The ledger entries a document created, reversals included (smart button "journal entry").</summary>
    Task<IReadOnlyList<LedgerEntryInfo>> EntriesForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default);

    /// <summary>
    /// The balance of an account up to and including <paramref name="asOf"/> per partner (lines without a partner
    /// under a null id), with the period-end revaluation entries apart. P6 reconciles each customer and vendor
    /// with the receivable and payable control accounts.
    /// </summary>
    Task<IReadOnlyList<PartnerAccountBalance>> PartnerBalancesAsync(Guid companyId, Guid accountId, DateOnly asOf, CancellationToken ct = default);

    /// <summary>
    /// What the entries of one source step (reversals included) posted per account, partner and line currency,
    /// for lines that carry a partner. P6 checks each document's open items against it, so the subledger and the
    /// ledger cannot drift apart (ADR 0007).
    /// </summary>
    Task<IReadOnlyList<SourcePartnerTotal>> SourcePartnerTotalsAsync(string sourceType, Guid sourceId, string step, CancellationToken ct = default);

    /// <summary>
    /// What the entries of one source step (reversals included) posted per account, debit-positive. P8 checks a document's tax
    /// register rows against its entry with it, so the register and the tax accounts cannot drift apart (ADR 0009).
    /// </summary>
    Task<IReadOnlyList<SourceAccountTotal>> SourceAccountTotalsAsync(string sourceType, Guid sourceId, string step, CancellationToken ct = default);

    /// <summary>
    /// The posted lines of one account dated from <paramref name="from"/> to <paramref name="to"/> (both included), in
    /// date and entry order, with their entry's source. P7 builds the cash and bank book and the book side of the bank
    /// reconciliation from them. Fails with <c>GL_REPORT_TOO_LARGE</c> above <paramref name="maxLines"/>.
    /// </summary>
    Task<IReadOnlyList<AccountLineInfo>> AccountLinesAsync(Guid companyId, Guid accountId, DateOnly from, DateOnly to, Guid? branchId = null, int maxLines = 50_000,
        CancellationToken ct = default);
}

/// <summary>
/// One posted ledger line of an account, with its entry. <see cref="Debit"/> and <see cref="Credit"/> are in
/// <see cref="CurrencyCode"/>; a base-only line (an FX revaluation or difference) has both at zero.
/// </summary>
public sealed record AccountLineInfo(
    Guid LineId,
    Guid EntryId,
    long EntryNumber,
    DateOnly Date,
    JournalEntryKind Kind,
    string SourceType,
    Guid SourceId,
    string? SourceNumber,
    string Step,
    Guid BranchId,
    Guid? PartnerId,
    string CurrencyCode,
    decimal ExchangeRate,
    decimal Debit,
    decimal Credit,
    decimal DebitBase,
    decimal CreditBase,
    string? Description,
    string? Reference);

/// <summary>An account's balance for one partner, debit-positive in base currency. <see cref="RevaluationBase"/> is the part from revaluation entries.</summary>
public sealed record PartnerAccountBalance(Guid? PartnerId, decimal BalanceBase, decimal RevaluationBase);

/// <summary>Net debit-minus-credit amounts of a source step's lines on one account (all currencies; <see cref="NetBase"/> in base currency).</summary>
public sealed record SourceAccountTotal(Guid AccountId, decimal NetBase);

/// <summary>Net debit-minus-credit amounts of a source's lines for one account, partner and currency.</summary>
public sealed record SourcePartnerTotal(Guid AccountId, Guid PartnerId, string CurrencyCode, decimal Net, decimal NetBase);

/// <summary>The analytic dimensions on journal lines besides the branch (SPEC §8.1).</summary>
public enum DimensionKind
{
    CostCenter,
    Project,
    SalesRep,
}

/// <summary>
/// Dimension values for other modules. A module that owns the real records (P12 sales reps, P28 projects)
/// mirrors each one into a dimension value with <see cref="EnsureValueAsync"/> and posts its id.
/// </summary>
public interface IDimensionDirectory
{
    /// <summary>The value mirrored from <paramref name="externalId"/>, created or renamed as needed and saved at once (in the caller's transaction when there is one).</summary>
    Task<Guid> EnsureValueAsync(DimensionKind kind, Guid externalId, string code, string nameAr, string nameEn, CancellationToken ct = default);
}
