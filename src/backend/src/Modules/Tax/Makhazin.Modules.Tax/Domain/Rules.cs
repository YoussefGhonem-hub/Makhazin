using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Tax.Contracts;

namespace Makhazin.Modules.Tax.Domain;

/// <summary>Tax identifiers of the two countries.</summary>
internal static class TaxIds
{
    private static bool Digits(string? value, int length) => value is not null && value.Length == length && value.All(char.IsAsciiDigit);

    /// <summary>Egypt: the tax registration number has 9 digits.</summary>
    public static bool IsEgyptRegistration(string? value) => Digits(value, 9);

    /// <summary>Egypt: the national ID has 14 digits.</summary>
    public static bool IsEgyptNationalId(string? value) => Digits(value, 14);

    /// <summary>Saudi Arabia: the VAT number has 15 digits and starts and ends with 3.</summary>
    public static bool IsSaudiVat(string? value) => Digits(value, 15) && value![0] == '3' && value[^1] == '3';

    /// <summary>Saudi national address: a building number of 4 digits and a postal code of 5.</summary>
    public static bool IsSaudiBuilding(string? value) => Digits(value, 4);

    public static bool IsSaudiPostalCode(string? value) => Digits(value, 5);
}

/// <summary>
/// The mandatory e-invoice fields per country (ADR 0009 §6): Egypt ETA invoice v1.0 (issuer, receiver by type B/P/F, item codes, unit
/// types, tax types and subtypes); Saudi ZATCA Phase 1 (Implementation Resolution Annex 2: the tax invoice and the simplified tax invoice).
/// </summary>
internal static class EInvoiceRules
{
    private static readonly HashSet<string> CitizenZeroReasons = ["VATEX-SA-EDU", "VATEX-SA-HEA"];

    public static EInvoiceReadinessResult Check(
        BranchTaxProfile seller,
        TaxDocumentKind kind,
        EInvoiceParty? buyer,
        decimal totalBase,
        decimal personIdThreshold,
        IReadOnlyList<EInvoiceReadinessLine> lines,
        IReadOnlyDictionary<Guid, TaxCodeInfo> codes,
        IReadOnlyDictionary<string, string> units)
    {
        var issues = new List<EInvoiceIssue>();
        void Add(string field, string code, string ar, string en) => issues.Add(new EInvoiceIssue(field, code, ar, en));

        switch (seller.Country)
        {
            case "EG":
            {
                var type = kind switch
                {
                    TaxDocumentKind.CreditNote => "C",
                    TaxDocumentKind.DebitNote => "D",
                    TaxDocumentKind.SimplifiedInvoice => "receipt",
                    _ => "I",
                };
                Egypt(seller, kind, buyer, totalBase, personIdThreshold, lines, codes, units, Add);
                return new EInvoiceReadinessResult("EG", "ETA", true, issues.Count == 0, type, issues);
            }

            case "SA":
            {
                var standard = kind != TaxDocumentKind.SimplifiedInvoice;
                Saudi(seller, standard, buyer, lines, codes, units, Add);
                return new EInvoiceReadinessResult("SA", "ZATCA", true, issues.Count == 0, standard ? "standard" : "simplified", issues);
            }

            default:
                return new EInvoiceReadinessResult(seller.Country, "none", false, true, null, []);
        }
    }

    private static void Egypt(BranchTaxProfile seller, TaxDocumentKind kind, EInvoiceParty? buyer, decimal totalBase, decimal threshold,
        IReadOnlyList<EInvoiceReadinessLine> lines, IReadOnlyDictionary<Guid, TaxCodeInfo> codes, IReadOnlyDictionary<string, string> units,
        Action<string, string, string, string> add)
    {
        const string required = "REQUIRED", invalid = "INVALID";
        var registration = seller.RegistrationNumber;
        if (string.IsNullOrWhiteSpace(registration))
        {
            add("branch.taxRegistrationNumber", required, "رقم التسجيل الضريبي للفرع أو الشركة مطلوب", "The branch's or company's tax registration number is required");
        }
        else if (!TaxIds.IsEgyptRegistration(registration))
        {
            add("branch.taxRegistrationNumber", invalid, "رقم التسجيل الضريبي 9 أرقام", "The tax registration number has 9 digits");
        }

        if (string.IsNullOrWhiteSpace(seller.ActivityCode))
        {
            add("branch.activityCode", required, "كود النشاط مطلوب", "The activity code is required");
        }

        if (string.IsNullOrWhiteSpace(seller.TaxBranchCode))
        {
            add("branch.taxBranchCode", required, "كود الفرع في منظومة الفاتورة الإلكترونية مطلوب (0 للفرع الرئيسي)", "The ETA branch ID is required (0 for the main branch)");
        }

        Address(add, "branch", seller.Region, seller.City, seller.Street, seller.BuildingNumber);

        if (buyer is null)
        {
            if (kind != TaxDocumentKind.SimplifiedInvoice)
            {
                add("buyer", required, "بيانات المشتري مطلوبة في الفاتورة الضريبية", "The buyer is required on a tax invoice");
            }
        }
        else
        {
            switch (buyer.Type)
            {
                case PartnerType.Business:
                    Required(add, "buyer.name", buyer.Name, "اسم المشتري", "The buyer's name");
                    if (!TaxIds.IsEgyptRegistration(buyer.TaxNumber))
                    {
                        add("buyer.taxNumber", string.IsNullOrWhiteSpace(buyer.TaxNumber) ? required : invalid, "رقم التسجيل الضريبي للمشتري (9 أرقام)",
                            "The buyer's tax registration number (9 digits)");
                    }

                    Address(add, "buyer", buyer.Address?.Governorate, buyer.Address?.City, buyer.Address?.Street, buyer.Address?.BuildingNumber);
                    break;
                case PartnerType.Person when totalBase >= threshold:
                    Required(add, "buyer.name", buyer.Name, "اسم المشتري", "The buyer's name");
                    if (!TaxIds.IsEgyptNationalId(buyer.NationalId))
                    {
                        add("buyer.nationalId", string.IsNullOrWhiteSpace(buyer.NationalId) ? required : invalid,
                            $"الرقم القومي للمشتري (14 رقم) مطلوب من {threshold:0.##} فأكثر", $"The buyer's national ID (14 digits) is required from {threshold:0.##}");
                    }

                    break;
                case PartnerType.Foreign:
                    Required(add, "buyer.name", buyer.Name, "اسم المشتري", "The buyer's name");
                    if (string.IsNullOrWhiteSpace(buyer.TaxNumber) && string.IsNullOrWhiteSpace(buyer.NationalId))
                    {
                        add("buyer.taxNumber", required, "رقم ضريبة الشركة الأجنبية مطلوب", "The foreign buyer's VAT ID is required");
                    }

                    if (string.IsNullOrWhiteSpace(buyer.Country) || buyer.Country == "EG")
                    {
                        add("buyer.country", invalid, "دولة المشتري الأجنبي", "The foreign buyer's country");
                    }

                    break;
            }
        }

        for (var i = 0; i < lines.Count; i++)
        {
            var line = lines[i];
            var path = $"lines[{i}]";
            Required(add, $"{path}.description", line.Description, "وصف الصنف", "The item description");
            if (line.ItemCodeType is not { } codeType || string.IsNullOrWhiteSpace(line.ItemCode))
            {
                add($"{path}.itemCode", required, "كود الصنف GS1 أو EGS مطلوب", "A GS1 or EGS item code is required");
            }
            else if (!ItemCodes.IsValid(codeType, line.ItemCode, codeType == ItemCodeType.EGS ? registration : null))
            {
                add($"{path}.itemCode", invalid, "كود الصنف غير صحيح", "The item code is not valid");
            }

            Unit(add, path, line.UnitCode, units);
            var lineCodes = Codes(add, path, line, codes, "EG");
            if (lineCodes.Count > 0 && !lineCodes.Any(c => TaxKinds.IsVatLike(c.Snapshot.Kind)))
            {
                add($"{path}.taxCodes", required, "كل سطر عليه نوع ضريبة القيمة المضافة (T1)", "Every line carries a T1 (VAT) tax type");
            }

            foreach (var code in lineCodes)
            {
                if (string.IsNullOrWhiteSpace(code.Snapshot.AuthorityTaxType) || string.IsNullOrWhiteSpace(code.Snapshot.AuthoritySubtype))
                {
                    add($"{path}.taxCodes", required, $"نوع الضريبة والنوع الفرعي في المنظومة للكود {code.Code}", $"The ETA tax type and subtype of {code.Code}");
                }
            }
        }
    }

    private static void Saudi(BranchTaxProfile seller, bool standard, EInvoiceParty? buyer, IReadOnlyList<EInvoiceReadinessLine> lines,
        IReadOnlyDictionary<Guid, TaxCodeInfo> codes, IReadOnlyDictionary<string, string> units, Action<string, string, string, string> add)
    {
        const string required = "REQUIRED", invalid = "INVALID";
        Required(add, "seller.name", seller.CompanyNameAr, "اسم البائع", "The seller's name");
        if (!TaxIds.IsSaudiVat(seller.RegistrationNumber))
        {
            add("branch.taxRegistrationNumber", string.IsNullOrWhiteSpace(seller.RegistrationNumber) ? required : invalid,
                "الرقم الضريبي للبائع (15 رقم يبدأ وينتهي بـ 3)", "The seller's VAT number (15 digits starting and ending with 3)");
        }

        Required(add, "branch.street", seller.Street, "اسم الشارع في عنوان البائع", "The seller's street");
        Required(add, "branch.city", seller.City, "مدينة البائع", "The seller's city");
        if (standard)
        {
            if (!TaxIds.IsSaudiBuilding(seller.BuildingNumber))
            {
                add("branch.buildingNumber", string.IsNullOrWhiteSpace(seller.BuildingNumber) ? required : invalid, "رقم المبنى (4 أرقام)", "The building number (4 digits)");
            }

            if (!TaxIds.IsSaudiPostalCode(seller.PostalCode))
            {
                add("branch.postalCode", string.IsNullOrWhiteSpace(seller.PostalCode) ? required : invalid, "الرمز البريدي (5 أرقام)", "The postal code (5 digits)");
            }

            Required(add, "branch.district", seller.District, "الحي", "The district");
        }

        var citizenZero = lines.SelectMany(l => l.TaxCodeIds).Any(id => codes.TryGetValue(id, out var c) && c.Snapshot.ExemptionReasonCode is { } r && CitizenZeroReasons.Contains(r));
        if (standard)
        {
            if (buyer is null)
            {
                add("buyer", required, "بيانات المشتري مطلوبة في الفاتورة الضريبية", "The buyer is required on a tax invoice");
            }
            else
            {
                Required(add, "buyer.name", buyer.Name, "اسم المشتري", "The buyer's name");
                Required(add, "buyer.address", buyer.Address?.Street ?? buyer.Address?.City, "عنوان المشتري", "The buyer's address");
                if (buyer.Type == PartnerType.Business && buyer.Country == "SA" && !TaxIds.IsSaudiVat(buyer.TaxNumber))
                {
                    add("buyer.taxNumber", string.IsNullOrWhiteSpace(buyer.TaxNumber) ? required : invalid, "الرقم الضريبي للمشتري المسجل",
                        "The VAT number of a registered buyer");
                }
            }
        }

        if (citizenZero && string.IsNullOrWhiteSpace(buyer?.NationalId))
        {
            add("buyer.nationalId", required, "رقم الهوية الوطنية للمشتري (تعليم أو صحة خاصة لمواطن)", "The buyer's national ID (private education or healthcare to a citizen)");
        }

        for (var i = 0; i < lines.Count; i++)
        {
            var line = lines[i];
            var path = $"lines[{i}]";
            Required(add, $"{path}.description", line.Description, "وصف السلعة أو الخدمة", "The description of the goods or services");
            if (line.Quantity <= 0)
            {
                add($"{path}.quantity", invalid, "الكمية", "The quantity");
            }

            if (line.UnitCode is not null)
            {
                Unit(add, path, line.UnitCode, units);
            }

            var lineCodes = Codes(add, path, line, codes, "SA");
            var vat = lineCodes.Where(c => TaxKinds.IsVatLike(c.Snapshot.Kind)).ToList();
            if (vat.Count != 1)
            {
                add($"{path}.taxCodes", required, "كل سطر عليه فئة ضريبة واحدة (S أو Z أو E أو O)", "Every line carries one VAT category (S, Z, E or O)");
            }

            foreach (var code in vat.Where(c => TaxKinds.IsZeroRate(c.Snapshot.Kind) && string.IsNullOrWhiteSpace(c.Snapshot.ExemptionReasonCode)))
            {
                add($"{path}.taxCodes", required, $"سبب الإعفاء أو السعر الصفري للكود {code.Code}", $"The exemption reason of {code.Code}");
            }
        }
    }

    private static List<TaxCodeInfo> Codes(Action<string, string, string, string> add, string path, EInvoiceReadinessLine line,
        IReadOnlyDictionary<Guid, TaxCodeInfo> codes, string country)
    {
        if (line.TaxCodeIds.Count == 0)
        {
            add($"{path}.taxCodes", "REQUIRED", "كل سطر عليه ضريبة", "Every line carries its taxes");
            return [];
        }

        var found = new List<TaxCodeInfo>();
        foreach (var id in line.TaxCodeIds)
        {
            if (!codes.TryGetValue(id, out var code))
            {
                add($"{path}.taxCodes", TaxErrorCodes.CodeNotFound, "كود ضريبة غير موجود", "Unknown tax code");
            }
            else if (code.Country != country)
            {
                add($"{path}.taxCodes", TaxErrorCodes.CodeCountryMismatch, $"الكود {code.Code} ليس لنفس الدولة", $"{code.Code} is another country's code");
            }
            else
            {
                found.Add(code);
            }
        }

        return found;
    }

    private static void Unit(Action<string, string, string, string> add, string path, string? unit, IReadOnlyDictionary<string, string> units)
    {
        if (string.IsNullOrWhiteSpace(unit))
        {
            add($"{path}.unitCode", "REQUIRED", "وحدة القياس مطلوبة", "The unit is required");
        }
        else if (!units.ContainsKey(unit.Trim().ToUpperInvariant()))
        {
            add($"{path}.unitCode", TaxErrorCodes.UnitCodeNotFound, $"الوحدة {unit} غير مربوطة بكود المنظومة", $"The unit {unit} has no authority code");
        }
    }

    private static void Required(Action<string, string, string, string> add, string field, string? value, string ar, string en)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            add(field, "REQUIRED", $"{ar} مطلوب", $"{en} is required");
        }
    }

    private static void Address(Action<string, string, string, string> add, string prefix, string? governorate, string? city, string? street, string? building)
    {
        Required(add, $"{prefix}.governorate", governorate, "المحافظة", "The governorate");
        Required(add, $"{prefix}.city", city, "المدينة", "The city");
        Required(add, $"{prefix}.street", street, "الشارع", "The street");
        Required(add, $"{prefix}.buildingNumber", building, "رقم المبنى", "The building number");
    }
}

/// <summary>Register totals grouped for the VAT return (base currency, signed).</summary>
internal sealed record VatReturnRow(
    TaxDirection Direction,
    TaxKind Kind,
    string Category,
    decimal Rate,
    string? ExemptionReasonCode,
    string? AuthorityTaxType,
    bool IsExport,
    bool IsImport,
    TaxSupplyKind? Supply,
    decimal BaseAmount,
    decimal TaxAmount,
    int Count);

/// <summary>A line of the VAT return. <see cref="Supported"/> false: Makhazin does not fill it yet (the accountant adds it by hand).</summary>
public sealed record VatReturnBox(string Key, string Section, string NameAr, string NameEn, decimal Amount, decimal Tax, int Count = 0, bool Supported = true);

/// <summary>
/// Maps the register to the return of each country (ADR 0009 §5): the Saudi VAT return boxes 1–16 and the Egyptian VAT return
/// (form 10, Decree 403/2023): sales by rate, zero-rated and exempt, the table tax, inputs local and imported by goods, services and
/// capital goods. What Makhazin cannot tell yet (reverse charge, corrections of earlier periods, credit carried forward) is listed
/// as not supported.
/// </summary>
internal static class VatReturnRules
{
    private static readonly HashSet<string> CitizenZeroReasons = ["VATEX-SA-EDU", "VATEX-SA-HEA"];

    private static string R(decimal rate) => rate.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture);

    public static IReadOnlyList<VatReturnBox> Build(string country, IReadOnlyList<VatReturnRow> rows) => country == "SA" ? Saudi(rows) : Egypt(rows);

    private static VatReturnBox Box(string key, string section, string ar, string en, IEnumerable<VatReturnRow> rows, bool supported = true)
    {
        var list = rows.ToList();
        return new VatReturnBox(key, section, ar, en, list.Sum(r => r.BaseAmount), list.Sum(r => r.TaxAmount), list.Sum(r => r.Count), supported);
    }

    private static IReadOnlyList<VatReturnBox> Saudi(IReadOnlyList<VatReturnRow> rows)
    {
        var sales = rows.Where(r => r.Direction == TaxDirection.Output && TaxKinds.IsVatLike(r.Kind)).ToList();
        var purchases = rows.Where(r => r.Direction == TaxDirection.Input && TaxKinds.IsVatLike(r.Kind)).ToList();
        var boxes = new List<VatReturnBox>
        {
            Box("1", "sales", "المبيعات الخاضعة للنسبة الأساسية", "Standard rated sales", sales.Where(r => r.Category == "S")),
            Box("2", "sales", "المبيعات للمواطنين (خدمات صحية خاصة وتعليم خاص) التي تتحملها الدولة",
                "Private healthcare and private education sales to citizens (borne by the State)",
                sales.Where(r => r.Category == "Z" && r.ExemptionReasonCode is { } reason && CitizenZeroReasons.Contains(reason))),
            Box("3", "sales", "المبيعات المحلية الخاضعة لنسبة صفر", "Zero rated domestic sales",
                sales.Where(r => r.Category == "Z" && !r.IsExport && !(r.ExemptionReasonCode is { } reason && CitizenZeroReasons.Contains(reason)))),
            Box("4", "sales", "الصادرات", "Exports", sales.Where(r => r.Category == "Z" && r.IsExport)),
            Box("5", "sales", "المبيعات المعفاة", "Exempt sales", sales.Where(r => r.Category == "E")),
        };
        boxes.Add(new VatReturnBox("6", "sales", "إجمالي المبيعات", "Total sales", boxes.Sum(b => b.Amount), boxes.Sum(b => b.Tax), boxes.Sum(b => b.Count)));
        var purchaseBoxes = new List<VatReturnBox>
        {
            Box("7", "purchases", "المشتريات الخاضعة للنسبة الأساسية", "Standard rated domestic purchases", purchases.Where(r => r.Category == "S" && !r.IsImport)),
            Box("8", "purchases", "الاستيرادات الخاضعة لضريبة القيمة المضافة بالنسبة الأساسية والتي تدفع في الجمارك",
                "Imports subject to VAT paid at customs", purchases.Where(r => r.Category == "S" && r.IsImport)),
            Box("9", "purchases", "الاستيرادات الخاضعة لضريبة القيمة المضافة التي تطبق عليها آلية الاحتساب العكسي",
                "Imports subject to VAT accounted for through the reverse charge mechanism", [], supported: false),
            Box("10", "purchases", "المشتريات الخاضعة لنسبة صفر", "Zero rated purchases", purchases.Where(r => r.Category == "Z")),
            Box("11", "purchases", "المشتريات المعفاة", "Exempt purchases", purchases.Where(r => r.Category == "E")),
        };
        purchaseBoxes.Add(new VatReturnBox("12", "purchases", "إجمالي المشتريات", "Total purchases", purchaseBoxes.Sum(b => b.Amount), purchaseBoxes.Sum(b => b.Tax),
            purchaseBoxes.Sum(b => b.Count)));
        boxes.AddRange(purchaseBoxes);
        var due = boxes.Single(b => b.Key == "6").Tax - boxes.Single(b => b.Key == "12").Tax;
        boxes.Add(new VatReturnBox("13", "summary", "إجمالي ضريبة القيمة المضافة المستحقة عن الفترة الحالية", "Total VAT due for the current period", 0, due));
        boxes.Add(new VatReturnBox("14", "summary", "تصحيحات من الفترات السابقة", "Corrections from previous periods", 0, 0, Supported: false));
        boxes.Add(new VatReturnBox("15", "summary", "ضريبة القيمة المضافة المرحلة من الفترات السابقة", "VAT credit carried forward from previous periods", 0, 0,
            Supported: false));
        boxes.Add(new VatReturnBox("16", "summary", "صافي الضريبة المستحقة (أو المستردة)", "Net VAT due (or reclaimed)", 0, due));
        boxes.Add(Box("oos", "info", "توريدات خارج نطاق الضريبة (لا تظهر في الإقرار)", "Out-of-scope supplies (not on the return)",
            rows.Where(r => r.Kind == TaxKind.OutOfScope)));
        return boxes;
    }

    private static IReadOnlyList<VatReturnBox> Egypt(IReadOnlyList<VatReturnRow> rows)
    {
        var sales = rows.Where(r => r.Direction == TaxDirection.Output).ToList();
        var inputs = rows.Where(r => r.Direction == TaxDirection.Input).ToList();
        var boxes = new List<VatReturnBox>();
        foreach (var rate in sales.Where(r => r.Kind == TaxKind.Vat).Select(r => r.Rate).Distinct().OrderByDescending(r => r))
        {
            var atRate = sales.Where(r => r.Kind == TaxKind.Vat && r.Rate == rate).ToList();
            boxes.Add(Box($"sales.vat.{R(rate)}.goods", "sales", $"مبيعات سلع خاضعة {R(rate)}%", $"Goods sales at {R(rate)}%", atRate.Where(r => r.Supply != TaxSupplyKind.Services)));
            boxes.Add(Box($"sales.vat.{R(rate)}.services", "sales", $"مبيعات خدمات خاضعة {R(rate)}%", $"Services sales at {R(rate)}%",
                atRate.Where(r => r.Supply == TaxSupplyKind.Services)));
        }

        boxes.Add(Box("sales.zero", "sales", "مبيعات بسعر صفر (صادرات)", "Zero-rated sales (exports)", sales.Where(r => r.Kind == TaxKind.ZeroRated)));
        boxes.Add(Box("sales.exempt", "sales", "مبيعات معفاة", "Exempt sales", sales.Where(r => r.Kind == TaxKind.Exempt)));
        var salesVat = boxes.Where(b => b.Section == "sales").ToList();
        boxes.Add(new VatReturnBox("sales.total", "sales", "إجمالي المبيعات وضريبة القيمة المضافة", "Total sales and output VAT", salesVat.Sum(b => b.Amount), salesVat.Sum(b => b.Tax),
            salesVat.Sum(b => b.Count)));

        foreach (var group in sales.Where(r => r.Kind == TaxKind.TableTax).GroupBy(r => (r.AuthorityTaxType, r.Rate)).OrderBy(g => g.Key.AuthorityTaxType))
        {
            var fixedAmount = group.Key.AuthorityTaxType == "T3";
            boxes.Add(Box(fixedAmount ? "table.fixed" : $"table.{R(group.Key.Rate)}", "table", fixedAmount ? "ضريبة جدول بمبلغ ثابت" : $"ضريبة جدول {R(group.Key.Rate)}%",
                fixedAmount ? "Table tax (fixed amount)" : $"Table tax {R(group.Key.Rate)}%", group));
        }

        boxes.Add(Box("table.total", "table", "ضريبة الجدول واجبة الأداء", "Table tax due", sales.Where(r => r.Kind == TaxKind.TableTax)));

        var vatInputs = inputs.Where(r => r.Kind == TaxKind.Vat).ToList();
        var supplies = new (TaxSupplyKind Supply, string Ar, string En)[]
        {
            (TaxSupplyKind.Goods, "سلع", "Goods"), (TaxSupplyKind.Services, "خدمات", "Services"), (TaxSupplyKind.CapitalGoods, "آلات ومعدات", "Machinery and equipment"),
        };
        foreach (var (supply, ar, en) in supplies)
        {
            // A line that does not say what it supplied counts as goods.
            bool Matches(VatReturnRow r) => supply == TaxSupplyKind.Goods ? r.Supply is null or TaxSupplyKind.Goods : r.Supply == supply;
            var key = supply switch { TaxSupplyKind.Services => "services", TaxSupplyKind.CapitalGoods => "capital", _ => "goods" };
            boxes.Add(Box($"inputs.{key}.local", "inputs", $"مدخلات {ar} محلية", $"Local inputs: {en}", vatInputs.Where(r => Matches(r) && !r.IsImport)));
            boxes.Add(Box($"inputs.{key}.imported", "inputs", $"مدخلات {ar} مستوردة", $"Imported inputs: {en}", vatInputs.Where(r => Matches(r) && r.IsImport)));
        }

        boxes.Add(Box("inputs.exempt", "inputs", "مشتريات معفاة أو بسعر صفر", "Exempt and zero-rated purchases",
            inputs.Where(r => r.Kind is TaxKind.Exempt or TaxKind.ZeroRated)));
        var inputBoxes = boxes.Where(b => b.Section == "inputs").ToList();
        boxes.Add(new VatReturnBox("inputs.total", "inputs", "إجمالي المدخلات وضريبتها", "Total inputs and input VAT", inputBoxes.Sum(b => b.Amount), inputBoxes.Sum(b => b.Tax),
            inputBoxes.Sum(b => b.Count)));

        var output = boxes.Single(b => b.Key == "sales.total").Tax;
        var input = boxes.Single(b => b.Key == "inputs.total").Tax;
        boxes.Add(new VatReturnBox("summary.output", "summary", "ضريبة القيمة المضافة على المبيعات", "Output VAT", 0, output));
        boxes.Add(new VatReturnBox("summary.input", "summary", "ضريبة المدخلات", "Input VAT", 0, input));
        boxes.Add(new VatReturnBox("summary.due", "summary", "الضريبة المستحقة (أو الرصيد الدائن)", "VAT due (or credit)", 0, output - input));
        boxes.Add(new VatReturnBox("summary.previousCredit", "summary", "الرصيد الدائن السابق", "Credit brought forward", 0, 0, Supported: false));
        boxes.Add(Box("withholding.deducted", "withholding", "ضريبة الخصم تحت الحساب المخصومة من الموردين (نموذج 41)", "Withholding deducted from vendors (Form 41)",
            inputs.Where(r => r.Kind == TaxKind.Withholding)));
        boxes.Add(Box("withholding.suffered", "withholding", "ضريبة الخصم تحت الحساب التي خصمها العملاء", "Withholding deducted by customers",
            sales.Where(r => r.Kind == TaxKind.Withholding)));
        boxes.Add(Box("oos", "info", "توريدات غير خاضعة (لا تظهر في الإقرار)", "Supplies not subject to VAT (not on the return)", rows.Where(r => r.Kind == TaxKind.OutOfScope)));
        return boxes;
    }
}
