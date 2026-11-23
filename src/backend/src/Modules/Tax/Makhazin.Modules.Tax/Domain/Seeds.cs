using Makhazin.Modules.Tax.Contracts;
using P = Makhazin.Modules.Accounting.Contracts.PostingPurposes;

namespace Makhazin.Modules.Tax.Domain;

internal sealed record RateSeed(DateOnly From, DateOnly? To, decimal Rate);

internal sealed record TaxCodeSeed(
    string Code,
    string NameAr,
    string NameEn,
    TaxKind Kind,
    RateSeed[] Rates,
    string? OutputPurpose,
    string? InputPurpose,
    int Order = 100,
    bool Compound = false,
    bool Included = false,
    TaxRateKind RateKind = TaxRateKind.Percent,
    string? EtaType = null,
    string? EtaSubtype = null,
    string? Category = null,
    string? Reason = null,
    bool IsExport = false,
    string? ReasonEn = null,
    string? Notes = null);

internal sealed record CategorySeed(string Code, string NameAr, string NameEn, IReadOnlyDictionary<string, string[]> CodesByCountry);

internal sealed record UnitSeed(string Unit, string NameAr, string NameEn, string Eta, string Zatca);

/// <summary>
/// The starting tax data of each country (ADR 0009 §1). Rates are data, effective-dated (rule R9), never logic: the history is
/// seeded too (Egypt 13% → 14% on 2017-07-01, Saudi 5% → 15% on 2020-07-01). Everything is editable afterwards.
/// </summary>
internal static class TaxSeeds
{
    public static readonly string[] Countries = ["EG", "SA"];

    private static DateOnly D(int y, int m, int d) => new(y, m, d);

    private const string Vat = P.OutputVat;
    private const string InVat = P.InputVat;

    public static IReadOnlyList<TaxCodeSeed> Codes(string country) => country switch
    {
        "EG" => Egypt,
        "SA" => Saudi,
        _ => [],
    };

    // Egypt: VAT law 67/2016 (13% from 2016-09-08, 14% from 2017-07-01), ETA tax types and subtypes
    // (https://sdk.invoicing.eta.gov.eg/codes/tax-types/), withholding under the income tax law (Form 41).
    private static readonly TaxCodeSeed[] Egypt =
    [
        new("VAT14", "ضريبة القيمة المضافة 14%", "VAT 14%", TaxKind.Vat, [new(D(2016, 9, 8), D(2017, 6, 30), 13m), new(D(2017, 7, 1), null, 14m)], Vat, InVat,
            Compound: true, EtaType: "T1", EtaSubtype: "V009", Category: "S"),
        new("VAT5", "ضريبة القيمة المضافة 5% (آلات ومعدات)", "VAT 5% (machinery and equipment)", TaxKind.Vat, [new(D(2016, 9, 8), null, 5m)], Vat, InVat,
            Compound: true, EtaType: "T1", EtaSubtype: "V010", Category: "S"),
        new("ZERO-EXPORT", "تصدير (سعر صفر)", "Export (zero-rated)", TaxKind.ZeroRated, [new(D(2016, 9, 8), null, 0m)], Vat, InVat, EtaType: "T1", EtaSubtype: "V001",
            Category: "Z", IsExport: true),
        new("EXEMPT", "سلعة أو خدمة معفاة", "Exempt good or service", TaxKind.Exempt, [new(D(2016, 9, 8), null, 0m)], Vat, InVat, EtaType: "T1", EtaSubtype: "V003",
            Category: "E"),
        new("NON-TAX", "سلعة أو خدمة غير خاضعة", "Not subject to VAT", TaxKind.OutOfScope, [new(D(2016, 9, 8), null, 0m)], Vat, InVat, EtaType: "T1",
            EtaSubtype: "V004", Category: "O"),
        new("TBL-8", "ضريبة الجدول 8% (مثال)", "Table tax 8% (example)", TaxKind.TableTax, [new(D(2016, 9, 8), null, 8m)], P.TableTax, null, Order: 50,
            Compound: true, Included: true, EtaType: "T2", EtaSubtype: "Tbl01",
            Notes: "مثال: نسبة ضريبة الجدول تختلف حسب السلعة. Example only: the table tax rate depends on the good."),
        new("TBL-FIXED", "ضريبة الجدول (مبلغ ثابت للوحدة)", "Table tax (fixed amount per unit)", TaxKind.TableTax, [new(D(2016, 9, 8), null, 0m)], P.TableTax, null,
            Order: 40, Included: true, RateKind: TaxRateKind.AmountPerUnit, EtaType: "T3", EtaSubtype: "Tbl02",
            Notes: "حدد المبلغ للوحدة في سعر جديد أو على السطر. Set the amount per unit as a new rate or on the line."),
        Wht("WHT-W001", "خصم تحت حساب الضريبة - مقاولات 1%", "WHT contracting 1%", "W001", 1m),
        Wht("WHT-W002", "خصم تحت حساب الضريبة - توريدات 1%", "WHT supplies 1%", "W002", 1m),
        Wht("WHT-W003", "خصم تحت حساب الضريبة - مشتريات 1%", "WHT purchases 1%", "W003", 1m),
        Wht("WHT-W004", "خصم تحت حساب الضريبة - خدمات 3%", "WHT services 3%", "W004", 3m),
        Wht("WHT-W006", "خصم تحت حساب الضريبة - عمولة وسمسرة 5%", "WHT commission and brokerage 5%", "W006", 5m),
        Wht("WHT-W010", "خصم تحت حساب الضريبة - أتعاب مهنية 5%", "WHT professional fees 5%", "W010", 5m),
    ];

    private static TaxCodeSeed Wht(string code, string ar, string en, string subtype, decimal rate) =>
        new(code, ar, en, TaxKind.Withholding, [new(D(2020, 1, 1), null, rate)], P.WithholdingTaxReceivable, P.WithholdingTaxPayable, Order: 200, EtaType: "T4",
            EtaSubtype: subtype, Notes: "راجع النسبة مع اللائحة التنفيذية السارية. Check the rate against the current executive regulations.");

    // Saudi Arabia: VAT 5% from 2018-01-01, 15% from 2020-07-01; ZATCA categories and exemption reasons from the E-Invoicing XML
    // Implementation Standard v1.2 §11.2.4.
    private static readonly TaxCodeSeed[] Saudi =
    [
        new("VAT15", "ضريبة القيمة المضافة 15%", "VAT 15%", TaxKind.Vat, [new(D(2018, 1, 1), D(2020, 6, 30), 5m), new(D(2020, 7, 1), null, 15m)], Vat, InVat,
            Compound: true, Category: "S"),
        Zero("ZERO-EXP-G", "تصدير سلع (سعر صفر)", "Export of goods (zero-rated)", "VATEX-SA-32", "Export of goods", true),
        Zero("ZERO-EXP-S", "تصدير خدمات (سعر صفر)", "Export of services (zero-rated)", "VATEX-SA-33", "Export of services", true),
        Zero("ZERO-TRANSPORT", "النقل الدولي للسلع (سعر صفر)", "International transport of goods (zero-rated)", "VATEX-SA-34-1", "The international transport of Goods"),
        Zero("ZERO-MED", "الأدوية والمعدات الطبية (سعر صفر)", "Medicines and medical equipment (zero-rated)", "VATEX-SA-35", "Medicines and medical equipment"),
        Zero("ZERO-METALS", "المعادن المؤهلة (سعر صفر)", "Qualifying metals (zero-rated)", "VATEX-SA-36", "Qualifying metals"),
        Zero("ZERO-EDU", "التعليم الخاص للمواطنين", "Private education to citizens", "VATEX-SA-EDU", "Private education to citizen"),
        Zero("ZERO-HEA", "الرعاية الصحية الخاصة للمواطنين", "Private healthcare to citizens", "VATEX-SA-HEA", "Private healthcare to citizen"),
        Exempt("EXEMPT-FIN", "الخدمات المالية (معفاة)", "Financial services (exempt)", "VATEX-SA-29", "Financial services mentioned in Article 29 of the VAT Regulations"),
        Exempt("EXEMPT-LIFE", "التأمين على الحياة (معفى)", "Life insurance (exempt)", "VATEX-SA-29-7", "Life insurance services mentioned in Article 29 of the VAT Regulations"),
        Exempt("EXEMPT-RE", "التوريدات العقارية (معفاة)", "Real estate (exempt)", "VATEX-SA-30", "Real estate transactions mentioned in Article 30 of the VAT Regulations"),
        new("OOS", "خارج نطاق ضريبة القيمة المضافة", "Not subject to VAT", TaxKind.OutOfScope, [new(D(2018, 1, 1), null, 0m)], Vat, InVat, Category: "O",
            Reason: "VATEX-SA-OOS", ReasonEn: "Not subject to VAT"),
    ];

    private static TaxCodeSeed Zero(string code, string ar, string en, string reason, string reasonEn, bool export = false) =>
        new(code, ar, en, TaxKind.ZeroRated, [new(D(2018, 1, 1), null, 0m)], Vat, InVat, Category: "Z", Reason: reason, IsExport: export, ReasonEn: reasonEn);

    private static TaxCodeSeed Exempt(string code, string ar, string en, string reason, string reasonEn) =>
        new(code, ar, en, TaxKind.Exempt, [new(D(2018, 1, 1), null, 0m)], Vat, InVat, Category: "E", Reason: reason, ReasonEn: reasonEn);

    public static readonly CategorySeed[] Categories =
    [
        new("STANDARD", "خاضع للضريبة بالسعر العام", "Standard rated", new Dictionary<string, string[]> { ["EG"] = ["VAT14"], ["SA"] = ["VAT15"] }),
        new("ZERO", "سعر صفر", "Zero rated", new Dictionary<string, string[]> { ["EG"] = ["ZERO-EXPORT"], ["SA"] = ["ZERO-MED"] }),
        new("EXEMPT", "معفى", "Exempt", new Dictionary<string, string[]> { ["EG"] = ["EXEMPT"], ["SA"] = ["EXEMPT-FIN"] }),
        new("OUT-OF-SCOPE", "غير خاضع للضريبة", "Not subject to VAT", new Dictionary<string, string[]> { ["EG"] = ["NON-TAX"], ["SA"] = ["OOS"] }),
        new("TABLE-8", "سلع جدول 8% + قيمة مضافة (مثال)", "Table goods 8% + VAT (example)", new Dictionary<string, string[]> { ["EG"] = ["TBL-8", "VAT14"] }),
    ];

    /// <summary>The codes the partner treatments resolve to, per country (exempt, zero-rated, export, out of scope).</summary>
    public static (string Exempt, string Zero, string Export, string OutOfScope) Treatments(string country) => country switch
    {
        "SA" => ("EXEMPT-FIN", "ZERO-MED", "ZERO-EXP-G", "OOS"),
        _ => ("EXEMPT", "ZERO-EXPORT", "ZERO-EXPORT", "NON-TAX"),
    };

    /// <summary>Common units: ETA unit types (https://sdk.invoicing.eta.gov.eg/codes/unit-types/) and UN/ECE Recommendation 20 codes for ZATCA.</summary>
    public static readonly UnitSeed[] Units =
    [
        new("PCS", "قطعة", "Piece", "EA", "PCE"),
        new("KG", "كيلوجرام", "Kilogram", "KGM", "KGM"),
        new("G", "جرام", "Gram", "GRM", "GRM"),
        new("TON", "طن", "Tonne", "TNE", "TNE"),
        new("L", "لتر", "Litre", "LTR", "LTR"),
        new("ML", "ملليلتر", "Millilitre", "MLT", "MLT"),
        new("M", "متر", "Metre", "M", "MTR"),
        new("CM", "سنتيمتر", "Centimetre", "CMT", "CMT"),
        new("M2", "متر مربع", "Square metre", "MTK", "MTK"),
        new("M3", "متر مكعب", "Cubic metre", "MTQ", "MTQ"),
        new("BOX", "علبة", "Box", "BOX", "BX"),
        new("CTN", "كرتونة", "Carton", "CT", "CT"),
        new("PACK", "عبوة", "Pack", "PK", "PK"),
        new("BAG", "كيس", "Bag", "BG", "BG"),
        new("BOTTLE", "زجاجة", "Bottle", "BO", "BO"),
        new("DOZEN", "دستة", "Dozen", "DZN", "DZN"),
        new("SET", "طقم", "Set", "SET", "SET"),
        new("PAIR", "زوج", "Pair", "PR", "PR"),
        new("ROLL", "لفة", "Roll", "RO", "RO"),
        new("HOUR", "ساعة", "Hour", "HUR", "HUR"),
        new("DAY", "يوم", "Day", "DAY", "DAY"),
        new("MONTH", "شهر", "Month", "MON", "MON"),
    ];
}
