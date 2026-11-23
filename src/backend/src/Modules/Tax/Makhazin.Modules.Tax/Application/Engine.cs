using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.Modules.Tax.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Tax.Application;

/// <summary>
/// The tax engine (ADR 0009 §2–§3): resolves each line's codes (item category → partner override → line codes, plus withholding),
/// reads their rates on the document date (rule R9), and runs <see cref="TaxCalculator"/> with the company country's rules.
/// </summary>
internal sealed class TaxEngine(
    TaxDbContext db,
    TaxCompanySetup setup,
    IOrganizationDirectory organization,
    IExchangeRates rates,
    IPermissionChecker permissions,
    ICurrentUser user) : ITaxEngine
{
    private Dictionary<Guid, TaxCode>? _codes;
    private readonly Dictionary<Guid, TaxCategory?> _categories = [];

    public async Task<TaxRoundingRules> RulesAsync(Guid companyId, string? currencyCode = null, CancellationToken ct = default)
    {
        var company = await CompanyAsync(companyId, ct);
        var currency = (currencyCode ?? company.BaseCurrency).Trim().ToUpperInvariant();
        return TaxRoundingRules.For(company.Country, await rates.DecimalsAsync(currency, ct));
    }

    public async Task<IReadOnlyList<TaxCalculationTax>> RatesOnAsync(Guid companyId, DateOnly date, CancellationToken ct = default)
    {
        var company = await CompanyAsync(companyId, ct);
        await setup.EnsureAsync(company, ct);
        var codes = await db.Codes.AsNoTracking().Include(c => c.Rates).Where(c => c.Country == company.Country && c.IsActive).OrderBy(c => c.Code).ToListAsync(ct);
        return codes.Select(c => (Code: c, Rate: TaxRates.On(c.ToInfo().Rates, date))).Where(x => x.Rate is not null)
            .Select(x => new TaxCalculationTax(x.Code.ToSnapshot(), x.Rate!.Rate)).ToList();
    }

    public async Task<Guid?> DefaultCategoryAsync(Guid companyId, CancellationToken ct = default)
    {
        var company = await CompanyAsync(companyId, ct);
        return (await setup.EnsureAsync(company, ct)).DefaultCategoryId;
    }

    public async Task<TaxDocumentResult> CalculateAsync(TaxDocumentRequest r, CancellationToken ct = default)
    {
        var company = await CompanyAsync(r.CompanyId, ct);
        var currency = (r.CurrencyCode ?? company.BaseCurrency).Trim().ToUpperInvariant();
        var rules = TaxRoundingRules.For(company.Country, await rates.DecimalsAsync(currency, ct));
        var settings = await setup.EnsureAsync(company, ct);
        if (r.Lines is not { Count: > 0 })
        {
            throw ApiException.Validation("lines", "REQUIRED");
        }

        var profile = r.PartnerId is { } partnerId ? await db.PartnerProfiles.AsNoTracking().FirstOrDefaultAsync(p => p.PartnerId == partnerId, ct) : null;
        var lines = new List<TaxCalculationLine>();
        var resolutions = new List<IReadOnlyList<TaxResolutionStep>>();
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var line = r.Lines[i];
            var (codes, steps) = await ResolveAsync(r, line, i, company, settings, profile, ct);
            var amounts = line.Amounts ?? [];
            if (amounts.Any(a => codes.All(c => c.Id != a.TaxCodeId) || a.Amount < 0))
            {
                throw ApiException.BadRequest(TaxErrorCodes.AmountMismatch, details: new { line = i });
            }

            var taxes = codes.Select(c => new TaxCalculationTax(c.ToSnapshot(), RateOn(c, r.Date, i), amounts.FirstOrDefault(a => a.TaxCodeId == c.Id)?.Amount)).ToList();
            lines.Add(new TaxCalculationLine
            {
                Key = line.Key, Quantity = line.Quantity, UnitPrice = line.UnitPrice, DiscountPercent = line.DiscountPercent, DiscountAmount = line.DiscountAmount,
                ItemsDiscount = line.ItemsDiscount, ValueDifference = line.ValueDifference, Taxes = taxes,
            });
            resolutions.Add(steps);
        }

        var result = TaxCalculator.Calculate(new TaxCalculationInput
        {
            Rules = rules, Direction = r.Direction, PricesIncludeTax = r.PricesIncludeTax, Lines = lines, DocumentDiscount = r.DocumentDiscount, ExtraDiscount = r.ExtraDiscount,
        });
        return result with
        {
            Country = company.Country, CurrencyCode = currency,
            Lines = result.Lines.Select((l, i) => l with { Resolution = resolutions[i] }).ToList(),
        };
    }

    private async Task<(List<TaxCode> Codes, List<TaxResolutionStep> Steps)> ResolveAsync(TaxDocumentRequest r, TaxLineRequest line, int index, CompanyInfo company,
        TaxSettings settings, PartnerTaxProfile? profile, CancellationToken ct)
    {
        var steps = new List<TaxResolutionStep>();
        var codes = new List<TaxCode>();
        var field = $"lines[{index}]";

        // 1. The item's category, else the company's default category.
        var categoryId = line.TaxCategoryId ?? (line.TaxCodeIds is null && r.UseCompanyDefaultCategory ? settings.DefaultCategoryId : null);
        if (categoryId is { } catId)
        {
            codes = await CategoryCodesAsync(catId, company.Country, r.Direction, field, ct);
            steps.Add(new TaxResolutionStep(line.TaxCategoryId is null ? TaxResolutionSource.CompanyDefault : TaxResolutionSource.ItemCategory,
                codes.Select(c => c.Code).ToList(), CategoryId: catId));
        }

        // 2. The partner's treatment or code replaces them.
        if (profile is not null)
        {
            var (treatment, codeId) = profile.For(r.Direction);
            var target = codeId ?? (treatment == TaxTreatment.Standard ? null : settings.CodeFor(treatment));
            if (target is { } targetId)
            {
                var code = await CodeAsync(targetId, field, ct, requireActive: false);
                if (code.Country != company.Country)
                {
                    steps.Add(new TaxResolutionStep(TaxResolutionSource.PartnerOverride, [code.Code], Applied: false, Treatment: treatment,
                        Note: "The partner's code belongs to another country."));
                }
                else
                {
                    Check(code, company.Country, field);
                    codes = [code];
                    steps.Add(new TaxResolutionStep(TaxResolutionSource.PartnerOverride, [code.Code], Treatment: codeId is null ? treatment : null));
                }
            }
        }

        // 3. The line's own codes replace them (a change needs the override permission).
        Guid? manualWithholding = null;
        if (line.TaxCodeIds is { } manualIds)
        {
            var manual = new List<TaxCode>();
            foreach (var id in manualIds.Distinct())
            {
                var code = await CodeAsync(id, field, ct);
                Check(code, company.Country, field);
                if (code.Kind == TaxKind.Withholding)
                {
                    manualWithholding = code.Id;
                }
                else
                {
                    manual.Add(code);
                }
            }

            var changed = codes.Count > 0 && !codes.Select(c => c.Id).ToHashSet().SetEquals(manual.Select(c => c.Id));
            if (changed && r.CheckOverridePermission && !user.IsSystem && !await permissions.HasAsync(TaxPermissions.OverrideLineTax, ct))
            {
                throw new ApiException(403, ErrorCodes.PermissionDenied, details: new { permission = TaxPermissions.OverrideLineTax, line = index });
            }

            codes = manual;
            steps.Add(new TaxResolutionStep(TaxResolutionSource.LineOverride, manual.Select(c => c.Code).ToList()));
        }

        // 4. Withholding: the line's, else the partner's for the direction.
        if (r.ApplyWithholding && !line.NoWithholding && (line.WithholdingTaxCodeId ?? manualWithholding ?? profile?.WithholdingFor(r.Direction)) is { } whtId)
        {
            var wht = await CodeAsync(whtId, field, ct);
            if (wht.Kind != TaxKind.Withholding)
            {
                throw ApiException.BadRequest(TaxErrorCodes.CodeNotAllowed, details: new { line = index, code = wht.Code });
            }

            if (wht.Country == company.Country)
            {
                codes.Add(wht);
                steps.Add(new TaxResolutionStep(TaxResolutionSource.Withholding, [wht.Code]));
            }
            else
            {
                steps.Add(new TaxResolutionStep(TaxResolutionSource.Withholding, [wht.Code], Applied: false, Note: "The withholding code belongs to another country."));
            }
        }

        return (codes, steps);
    }

    private async Task<List<TaxCode>> CategoryCodesAsync(Guid categoryId, string country, TaxDirection direction, string field, CancellationToken ct)
    {
        if (!_categories.TryGetValue(categoryId, out var category))
        {
            category = await db.Categories.AsNoTracking().Include(c => c.Codes).FirstOrDefaultAsync(c => c.Id == categoryId, ct);
            _categories[categoryId] = category;
        }

        if (category is null)
        {
            throw ApiException.BadRequest(TaxErrorCodes.CategoryNotFound, details: new { field, categoryId });
        }

        var codes = new List<TaxCode>();
        foreach (var line in category.Codes.Where(c => c.Direction is null || c.Direction == direction))
        {
            var code = await CodeAsync(line.TaxCodeId, field, ct, requireActive: false);
            if (code.Country == country)
            {
                Check(code, country, field);
                codes.Add(code);
            }
        }

        if (codes.Count == 0)
        {
            throw ApiException.BadRequest(TaxErrorCodes.CategoryNotConfigured, details: new { field, category = category.Code, country, direction });
        }

        return codes;
    }

    private async Task<TaxCode> CodeAsync(Guid id, string field, CancellationToken ct, bool requireActive = true)
    {
        _codes ??= [];
        if (!_codes.TryGetValue(id, out var code))
        {
            code = await db.Codes.AsNoTracking().Include(c => c.Rates).FirstOrDefaultAsync(c => c.Id == id, ct)
                   ?? throw ApiException.BadRequest(TaxErrorCodes.CodeNotFound, details: new { field, taxCodeId = id });
            _codes[id] = code;
        }

        if (requireActive && !code.IsActive)
        {
            throw ApiException.BadRequest(TaxErrorCodes.CodeInactive, details: new { field, code = code.Code });
        }

        return code;
    }

    private static void Check(TaxCode code, string country, string field)
    {
        if (code.Country != country)
        {
            throw ApiException.BadRequest(TaxErrorCodes.CodeCountryMismatch, details: new { field, code = code.Code, country });
        }

        if (!code.IsActive)
        {
            throw ApiException.BadRequest(TaxErrorCodes.CodeInactive, details: new { field, code = code.Code });
        }
    }

    private static decimal RateOn(TaxCode code, DateOnly date, int line) =>
        TaxRates.On(code.Rates.Select(x => new TaxRatePeriod(x.Id, x.ValidFrom, x.ValidTo, x.Rate)), date)?.Rate
        ?? throw ApiException.BadRequest(TaxErrorCodes.RateNotFound, details: new { line, code = code.Code, date });

    private async Task<CompanyInfo> CompanyAsync(Guid companyId, CancellationToken ct) =>
        await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
}
