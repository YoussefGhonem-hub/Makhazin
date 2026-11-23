using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.Modules.Tax.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using P = Makhazin.Modules.Accounting.Contracts.PostingPurposes;

namespace Makhazin.Modules.Tax.Application;

internal static class TaxText
{
    public static string? Trim(string? value, int max) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim() is var t && t.Length > max ? t[..max] : value.Trim();

    public static string Upper(string value) => value.Trim().ToUpperInvariant();
}

/// <summary>The sensitive permissions of the Tax module (SPEC §4.1).</summary>
public static class TaxPermissions
{
    /// <summary>Change the taxes a line resolved to (its category's or its partner's) for other codes.</summary>
    public const string OverrideLineTax = "sensitive.overrideLineTax";
}

/// <summary>A new or changed tax code. Null calculation fields take the defaults of the kind (order, base, purposes); an empty purpose means none.</summary>
public sealed record SaveTaxCodeRequest(
    string Country,
    string Code,
    string NameAr,
    string? NameEn,
    TaxKind Kind,
    TaxRateKind RateKind = TaxRateKind.Percent,
    int? CalculationOrder = null,
    bool? CompoundBase = null,
    bool? IncludedInLaterBases = null,
    string? OutputPurpose = null,
    string? InputPurpose = null,
    string? AuthorityTaxType = null,
    string? AuthoritySubtype = null,
    string? Category = null,
    string? ExemptionReasonCode = null,
    string? ExemptionReasonAr = null,
    string? ExemptionReasonEn = null,
    bool IsExport = false,
    bool IsActive = true,
    string? Notes = null,
    decimal? Rate = null,
    DateOnly? ValidFrom = null,
    string? RowVersion = null);

public sealed record SaveTaxRateRequest(DateOnly ValidFrom, decimal Rate, DateOnly? ValidTo = null);

public sealed record CategoryCodeDto(Guid TaxCodeId, TaxDirection? Direction = null);

public sealed record SaveTaxCategoryRequest(string Code, string NameAr, string? NameEn, IReadOnlyList<CategoryCodeDto> Codes, bool IsActive = true, string? Notes = null,
    string? RowVersion = null);

public sealed record SaveTaxSettingsRequest(
    Guid? DefaultCategoryId,
    Guid? ExemptCodeId,
    Guid? ZeroRatedCodeId,
    Guid? ExportCodeId,
    Guid? OutOfScopeCodeId,
    string EInvoicingAdapter = "manual",
    decimal PersonIdThreshold = 25_000m,
    string? RowVersion = null);

public sealed record SavePartnerTaxProfileRequest(
    TaxTreatment SalesTreatment = TaxTreatment.Standard,
    Guid? SalesTaxCodeId = null,
    TaxTreatment PurchaseTreatment = TaxTreatment.Standard,
    Guid? PurchaseTaxCodeId = null,
    Guid? PurchaseWithholdingCodeId = null,
    Guid? SalesWithholdingCodeId = null,
    string? Notes = null,
    string? RowVersion = null);

public sealed record SaveUnitCodeRequest(string Country, string UnitCode, string AuthorityCode, string NameAr, string? NameEn);

/// <summary>Whether a code or a category is used: by the register, by the Tax module's own masters, or by another module (<see cref="ITaxReferenceChecker"/>).</summary>
public sealed class TaxUsage(TaxDbContext db, IEnumerable<ITaxReferenceChecker> checkers)
{
    /// <summary>Recorded on a posted document: its calculation fields and the rates it used are fixed.</summary>
    public Task<bool> PostedAsync(Guid codeId, CancellationToken ct) => db.Entries.AnyAsync(e => e.TaxCodeId == codeId, ct);

    public async Task<DateOnly?> LastPostedAsync(Guid codeId, CancellationToken ct) =>
        await db.Entries.Where(e => e.TaxCodeId == codeId).MaxAsync(e => (DateOnly?)e.Date, ct);

    public async Task<bool> CodeInUseAsync(Guid codeId, CancellationToken ct)
    {
        if (await PostedAsync(codeId, ct) || await db.CategoryCodes.AnyAsync(c => c.TaxCodeId == codeId, ct)
            || await db.Settings.AnyAsync(s => s.ExemptCodeId == codeId || s.ZeroRatedCodeId == codeId || s.ExportCodeId == codeId || s.OutOfScopeCodeId == codeId, ct)
            || await db.PartnerProfiles.AnyAsync(p => p.SalesTaxCodeId == codeId || p.PurchaseTaxCodeId == codeId || p.PurchaseWithholdingCodeId == codeId
                                                      || p.SalesWithholdingCodeId == codeId, ct))
        {
            return true;
        }

        foreach (var checker in checkers)
        {
            if (await checker.UsesTaxCodeAsync(codeId, ct))
            {
                return true;
            }
        }

        return false;
    }

    public async Task<bool> CategoryInUseAsync(Guid categoryId, CancellationToken ct)
    {
        if (await db.Settings.AnyAsync(s => s.DefaultCategoryId == categoryId, ct))
        {
            return true;
        }

        foreach (var checker in checkers)
        {
            if (await checker.UsesTaxCategoryAsync(categoryId, ct))
            {
                return true;
            }
        }

        return false;
    }
}

/// <summary>Tax codes and their effective-dated rates (rule R9).</summary>
public sealed class TaxCodeService(TaxDbContext db, TaxUsage usage, IEnumerable<PostingPurposeDefinition> purposes)
{
    private static readonly HashSet<string> Categories = ["S", "Z", "E", "O"];

    /// <summary>The defaults of a kind: calculation order, compound base, inclusion in later bases, and the output and input purposes.</summary>
    public static (int Order, bool Compound, bool Included, string? Output, string? Input) Defaults(TaxKind kind) => kind switch
    {
        TaxKind.Vat => (100, true, false, P.OutputVat, P.InputVat),
        TaxKind.ZeroRated or TaxKind.Exempt or TaxKind.OutOfScope => (100, true, false, P.OutputVat, P.InputVat),
        TaxKind.TableTax => (50, true, true, P.TableTax, null),
        TaxKind.Withholding => (200, false, false, P.WithholdingTaxReceivable, P.WithholdingTaxPayable),
        _ => (10, false, true, P.OutputVat, null),
    };

    public async Task<TaxCode> SaveAsync(TaxCode? code, SaveTaxCodeRequest r, CancellationToken ct)
    {
        var country = TaxText.Upper(r.Country);
        if (country.Length != 2 || !country.All(char.IsAsciiLetterUpper))
        {
            throw ApiException.Validation("country", "INVALID");
        }

        var category = TaxText.Trim(r.Category, 2)?.ToUpperInvariant();
        if (category is not null && !Categories.Contains(category))
        {
            throw ApiException.Validation("category", "INVALID");
        }

        var output = Purpose(r.OutputPurpose, "outputPurpose");
        var input = Purpose(r.InputPurpose, "inputPurpose");
        var defaults = Defaults(r.Kind);
        var created = code is null;
        if (code is null)
        {
            if (r.Rate is not { } firstRate || r.ValidFrom is not { } from)
            {
                throw ApiException.Validation("rate", "REQUIRED");
            }

            code = new TaxCode { Country = country, Kind = r.Kind, RateKind = r.RateKind };
            code.Rates.Add(new TaxRate { TaxCodeId = code.Id, ValidFrom = from, Rate = TaxKinds.IsZeroRate(r.Kind) ? 0 : firstRate });
            code.CalculationOrder = r.CalculationOrder ?? defaults.Order;
            code.CompoundBase = r.CompoundBase ?? defaults.Compound;
            code.IncludedInLaterBases = r.IncludedInLaterBases ?? defaults.Included;
            code.OutputPurpose = output.Given ? output.Value : defaults.Output;
            code.InputPurpose = input.Given ? input.Value : defaults.Input;
            db.Codes.Add(code);
        }
        else
        {
            if (!string.IsNullOrEmpty(r.RowVersion))
            {
                db.Entry(code).Property(c => c.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
            }

            var order = r.CalculationOrder ?? code.CalculationOrder;
            var compound = r.CompoundBase ?? code.CompoundBase;
            var included = r.IncludedInLaterBases ?? code.IncludedInLaterBases;
            var changesCalculation = code.Country != country || code.Kind != r.Kind || code.RateKind != r.RateKind || code.CalculationOrder != order
                                     || code.CompoundBase != compound || code.IncludedInLaterBases != included || code.Code != TaxText.Upper(r.Code);
            if (changesCalculation && await usage.PostedAsync(code.Id, ct))
            {
                throw ApiException.Conflict(TaxErrorCodes.CodeInUse, "Posted documents used the code: only its names, authority codes and purposes can change; add a new code instead.");
            }

            code.Country = country;
            code.Kind = r.Kind;
            code.RateKind = r.RateKind;
            code.CalculationOrder = order;
            code.CompoundBase = compound;
            code.IncludedInLaterBases = included;
            if (output.Given)
            {
                code.OutputPurpose = output.Value;
            }

            if (input.Given)
            {
                code.InputPurpose = input.Value;
            }
        }

        code.Code = r.Code.Trim().ToUpperInvariant();
        code.NameAr = r.NameAr.Trim();
        code.NameEn = string.IsNullOrWhiteSpace(r.NameEn) ? code.NameAr : r.NameEn.Trim();
        code.AuthorityTaxType = TaxText.Trim(r.AuthorityTaxType, 10)?.ToUpperInvariant();
        code.AuthoritySubtype = TaxText.Trim(r.AuthoritySubtype, 20);
        code.Category = category;
        code.ExemptionReasonCode = TaxText.Trim(r.ExemptionReasonCode, 30)?.ToUpperInvariant();
        code.ExemptionReasonAr = TaxText.Trim(r.ExemptionReasonAr, 300);
        code.ExemptionReasonEn = TaxText.Trim(r.ExemptionReasonEn, 300);
        code.IsExport = r.IsExport;
        code.IsActive = r.IsActive;
        code.Notes = TaxText.Trim(r.Notes, 1000);
        if (code.Kind == TaxKind.Withholding && code.RateKind != TaxRateKind.Percent || TaxKinds.IsZeroRate(code.Kind) && code.RateKind != TaxRateKind.Percent)
        {
            throw ApiException.Validation("rateKind", "INVALID");
        }

        if (await db.Codes.AnyAsync(c => c.Country == code.Country && c.Code == code.Code && c.Id != code.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        if (created)
        {
            TaxRates.Validate(code.Rates.Select(x => new TaxRatePeriod(x.Id, x.ValidFrom, x.ValidTo, x.Rate)).ToList());
        }

        await db.SaveChangesAsync(ct);
        return code;
    }

    private (bool Given, string? Value) Purpose(string? purpose, string field)
    {
        if (purpose is null)
        {
            return (false, null);
        }

        if (purpose.Trim().Length == 0)
        {
            return (true, null);
        }

        var key = purpose.Trim();
        if (purposes.All(p => p.Key != key))
        {
            throw ApiException.Validation(field, AccountingErrorCodes.UnknownPurpose);
        }

        return (true, key);
    }

    /// <summary>
    /// A new rate from <paramref name="r"/>.ValidFrom: the open period before it closes the day before. Once posted documents used the
    /// code, a new rate must start after the last of them (<c>TAX_RATE_PAST_DATED</c>): history is appended, never rewritten.
    /// </summary>
    public async Task<TaxCode> AddRateAsync(TaxCode code, SaveTaxRateRequest r, CancellationToken ct)
    {
        if (await usage.LastPostedAsync(code.Id, ct) is { } last && r.ValidFrom <= last)
        {
            throw ApiException.Conflict(TaxErrorCodes.RatePastDated, details: new { lastPosted = last });
        }

        var periods = TaxRates.Append(Periods(code), r.ValidFrom, TaxKinds.IsZeroRate(code.Kind) ? 0 : r.Rate, r.ValidTo);
        foreach (var rate in code.Rates)
        {
            rate.ValidTo = periods.First(p => p.Id == rate.Id).ValidTo;
        }

        var added = new TaxRate { TaxCodeId = code.Id, ValidFrom = r.ValidFrom, ValidTo = r.ValidTo, Rate = periods[^1].Rate };
        code.Rates.Add(added);
        db.Rates.Add(added);
        await db.SaveChangesAsync(ct);
        return code;
    }

    /// <summary>Changes a period no posted document used (else <c>TAX_RATE_IN_USE</c>).</summary>
    public async Task<TaxCode> UpdateRateAsync(TaxCode code, Guid rateId, SaveTaxRateRequest r, CancellationToken ct)
    {
        var rate = code.Rates.FirstOrDefault(x => x.Id == rateId) ?? throw ApiException.NotFound(TaxErrorCodes.RateNotFound);
        await EnsureUnusedAsync(code.Id, rate.ValidFrom, rate.ValidTo, ct);
        await EnsureUnusedAsync(code.Id, r.ValidFrom, r.ValidTo, ct);
        var periods = Periods(code).Select(p => p.Id == rateId ? new TaxRatePeriod(rateId, r.ValidFrom, r.ValidTo, r.Rate) : p).ToList();
        TaxRates.Validate(periods);
        rate.ValidFrom = r.ValidFrom;
        rate.ValidTo = r.ValidTo;
        rate.Rate = TaxKinds.IsZeroRate(code.Kind) ? 0 : r.Rate;
        await db.SaveChangesAsync(ct);
        return code;
    }

    public async Task<TaxCode> DeleteRateAsync(TaxCode code, Guid rateId, CancellationToken ct)
    {
        var rate = code.Rates.FirstOrDefault(x => x.Id == rateId) ?? throw ApiException.NotFound(TaxErrorCodes.RateNotFound);
        await EnsureUnusedAsync(code.Id, rate.ValidFrom, rate.ValidTo, ct);
        if (code.Rates.Count == 1)
        {
            throw ApiException.Conflict(TaxErrorCodes.RateInUse, "A code keeps at least one rate.");
        }

        code.Rates.Remove(rate);
        db.Rates.Remove(rate);
        await db.SaveChangesAsync(ct);
        return code;
    }

    private async Task EnsureUnusedAsync(Guid codeId, DateOnly from, DateOnly? to, CancellationToken ct)
    {
        var end = to ?? DateOnly.MaxValue;
        if (await db.Entries.AnyAsync(e => e.TaxCodeId == codeId && e.Date >= from && e.Date <= end, ct))
        {
            throw ApiException.Conflict(TaxErrorCodes.RateInUse, "Posted documents used this rate: add a new effective-dated rate instead.");
        }
    }

    /// <summary>Moves an unused code to the recycle bin (<c>TAX_CODE_IN_USE</c> otherwise).</summary>
    public async Task DeleteAsync(TaxCode code, CancellationToken ct)
    {
        if (await usage.CodeInUseAsync(code.Id, ct))
        {
            throw ApiException.Conflict(TaxErrorCodes.CodeInUse, "The code is used by documents, categories, partner profiles or settings.");
        }

        db.Codes.Remove(code);
        await db.SaveChangesAsync(ct);
    }

    private static List<TaxRatePeriod> Periods(TaxCode code) => code.Rates.Select(x => new TaxRatePeriod(x.Id, x.ValidFrom, x.ValidTo, x.Rate)).ToList();
}

/// <summary>Tax categories, company tax settings, partner tax profiles and unit-code mappings.</summary>
public sealed class TaxSetupService(TaxDbContext db, TaxUsage usage, IOrganizationDirectory organization, IPartnerDirectory partners, ITaxAuthorityAdapters adapters)
{
    public async Task<TaxCategory> SaveCategoryAsync(TaxCategory? category, SaveTaxCategoryRequest r, CancellationToken ct)
    {
        var ids = r.Codes.Select(c => c.TaxCodeId).Distinct().ToList();
        var codes = await db.Codes.AsNoTracking().Where(c => ids.Contains(c.Id)).ToDictionaryAsync(c => c.Id, ct);
        if (codes.Count != ids.Count)
        {
            throw ApiException.Validation("codes", TaxErrorCodes.CodeNotFound);
        }

        if (r.Codes.Any(c => codes[c.TaxCodeId].Kind == TaxKind.Withholding))
        {
            // Withholding follows the partner or the line, never the item.
            throw ApiException.Validation("codes", TaxErrorCodes.CodeNotAllowed);
        }

        foreach (var country in codes.Values.Select(c => c.Country).Distinct())
        {
            foreach (var direction in new[] { TaxDirection.Output, TaxDirection.Input })
            {
                var vat = r.Codes.Count(c => codes[c.TaxCodeId].Country == country && TaxKinds.IsVatLike(codes[c.TaxCodeId].Kind) && (c.Direction ?? direction) == direction);
                if (vat > 1)
                {
                    // A line has one VAT treatment: standard, zero rated, exempt or out of scope.
                    throw ApiException.Validation("codes", TaxErrorCodes.CodeNotAllowed);
                }
            }
        }

        if (category is null)
        {
            category = new TaxCategory();
            db.Categories.Add(category);
        }
        else
        {
            if (!string.IsNullOrEmpty(r.RowVersion))
            {
                db.Entry(category).Property(c => c.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
            }

            db.CategoryCodes.RemoveRange(category.Codes);
            category.Codes = [];
        }

        category.Code = r.Code.Trim().ToUpperInvariant();
        category.NameAr = r.NameAr.Trim();
        category.NameEn = string.IsNullOrWhiteSpace(r.NameEn) ? category.NameAr : r.NameEn.Trim();
        category.IsActive = r.IsActive;
        category.Notes = TaxText.Trim(r.Notes, 1000);
        foreach (var c in r.Codes.DistinctBy(c => c.TaxCodeId))
        {
            var line = new TaxCategoryCode { CategoryId = category.Id, TaxCodeId = c.TaxCodeId, Direction = c.Direction };
            category.Codes.Add(line);
            db.CategoryCodes.Add(line);
        }

        if (await db.Categories.AnyAsync(c => c.Code == category.Code && c.Id != category.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        await db.SaveChangesAsync(ct);
        return category;
    }

    public async Task DeleteCategoryAsync(TaxCategory category, CancellationToken ct)
    {
        if (await usage.CategoryInUseAsync(category.Id, ct))
        {
            throw ApiException.Conflict(TaxErrorCodes.CategoryInUse, "Items or the company settings use the category.");
        }

        db.Categories.Remove(category);
        await db.SaveChangesAsync(ct);
    }

    public async Task<TaxSettings> SaveSettingsAsync(Guid companyId, SaveTaxSettingsRequest r, CancellationToken ct)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        if (r.DefaultCategoryId is { } categoryId && !await db.Categories.AnyAsync(c => c.Id == categoryId, ct))
        {
            throw ApiException.Validation("defaultCategoryId", TaxErrorCodes.CategoryNotFound);
        }

        await CheckCodeAsync(r.ExemptCodeId, "exemptCodeId", company.Country, [TaxKind.Exempt], ct);
        await CheckCodeAsync(r.ZeroRatedCodeId, "zeroRatedCodeId", company.Country, [TaxKind.ZeroRated], ct);
        await CheckCodeAsync(r.ExportCodeId, "exportCodeId", company.Country, [TaxKind.ZeroRated], ct);
        await CheckCodeAsync(r.OutOfScopeCodeId, "outOfScopeCodeId", company.Country, [TaxKind.OutOfScope, TaxKind.Exempt], ct);
        if (adapters.All.All(a => a.Key != r.EInvoicingAdapter || (a.Country is { } c && c != company.Country)))
        {
            throw ApiException.Validation("eInvoicingAdapter", TaxErrorCodes.AdapterUnavailable);
        }

        var settings = await db.Settings.FirstOrDefaultAsync(s => s.CompanyId == companyId, ct);
        if (settings is null)
        {
            settings = new TaxSettings { CompanyId = companyId };
            db.Settings.Add(settings);
        }
        else if (!string.IsNullOrEmpty(r.RowVersion))
        {
            db.Entry(settings).Property(s => s.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
        }

        settings.DefaultCategoryId = r.DefaultCategoryId;
        settings.ExemptCodeId = r.ExemptCodeId;
        settings.ZeroRatedCodeId = r.ZeroRatedCodeId;
        settings.ExportCodeId = r.ExportCodeId;
        settings.OutOfScopeCodeId = r.OutOfScopeCodeId;
        settings.EInvoicingAdapter = r.EInvoicingAdapter;
        settings.PersonIdThreshold = r.PersonIdThreshold;
        await db.SaveChangesAsync(ct);
        return settings;
    }

    public async Task<PartnerTaxProfile> SaveProfileAsync(Guid partnerId, SavePartnerTaxProfileRequest r, CancellationToken ct)
    {
        _ = await partners.FindAsync(partnerId, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.PartnerNotFound);
        TaxKind[] overrides = [TaxKind.Vat, TaxKind.ZeroRated, TaxKind.Exempt, TaxKind.OutOfScope, TaxKind.TableTax, TaxKind.Other];
        await CheckCodeAsync(r.SalesTaxCodeId, "salesTaxCodeId", null, overrides, ct);
        await CheckCodeAsync(r.PurchaseTaxCodeId, "purchaseTaxCodeId", null, overrides, ct);
        await CheckCodeAsync(r.PurchaseWithholdingCodeId, "purchaseWithholdingCodeId", null, [TaxKind.Withholding], ct);
        await CheckCodeAsync(r.SalesWithholdingCodeId, "salesWithholdingCodeId", null, [TaxKind.Withholding], ct);
        var profile = await db.PartnerProfiles.FirstOrDefaultAsync(p => p.PartnerId == partnerId, ct);
        if (profile is null)
        {
            profile = new PartnerTaxProfile { PartnerId = partnerId };
            db.PartnerProfiles.Add(profile);
        }
        else if (!string.IsNullOrEmpty(r.RowVersion))
        {
            db.Entry(profile).Property(p => p.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
        }

        profile.SalesTreatment = r.SalesTreatment;
        profile.SalesTaxCodeId = r.SalesTaxCodeId;
        profile.PurchaseTreatment = r.PurchaseTreatment;
        profile.PurchaseTaxCodeId = r.PurchaseTaxCodeId;
        profile.PurchaseWithholdingCodeId = r.PurchaseWithholdingCodeId;
        profile.SalesWithholdingCodeId = r.SalesWithholdingCodeId;
        profile.Notes = TaxText.Trim(r.Notes, 500);
        await db.SaveChangesAsync(ct);
        return profile;
    }

    public async Task<UnitCodeMapping> SaveUnitAsync(UnitCodeMapping? unit, SaveUnitCodeRequest r, CancellationToken ct)
    {
        if (unit is null)
        {
            unit = new UnitCodeMapping();
            db.UnitCodes.Add(unit);
        }

        unit.Country = TaxText.Upper(r.Country);
        unit.UnitCode = TaxText.Upper(r.UnitCode);
        unit.AuthorityCode = r.AuthorityCode.Trim();
        unit.NameAr = r.NameAr.Trim();
        unit.NameEn = string.IsNullOrWhiteSpace(r.NameEn) ? unit.NameAr : r.NameEn.Trim();
        if (await db.UnitCodes.AnyAsync(u => u.Country == unit.Country && u.UnitCode == unit.UnitCode && u.Id != unit.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        await db.SaveChangesAsync(ct);
        return unit;
    }

    private async Task CheckCodeAsync(Guid? id, string field, string? country, TaxKind[] kinds, CancellationToken ct)
    {
        if (id is not { } codeId)
        {
            return;
        }

        var code = await db.Codes.AsNoTracking().FirstOrDefaultAsync(c => c.Id == codeId, ct) ?? throw ApiException.Validation(field, TaxErrorCodes.CodeNotFound);
        if (country is not null && code.Country != country)
        {
            throw ApiException.Validation(field, TaxErrorCodes.CodeCountryMismatch);
        }

        if (!kinds.Contains(code.Kind))
        {
            throw ApiException.Validation(field, TaxErrorCodes.CodeNotAllowed);
        }
    }
}

// ------------------------------------------------------------------------------------------------
// Contracts for other modules
// ------------------------------------------------------------------------------------------------

internal sealed class TaxCodesContract(TaxDbContext db) : ITaxCodes
{
    public async Task<TaxCodeInfo?> FindAsync(Guid id, CancellationToken ct = default) =>
        (await db.Codes.AsNoTracking().Include(c => c.Rates).FirstOrDefaultAsync(c => c.Id == id, ct))?.ToInfo();

    public async Task<TaxCodeInfo?> FindByCodeAsync(string country, string code, CancellationToken ct = default)
    {
        var c = TaxText.Upper(country);
        var k = TaxText.Upper(code);
        return (await db.Codes.AsNoTracking().Include(x => x.Rates).FirstOrDefaultAsync(x => x.Country == c && x.Code == k, ct))?.ToInfo();
    }

    public async Task<IReadOnlyList<TaxCodeInfo>> ListAsync(string? country = null, bool activeOnly = true, CancellationToken ct = default)
    {
        var query = db.Codes.AsNoTracking().Include(c => c.Rates).AsQueryable();
        if (country is not null)
        {
            var c = TaxText.Upper(country);
            query = query.Where(x => x.Country == c);
        }

        if (activeOnly)
        {
            query = query.Where(x => x.IsActive);
        }

        return (await query.OrderBy(x => x.Country).ThenBy(x => x.CalculationOrder).ThenBy(x => x.Code).ToListAsync(ct)).Select(x => x.ToInfo()).ToList();
    }
}

internal sealed class TaxCategoriesContract(TaxDbContext db, IOrganizationDirectory organization) : ITaxCategories
{
    public async Task<TaxCategoryInfo?> FindAsync(Guid id, CancellationToken ct = default) =>
        (await ListAsync(false, ct)).FirstOrDefault(c => c.Id == id);

    public async Task<TaxCategoryInfo?> FindByCodeAsync(string code, CancellationToken ct = default) =>
        (await ListAsync(false, ct)).FirstOrDefault(c => c.Code == TaxText.Upper(code));

    public async Task<IReadOnlyList<TaxCategoryInfo>> ListAsync(bool activeOnly = true, CancellationToken ct = default)
    {
        var categories = await db.Categories.AsNoTracking().Include(c => c.Codes).Where(c => !activeOnly || c.IsActive).OrderBy(c => c.Code).ToListAsync(ct);
        var ids = categories.SelectMany(c => c.Codes).Select(c => c.TaxCodeId).Distinct().ToList();
        var codes = await db.Codes.AsNoTracking().Where(c => ids.Contains(c.Id)).ToDictionaryAsync(c => c.Id, ct);
        return categories.Select(c => new TaxCategoryInfo(c.Id, c.Code, c.NameAr, c.NameEn, c.IsActive,
            c.Codes.Where(x => codes.ContainsKey(x.TaxCodeId)).Select(x => new TaxCategoryCodeInfo(x.TaxCodeId, codes[x.TaxCodeId].Code, codes[x.TaxCodeId].Country, x.Direction))
                .ToList())).ToList();
    }

    public async Task<IReadOnlyList<TaxCodeInfo>> CodesAsync(Guid categoryId, Guid companyId, TaxDirection direction, CancellationToken ct = default)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var category = await db.Categories.AsNoTracking().Include(c => c.Codes).FirstOrDefaultAsync(c => c.Id == categoryId, ct)
                       ?? throw ApiException.NotFound(TaxErrorCodes.CategoryNotFound);
        var ids = category.Codes.Where(c => c.Direction is null || c.Direction == direction).Select(c => c.TaxCodeId).ToList();
        return (await db.Codes.AsNoTracking().Include(c => c.Rates).Where(c => ids.Contains(c.Id) && c.Country == company.Country).ToListAsync(ct))
            .Select(c => c.ToInfo()).ToList();
    }
}

internal sealed class UnitCodeMappingsContract(TaxDbContext db) : IUnitCodeMappings
{
    public async Task<string?> AuthorityCodeAsync(string country, string unitCode, CancellationToken ct = default)
    {
        var c = TaxText.Upper(country);
        var u = TaxText.Upper(unitCode);
        return await db.UnitCodes.AsNoTracking().Where(x => x.Country == c && x.UnitCode == u).Select(x => x.AuthorityCode).FirstOrDefaultAsync(ct);
    }

    public async Task<IReadOnlyDictionary<string, string>> ForCountryAsync(string country, CancellationToken ct = default)
    {
        var c = TaxText.Upper(country);
        return await db.UnitCodes.AsNoTracking().Where(x => x.Country == c).ToDictionaryAsync(x => x.UnitCode, x => x.AuthorityCode, ct);
    }
}
