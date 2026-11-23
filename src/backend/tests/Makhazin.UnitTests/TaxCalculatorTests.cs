using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

/// <summary>
/// P8: the tax calculator. The official samples of both authorities are the exit criterion ("rounding tests match the authority's
/// sample calculations for both countries"); the rule-based tests cover what the samples do not.
/// </summary>
public sealed class TaxCalculatorTests
{
    private static readonly TaxRoundingRules Eta = TaxRoundingRules.For("EG");
    private static readonly TaxRoundingRules Zatca = TaxRoundingRules.For("SA");
    private static readonly TaxRoundingRules PerLine = TaxRoundingRules.For("AE");

    // Egyptian codes configured as the seeded ones (T1 on net + table tax + taxable fees + value difference; T2 on net + fees + T3).
    private static TaxCodeSnapshot T(string type, TaxKind kind, int order, bool compound, bool included, TaxRateKind rateKind = TaxRateKind.Percent) => new()
    {
        Id = Guid.NewGuid(), Code = type, NameAr = type, NameEn = type, Kind = kind, RateKind = rateKind, CalculationOrder = order, CompoundBase = compound,
        IncludedInLaterBases = included, AuthorityTaxType = type, AuthoritySubtype = type + "-sub", OutputPurpose = "outputVat", InputPurpose = "inputVat",
    };

    private static readonly TaxCodeSnapshot Vat14 = T("T1", TaxKind.Vat, 100, compound: true, included: false);
    private static readonly TaxCodeSnapshot Table = T("T2", TaxKind.TableTax, 50, compound: true, included: true);
    private static readonly TaxCodeSnapshot TableFixed = T("T3", TaxKind.TableTax, 40, compound: false, included: true, TaxRateKind.AmountPerUnit);
    private static readonly TaxCodeSnapshot Wht = T("T4", TaxKind.Withholding, 200, compound: false, included: false) with { OutputPurpose = "withholdingTaxReceivable" };

    private static TaxCodeSnapshot Vat(string code = "VAT", string? category = "S") => new()
    {
        Id = Guid.NewGuid(), Code = code, Kind = TaxKind.Vat, CompoundBase = true, Category = category, OutputPurpose = "outputVat", InputPurpose = "inputVat",
    };

    private static TaxCodeSnapshot Zero(string reason) => new()
    {
        Id = Guid.NewGuid(), Code = "Z-" + reason, Kind = TaxKind.ZeroRated, Category = "Z", ExemptionReasonCode = reason, OutputPurpose = "outputVat",
    };

    private static TaxCalculationLine Line(decimal quantity, decimal price, params TaxCalculationTax[] taxes) => new() { Quantity = quantity, UnitPrice = price, Taxes = taxes };

    private static TaxDocumentResult Calc(TaxRoundingRules rules, bool inclusive, params TaxCalculationLine[] lines) =>
        TaxCalculator.Calculate(new TaxCalculationInput { Rules = rules, PricesIncludeTax = inclusive, Lines = lines });

    private static decimal Tax(TaxLineResult line, string code) => line.Taxes.Single(t => t.Code.Code == code).Amount;

    private static void AssertIdentities(TaxDocumentResult r)
    {
        Assert.Equal(r.Total, r.NetTotal + r.TaxTotal - TaxCalculator.Round(r.ItemsDiscountTotal, r.Rules.CurrencyDecimals) - TaxCalculator.Round(r.ExtraDiscount, r.Rules.CurrencyDecimals)
                              + r.RoundingAdjustment);
        Assert.Equal(r.Payable, r.Total - r.WithholdingTotal);
        Assert.Equal(r.NetTotal, r.Lines.Sum(l => l.PostingNet));
        Assert.Equal(r.TaxTotal, r.Taxes.Where(t => !t.IsWithholding).Sum(t => t.Amount));
        foreach (var value in new[] { r.NetTotal, r.TaxTotal, r.WithholdingTotal, r.Total, r.Payable, r.RoundingAdjustment })
        {
            Assert.Equal(value, TaxCalculator.Round(value, r.Rules.CurrencyDecimals));
        }
    }

    // --------------------------------------------------------------------------------------------
    // Exit criterion, Egypt: the ETA's own sample document.
    // Source: ETA Postman collection "Egyptian eInvoicing SDK" R3.0, request "eInvoicing/Submit Regular Documents/JSON Format/1. Submit
    // Debit Note" (the credit note request carries the same numbers), documentTypeVersion 0.9,
    // https://sdk.invoicing.eta.gov.eg/files/Egyptian%20eInvoicing%20SDK.postman_collection.json
    // Formulas: "Document validation rules", https://sdk.invoicing.eta.gov.eg/document-validation-rules/ (fetched 2026-11).
    // The sample carries all 20 tax types on each line: T1 VAT, T2/T3 table tax, T4 WHT, T5–T12 taxable fees, T13–T20 non-taxable fees.
    // --------------------------------------------------------------------------------------------

    private static readonly (string Type, decimal Rate)[] EtaRates =
    [
        ("T1", 14), ("T2", 12), ("T3", 0), ("T4", 5), ("T5", 14), ("T6", 0), ("T7", 10), ("T8", 14), ("T9", 12), ("T10", 10), ("T11", 14), ("T12", 12),
        ("T13", 10), ("T14", 14), ("T15", 12), ("T16", 10), ("T17", 10), ("T18", 14), ("T19", 12), ("T20", 10),
    ];

    private static IReadOnlyList<TaxCalculationTax> EtaSampleTaxes(IReadOnlyDictionary<string, TaxCodeSnapshot> codes) =>
        EtaRates.Select(r => new TaxCalculationTax(codes[r.Type], r.Rate, r.Type switch { "T3" => 30m, "T6" => 60m, _ => null })).ToList();

    private static Dictionary<string, TaxCodeSnapshot> EtaSampleCodes()
    {
        var codes = new Dictionary<string, TaxCodeSnapshot> { ["T1"] = Vat14, ["T2"] = Table, ["T3"] = TableFixed, ["T4"] = Wht };
        for (var i = 5; i <= 20; i++)
        {
            // T5–T12 are taxable fees (in the T1 and T2 bases); T13–T20 the same fees, non-taxable. T6 is the stamping tax as an amount.
            var taxable = i <= 12;
            codes[$"T{i}"] = T($"T{i}", TaxKind.Other, 10, compound: false, included: taxable, i == 6 ? TaxRateKind.AmountPerUnit : TaxRateKind.Percent);
        }

        return codes;
    }

    [Fact]
    public void The_official_eta_sample_with_all_twenty_tax_types_is_reproduced_to_the_piaster()
    {
        var codes = EtaSampleCodes();
        var result = TaxCalculator.Calculate(new TaxCalculationInput
        {
            Rules = Eta,
            Lines =
            [
                new TaxCalculationLine { Quantity = 5, UnitPrice = 189.40m, DiscountPercent = 7, ItemsDiscount = 5, ValueDifference = 7, Taxes = EtaSampleTaxes(codes) },
                new TaxCalculationLine { Quantity = 7, UnitPrice = 94.70m, DiscountAmount = 10, ItemsDiscount = 9, ValueDifference = 6, Taxes = EtaSampleTaxes(codes) },
            ],
            ExtraDiscount = 5,
        });

        var first = result.Lines[0];
        Assert.Equal(947.00m, first.SalesTotal);
        Assert.Equal(66.29m, first.Discount);
        Assert.Equal(880.71m, first.Net);
        decimal[] expected1 =
        [
            272.07m, 208.22m, 30.00m, 43.79m, 123.30m, 60.00m, 88.07m, 123.30m, 105.69m, 88.07m, 123.30m, 105.69m, 88.07m, 123.30m, 105.69m, 88.07m, 88.07m, 123.30m,
            105.69m, 88.07m,
        ];
        for (var i = 0; i < 20; i++)
        {
            Assert.True(expected1[i] == Tax(first, $"T{i + 1}"), $"line 1 T{i + 1}: expected {expected1[i]}, got {Tax(first, $"T{i + 1}")}");
        }

        Assert.Equal(2969.89m, first.Payable);

        var second = result.Lines[1];
        Assert.Equal(662.90m, second.SalesTotal);
        Assert.Equal(10.00m, second.Discount);
        Assert.Equal(652.90m, second.Net);
        decimal[] expected2 =
        [
            205.47m, 157.25m, 30.00m, 32.20m, 91.41m, 60.00m, 65.29m, 91.41m, 78.35m, 65.29m, 91.41m, 78.35m, 65.29m, 91.41m, 78.35m, 65.29m, 65.29m, 91.41m,
            78.35m, 65.29m,
        ];
        for (var i = 0; i < 20; i++)
        {
            Assert.True(expected2[i] == Tax(second, $"T{i + 1}"), $"line 2 T{i + 1}: expected {expected2[i]}, got {Tax(second, $"T{i + 1}")}");
        }

        Assert.Equal(2226.61m, second.Payable);

        // The header: totalSalesAmount, totalDiscountAmount, netAmount, taxTotals per type, items and extra discounts, totalAmount.
        Assert.Equal(1609.90m, result.SalesTotal);
        Assert.Equal(76.29m, result.DiscountTotal);
        Assert.Equal(1533.61m, result.NetAmount);
        Assert.Equal(14.00m, result.ItemsDiscountTotal);
        Assert.Equal(5.00m, result.ExtraDiscount);
        var taxTotals = result.AuthorityTotals.ToDictionary(t => t.TaxType, t => t.Amount);
        var expectedTotals = new Dictionary<string, decimal>
        {
            ["T1"] = 477.54m, ["T2"] = 365.47m, ["T3"] = 60.00m, ["T4"] = 75.99m, ["T5"] = 214.71m, ["T6"] = 120.00m, ["T7"] = 153.36m, ["T8"] = 214.71m,
            ["T9"] = 184.04m, ["T10"] = 153.36m, ["T11"] = 214.71m, ["T12"] = 184.04m, ["T13"] = 153.36m, ["T14"] = 214.71m, ["T15"] = 184.04m, ["T16"] = 153.36m,
            ["T17"] = 153.36m, ["T18"] = 214.71m, ["T19"] = 184.04m, ["T20"] = 153.36m,
        };
        Assert.Equal(expectedTotals, taxTotals);
        Assert.Equal(5191.50m, result.AuthorityTotal);

        // The posting figures agree with it: what the customer pays is the ETA totalAmount; withholding apart.
        Assert.Equal(5191.50m, result.Payable);
        Assert.Equal(75.99m, result.WithholdingTotal);
        Assert.Equal(0m, result.RoundingAdjustment);
        AssertIdentities(result);
    }

    [Fact]
    public void The_eta_xml_sample_keeps_five_decimals_on_the_line_and_posts_two()
    {
        // Same collection, XML sample: quantity 100.12134 × amountEGP 100, T1 V001 (export) at rate 0: salesTotal and total 10012.134.
        var export = new TaxCodeSnapshot { Id = Guid.NewGuid(), Code = "T1-V001", Kind = TaxKind.ZeroRated, AuthorityTaxType = "T1", AuthoritySubtype = "V001", IsExport = true };
        var result = Calc(Eta, false, Line(100.12134m, 100m, new TaxCalculationTax(export, 0)));
        Assert.Equal(10012.134m, result.Lines[0].SalesTotal);
        Assert.Equal(10012.134m, result.Lines[0].Total);
        Assert.Equal(10012.134m, result.AuthorityTotal);
        Assert.Equal(0m, result.Lines[0].Taxes[0].Amount);
        Assert.Equal(10012.13m, result.NetTotal);
        Assert.Equal(10012.13m, result.Payable);
        AssertIdentities(result);
    }

    // --------------------------------------------------------------------------------------------
    // Exit criterion, Saudi Arabia: the ZATCA SDK's sample invoices (SDK R3.4.8 build 238, Data/Samples; mirrored publicly at
    // https://github.com/amnahid/zatca-sdk/tree/main/Data/Samples) and the E-Invoicing XML Implementation Standard v1.2 (2023-05-19)
    // §9–§10 rules: BR-KSA-EN16931-11 (line net = round(qty × price, 2)), KSA-11/KSA-12 and BR-KSA-51, BR-CO-17 (the category VAT
    // is the category's taxable amount × rate, rounded on document level, not the sum of the line VAT amounts).
    // --------------------------------------------------------------------------------------------

    [Fact]
    public void The_zatca_simplified_invoice_sample_is_reproduced_to_the_halala()
    {
        // Simplified_Invoice.xml (SME00010): 33 × 3.00 and 3 × 34.00 at 15%.
        var vat = Vat();
        var result = Calc(Zatca, false, Line(33, 3.00m, new TaxCalculationTax(vat, 15)), Line(3, 34.00m, new TaxCalculationTax(vat, 15)));
        Assert.Equal(99.00m, result.Lines[0].Net);
        Assert.Equal(14.85m, result.Lines[0].TaxTotal);
        Assert.Equal(113.85m, result.Lines[0].Total);
        Assert.Equal(102.00m, result.Lines[1].Net);
        Assert.Equal(15.30m, result.Lines[1].TaxTotal);
        Assert.Equal(117.30m, result.Lines[1].Total);
        var category = Assert.Single(result.Categories);
        Assert.Equal(("S", 15m, 201.00m, 30.15m), (category.Category, category.Rate, category.TaxableAmount, category.TaxAmount));
        Assert.Equal(201.00m, result.NetAmount);
        Assert.Equal(231.15m, result.AuthorityTotal);
        Assert.Equal(231.15m, result.Payable);
        AssertIdentities(result);
    }

    [Fact]
    public void The_zatca_payable_rounding_sample_keeps_a_tax_inclusive_price_with_the_category_vat_computed_on_document_level()
    {
        // "Standard Invoice with Payable Rounding Adjustment.xml": a 1000.00 price including 15% VAT. Price 869.57 (1000 / 1.15), line VAT
        // 130.43 so the line comes back to 1000.00 (KSA-12), category VAT 130.44 (869.57 × 0.15 = 130.4355), TaxInclusiveAmount 1000.01,
        // PayableRoundingAmount −0.01, PayableAmount 1000.00.
        var result = Calc(Zatca, true, Line(1, 1000m, new TaxCalculationTax(Vat(), 15)));
        var line = result.Lines[0];
        Assert.Equal(869.57m, line.Net);
        Assert.Equal(869.57m, TaxCalculator.Round(line.UnitPrice, 2));
        Assert.Equal(130.43m, line.TaxTotal);
        Assert.Equal(1000.00m, line.Total);
        Assert.Equal(130.44m, Assert.Single(result.Categories).TaxAmount);
        Assert.Equal(130.44m, result.TaxTotal);
        Assert.Equal(1000.01m, result.AuthorityTotal);
        Assert.Equal(-0.01m, result.RoundingAdjustment);
        Assert.Equal(1000.00m, result.Payable);
        AssertIdentities(result);
    }

    [Fact]
    public void The_zatca_zero_rated_item_sample_splits_the_vat_breakdown_by_category()
    {
        // "Simplified Tax Invoice with Zero Rated Item.xml": 50.00 zero rated (VATEX-SA-35) and 21.74 at 15%: totals 71.74 / 75.00.
        var result = Calc(Zatca, false, Line(1, 50.00m, new TaxCalculationTax(Zero("VATEX-SA-35"), 0)), Line(1, 21.74m, new TaxCalculationTax(Vat(), 15)));
        Assert.Equal(0m, result.Lines[0].TaxTotal);
        Assert.Equal(50.00m, result.Lines[0].Total);
        Assert.Equal(3.26m, result.Lines[1].TaxTotal);
        Assert.Equal(25.00m, result.Lines[1].Total);
        var z = result.Categories.Single(c => c.Category == "Z");
        Assert.Equal((50.00m, 0m, "VATEX-SA-35"), (z.TaxableAmount, z.TaxAmount, z.ExemptionReasonCode));
        var s = result.Categories.Single(c => c.Category == "S");
        Assert.Equal((21.74m, 3.26m), (s.TaxableAmount, s.TaxAmount));
        Assert.Equal(71.74m, result.NetAmount);
        Assert.Equal(75.00m, result.AuthorityTotal);
        Assert.Equal(75.00m, result.Payable);
        AssertIdentities(result);
    }

    [Fact]
    public void Zatca_document_vat_is_computed_per_category_and_stays_within_the_sdk_tolerance_of_the_line_vat()
    {
        // BR-CO-17 with the SDK schematron's tolerance (number of lines × 0.01): 100 lines of 0.33 at 15%. Each line rounds 0.0495 up to
        // 0.05 (5.00 in all); the category's VAT is 33.00 × 15% = 4.95. Egypt and per-line rounding add the lines instead.
        var vat = Vat();
        var lines = Enumerable.Range(0, 100).Select(_ => Line(1, 0.33m, new TaxCalculationTax(vat, 15))).ToArray();
        var zatca = Calc(Zatca, false, lines);
        Assert.All(zatca.Lines, l => Assert.Equal(0.05m, l.TaxTotal));
        Assert.Equal(4.95m, zatca.TaxTotal);
        Assert.True(Math.Abs(zatca.TaxTotal - zatca.Lines.Sum(l => l.TaxTotal)) <= zatca.Lines.Count * 0.01m);
        Assert.Equal(37.95m, zatca.Payable);
        AssertIdentities(zatca);

        var eta = Calc(Eta, false, lines);
        Assert.Equal(5.00m, eta.TaxTotal);
        Assert.Equal(38.00m, eta.Payable);
        AssertIdentities(eta);
        Assert.Equal(5.00m, Calc(PerLine, false, lines).TaxTotal);
    }

    // --------------------------------------------------------------------------------------------
    // Rule-based tests
    // --------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(0.125, 2, 0.13)]
    [InlineData(-0.125, 2, -0.13)]
    [InlineData(2.675, 2, 2.68)]
    [InlineData(0.0049999, 2, 0.00)]
    [InlineData(32.195, 2, 32.20)]
    [InlineData(1.000005, 5, 1.00001)]
    [InlineData(123.4949, 2, 123.49)]
    [InlineData(123.4951, 2, 123.50)]
    public void Rounding_is_half_away_from_zero_as_both_authorities_round_half_up(double value, int decimals, double expected) =>
        Assert.Equal((decimal)expected, TaxCalculator.Round((decimal)value, decimals));

    [Theory]
    [InlineData(0.25, 14, 0.04)]
    [InlineData(0.10, 5, 0.01)]
    [InlineData(0.03, 15, 0.00)]
    [InlineData(0.70, 15, 0.11)]
    [InlineData(33.30, 15, 5.00)]
    public void A_tax_on_the_half_halala_boundary_rounds_up(double net, double rate, double expected)
    {
        foreach (var rules in new[] { Eta, Zatca, PerLine })
        {
            var result = Calc(rules, false, Line(1, (decimal)net, new TaxCalculationTax(Vat(), (decimal)rate)));
            Assert.Equal((decimal)expected, result.Lines[0].TaxTotal);
            Assert.Equal((decimal)expected, result.TaxTotal);
            AssertIdentities(result);
        }
    }

    [Fact]
    public void A_tax_exclusive_and_a_tax_inclusive_price_give_the_same_document()
    {
        foreach (var rules in new[] { Eta, Zatca, PerLine })
        {
            var exclusive = Calc(rules, false, Line(3, 100m, new TaxCalculationTax(Vat(), 14)));
            Assert.Equal((300m, 42m, 342m), (exclusive.NetTotal, exclusive.TaxTotal, exclusive.Payable));
            var inclusive = Calc(rules, true, Line(3, 114m, new TaxCalculationTax(Vat(), 14)));
            Assert.Equal((300m, 42m, 342m), (inclusive.NetTotal, inclusive.TaxTotal, inclusive.Payable));
            Assert.Equal(100m, inclusive.Lines[0].UnitPrice);
            AssertIdentities(inclusive);
        }
    }

    [Fact]
    public void A_tax_inclusive_price_that_does_not_divide_evenly_keeps_the_identities_and_zatca_pays_the_shelf_price()
    {
        foreach (var gross in new[] { 10m, 99.99m, 1m, 0.07m, 1234.56m })
        {
            var zatca = Calc(Zatca, true, Line(7, gross, new TaxCalculationTax(Vat(), 15)));
            Assert.Equal(TaxCalculator.Round(7 * gross, 2), zatca.Payable);
            Assert.True(Math.Abs(zatca.RoundingAdjustment) <= 0.01m);
            AssertIdentities(zatca);

            var eta = Calc(Eta, true, Line(7, gross, new TaxCalculationTax(Vat(), 14)));
            Assert.True(Math.Abs(eta.Payable - 7 * gross) <= 0.01m, $"{gross}: {eta.Payable}");
            AssertIdentities(eta);
        }
    }

    [Fact]
    public void The_table_tax_is_part_of_the_vat_base_exclusive_and_inclusive()
    {
        // 100 net: table tax 8% = 8, VAT 14% on 108 = 15.12, total 123.12.
        var result = Calc(Eta, false, Line(1, 100m, new TaxCalculationTax(Table, 8), new TaxCalculationTax(Vat14, 14)));
        Assert.Equal(8m, Tax(result.Lines[0], "T2"));
        Assert.Equal(108m, result.Lines[0].Taxes.Single(t => t.Code.Code == "T1").Base);
        Assert.Equal(15.12m, Tax(result.Lines[0], "T1"));
        Assert.Equal(123.12m, result.Payable);
        AssertIdentities(result);

        // The same price including both taxes comes back to a net of 100.
        var inclusive = Calc(Eta, true, Line(1, 123.12m, new TaxCalculationTax(Table, 8), new TaxCalculationTax(Vat14, 14)));
        Assert.Equal(100m, inclusive.Lines[0].Net);
        Assert.Equal(123.12m, inclusive.Payable);

        // A fixed table tax per unit (T3) enters both later bases.
        var fixedTax = Calc(Eta, false, Line(10, 20m, new TaxCalculationTax(TableFixed, 1.5m), new TaxCalculationTax(Table, 8), new TaxCalculationTax(Vat14, 14)));
        Assert.Equal(15m, Tax(fixedTax.Lines[0], "T3"));
        Assert.Equal(17.2m, Tax(fixedTax.Lines[0], "T2"));
        Assert.Equal(32.51m, Tax(fixedTax.Lines[0], "T1"));
        AssertIdentities(fixedTax);
    }

    [Fact]
    public void Withholding_is_computed_apart_and_lowers_only_what_is_paid()
    {
        var wht = Wht with { InputPurpose = "withholdingTaxPayable" };
        foreach (var rules in new[] { Eta, Zatca, PerLine })
        {
            var result = TaxCalculator.Calculate(new TaxCalculationInput
            {
                Rules = rules, Direction = TaxDirection.Input, Lines = [Line(1, 1000m, new TaxCalculationTax(Vat14, 14), new TaxCalculationTax(wht, 1))],
            });
            Assert.Equal(140m, result.TaxTotal);
            Assert.Equal(10m, result.WithholdingTotal);
            Assert.Equal(1140m, result.Total);
            Assert.Equal(1130m, result.Payable);
            Assert.Equal("withholdingTaxPayable", result.Taxes.Single(t => t.IsWithholding).PostingPurpose);
            Assert.Equal(1000m, result.Lines[0].Taxes.Single(t => t.IsWithholding).Base);
            AssertIdentities(result);
        }

        // ETA: the withholding base is the net amount less the items discount.
        var eta = Calc(Eta, false, new TaxCalculationLine { Quantity = 1, UnitPrice = 1000m, ItemsDiscount = 100m, Taxes = [new(Vat14, 14), new(Wht, 1)] });
        Assert.Equal(900m, eta.Lines[0].Taxes.Single(t => t.IsWithholding).Base);
        Assert.Equal(9m, eta.WithholdingTotal);
    }

    [Fact]
    public void A_document_discount_is_spread_over_the_lines_by_net_amount_before_tax()
    {
        var vat = Vat();
        var result = TaxCalculator.Calculate(new TaxCalculationInput
        {
            Rules = Zatca, Lines = [Line(1, 100m, new TaxCalculationTax(vat, 15)), Line(1, 100m, new TaxCalculationTax(vat, 15)), Line(1, 100m, new TaxCalculationTax(vat, 15))],
            DocumentDiscount = new TaxDiscount(Amount: 100m),
        });
        Assert.Equal([33.33m, 33.33m, 33.34m], result.Lines.Select(l => l.Discount));
        Assert.Equal(200m, result.NetTotal);
        Assert.Equal(30m, result.TaxTotal);
        Assert.Equal(230m, result.Payable);
        AssertIdentities(result);

        var percent = TaxCalculator.Calculate(new TaxCalculationInput
        {
            Rules = Eta, Lines = [Line(1, 100m, new TaxCalculationTax(Vat14, 14)), Line(2, 25m, new TaxCalculationTax(Vat14, 14))], DocumentDiscount = new TaxDiscount(Percent: 10),
        });
        Assert.Equal([10m, 5m], percent.Lines.Select(l => l.Discount));
        Assert.Equal(135m, percent.NetTotal);
        Assert.Equal(18.9m, percent.TaxTotal);

        Assert.Equal([33.33m, 33.33m, 33.34m], TaxCalculator.Allocate(100m, [1m, 1m, 1m], 2));
        Assert.Equal([0.01m, 0.02m], TaxCalculator.Allocate(0.03m, [1m, 2m], 2));
    }

    [Fact]
    public void A_line_discount_comes_off_before_tax_and_an_after_tax_discount_only_lowers_the_total()
    {
        var result = TaxCalculator.Calculate(new TaxCalculationInput
        {
            Rules = Eta, Lines = [new TaxCalculationLine { Quantity = 2, UnitPrice = 50m, DiscountPercent = 10, ItemsDiscount = 3m, Taxes = [new(Vat14, 14)] }],
            ExtraDiscount = 2m,
        });
        Assert.Equal(90m, result.Lines[0].Net);
        Assert.Equal(12.6m, result.TaxTotal);
        Assert.Equal(97.6m, result.Total);
        AssertIdentities(result);
    }

    [Fact]
    public void Zero_rated_exempt_and_out_of_scope_lines_carry_no_tax_but_keep_their_taxable_amount()
    {
        var exempt = new TaxCodeSnapshot { Id = Guid.NewGuid(), Code = "E", Kind = TaxKind.Exempt, ExemptionReasonCode = "VATEX-SA-29" };
        var oos = new TaxCodeSnapshot { Id = Guid.NewGuid(), Code = "O", Kind = TaxKind.OutOfScope, ExemptionReasonCode = "VATEX-SA-OOS" };
        var result = Calc(Zatca, false, Line(1, 100m, new TaxCalculationTax(Zero("VATEX-SA-32"), 5)), Line(1, 40m, new TaxCalculationTax(exempt, 0)), Line(1, 10m, new TaxCalculationTax(oos, 0)));
        Assert.All(result.Lines, l => Assert.Equal(0m, l.TaxTotal));
        Assert.Equal(["E", "O", "Z"], result.Categories.Select(c => c.Category).Order());
        Assert.Equal(100m, result.Categories.Single(c => c.Category == "Z").TaxableAmount);
        Assert.Equal(150m, result.Payable);
        AssertIdentities(result);
    }

    [Fact]
    public void Many_lines_whose_line_rounding_would_drift_still_post_balanced_figures()
    {
        var random = new Random(8);
        var vat = Vat();
        foreach (var rules in new[] { Eta, Zatca, PerLine })
        {
            foreach (var inclusive in new[] { false, true })
            {
                var lines = Enumerable.Range(0, 250).Select(_ => new TaxCalculationLine
                {
                    Quantity = random.Next(1, 40) + (rules == Eta ? random.Next(0, 1000) / 1000m : 0m), UnitPrice = random.Next(1, 100_000) / 100m,
                    DiscountPercent = random.Next(0, 4) == 0 ? random.Next(1, 30) : null, Taxes = [new(vat, rules == Zatca ? 15 : 14)],
                }).ToArray();
                var result = TaxCalculator.Calculate(new TaxCalculationInput
                {
                    Rules = rules, PricesIncludeTax = inclusive, Lines = lines, DocumentDiscount = new TaxDiscount(Amount: 123.45m),
                });
                AssertIdentities(result);
                if (rules == Zatca)
                {
                    Assert.True(Math.Abs(result.TaxTotal - result.Lines.Sum(l => l.TaxTotal)) <= result.Lines.Count * 0.01m);
                }
            }
        }
    }

    [Fact]
    public void Impossible_lines_and_discounts_are_refused()
    {
        var vat = Vat();
        Assert.Equal(ErrorCodes.ValidationFailed, Assert.Throws<ApiException>(() => Calc(Eta, false)).Code);
        var tooMuch = Assert.Throws<ApiException>(() => Calc(Eta, false, new TaxCalculationLine { UnitPrice = 10, DiscountAmount = 11, Taxes = [new(vat, 14)] }));
        Assert.Contains(TaxErrorCodes.InvalidDiscount, tooMuch.Errors!.Values.SelectMany(v => v));
        var twoVat = Assert.Throws<ApiException>(() => Calc(Eta, false, Line(1, 10, new TaxCalculationTax(vat, 14), new TaxCalculationTax(Vat("VAT5"), 5))));
        Assert.Contains(TaxErrorCodes.CodeNotAllowed, twoVat.Errors!.Values.SelectMany(v => v));
        var discount = Assert.Throws<ApiException>(() => TaxCalculator.Calculate(new TaxCalculationInput
        {
            Rules = Zatca, Lines = [Line(1, 10, new TaxCalculationTax(vat, 15))], DocumentDiscount = new TaxDiscount(Amount: 20),
        }));
        Assert.Contains(TaxErrorCodes.InvalidDiscount, discount.Errors!.Values.SelectMany(v => v));
        Assert.Throws<ApiException>(() => Calc(Eta, false, Line(-1, 10, new TaxCalculationTax(vat, 14))));
    }

    [Fact]
    public void The_inclusive_factor_follows_the_dependent_bases()
    {
        var (factor, fixedAmount) = TaxCalculator.InclusiveFactor([new(Table, 8), new(Vat14, 14)], 1);
        Assert.Equal(0.2312m, factor);
        Assert.Equal(0m, fixedAmount);
        var (f2, g2) = TaxCalculator.InclusiveFactor([new(TableFixed, 2), new(Vat14, 14)], 3);
        Assert.Equal(0.14m, f2);
        Assert.Equal(6.84m, g2);
    }

    [Fact]
    public void The_rules_follow_the_country()
    {
        Assert.Equal((TaxRoundingMethod.EgyptEta, 5, 2), (Eta.Method, Eta.LineDecimals, Eta.TaxDecimals));
        Assert.Equal((TaxRoundingMethod.SaudiZatca, 2, 2), (Zatca.Method, Zatca.LineDecimals, Zatca.TaxDecimals));
        Assert.Equal(TaxRoundingMethod.PerLine, PerLine.Method);
        Assert.Equal(3, TaxRoundingRules.For("KW", 3).CurrencyDecimals);
    }
}
