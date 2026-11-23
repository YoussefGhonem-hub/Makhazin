namespace Makhazin.Modules.Accounting.Contracts;

// ------------------------------------------------------------------------------------------------
// The posting contract (ADR 0006). Every module that posts a financial or stock document (P6–P13)
// calls IJournalPoster from inside its own posting transaction (rule R4): the document, its stock
// movements and its journal entry commit together or not at all.
// ------------------------------------------------------------------------------------------------

/// <summary>Who wrote the entry. Only system postings may touch control accounts.</summary>
public enum JournalOrigin
{
    /// <summary>Created by a module from its document and the posting setup (rule R5).</summary>
    System,

    /// <summary>Typed by an accountant (the <c>gl.journal</c> document, recurring and opening entries).</summary>
    Manual,
}

/// <summary>What an entry is for. Reports use it: the income statement and the cash flow leave closing entries out.</summary>
public enum JournalEntryKind
{
    Standard,

    /// <summary>Opening balances (go-live or imported from Excel).</summary>
    Opening,

    /// <summary>Year-end close: profit and loss moved to retained earnings.</summary>
    Closing,

    /// <summary>Period-end revaluation of foreign-currency balances (unrealized FX).</summary>
    Revaluation,
}

/// <summary>One cost center's share of a line, in percent. The shares of a line add up to 100.</summary>
public sealed record CostCenterShare(Guid CostCenterId, decimal Percent);

/// <summary>
/// One line of a <see cref="JournalRequest"/>. Exactly one of <see cref="Debit"/> and <see cref="Credit"/>
/// is positive, or both are zero on a base-only line (an FX difference). Amounts are in the line currency;
/// the engine converts them with the line rate and rounds to the base currency's decimals.
/// </summary>
public sealed record JournalLineRequest
{
    /// <summary>A leaf (postable) account of the entry's company.</summary>
    public required Guid AccountId { get; init; }

    /// <summary>Required on every line (rule R6). It must belong to the entry's company.</summary>
    public required Guid BranchId { get; init; }

    public decimal Debit { get; init; }
    public decimal Credit { get; init; }

    /// <summary>The line's currency; null means the entry's currency.</summary>
    public string? CurrencyCode { get; init; }

    /// <summary>Base units per one unit of the line currency; null means the entry's rate (1 when the line is in the base currency).</summary>
    public decimal? ExchangeRate { get; init; }

    /// <summary>Set to book an exact base amount instead of amount × rate (a settled item at its original rate, an FX difference).</summary>
    public decimal? DebitBase { get; init; }
    public decimal? CreditBase { get; init; }

    public string? Description { get; init; }

    /// <summary>A cost center dimension value. Use <see cref="CostCenterSplit"/> instead to spread the line over several.</summary>
    public Guid? CostCenterId { get; init; }

    /// <summary>Splits the line by percentage; each share becomes its own ledger line and any rounding remainder goes to the last share.</summary>
    public IReadOnlyList<CostCenterShare>? CostCenterSplit { get; init; }

    public Guid? ProjectId { get; init; }
    public Guid? SalesRepId { get; init; }

    /// <summary>The customer or vendor of a subledger line (P6), for drill-down. Not checked by the ledger.</summary>
    public Guid? PartnerId { get; init; }

    /// <summary>A short reference on the line, for example an item code or a cheque number.</summary>
    public string? Reference { get; init; }
}

/// <summary>
/// A journal entry to post. Rejected with a coded <c>ApiException</c> when it does not balance in base
/// currency (and in the transaction currency when all lines share one), when an account is not a leaf,
/// inactive or (for <see cref="JournalOrigin.Manual"/>) a control account, when a line has no branch, when
/// the currency or rate is missing (rule R7), or when the period is closed and the user lacks
/// <c>sensitive.postClosedPeriod</c>. See <see cref="AccountingErrorCodes"/>.
/// </summary>
public sealed record JournalRequest
{
    public required Guid CompanyId { get; init; }

    /// <summary>The posting date: it picks the fiscal period.</summary>
    public required DateOnly Date { get; init; }

    /// <summary>The document type key, for example <c>sales.invoice</c>.</summary>
    public required string SourceType { get; init; }

    public required Guid SourceId { get; init; }

    /// <summary>The document's official number, shown in the journal and the ledgers.</summary>
    public string? SourceNumber { get; init; }

    /// <summary>
    /// Tells apart several entries of one source, for example a cheque's <c>deposited</c> and <c>collected</c>
    /// steps (P7). One source posts each step once: a second post of the same step fails with <c>GL_ALREADY_POSTED</c>.
    /// </summary>
    public string Step { get; init; } = "";

    public string? Description { get; init; }
    public string? Reference { get; init; }

    /// <summary>The document's currency (rule R7). Lines use it unless they say otherwise.</summary>
    public required string CurrencyCode { get; init; }

    /// <summary>The document's rate at posting time: base units per one unit of <see cref="CurrencyCode"/>; 1 for the base currency.</summary>
    public required decimal ExchangeRate { get; init; }

    public JournalOrigin Origin { get; init; } = JournalOrigin.System;
    public JournalEntryKind Kind { get; init; } = JournalEntryKind.Standard;

    public required IReadOnlyList<JournalLineRequest> Lines { get; init; }
}

/// <summary>A posted ledger entry.</summary>
public sealed record PostedJournal(Guid EntryId, long EntryNumber, DateOnly Date, decimal TotalDebitBase, decimal TotalCreditBase, int LineCount);

/// <summary>
/// Reverses the entries of a source (rule R2): each one gets a mirror entry with debit and credit swapped,
/// at the original base amounts, dated <see cref="Date"/>.
/// </summary>
public sealed record JournalReversalRequest
{
    /// <summary>The source whose entries are reversed.</summary>
    public required string SourceType { get; init; }

    public required Guid SourceId { get; init; }

    /// <summary>One step only; null reverses every entry of the source that is not reversed yet.</summary>
    public string? Step { get; init; }

    public required DateOnly Date { get; init; }

    /// <summary>The reversing document (a credit note, a cancellation). Null keeps the original source.</summary>
    public string? ReversalSourceType { get; init; }

    public Guid? ReversalSourceId { get; init; }
    public string? ReversalSourceNumber { get; init; }
    public string? Description { get; init; }
}

/// <summary>The general ledger's posting engine. Call it inside the document's posting transaction.</summary>
public interface IJournalPoster
{
    /// <summary>Validates and writes the entry in the scope's transaction (it joins the caller's, or opens its own).</summary>
    Task<PostedJournal> PostAsync(JournalRequest request, CancellationToken ct = default);

    /// <summary>Posts the mirror of the source's entries. Fails with <c>GL_ENTRY_NOT_FOUND</c> or <c>GL_ALREADY_REVERSED</c>.</summary>
    Task<IReadOnlyList<PostedJournal>> ReverseAsync(JournalReversalRequest request, CancellationToken ct = default);
}
