using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Tax.Application;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

/// <summary>P8 rules: effective-dated rates (R9), the ZATCA Phase 1 QR code, e-invoice readiness per country, item codes, the VAT return boxes and the register's journal sides.</summary>
public sealed class TaxRulesTests
{
    private static DateOnly D(int y, int m, int d) => new(y, m, d);

    // --------------------------------------------------------------------------------------------
    // Effective dating (rule R9)
    // --------------------------------------------------------------------------------------------

    private static readonly TaxRatePeriod[] EgyptVat = [new(null, D(2016, 9, 8), D(2017, 6, 30), 13m), new(null, D(2017, 7, 1), null, 14m)];

    [Theory]
    [InlineData(2016, 9, 7, null)]
    [InlineData(2016, 9, 8, 13)]
    [InlineData(2017, 6, 30, 13)]
    [InlineData(2017, 7, 1, 14)]
    [InlineData(2099, 1, 1, 14)]
    public void A_rate_is_read_on_the_document_date(int y, int m, int d, int? expected) =>
        Assert.Equal(expected is null ? null : (decimal?)expected, TaxRates.On(EgyptVat, D(y, m, d))?.Rate);

    [Fact]
    public void A_new_rate_closes_the_open_period_the_day_before_and_history_is_never_rewritten()
    {
        var periods = TaxRates.Append([new TaxRatePeriod(Guid.NewGuid(), D(2018, 1, 1), null, 5m)], D(2020, 7, 1), 15m);
        Assert.Equal(D(2020, 6, 30), periods[0].ValidTo);
        Assert.Equal(15m, TaxRates.On(periods, D(2020, 7, 1))!.Rate);
        Assert.Equal(5m, TaxRates.On(periods, D(2020, 6, 30))!.Rate);

        // A rate may not start on or before an existing period's start (that would rewrite history).
        Assert.Equal(TaxErrorCodes.RateOverlap, Assert.Throws<ApiException>(() => TaxRates.Append(periods, D(2020, 7, 1), 16m)).Code);
        Assert.Equal(TaxErrorCodes.RateOverlap, Assert.Throws<ApiException>(() => TaxRates.Append(periods, D(2019, 1, 1), 16m)).Code);
        Assert.Equal(TaxErrorCodes.RateOverlap,
            Assert.Throws<ApiException>(() => TaxRates.Validate([new(null, D(2020, 1, 1), D(2020, 12, 31), 1m), new(null, D(2020, 6, 1), null, 2m)])).Code);
        Assert.Equal(TaxErrorCodes.RateOverlap, Assert.Throws<ApiException>(() => TaxRates.Validate([new(null, D(2020, 1, 1), null, 1m), new(null, D(2021, 1, 1), null, 2m)])).Code);
        Assert.Throws<ApiException>(() => TaxRates.Validate([new(null, D(2020, 2, 1), D(2020, 1, 1), 1m)]));

        // A gap is allowed (a code not in force for a while): no rate in the gap.
        var gap = new TaxRatePeriod[] { new(null, D(2020, 1, 1), D(2020, 1, 31), 1m), new(null, D(2020, 3, 1), null, 2m) };
        TaxRates.Validate(gap);
        Assert.Null(TaxRates.On(gap, D(2020, 2, 15)));
    }

    [Fact]
    public void The_seeds_keep_the_rate_history_of_both_countries()
    {
        var egypt = TaxSeeds.Codes("EG").Single(c => c.Code == "VAT14");
        Assert.Equal([13m, 14m], egypt.Rates.Select(r => r.Rate));
        var saudi = TaxSeeds.Codes("SA").Single(c => c.Code == "VAT15");
        Assert.Equal([5m, 15m], saudi.Rates.Select(r => r.Rate));
        Assert.Equal(D(2020, 7, 1), saudi.Rates[1].From);
        foreach (var code in TaxSeeds.Codes("EG").Concat(TaxSeeds.Codes("SA")))
        {
            TaxRates.Validate(code.Rates.Select(r => new TaxRatePeriod(null, r.From, r.To, r.Rate)).ToList());
        }

        Assert.All(TaxSeeds.Codes("SA").Where(c => TaxKinds.IsZeroRate(c.Kind)), c => Assert.StartsWith("VATEX-SA-", c.Reason));
        Assert.All(TaxSeeds.Codes("EG"), c => Assert.NotNull(c.EtaType));
        Assert.Equal([1m, 3m, 5m], TaxSeeds.Codes("EG").Where(c => c.Kind == TaxKind.Withholding).Select(c => c.Rates[0].Rate).Distinct().Order());
    }

    // --------------------------------------------------------------------------------------------
    // ZATCA Phase 1 QR code
    // --------------------------------------------------------------------------------------------

    [Fact]
    public void The_qr_payload_matches_the_zatca_guideline_example()
    {
        // ZATCA "E-invoicing Detailed Technical Guidelines" v2 (Nov 2022) §6.2: the official example's tags 1–5 (taken from its hex dump and
        // Base64, which agree; the guideline's table has typos), https://zatca.gov.sa/en/E-Invoicing/Introduction/Guidelines/Documents/E-invoicing-Detailed-Technical-Guideline.pdf
        var payload = ZatcaQr.Build("Ahmed Mohamed AL Ahmady", "301121971500003", "2022-03-13T14:40:40Z", "1108.90", "144.9");
        Assert.Equal("ARdBaG1lZCBNb2hhbWVkIEFMIEFobWFkeQIPMzAxMTIxOTcxNTAwMDAzAxQyMDIyLTAzLTEzVDE0OjQwOjQwWgQHMTEwOC45MAUFMTQ0Ljk=", payload);
        var bytes = Convert.FromBase64String(payload);
        Assert.Equal([0x01, 0x17, (byte)'A'], bytes[..3]);
    }

    [Fact]
    public void The_qr_payload_carries_arabic_names_as_utf8_and_decodes_back()
    {
        // The SDK's Simplified_Invoice.xml seller (Arabic and English in one name, 111 UTF-8 bytes).
        const string seller = "شركة توريد التكنولوجيا بأقصى سرعة المحدودة | Maximum Speed Tech Supply LTD";
        var payload = ZatcaQr.Build(seller, "399999999900003", new DateTimeOffset(2022, 8, 17, 17, 41, 8, TimeSpan.Zero), 231.15m, 30.15m);
        var tags = ZatcaQr.Decode(payload);
        Assert.Equal(seller, tags[1]);
        Assert.Equal("399999999900003", tags[2]);
        Assert.Equal("2022-08-17T17:41:08Z", tags[3]);
        Assert.Equal("231.15", tags[4]);
        Assert.Equal("30.15", tags[5]);
        Assert.Equal(System.Text.Encoding.UTF8.GetByteCount(seller), Convert.FromBase64String(payload)[1]);

        // A timestamp in another zone is written in UTC; a value over 255 bytes cannot be one TLV.
        Assert.Equal("2022-08-17T14:41:08Z", ZatcaQr.Timestamp(new DateTimeOffset(2022, 8, 17, 17, 41, 8, TimeSpan.FromHours(3))));
        Assert.Equal(TaxErrorCodes.QrFieldTooLong, Assert.Throws<ApiException>(() => ZatcaQr.Build(new string('ب', 200), "3", "t", "1", "1")).Code);
    }

    // --------------------------------------------------------------------------------------------
    // Item codes
    // --------------------------------------------------------------------------------------------

    [Theory]
    [InlineData("4006381333931", true)]
    [InlineData("4006381333932", false)]
    [InlineData("96385074", true)]
    [InlineData("036000291452", true)]
    [InlineData("10614141000415", true)]
    [InlineData("12345", false)]
    [InlineData("62210314900A9", false)]
    public void Gs1_codes_need_a_valid_check_digit(string code, bool valid) => Assert.Equal(valid, ItemCodes.IsValidGs1(code));

    [Fact]
    public void Egs_codes_carry_the_taxpayer_registration_number()
    {
        Assert.Equal("EG-674859545-123456784", ItemCodes.Egs("674859545", "123456784"));
        Assert.True(ItemCodes.IsValidEgs("EG-674859545-123456784"));
        Assert.True(ItemCodes.IsValidEgs("EG-674859545-A-1", "674859545"));
        Assert.False(ItemCodes.IsValidEgs("EG-674859545-123", "111111111"));
        Assert.False(ItemCodes.IsValidEgs("EG-67485954-123"));
        Assert.False(ItemCodes.IsValidEgs("SA-674859545-123"));
        Assert.False(ItemCodes.IsValidEgs("EG-674859545-"));
    }

    // --------------------------------------------------------------------------------------------
    // E-invoice readiness
    // --------------------------------------------------------------------------------------------

    private static BranchTaxProfile Seller(string country, string? registration = null, string? activity = null, string? building = null, string? postal = null,
        string? district = null, string? branchCode = null) =>
        new(Guid.NewGuid(), Guid.NewGuid(), country, "شركة الاختبار", "Test Co", null, null, "MAIN", "الفرع الرئيسي", "Main", registration, activity, branchCode,
            "شارع التحرير", building, district, "القاهرة", "القاهرة", postal);

    private static TaxCodeInfo Code(string country, TaxKind kind, string? etaType = null, string? subtype = null, string? reason = null) =>
        new(Guid.NewGuid(), country, true, new TaxCodeSnapshot { Id = Guid.NewGuid(), Code = $"{kind}", Kind = kind, AuthorityTaxType = etaType, AuthoritySubtype = subtype,
            ExemptionReasonCode = reason }, [new TaxRatePeriod(null, D(2020, 1, 1), null, 14m)]);

    private static readonly IReadOnlyDictionary<string, string> Units = new Dictionary<string, string> { ["PCS"] = "EA" };

    private static EInvoiceReadinessResult Check(BranchTaxProfile seller, TaxDocumentKind kind, EInvoiceParty? buyer, decimal total, TaxCodeInfo code,
        EInvoiceReadinessLine? line = null)
    {
        line ??= new EInvoiceReadinessLine("صنف", 1, 100, [code.Id], ItemCodeType.GS1, "4006381333931", "PCS");
        var codes = new Dictionary<Guid, TaxCodeInfo> { [code.Id] = code };
        return EInvoiceRules.Check(seller, kind, buyer, total, 25_000m, [line with { TaxCodeIds = [code.Id] }], codes, Units);
    }

    private static PartnerAddressInfo Address(string country) => new("شارع 9", "12", "المعادي", "القاهرة", "القاهرة", "11728", null, country);

    [Fact]
    public void An_egyptian_invoice_needs_the_branch_registration_activity_code_and_eta_codes()
    {
        var vat = Code("EG", TaxKind.Vat, "T1", "V009");
        var ready = Check(Seller("EG", "123456789", "4690", "15", branchCode: "0"), TaxDocumentKind.Invoice,
            new EInvoiceParty(PartnerType.Business, "عميل", "987654321", null, "EG", Address("EG")), 1_000, vat);
        Assert.True(ready.Ready, string.Join(", ", ready.Missing.Select(m => m.Field)));
        Assert.Equal(("ETA", "I", true), (ready.Authority, ready.InvoiceType, ready.Required));

        var missing = Check(Seller("EG", "12345"), TaxDocumentKind.Invoice, new EInvoiceParty(PartnerType.Business, "عميل", null, null, "EG", null), 1_000,
            Code("EG", TaxKind.Vat), new EInvoiceReadinessLine("صنف", 1, 100, [], ItemCodeType.GS1, "4006381333932", "BOX"));
        var fields = missing.Missing.Select(m => m.Field).ToHashSet();
        Assert.False(missing.Ready);
        Assert.Superset(new HashSet<string>
        {
            "branch.taxRegistrationNumber", "branch.activityCode", "branch.taxBranchCode", "branch.buildingNumber", "buyer.taxNumber", "buyer.governorate",
            "lines[0].itemCode", "lines[0].unitCode", "lines[0].taxCodes",
        }, fields);
        Assert.Contains(missing.Missing, m => m.Field == "branch.taxRegistrationNumber" && m.Code == "INVALID");
    }

    [Fact]
    public void An_egyptian_person_needs_a_national_id_only_from_the_threshold()
    {
        var seller = Seller("EG", "123456789", "4690", "15", branchCode: "0");
        var vat = Code("EG", TaxKind.Vat, "T1", "V009");
        var person = new EInvoiceParty(PartnerType.Person, "أحمد", null, null, "EG", null);
        Assert.True(Check(seller, TaxDocumentKind.Invoice, person, 24_999, vat).Ready);
        var above = Check(seller, TaxDocumentKind.Invoice, person, 25_000, vat);
        Assert.Equal("buyer.nationalId", Assert.Single(above.Missing).Field);
        Assert.True(Check(seller, TaxDocumentKind.Invoice, person with { NationalId = "29001011234567" }, 25_000, vat).Ready);

        // A receipt (B2C) needs no buyer; a foreign buyer needs a foreign tax id and country.
        Assert.True(Check(seller, TaxDocumentKind.SimplifiedInvoice, null, 100, vat).Ready);
        Assert.Equal("receipt", Check(seller, TaxDocumentKind.SimplifiedInvoice, null, 100, vat).InvoiceType);
        var foreign = Check(seller, TaxDocumentKind.Invoice, new EInvoiceParty(PartnerType.Foreign, "Acme GmbH", null, null, "EG", null), 100, vat);
        Assert.Equal(["buyer.country", "buyer.taxNumber"], foreign.Missing.Select(m => m.Field).Order());

        // An exempt line needs its ETA subtype.
        var exempt = Check(seller, TaxDocumentKind.SimplifiedInvoice, null, 100, Code("EG", TaxKind.Exempt, "T1"));
        Assert.Equal("lines[0].taxCodes", Assert.Single(exempt.Missing).Field);
    }

    [Fact]
    public void A_saudi_standard_invoice_needs_the_buyer_and_the_national_address_and_a_simplified_one_does_not()
    {
        var seller = Seller("SA", "300000000000003", building: "1234", postal: "12345", district: "العليا");
        var vat = Code("SA", TaxKind.Vat);
        var buyer = new EInvoiceParty(PartnerType.Business, "Buyer Co", "311111111111113", null, "SA", Address("SA"));
        var standard = Check(seller, TaxDocumentKind.Invoice, buyer, 100, vat);
        Assert.True(standard.Ready, string.Join(", ", standard.Missing.Select(m => m.Field)));
        Assert.Equal(("ZATCA", "standard"), (standard.Authority, standard.InvoiceType));

        var noBuyer = Check(seller, TaxDocumentKind.Invoice, null, 100, vat);
        Assert.Equal("buyer", Assert.Single(noBuyer.Missing).Field);
        Assert.Equal("buyer.taxNumber", Assert.Single(Check(seller, TaxDocumentKind.Invoice, buyer with { TaxNumber = "300" }, 100, vat).Missing).Field);
        var simplified = Check(seller, TaxDocumentKind.SimplifiedInvoice, null, 100, vat);
        Assert.True(simplified.Ready);
        Assert.Equal("simplified", simplified.InvoiceType);

        // The seller's VAT number is 15 digits starting and ending with 3; the standard invoice needs the national address.
        var bad = Check(Seller("SA", "123456789012345"), TaxDocumentKind.Invoice, buyer, 100, vat);
        Assert.Superset(new HashSet<string> { "branch.taxRegistrationNumber", "branch.buildingNumber", "branch.postalCode", "branch.district" },
            bad.Missing.Select(m => m.Field).ToHashSet());

        // Zero-rated and exempt lines need their reason; private education and healthcare to a citizen need the buyer's national ID.
        var noReason = Check(seller, TaxDocumentKind.SimplifiedInvoice, null, 100, Code("SA", TaxKind.ZeroRated));
        Assert.Equal("lines[0].taxCodes", Assert.Single(noReason.Missing).Field);
        var education = Check(seller, TaxDocumentKind.SimplifiedInvoice, null, 100, Code("SA", TaxKind.ZeroRated, reason: "VATEX-SA-EDU"));
        Assert.Equal("buyer.nationalId", Assert.Single(education.Missing).Field);
        Assert.Contains(Check(seller, TaxDocumentKind.SimplifiedInvoice, null, 100, Code("EG", TaxKind.Vat)).Missing, m => m.Code == TaxErrorCodes.CodeCountryMismatch);
    }

    [Fact]
    public void Countries_without_an_e_invoicing_mandate_need_nothing()
    {
        var result = Check(Seller("AE"), TaxDocumentKind.Invoice, null, 100, Code("AE", TaxKind.Vat));
        Assert.Equal((false, true, "none"), (result.Required, result.Ready, result.Authority));
    }

    // --------------------------------------------------------------------------------------------
    // The VAT return boxes
    // --------------------------------------------------------------------------------------------

    private static VatReturnRow Row(TaxDirection direction, TaxKind kind, string category, decimal rate, decimal amount, decimal tax, string? reason = null,
        bool export = false, bool import = false, TaxSupplyKind? supply = null, string? type = null) =>
        new(direction, kind, category, rate, reason, type, export, import, supply, amount, tax, 1);

    [Fact]
    public void The_saudi_return_puts_each_supply_in_its_box()
    {
        var boxes = VatReturnRules.Build("SA",
        [
            Row(TaxDirection.Output, TaxKind.Vat, "S", 15, 10_000, 1_500),
            Row(TaxDirection.Output, TaxKind.Vat, "S", 15, -1_000, -150),
            Row(TaxDirection.Output, TaxKind.ZeroRated, "Z", 0, 2_000, 0, "VATEX-SA-HEA"),
            Row(TaxDirection.Output, TaxKind.ZeroRated, "Z", 0, 3_000, 0, "VATEX-SA-35"),
            Row(TaxDirection.Output, TaxKind.ZeroRated, "Z", 0, 4_000, 0, "VATEX-SA-32", export: true),
            Row(TaxDirection.Output, TaxKind.Exempt, "E", 0, 500, 0, "VATEX-SA-29"),
            Row(TaxDirection.Output, TaxKind.OutOfScope, "O", 0, 50, 0, "VATEX-SA-OOS"),
            Row(TaxDirection.Input, TaxKind.Vat, "S", 15, 6_000, 900),
            Row(TaxDirection.Input, TaxKind.Vat, "S", 15, 2_000, 300, import: true),
            Row(TaxDirection.Input, TaxKind.ZeroRated, "Z", 0, 100, 0),
            Row(TaxDirection.Input, TaxKind.Exempt, "E", 0, 200, 0),
        ]).ToDictionary(b => b.Key);
        Assert.Equal((9_000m, 1_350m), (boxes["1"].Amount, boxes["1"].Tax));
        Assert.Equal(2_000m, boxes["2"].Amount);
        Assert.Equal(3_000m, boxes["3"].Amount);
        Assert.Equal(4_000m, boxes["4"].Amount);
        Assert.Equal(500m, boxes["5"].Amount);
        Assert.Equal((18_500m, 1_350m), (boxes["6"].Amount, boxes["6"].Tax));
        Assert.Equal((6_000m, 900m), (boxes["7"].Amount, boxes["7"].Tax));
        Assert.Equal((2_000m, 300m), (boxes["8"].Amount, boxes["8"].Tax));
        Assert.False(boxes["9"].Supported);
        Assert.Equal((8_300m, 1_200m), (boxes["12"].Amount, boxes["12"].Tax));
        Assert.Equal(150m, boxes["13"].Tax);
        Assert.Equal(150m, boxes["16"].Tax);
        Assert.Equal(50m, boxes["oos"].Amount);
    }

    [Fact]
    public void The_egyptian_return_splits_rates_goods_and_services_table_tax_and_inputs()
    {
        var boxes = VatReturnRules.Build("EG",
        [
            Row(TaxDirection.Output, TaxKind.Vat, "S", 14, 10_000, 1_400, supply: TaxSupplyKind.Goods),
            Row(TaxDirection.Output, TaxKind.Vat, "S", 14, 2_000, 280, supply: TaxSupplyKind.Services),
            Row(TaxDirection.Output, TaxKind.Vat, "S", 5, 1_000, 50),
            Row(TaxDirection.Output, TaxKind.ZeroRated, "Z", 0, 3_000, 0, export: true),
            Row(TaxDirection.Output, TaxKind.Exempt, "E", 0, 700, 0),
            Row(TaxDirection.Output, TaxKind.TableTax, "S", 8, 1_000, 80, type: "T2"),
            Row(TaxDirection.Input, TaxKind.Vat, "S", 14, 4_000, 560),
            Row(TaxDirection.Input, TaxKind.Vat, "S", 14, 1_000, 140, supply: TaxSupplyKind.Services),
            Row(TaxDirection.Input, TaxKind.Vat, "S", 14, 2_000, 280, import: true),
            Row(TaxDirection.Input, TaxKind.Vat, "S", 5, 10_000, 500, supply: TaxSupplyKind.CapitalGoods),
            Row(TaxDirection.Input, TaxKind.Withholding, "S", 1, 4_000, 40, type: "T4"),
        ]).ToDictionary(b => b.Key);
        Assert.Equal((10_000m, 1_400m), (boxes["sales.vat.14.goods"].Amount, boxes["sales.vat.14.goods"].Tax));
        Assert.Equal((2_000m, 280m), (boxes["sales.vat.14.services"].Amount, boxes["sales.vat.14.services"].Tax));
        Assert.Equal(50m, boxes["sales.vat.5.goods"].Tax);
        Assert.Equal(3_000m, boxes["sales.zero"].Amount);
        Assert.Equal(700m, boxes["sales.exempt"].Amount);
        Assert.Equal((16_700m, 1_730m), (boxes["sales.total"].Amount, boxes["sales.total"].Tax));
        Assert.Equal(80m, boxes["table.8"].Tax);
        Assert.Equal(80m, boxes["table.total"].Tax);
        Assert.Equal(560m, boxes["inputs.goods.local"].Tax);
        Assert.Equal(280m, boxes["inputs.goods.imported"].Tax);
        Assert.Equal(140m, boxes["inputs.services.local"].Tax);
        Assert.Equal(500m, boxes["inputs.capital.local"].Tax);
        Assert.Equal(1_480m, boxes["inputs.total"].Tax);
        Assert.Equal(250m, boxes["summary.due"].Tax);
        Assert.Equal(40m, boxes["withholding.deducted"].Tax);
    }

    [Theory]
    [InlineData(TaxDirection.Output, TaxKind.Vat, TaxDocumentKind.Invoice, false)]
    [InlineData(TaxDirection.Output, TaxKind.Vat, TaxDocumentKind.CreditNote, true)]
    [InlineData(TaxDirection.Output, TaxKind.Withholding, TaxDocumentKind.Invoice, true)]
    [InlineData(TaxDirection.Input, TaxKind.Vat, TaxDocumentKind.Invoice, true)]
    [InlineData(TaxDirection.Input, TaxKind.Vat, TaxDocumentKind.CreditNote, false)]
    [InlineData(TaxDirection.Input, TaxKind.Withholding, TaxDocumentKind.Invoice, false)]
    [InlineData(TaxDirection.Output, TaxKind.TableTax, TaxDocumentKind.Invoice, false)]
    public void Output_tax_is_a_credit_input_tax_a_debit_and_withholding_the_other_way_round(TaxDirection direction, TaxKind kind, TaxDocumentKind document, bool debit) =>
        Assert.Equal(debit, TaxLedgerService.Debit(direction, kind, document));
}
