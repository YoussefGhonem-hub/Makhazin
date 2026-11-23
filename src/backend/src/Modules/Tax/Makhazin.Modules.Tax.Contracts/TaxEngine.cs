using Makhazin.Modules.Accounting.Contracts;

namespace Makhazin.Modules.Tax.Contracts;

// ------------------------------------------------------------------------------------------------
// The tax engine (SPEC §10.1, ADR 0009). Every document with tax (P7 expenses, P11 bills, P12 invoices, P13 receipts)
// asks ITaxEngine for its taxes and records them through ITaxLedger inside its posting transaction.
// ------------------------------------------------------------------------------------------------

/// <summary>A tax amount fixed on a line: a fixed-amount tax (ETA T3), or the amount printed on a vendor's invoice.</summary>
public sealed record TaxAmountOverride(Guid TaxCodeId, decimal Amount);

public sealed record TaxLineRequest
{
    /// <summary>The caller's line id, returned on the result.</summary>
    public string? Key { get; init; }

    public decimal Quantity { get; init; } = 1m;
    public required decimal UnitPrice { get; init; }
    public decimal? DiscountPercent { get; init; }
    public decimal? DiscountAmount { get; init; }

    /// <summary>A discount after tax (ETA <c>itemsDiscount</c>).</summary>
    public decimal ItemsDiscount { get; init; }

    /// <summary>ETA <c>valueDifference</c> (goods already taxed at factory value).</summary>
    public decimal ValueDifference { get; init; }

    /// <summary>The item's tax category (P9). Null uses the company's default category unless the line names its codes.</summary>
    public Guid? TaxCategoryId { get; init; }

    /// <summary>
    /// Codes chosen on the line: they replace what the category and the partner resolved (withholding aside). Changing resolved
    /// codes needs <c>sensitive.overrideLineTax</c> unless the request turns the check off.
    /// </summary>
    public IReadOnlyList<Guid>? TaxCodeIds { get; init; }

    public IReadOnlyList<TaxAmountOverride>? Amounts { get; init; }

    /// <summary>The withholding code of the line; null takes the partner's.</summary>
    public Guid? WithholdingTaxCodeId { get; init; }

    /// <summary>No withholding on this line, whatever the partner's profile says.</summary>
    public bool NoWithholding { get; init; }

    public TaxSupplyKind? Supply { get; init; }

    /// <summary>The item group (P9), for posting-setup rules by item group.</summary>
    public Guid? ItemGroupId { get; init; }
}

public sealed record TaxDocumentRequest
{
    public required Guid CompanyId { get; init; }
    public Guid? BranchId { get; init; }

    /// <summary>The document date: it picks each code's rate (rule R9).</summary>
    public required DateOnly Date { get; init; }

    public required TaxDirection Direction { get; init; }

    /// <summary>Null means the company's base currency.</summary>
    public string? CurrencyCode { get; init; }

    /// <summary>The customer or vendor: its tax profile can override the items' taxes and adds its withholding.</summary>
    public Guid? PartnerId { get; init; }

    public bool PricesIncludeTax { get; init; }
    public required IReadOnlyList<TaxLineRequest> Lines { get; init; }
    public TaxDiscount? DocumentDiscount { get; init; }
    public decimal ExtraDiscount { get; init; }

    /// <summary>A line with neither a category nor codes takes the company's default category. Off for documents that pick codes by hand (P7 expenses).</summary>
    public bool UseCompanyDefaultCategory { get; init; } = true;

    public bool ApplyWithholding { get; init; } = true;

    /// <summary>Demand <c>sensitive.overrideLineTax</c> when a line's codes differ from the resolved ones (off for system postings).</summary>
    public bool CheckOverridePermission { get; init; } = true;
}

/// <summary>The tax engine. It works whatever the plan: the tax screens follow the <c>tax</c> module key, the engine does not.</summary>
public interface ITaxEngine
{
    /// <summary>
    /// Resolves each line's codes (item category → partner override → line codes), reads their rates on the document date and
    /// computes the document with the company country's rounding rules (<see cref="TaxCalculator"/>). Fails with
    /// <c>TAX_CODE_NOT_FOUND</c>, <c>TAX_CODE_INACTIVE</c>, <c>TAX_CODE_COUNTRY_MISMATCH</c>, <c>TAX_RATE_NOT_FOUND</c> or <c>TAX_CATEGORY_NOT_FOUND</c>.
    /// </summary>
    Task<TaxDocumentResult> CalculateAsync(TaxDocumentRequest request, CancellationToken ct = default);

    /// <summary>The rounding rules of a company's documents in a currency (null: the base currency), for an offline calculator.</summary>
    Task<TaxRoundingRules> RulesAsync(Guid companyId, string? currencyCode = null, CancellationToken ct = default);

    /// <summary>The snapshots and rates on <paramref name="date"/> of a country's active codes: what P13 caches to calculate offline.</summary>
    Task<IReadOnlyList<TaxCalculationTax>> RatesOnAsync(Guid companyId, DateOnly date, CancellationToken ct = default);

    /// <summary>
    /// The company's default tax category: what taxes an item without a category on a line without codes. P13 caches it with the rates and the
    /// categories (<c>ITaxCategories</c>) to resolve a line's codes offline as the engine does (category → company default).
    /// </summary>
    Task<Guid?> DefaultCategoryAsync(Guid companyId, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// The tax register (ADR 0009 §4): the tax lines of every posted document, append-only. The caller posts its own entry.
// ------------------------------------------------------------------------------------------------

/// <summary>What kind of document the tax lines come from.</summary>
public enum TaxDocumentKind
{
    /// <summary>A tax invoice (B2B), a vendor bill, an expense with its vendor receipt.</summary>
    Invoice,

    /// <summary>A simplified tax invoice (ZATCA B2C) or an e-receipt (ETA B2C).</summary>
    SimplifiedInvoice,

    /// <summary>A credit note: it takes tax back (recorded and posted the other way round).</summary>
    CreditNote,

    DebitNote,
}

/// <summary>One tax line to record: a code's base and tax in the document currency (positive), at the currency's decimals.</summary>
public sealed record TaxPostingLine
{
    public required TaxCodeSnapshot Code { get; init; }
    public required decimal Rate { get; init; }
    public required decimal BaseAmount { get; init; }
    public required decimal TaxAmount { get; init; }
    public TaxSupplyKind? Supply { get; init; }

    /// <summary>The item group, for posting-setup rules keyed by item group.</summary>
    public Guid? ItemGroupId { get; init; }

    public string? Description { get; init; }

    /// <summary>On the journal line; null puts the code.</summary>
    public string? Reference { get; init; }

    /// <summary>The caller's line (a voucher line id), kept on the register row.</summary>
    public string? LineKey { get; init; }

    /// <summary>The party of this line when it differs from the document's (a custody expense's supplier); without a partner only.</summary>
    public string? PartyName { get; init; }

    /// <summary>The lines of a calculated document: one per code and rate with its document amount.</summary>
    public static IReadOnlyList<TaxPostingLine> From(TaxDocumentResult result, TaxSupplyKind? supply = null) =>
        result.Taxes.Select(t => new TaxPostingLine
        {
            Code = t.Code, Rate = t.Rate, BaseAmount = TaxCalculator.Round(t.Base, result.Rules.CurrencyDecimals),
            TaxAmount = TaxCalculator.Round(t.Amount, result.Rules.CurrencyDecimals), Supply = supply,
        }).ToList();
}

public sealed record TaxPostingRequest
{
    public required Guid CompanyId { get; init; }

    /// <summary>The document's branch: its tax registration goes on every row (rule R6).</summary>
    public required Guid BranchId { get; init; }

    public required TaxDirection Direction { get; init; }
    public TaxDocumentKind Kind { get; init; } = TaxDocumentKind.Invoice;

    /// <summary>The document type key and id, as on its journal entry.</summary>
    public required string SourceType { get; init; }

    public required Guid SourceId { get; init; }
    public string? SourceNumber { get; init; }

    /// <summary>The journal entry's step; a source records each step once.</summary>
    public string Step { get; init; } = "";

    /// <summary>The posting date (the journal entry's date): the VAT return period.</summary>
    public required DateOnly Date { get; init; }

    /// <summary>The document's own date (a vendor invoice's date); null means <see cref="Date"/>.</summary>
    public DateOnly? DocumentDate { get; init; }

    public required string CurrencyCode { get; init; }
    public required decimal ExchangeRate { get; init; }

    /// <summary>The customer or vendor; its name and tax number are kept on the rows.</summary>
    public Guid? PartnerId { get; init; }

    /// <summary>The partner group, for posting-setup rules keyed by partner group.</summary>
    public Guid? PartnerGroupId { get; init; }

    /// <summary>Without a partner: the party as printed (a custody expense's supplier).</summary>
    public string? PartyName { get; init; }

    public string? PartyTaxNumber { get; init; }

    /// <summary>A purchase imported with its VAT paid at customs (Saudi box 8, Egypt imported inputs).</summary>
    public bool IsImport { get; init; }

    /// <summary>The external document number (the vendor's invoice number).</summary>
    public string? Reference { get; init; }

    public required IReadOnlyList<TaxPostingLine> Lines { get; init; }
}

/// <summary>
/// A tax line made ready: <see cref="JournalLine"/> is the tax account line to add to the document's entry (null for a zero amount,
/// or for a purchase tax that is not recoverable: the caller keeps it in the line's cost).
/// </summary>
public sealed record PreparedTaxEntry(TaxPostingLine Line, Guid? AccountId, decimal BaseAmountBase, decimal TaxAmountBase, JournalLineRequest? JournalLine)
{
    public bool Recoverable => AccountId is not null;
}

/// <summary>Add <see cref="JournalLines"/> to the document's journal, post it, then call <see cref="ITaxLedger.RecordAsync"/> in the same transaction.</summary>
public sealed record PreparedTaxPosting(TaxPostingRequest Request, IReadOnlyList<PreparedTaxEntry> Entries)
{
    public IReadOnlyList<JournalLineRequest> JournalLines => Entries.Where(e => e.JournalLine is not null).Select(e => e.JournalLine!).ToList();

    /// <summary>The base amount of the tax journal lines (positive, whatever their side), for the counterpart that balances them.</summary>
    public decimal JournalBase => Entries.Where(e => e.JournalLine is not null).Sum(e => e.TaxAmountBase);

    /// <summary>The taxes that stay in the cost (document currency).</summary>
    public decimal NonRecoverable => Entries.Where(e => e.JournalLine is null).Sum(e => e.Line.TaxAmount);
}

/// <summary>A row of the tax register. Amounts are signed: a credit note or a reversal is negative.</summary>
public sealed record TaxEntryInfo(
    Guid Id,
    Guid CompanyId,
    Guid BranchId,
    string? TaxRegistrationNumber,
    TaxDirection Direction,
    TaxDocumentKind Kind,
    string SourceType,
    Guid SourceId,
    string? SourceNumber,
    string Step,
    DateOnly Date,
    DateOnly DocumentDate,
    Guid? PartnerId,
    string? PartyName,
    string? PartyTaxNumber,
    Guid TaxCodeId,
    string Code,
    TaxKind TaxKind,
    decimal Rate,
    string Category,
    string? AuthorityTaxType,
    string? AuthoritySubtype,
    string? ExemptionReasonCode,
    string CurrencyCode,
    decimal ExchangeRate,
    decimal BaseAmount,
    decimal TaxAmount,
    decimal BaseAmountBase,
    decimal TaxAmountBase,
    Guid? AccountId,
    decimal LedgerAmountBase,
    bool IsImport,
    Guid? ReversalOfId);

/// <summary>Reverses a source's tax rows (a cancelled document): each gets a mirror row dated <see cref="Date"/>.</summary>
public sealed record TaxReversalRequest
{
    public required string SourceType { get; init; }
    public required Guid SourceId { get; init; }

    /// <summary>One step only; null reverses every step.</summary>
    public string? Step { get; init; }

    public required DateOnly Date { get; init; }
    public string? ReversalSourceType { get; init; }
    public Guid? ReversalSourceId { get; init; }
    public string? ReversalSourceNumber { get; init; }
}

/// <summary>
/// The tax register contract. Prepare and record inside the document's posting transaction (rule R4), like
/// <c>IPartnerLedger.PrepareAsync/RecordAsync</c>; it works whatever the plan.
/// </summary>
public interface ITaxLedger
{
    /// <summary>
    /// Resolves each line's account from the posting setup (the code's output or input purpose, with the item and partner groups)
    /// and builds its journal line: output tax is a credit, input tax a debit, withholding the other way round (a credit note flips
    /// all of them). Base amounts are fixed here (FX at the document rate, rounded to the base currency).
    /// </summary>
    Task<PreparedTaxPosting> PrepareAsync(TaxPostingRequest request, CancellationToken ct = default);

    /// <summary>
    /// After the entry is posted: checks the entry carries exactly the prepared tax lines on each tax account
    /// (<c>TAX_LEDGER_MISMATCH</c>) and records the rows. A source step records once (<c>TAX_ALREADY_RECORDED</c>).
    /// </summary>
    Task<IReadOnlyList<TaxEntryInfo>> RecordAsync(PreparedTaxPosting prepared, CancellationToken ct = default);

    /// <summary>Records the mirror of a source's rows. The caller reverses its own journal entry. Nothing to reverse is not an error.</summary>
    Task<IReadOnlyList<TaxEntryInfo>> ReverseAsync(TaxReversalRequest request, CancellationToken ct = default);

    Task<IReadOnlyList<TaxEntryInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default);
}
