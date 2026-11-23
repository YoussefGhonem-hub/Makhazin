using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.Modules.Tax.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Tax.Application;

/// <summary>
/// The starting tax data of a company (ADR 0009 §1): its country's codes with their rate history, the categories with the codes of
/// that country, the unit-code mappings and the company's tax settings. Idempotent: it adds only what is missing, so companies
/// created before P8 (or after sign-up) get it at the next start-up, or on their first tax calculation.
/// </summary>
public sealed class TaxCompanySetup(TaxDbContext db)
{
    public async Task<TaxSettings> EnsureAsync(CompanyInfo company, CancellationToken ct)
    {
        var settings = await db.Settings.FirstOrDefaultAsync(s => s.CompanyId == company.Id, ct);
        if (settings is not null)
        {
            return settings;
        }

        await EnsureCountryAsync(company.Country, ct);
        var codes = await db.Codes.Where(c => c.Country == company.Country).ToDictionaryAsync(c => c.Code, c => c.Id, ct);
        Guid? Code(string key) => codes.TryGetValue(key, out var id) ? id : null;
        var (exempt, zero, export, outOfScope) = TaxSeeds.Treatments(company.Country);
        settings = new TaxSettings
        {
            CompanyId = company.Id,
            DefaultCategoryId = await db.Categories.Where(c => c.Code == "STANDARD").Select(c => (Guid?)c.Id).FirstOrDefaultAsync(ct),
            ExemptCodeId = Code(exempt), ZeroRatedCodeId = Code(zero), ExportCodeId = Code(export), OutOfScopeCodeId = Code(outOfScope),
        };
        db.Settings.Add(settings);
        await db.SaveChangesAsync(ct);
        return settings;
    }

    /// <summary>Adds a country's codes, its category lines and its unit codes, when the tenant has none of that country yet.</summary>
    public async Task EnsureCountryAsync(string country, CancellationToken ct)
    {
        var seeds = TaxSeeds.Codes(country);
        if (seeds.Count == 0)
        {
            return;
        }

        if (!await db.Codes.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(c => c.Country == country, ct))
        {
            var added = new Dictionary<string, TaxCode>();
            foreach (var s in seeds)
            {
                var code = new TaxCode
                {
                    Country = country, Code = s.Code, NameAr = s.NameAr, NameEn = s.NameEn, Kind = s.Kind, RateKind = s.RateKind, CalculationOrder = s.Order,
                    CompoundBase = s.Compound, IncludedInLaterBases = s.Included, OutputPurpose = s.OutputPurpose, InputPurpose = s.InputPurpose,
                    AuthorityTaxType = s.EtaType, AuthoritySubtype = s.EtaSubtype, Category = s.Category, ExemptionReasonCode = s.Reason,
                    ExemptionReasonAr = s.Reason is null ? null : s.NameAr, ExemptionReasonEn = s.ReasonEn, IsExport = s.IsExport, Notes = s.Notes,
                };
                foreach (var r in s.Rates)
                {
                    code.Rates.Add(new TaxRate { TaxCodeId = code.Id, ValidFrom = r.From, ValidTo = r.To, Rate = r.Rate });
                }

                db.Codes.Add(code);
                added[s.Code] = code;
            }

            var categories = await db.Categories.IgnoreQueryFilters([QueryFilters.SoftDelete]).Include(c => c.Codes).ToListAsync(ct);
            foreach (var seed in TaxSeeds.Categories)
            {
                if (!seed.CodesByCountry.TryGetValue(country, out var keys))
                {
                    continue;
                }

                var category = categories.FirstOrDefault(c => c.Code == seed.Code);
                if (category is null)
                {
                    category = new TaxCategory { Code = seed.Code, NameAr = seed.NameAr, NameEn = seed.NameEn };
                    db.Categories.Add(category);
                    categories.Add(category);
                }
                else if (category.DeletedAt is not null)
                {
                    continue;
                }

                foreach (var key in keys.Where(added.ContainsKey))
                {
                    db.CategoryCodes.Add(new TaxCategoryCode { CategoryId = category.Id, TaxCodeId = added[key].Id });
                }
            }
        }

        if (!await db.UnitCodes.AnyAsync(u => u.Country == country, ct))
        {
            foreach (var u in TaxSeeds.Units)
            {
                db.UnitCodes.Add(new UnitCodeMapping
                {
                    Country = country, UnitCode = u.Unit, AuthorityCode = country == "SA" ? u.Zatca : u.Eta, NameAr = u.NameAr, NameEn = u.NameEn,
                });
            }
        }

        await db.SaveChangesAsync(ct);
    }
}

/// <summary>Seeds every company of the tenant (sign-up, and every start-up for companies without tax settings). Runs after the chart (P5).</summary>
internal sealed class TaxSeeder : ITenantSeeder
{
    public int Order => 80;

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var setup = services.GetRequiredService<TaxCompanySetup>();
        foreach (var company in await services.GetRequiredService<IOrganizationDirectory>().ListCompaniesAsync(ct))
        {
            await setup.EnsureAsync(company, ct);
        }
    }
}
