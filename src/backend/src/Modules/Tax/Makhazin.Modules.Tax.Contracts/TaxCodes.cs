using Makhazin.SharedKernel;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Tax.Contracts;

// ------------------------------------------------------------------------------------------------
// Tax codes, rates and categories (SPEC §10.1, ADR 0009). A tax code is a country's tax (Egyptian VAT 14%, a WHT
// transaction type, Saudi zero-rated exports...) with effective-dated rates (rule R9: no rate lives in code). Items (P9)
// carry a tax category, which lists the codes that apply per country; partners can override it (exempt, export).
// ------------------------------------------------------------------------------------------------

/// <summary>What a tax code is. Exempt, zero-rated and out-of-scope codes are VAT treatments at a zero rate, kept apart for the VAT return.</summary>
public enum TaxKind
{
    /// <summary>Value added tax at a positive rate (ETA T1 V009, ZATCA category S).</summary>
    Vat,

    /// <summary>Zero-rated supply (Egypt: exports V001/V002; ZATCA category Z with a reason).</summary>
    ZeroRated,

    /// <summary>Exempt supply (ETA V003…V008; ZATCA category E with a reason).</summary>
    Exempt,

    /// <summary>Not subject to VAT (ETA V004; ZATCA category O).</summary>
    OutOfScope,

    /// <summary>The Egyptian table tax: a percentage (T2) or a fixed amount (T3), part of the VAT base.</summary>
    TableTax,

    /// <summary>Withholding tax (ETA T4, Form 41): computed apart, it never changes the invoice total but reduces what is paid.</summary>
    Withholding,

    /// <summary>Any other tax or fee on the line (ETA T5–T20: stamp, entertainment, resource development, municipality...).</summary>
    Other,
}

/// <summary>How a code's rate is read: a percentage of its base, or an amount per unit of quantity (ETA T3 and T6).</summary>
public enum TaxRateKind
{
    Percent,
    AmountPerUnit,
}

/// <summary>Output tax (sales, charged to customers) or input tax (purchases, charged by vendors).</summary>
public enum TaxDirection
{
    Output,
    Input,
}

/// <summary>A partner's tax treatment, which replaces the item category's taxes on its documents.</summary>
public enum TaxTreatment
{
    /// <summary>No override: the items' categories apply.</summary>
    Standard,

    Exempt,
    ZeroRated,

    /// <summary>Export (zero-rated as an export: ETA V001, ZATCA VATEX-SA-32/33).</summary>
    Export,

    OutOfScope,
}

/// <summary>What was supplied, for the VAT return lines that split goods, services and capital goods (Egypt).</summary>
public enum TaxSupplyKind
{
    Goods,
    Services,

    /// <summary>Machinery and equipment (Egypt: their own input line).</summary>
    CapitalGoods,
}

public static class TaxKinds
{
    /// <summary>VAT and its zero-rate treatments: one of them is the line's VAT category (ZATCA requires one per line).</summary>
    public static bool IsVatLike(TaxKind kind) => kind is TaxKind.Vat or TaxKind.ZeroRated or TaxKind.Exempt or TaxKind.OutOfScope;

    /// <summary>Codes whose amount is always zero.</summary>
    public static bool IsZeroRate(TaxKind kind) => kind is TaxKind.ZeroRated or TaxKind.Exempt or TaxKind.OutOfScope;

    /// <summary>The UNCL5305 category (ZATCA, also used by the VAT return) a kind falls in when the code does not name one.</summary>
    public static string DefaultCategory(TaxKind kind) => kind switch
    {
        TaxKind.ZeroRated => "Z",
        TaxKind.Exempt => "E",
        TaxKind.OutOfScope => "O",
        _ => "S",
    };
}

/// <summary>
/// Everything the calculation needs to know about a code, without its rates: the same record goes to the offline
/// calculator of P13 (ADR 0009 documents the algorithm for the PWA port).
/// </summary>
public sealed record TaxCodeSnapshot
{
    public Guid? Id { get; init; }
    public required string Code { get; init; }
    public string NameAr { get; init; } = "";
    public string NameEn { get; init; } = "";
    public required TaxKind Kind { get; init; }
    public TaxRateKind RateKind { get; init; } = TaxRateKind.Percent;

    /// <summary>Lower orders are computed first on a line.</summary>
    public int CalculationOrder { get; init; } = 100;

    /// <summary>
    /// The base is the line's net amount plus its value difference plus the earlier taxes marked <see cref="IncludedInLaterBases"/>
    /// (ETA: T1 is computed on net + T2 + T3 + T5…T12 + value difference). Otherwise the base is the net amount.
    /// </summary>
    public bool CompoundBase { get; init; }

    /// <summary>The amount enters the base of later taxes with <see cref="CompoundBase"/> (the Egyptian table tax, ETA taxable fees).</summary>
    public bool IncludedInLaterBases { get; init; }

    /// <summary>The posting purpose of the tax on sales (<c>outputVat</c>, <c>tableTax</c>, <c>withholdingTaxReceivable</c>...).</summary>
    public string? OutputPurpose { get; init; }

    /// <summary>The posting purpose on purchases (<c>inputVat</c>, <c>withholdingTaxPayable</c>); null when the tax is not recoverable and stays in the cost.</summary>
    public string? InputPurpose { get; init; }

    /// <summary>Egypt ETA tax type (T1…T20).</summary>
    public string? AuthorityTaxType { get; init; }

    /// <summary>Egypt ETA subtype (V009, Tbl01, W002...).</summary>
    public string? AuthoritySubtype { get; init; }

    /// <summary>The UNCL5305 VAT category (ZATCA S, Z, E, O); null uses <see cref="TaxKinds.DefaultCategory"/>.</summary>
    public string? Category { get; init; }

    /// <summary>ZATCA exemption reason code (VATEX-SA-32...) of a zero-rated, exempt or out-of-scope code.</summary>
    public string? ExemptionReasonCode { get; init; }

    public string? ExemptionReasonAr { get; init; }
    public string? ExemptionReasonEn { get; init; }

    /// <summary>A zero-rated export (VAT return: exports apart from domestic zero-rated sales).</summary>
    public bool IsExport { get; init; }

    public string EffectiveCategory => Category ?? TaxKinds.DefaultCategory(Kind);

    public bool IsWithholding => Kind == TaxKind.Withholding;

    public string? PurposeFor(TaxDirection direction) => direction == TaxDirection.Output ? OutputPurpose : InputPurpose;
}

/// <summary>One effective-dated rate of a code (rule R9). <see cref="ValidTo"/> null means open-ended.</summary>
public sealed record TaxRatePeriod(Guid? Id, DateOnly ValidFrom, DateOnly? ValidTo, decimal Rate)
{
    public bool Covers(DateOnly date) => ValidFrom <= date && (ValidTo is null || date <= ValidTo.Value);
}

public sealed record TaxCodeInfo(
    Guid Id,
    string Country,
    bool IsActive,
    TaxCodeSnapshot Snapshot,
    IReadOnlyList<TaxRatePeriod> Rates)
{
    public string Code => Snapshot.Code;

    /// <summary>The rate on <paramref name="date"/>, or null when no period covers it.</summary>
    public decimal? RateOn(DateOnly date) => TaxRates.On(Rates, date)?.Rate;
}

/// <summary>The effective-dating rules of rates (rule R9), shared by the module and the offline calculator.</summary>
public static class TaxRates
{
    /// <summary>The period covering <paramref name="date"/>, or null.</summary>
    public static TaxRatePeriod? On(IEnumerable<TaxRatePeriod> periods, DateOnly date) => periods.FirstOrDefault(p => p.Covers(date));

    /// <summary>Periods must not overlap and must end on or after they start. Throws <c>TAX_RATE_OVERLAP</c> or <c>TAX_INVALID_PERIOD</c>.</summary>
    public static void Validate(IReadOnlyList<TaxRatePeriod> periods)
    {
        foreach (var p in periods)
        {
            if (p.ValidTo is { } to && to < p.ValidFrom)
            {
                throw ApiException.Validation("validTo", TaxErrorCodes.InvalidPeriod);
            }

            if (p.Rate < 0)
            {
                throw ApiException.Validation("rate", "MUST_BE_POSITIVE");
            }
        }

        var ordered = periods.OrderBy(p => p.ValidFrom).ToList();
        for (var i = 1; i < ordered.Count; i++)
        {
            if (ordered[i - 1].ValidTo is not { } end || end >= ordered[i].ValidFrom)
            {
                throw ApiException.Conflict(TaxErrorCodes.RateOverlap, details: new { validFrom = ordered[i].ValidFrom });
            }
        }
    }

    /// <summary>
    /// A new rate from <paramref name="validFrom"/>: the open-ended period before it is closed the day before. A new rate may only
    /// start after every existing period started (history is appended, never rewritten).
    /// </summary>
    public static IReadOnlyList<TaxRatePeriod> Append(IReadOnlyList<TaxRatePeriod> periods, DateOnly validFrom, decimal rate, DateOnly? validTo = null)
    {
        if (periods.Any(p => p.ValidFrom >= validFrom))
        {
            throw ApiException.Conflict(TaxErrorCodes.RateOverlap, details: new { validFrom });
        }

        var result = periods.Select(p => p.ValidTo is null && p.ValidFrom < validFrom ? p with { ValidTo = validFrom.AddDays(-1) } : p).ToList();
        result.Add(new TaxRatePeriod(null, validFrom, validTo, rate));
        Validate(result);
        return result;
    }
}

/// <summary>A tax category (item level, SPEC §10.1: "الضريبة الافتراضية من الصنف"): the codes it applies, per country and direction.</summary>
public sealed record TaxCategoryInfo(Guid Id, string Code, string NameAr, string NameEn, bool IsActive, IReadOnlyList<TaxCategoryCodeInfo> Codes);

/// <param name="Direction">Null: sales and purchases.</param>
public sealed record TaxCategoryCodeInfo(Guid TaxCodeId, string Code, string Country, TaxDirection? Direction);

/// <summary>Tax codes for other modules (documents pick a manual code; the e-invoice adapters read the authority codes).</summary>
public interface ITaxCodes
{
    Task<TaxCodeInfo?> FindAsync(Guid id, CancellationToken ct = default);

    Task<TaxCodeInfo?> FindByCodeAsync(string country, string code, CancellationToken ct = default);

    /// <summary>The codes of a country (null: all), active ones only unless <paramref name="activeOnly"/> is false.</summary>
    Task<IReadOnlyList<TaxCodeInfo>> ListAsync(string? country = null, bool activeOnly = true, CancellationToken ct = default);
}

/// <summary>Tax categories for P9: an item stores a <c>TaxCategoryId</c> and its documents resolve the codes through the engine.</summary>
public interface ITaxCategories
{
    Task<TaxCategoryInfo?> FindAsync(Guid id, CancellationToken ct = default);

    Task<TaxCategoryInfo?> FindByCodeAsync(string code, CancellationToken ct = default);

    Task<IReadOnlyList<TaxCategoryInfo>> ListAsync(bool activeOnly = true, CancellationToken ct = default);

    /// <summary>The codes a category applies for a company's country and a direction. Fails with <c>TAX_CATEGORY_NOT_FOUND</c>.</summary>
    Task<IReadOnlyList<TaxCodeInfo>> CodesAsync(Guid categoryId, Guid companyId, TaxDirection direction, CancellationToken ct = default);
}

/// <summary>
/// Tells the Tax module that another module still uses a code or a category, so it cannot be deleted. P9 implements it for
/// items (their <c>TaxCategoryId</c>), P7 for the tax codes of its voucher and custody lines.
/// </summary>
public interface ITaxReferenceChecker
{
    Task<bool> UsesTaxCodeAsync(Guid taxCodeId, CancellationToken ct = default);

    Task<bool> UsesTaxCategoryAsync(Guid taxCategoryId, CancellationToken ct = default);
}

public static class TaxRegistration
{
    public static IServiceCollection AddTaxReferenceChecker<TChecker>(this IServiceCollection services) where TChecker : class, ITaxReferenceChecker
    {
        services.AddScoped<ITaxReferenceChecker, TChecker>();
        return services;
    }
}

/// <summary>The error codes of the Tax module. Each comes back as the ProblemDetails <c>code</c>.</summary>
public static class TaxErrorCodes
{
    // Codes, rates and categories
    public const string CodeNotFound = "TAX_CODE_NOT_FOUND";
    public const string CodeInactive = "TAX_CODE_INACTIVE";
    public const string CodeInUse = "TAX_CODE_IN_USE";
    public const string CodeCountryMismatch = "TAX_CODE_COUNTRY_MISMATCH";
    public const string CodeNotAllowed = "TAX_CODE_NOT_ALLOWED";
    public const string RateNotFound = "TAX_RATE_NOT_FOUND";
    public const string RateOverlap = "TAX_RATE_OVERLAP";
    public const string RateInUse = "TAX_RATE_IN_USE";
    public const string RatePastDated = "TAX_RATE_PAST_DATED";
    public const string InvalidPeriod = "TAX_INVALID_PERIOD";
    public const string CategoryNotFound = "TAX_CATEGORY_NOT_FOUND";
    public const string CategoryInUse = "TAX_CATEGORY_IN_USE";
    public const string CategoryNotConfigured = "TAX_CATEGORY_NOT_CONFIGURED";
    public const string UnitCodeNotFound = "TAX_UNIT_CODE_NOT_FOUND";
    public const string UnsupportedCountry = "TAX_UNSUPPORTED_COUNTRY";

    // Calculation
    public const string InvalidLine = "TAX_INVALID_LINE";
    public const string InvalidDiscount = "TAX_INVALID_DISCOUNT";
    public const string AmountMismatch = "TAX_AMOUNT_MISMATCH";
    public const string PurposeMissing = "TAX_POSTING_PURPOSE_MISSING";

    // Register
    public const string LedgerMismatch = "TAX_LEDGER_MISMATCH";
    public const string AlreadyRecorded = "TAX_ALREADY_RECORDED";
    public const string AlreadyReversed = "TAX_ALREADY_REVERSED";
    public const string NothingToReverse = "TAX_NOTHING_TO_REVERSE";
    public const string RegisterImmutable = "TAX_REGISTER_IMMUTABLE";

    // Reports
    public const string AllBranchesRequired = "TAX_ALL_BRANCHES_REQUIRED";

    // E-invoicing
    public const string QrFieldTooLong = "TAX_QR_FIELD_TOO_LONG";
    public const string AdapterUnavailable = "TAX_ADAPTER_UNAVAILABLE";

    // ETA e-receipts (D11, ADR 0015 §14): the JSON a device built (refused by the serializer) and its fields (the validator's issues)
    /// <summary>Not JSON, or not a JSON object.</summary>
    public const string EtaJsonInvalid = "TAX_ETA_JSON_INVALID";

    /// <summary>A <c>null</c> in the receipt: an absent optional field is left out (the ETA serialization has no form for null).</summary>
    public const string EtaNullValue = "TAX_ETA_NULL_VALUE";

    /// <summary>A number with an exponent (<c>1e3</c>): numbers are hashed as written, so they are written in plain notation.</summary>
    public const string EtaNumberFormat = "TAX_ETA_NUMBER_FORMAT";

    public const string EtaNestedArray = "TAX_ETA_NESTED_ARRAY";
    public const string EtaDuplicateProperty = "TAX_ETA_DUPLICATE_PROPERTY";
    public const string EtaRequired = "TAX_ETA_REQUIRED";
    public const string EtaInvalid = "TAX_ETA_INVALID";
    public const string EtaTooLong = "TAX_ETA_TOO_LONG";
    public const string EtaTooManyLines = "TAX_ETA_TOO_MANY_LINES";

    /// <summary>A business buyer, or a person from the threshold up, without an id and a name.</summary>
    public const string EtaBuyerIdRequired = "TAX_ETA_BUYER_ID_REQUIRED";

    /// <summary>A total that is not the sum of its lines (or a line that is not its own sum).</summary>
    public const string EtaInconsistent = "TAX_ETA_INCONSISTENT";

    // ETA e-receipt settings
    /// <summary>E-receipts (ETA) are for Egyptian companies only.</summary>
    public const string EtaNotEgypt = "TAX_ETA_NOT_EGYPT";

    public const string EtaSettingsInvalid = "TAX_ETA_SETTINGS_INVALID";
}
