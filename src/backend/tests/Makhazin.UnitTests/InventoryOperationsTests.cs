using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

/// <summary>
/// P10: in-store EAN-13 numbers, GS1 element strings and the Makhazin QR payload, scan normalization, FEFO / FIFO across locations with
/// expired batches, the replenishment math, the count variance rules (with movements during the session), the label layout and the
/// barcode symbols, and the flow steps.
/// </summary>
public sealed class InventoryOperationsTests
{
    private static readonly string Gtin13 = "622123456789" + Gtin.CheckDigit("622123456789");

    // ---------------------------------------------------------------------------------------------
    // EAN-13 and GTIN
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void An_in_store_ean13_has_the_prefix_the_padded_number_and_the_check_digit()
    {
        Assert.Equal("0400000000015", Gtin.InStoreEan13("04", 1));
        Assert.Equal("2100001234560", Gtin.InStoreEan13("21", 123456));
        Assert.True(Gtin.IsValid(Gtin.InStoreEan13("29", 987654)));
        Assert.True(Gtin.IsValid(Gtin.InStoreEan13("021", 5)));
        Assert.Equal(13, Gtin.InStoreEan13("021", 999_999_999).Length);
        Assert.Equal(InventoryErrorCodes.BarcodeExhausted, Assert.Throws<ApiException>(() => Gtin.InStoreEan13("04", 10_000_000_000)).Code);
        Assert.Equal(InventoryErrorCodes.BarcodePrefix, Assert.Throws<ApiException>(() => Gtin.InStoreEan13("30", 1)).Code);
    }

    [Theory]
    [InlineData("04", true)]
    [InlineData("02", true)]
    [InlineData("20", true)]
    [InlineData("29", true)]
    [InlineData("045", true)]
    [InlineData("2", false)]
    [InlineData("03", false)]
    [InlineData("30", false)]
    [InlineData("0A", false)]
    [InlineData("2999", false)]
    public void In_store_prefixes_are_gs1_restricted_circulation_numbers(string prefix, bool valid) => Assert.Equal(valid, Gtin.IsInStorePrefix(prefix));

    [Fact]
    public void Gtins_validate_their_check_digit_in_every_length_and_have_their_stored_forms()
    {
        Assert.True(Gtin.IsValid("4006381333931"));
        Assert.False(Gtin.IsValid("4006381333932"));
        Assert.True(Gtin.IsValid("036000291452")); // UPC-A
        Assert.True(Gtin.IsValid("96385074")); // GTIN-8
        Assert.Equal("00036000291452", Gtin.ToGtin14("036000291452"));
        Assert.Equal(["00036000291452", "0036000291452", "036000291452"], Gtin.StoredForms("00036000291452"));
        Assert.Equal(["00000096385074", "0000096385074", "000096385074", "96385074"], Gtin.StoredForms("00000096385074"));
        Assert.True(Gtin.Overlaps("2", "21"));
        Assert.True(Gtin.Overlaps("21", "2"));
        Assert.False(Gtin.Overlaps("04", "2"));
    }

    // ---------------------------------------------------------------------------------------------
    // GS1 element strings and the QR payload
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void The_qr_payload_of_a_batch_round_trips_as_a_bracketed_gs1_string()
    {
        var payload = QrPayloads.Build(QrPayloadKind.ItemBatch, "ITM-1", Gtin13, batchNumber: "lot-7", expiryDate: new DateOnly(2027, 1, 31));
        Assert.Equal($"(01)0{Gtin13}(10)LOT-7(17)270131", payload);
        Assert.True(Gs1.TryParse(payload, out var r));
        Assert.Equal("0" + Gtin13, r!.Gtin);
        Assert.Equal("LOT-7", r.BatchNumber);
        Assert.Equal(new DateOnly(2027, 1, 31), r.ExpiryDate);
        Assert.Null(r.InternalItemCode);
    }

    [Fact]
    public void Items_without_a_gtin_use_the_versioned_internal_ai_with_their_unit_and_serial()
    {
        var payload = QrPayloads.Build(QrPayloadKind.ItemSerial, "ITM-00012", gtin: null, unitCode: "CTN", serialNumber: "sn-55");
        Assert.Equal("(91)MK1:ITM-00012(92)CTN(21)SN-55", payload);
        Assert.True(Gs1.TryParse(payload, out var r));
        Assert.Equal("ITM-00012", r!.InternalItemCode);
        Assert.Equal("CTN", r.InternalUnitCode);
        Assert.Equal("SN-55", r.SerialNumber);

        // Another company's AI 91 is kept as data, not taken for an item code.
        Assert.True(Gs1.TryParse("(91)ACME-77(10)L1", out var other));
        Assert.Null(other!.InternalItemCode);
        Assert.Equal("ACME-77", other.Elements["91"]);
        Assert.Equal(InventoryErrorCodes.BatchRequired, Assert.Throws<ApiException>(() => QrPayloads.Build(QrPayloadKind.ItemBatch, "X", null)).Code);
    }

    [Fact]
    public void Raw_gs1_strings_with_group_separators_and_a_symbology_identifier_are_read()
    {
        var raw = $"]C101{"0" + Gtin13}10LOT7\u001D17270131\u001D21S-1";
        Assert.True(ScanCodes.HasGs1Identifier(raw));
        Assert.True(Gs1.LooksLikeElementString(raw));
        Assert.True(Gs1.TryParse(raw, out var r));
        Assert.Equal("LOT7", r!.BatchNumber);
        Assert.Equal(new DateOnly(2027, 1, 31), r.ExpiryDate);
        Assert.Equal("S-1", r.SerialNumber);

        // A fixed-length AI needs no separator; the variable one last needs none either.
        Assert.True(Gs1.TryParse($"01{"0" + Gtin13}1722083110ABC", out var fixedFirst));
        Assert.Equal(new DateOnly(2022, 8, 31), fixedFirst!.ExpiryDate);
        Assert.Equal("ABC", fixedFirst.BatchNumber);
    }

    [Fact]
    public void A_value_with_brackets_is_built_in_the_raw_form_and_reads_back()
    {
        var payload = QrPayloads.Build(QrPayloadKind.ItemBatch, "ITM-1", Gtin13, batchNumber: "B(2)", expiryDate: new DateOnly(2026, 12, 31));
        Assert.DoesNotContain("(01)", payload);
        Assert.Contains(ScanCodes.GroupSeparator, payload);
        Assert.True(Gs1.TryParse(payload, out var r));
        Assert.Equal("B(2)", r!.BatchNumber);
        Assert.Equal(new DateOnly(2026, 12, 31), r.ExpiryDate);
    }

    [Fact]
    public void Gs1_dates_measures_counts_and_bad_check_digits()
    {
        Assert.True(Gs1.TryDate("270200", out var endOfFebruary));
        Assert.Equal(new DateOnly(2027, 2, 28), endOfFebruary);
        Assert.False(Gs1.TryDate("271301", out _));
        Assert.False(Gs1.TryDate("270230", out _));
        Assert.True(Gs1.TryParse($"(01)0{Gtin13}(3103)001250(30)12", out var weighed));
        Assert.Equal(1.25m, weighed!.NetWeightKg);
        Assert.Equal(12m, weighed.Count);
        Assert.True(Gs1.TryParse($"(01)0{Gtin13}(15)270615", out var bestBefore));
        Assert.Equal(new DateOnly(2027, 6, 15), bestBefore!.EffectiveExpiry);
        var badGtin = "0" + Gtin13[..^1] + (char)('0' + (Gtin13[^1] - '0' + 1) % 10);
        Assert.False(Gs1.TryParse($"(01){badGtin}(10)X", out _));
        Assert.False(Gs1.TryParse("(77)ABC", out _));
        Assert.False(Gs1.TryParse("hello", out _));
        Assert.False(Gs1.LooksLikeElementString("6221234567890"));
    }

    [Fact]
    public void Scanner_input_is_normalized()
    {
        Assert.Equal("6221234567890", ScanCodes.Normalize(" ٦٢٢١٢٣٤٥٦٧٨٩٠\r\n"));
        Assert.Equal("6221234567890", ScanCodes.Normalize("۶۲۲۱۲۳۴۵۶۷۸۹۰"));
        Assert.Equal("(01)123", ScanCodes.Normalize("]Q3(01)123"));
        Assert.Equal("", ScanCodes.Normalize(null));
    }

    // ---------------------------------------------------------------------------------------------
    // Issue rules: FEFO / FIFO across locations
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void Fefo_takes_the_nearest_expiry_across_locations_and_never_an_expired_batch()
    {
        Guid A = Guid.NewGuid(), B = Guid.NewGuid();
        Guid soon = Guid.NewGuid(), late = Guid.NewGuid(), expired = Guid.NewGuid();
        var candidates = new[]
        {
            new FefoCandidate(late, "B2", new DateOnly(2027, 1, 31), 10, A, new DateOnly(2026, 1, 1)),
            new FefoCandidate(soon, "B1", new DateOnly(2026, 12, 1), 2, B, new DateOnly(2026, 6, 1)),
            new FefoCandidate(soon, "B1", new DateOnly(2026, 12, 1), 3, A, new DateOnly(2026, 6, 1)),
            new FefoCandidate(expired, "B0", new DateOnly(2026, 11, 1), 5, A, new DateOnly(2025, 1, 1)),
        };
        var (allocations, shortQuantity) = Fefo.Allocate(candidates, 7, new DateOnly(2026, 11, 20), IssuePolicy.Fefo);
        Assert.Equal(0, shortQuantity);
        Assert.Equal([("B1", A, 3m), ("B1", B, 2m), ("B2", A, 2m)], allocations.Select(a => (a.Number, a.LocationId!.Value, a.Quantity)));

        // FIFO takes the oldest receipt first (still never an expired batch).
        var (fifo, _) = Fefo.Allocate(candidates, 7, new DateOnly(2026, 11, 20), IssuePolicy.Fifo);
        Assert.Equal(["B2"], fifo.Select(a => a.Number).Distinct());

        // More than the usable stock: the expired batch does not fill the gap.
        var (_, missing) = Fefo.Allocate(candidates, 20, new DateOnly(2026, 11, 20), IssuePolicy.Fefo);
        Assert.Equal(5, missing);
        Assert.Equal(IssuePolicy.Fefo, Fefo.DefaultPolicy(hasExpiry: true));
        Assert.Equal(IssuePolicy.Fifo, Fefo.DefaultPolicy(hasExpiry: false));
    }

    // ---------------------------------------------------------------------------------------------
    // Replenishment
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void Replenishment_brings_what_is_available_up_to_the_maximum_below_the_reorder_point()
    {
        // Available = 10 on hand − 4 reserved + 2 expected = 8, below the minimum 10: up to the maximum 30.
        var s = ReplenishmentMath.Suggest(10, 4, 2, min: 10, max: 30, reorderPoint: null, multiple: null, baseDecimals: 0);
        Assert.Equal(8, s.Available);
        Assert.True(s.IsBelow);
        Assert.Equal(22, s.Quantity);

        // In cartons of 12; a reorder point of its own; not below; no maximum.
        Assert.Equal(24, ReplenishmentMath.Suggest(10, 4, 2, 10, 30, null, multiple: 12, baseDecimals: 0).Quantity);
        Assert.False(ReplenishmentMath.Suggest(10, 4, 2, 10, 30, reorderPoint: 5, multiple: null, baseDecimals: 0).IsBelow);
        Assert.Equal(0, ReplenishmentMath.Suggest(10, 0, 0, 10, 30, null, null, 0).Quantity); // at the point is not below it
        Assert.Equal(7, ReplenishmentMath.Suggest(3, 0, 0, 10, null, null, null, 0).Quantity);

        // Weighed stock keeps the base unit's decimals, rounded up; reservations beyond the stock make it negative.
        Assert.Equal(7.6m, ReplenishmentMath.Suggest(2.45m, 0, 0, 5, 10, null, null, 1).Quantity);
        Assert.Equal(-3, ReplenishmentMath.Suggest(2, 5, 0, 0, 0, 0, null, 0).Available);
    }

    // ---------------------------------------------------------------------------------------------
    // Counts
    // ---------------------------------------------------------------------------------------------

    private static readonly DateTimeOffset T0 = new(2026, 11, 23, 8, 0, 0, TimeSpan.Zero);

    [Fact]
    public void A_line_is_counted_as_its_last_set_plus_the_scans_after_it()
    {
        Assert.Null(CountMath.Counted([]));
        Assert.Equal(12, CountMath.Counted([(CountEntryMode.Add, 3, T0), (CountEntryMode.Set, 10, T0.AddMinutes(1)), (CountEntryMode.Add, 2, T0.AddMinutes(2))]));
        Assert.Equal(5, CountMath.Counted([(CountEntryMode.Add, 1, T0), (CountEntryMode.Add, 4, T0.AddMinutes(1))]));
        Assert.Equal(0, CountMath.Counted([(CountEntryMode.Add, 4, T0), (CountEntryMode.Set, 0, T0.AddMinutes(1))]));
    }

    [Fact]
    public void The_expected_quantity_is_the_snapshot_plus_the_movements_before_the_line_was_counted()
    {
        var countedAt = T0.AddMinutes(30);
        (decimal, DateTimeOffset)[] moves = [(-2, T0.AddMinutes(10)), (5, T0.AddMinutes(20)), (-1, T0.AddMinutes(40))];
        var expected = CountMath.Expected(10, moves, countedAt);
        Assert.Equal(13, expected); // the sale after the count is not in what the counter saw

        // The counter found 13: no variance; the sale after the count stays (13 − 1 = 12 on the books after posting).
        Assert.Equal(0, 13 - expected);
        Assert.Equal(10, CountMath.Expected(10, [], countedAt));
    }

    [Fact]
    public void Serials_expected_where_they_were_when_counted_and_their_variance()
    {
        var expected = CountMath.ExpectedSerials(["A", "B", "C"], [("B", -1, T0.AddMinutes(5)), ("D", 1, T0.AddMinutes(6)), ("C", -1, T0.AddMinutes(50))], T0.AddMinutes(30));
        Assert.Equal(["A", "C", "D"], expected);
        var counted = CountMath.CountedSerials([(CountEntryMode.Add, "X", T0), (CountEntryMode.Set, "A", T0.AddMinutes(1)), (CountEntryMode.Add, "D", T0.AddMinutes(2)),
            (CountEntryMode.Add, "E", T0.AddMinutes(3)), (CountEntryMode.Add, "E", T0.AddMinutes(4))]);
        Assert.Equal(["A", "D", "E"], counted);
        var (missing, extra) = CountMath.SerialVariance(expected, counted);
        Assert.Equal(["C"], missing);
        Assert.Equal(["E"], extra);
    }

    // ---------------------------------------------------------------------------------------------
    // Labels and barcode symbols
    // ---------------------------------------------------------------------------------------------

    private static LabelTemplate Sheet() => new()
    {
        Media = LabelMedia.Sheet, WidthMm = 70, HeightMm = 37, PageWidthMm = 210, PageHeightMm = 297, Columns = 3, Rows = 8, MarginTopMm = 0.5m, MarginLeftMm = 0,
    };

    [Fact]
    public void An_a4_sheet_holds_its_rows_times_columns_and_labels_go_row_by_row()
    {
        var t = Sheet();
        Assert.True(LabelLayout.Fits(t));
        Assert.Equal(24, LabelLayout.PerPage(t));
        var slots = LabelLayout.Slots(t, 30, skip: 2);
        Assert.Equal(2, LabelLayout.Pages(t, 30, skip: 2));
        Assert.Equal((0, 0, 2, 140m, 0.5m), (slots[0].Page, slots[0].Row, slots[0].Column, slots[0].XMm, slots[0].YMm));
        Assert.Equal((0, 1, 0, 0m, 37.5m), (slots[1].Page, slots[1].Row, slots[1].Column, slots[1].XMm, slots[1].YMm));
        Assert.Equal((1, 0, 0), (slots[22].Page, slots[22].Row, slots[22].Column));
        Assert.Equal(0, LabelLayout.Pages(t, 0));

        // Gaps count: 3 × 70 + 2 × 1 does not fit 210 mm.
        t.GapXMm = 1;
        Assert.False(LabelLayout.Fits(t));
        var thermal = new LabelTemplate { Media = LabelMedia.Thermal, WidthMm = 50, HeightMm = 25 };
        Assert.True(LabelLayout.Fits(thermal));
        Assert.Equal(1, LabelLayout.PerPage(thermal));
        Assert.Equal(3, LabelLayout.Pages(thermal, 3));
        Assert.False(LabelLayout.Fits(new LabelTemplate { Media = LabelMedia.Thermal, WidthMm = 5, HeightMm = 25 }));
    }

    [Fact]
    public void Ean13_and_code128_symbols_are_encoded_to_their_specifications()
    {
        var ean = BarcodeSymbols.Ean13Modules("4006381333931");
        Assert.Equal(95, ean.Length);
        Assert.StartsWith("101", ean);
        Assert.EndsWith("101", ean);
        Assert.Equal("01010", ean.Substring(45, 5));
        Assert.Equal("0001101", ean.Substring(3, 7)); // 0 with odd parity (L): the first digit 4 gives L G L L G G
        Assert.Equal("0100111", ean.Substring(10, 7)); // 0 with even parity (G)
        Assert.Equal("1000010", ean.Substring(50, 7)); // 3 on the right (R)
        Assert.Throws<ApiException>(() => BarcodeSymbols.Ean13Modules("4006381333932"));

        // Code 128 B: "PJJ123C" checks as (104 + 48 + 42×2 + 42×3 + 17×4 + 18×5 + 19×6 + 35×7) mod 103 = 55.
        var b = BarcodeSymbols.Code128Values("PJJ123C");
        Assert.Equal(104, b[0]);
        Assert.Equal(55, b[^2]);
        Assert.Equal(106, b[^1]);
        // Code 128 C for an even run of digits: (105 + 12 + 34×2 + 56×3) mod 103 = 44.
        Assert.Equal([105, 12, 34, 56, 44, 106], BarcodeSymbols.Code128Values("123456"));
        Assert.Equal(11 * 5 + 13, BarcodeSymbols.Code128Modules("123456").Length);
        Assert.Contains("<rect", BarcodeSymbols.Svg(ean));
    }

    // ---------------------------------------------------------------------------------------------
    // Flow steps
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void Flows_move_through_the_virtual_locations_of_their_steps()
    {
        Assert.Equal([FlowStep.Receive, FlowStep.Inspect, FlowStep.PutAway], FlowSteps.For(FlowDirection.Inbound, 3));
        Assert.Equal([FlowStep.Pick, FlowStep.Pack, FlowStep.Ship], FlowSteps.For(FlowDirection.Outbound, 3));
        Assert.Equal([FlowStep.Ship], FlowSteps.For(FlowDirection.Outbound, 1));
        Assert.Equal(((LocationKind?)null, (LocationKind?)LocationKind.Receiving), FlowSteps.Locations(FlowDirection.Inbound, 3, FlowStep.Receive));
        Assert.Equal(((LocationKind?)LocationKind.Receiving, (LocationKind?)LocationKind.Quality), FlowSteps.Locations(FlowDirection.Inbound, 3, FlowStep.Inspect));
        Assert.Equal(((LocationKind?)LocationKind.Quality, (LocationKind?)null), FlowSteps.Locations(FlowDirection.Inbound, 3, FlowStep.PutAway));
        Assert.Equal(((LocationKind?)LocationKind.Receiving, (LocationKind?)null), FlowSteps.Locations(FlowDirection.Inbound, 2, FlowStep.PutAway));
        Assert.Equal(((LocationKind?)null, (LocationKind?)LocationKind.Packing), FlowSteps.Locations(FlowDirection.Outbound, 3, FlowStep.Pick));
        Assert.Equal(((LocationKind?)null, (LocationKind?)LocationKind.Output), FlowSteps.Locations(FlowDirection.Outbound, 2, FlowStep.Pick));
        Assert.Equal(((LocationKind?)LocationKind.Output, (LocationKind?)null), FlowSteps.Locations(FlowDirection.Outbound, 3, FlowStep.Ship));
        Assert.True(FlowSteps.IsExternal(FlowStep.Receive));
        Assert.False(FlowSteps.IsExternal(FlowStep.Pack));
        Assert.Throws<ArgumentOutOfRangeException>(() => FlowSteps.Locations(FlowDirection.Inbound, 2, FlowStep.Inspect));
        Assert.False(LocationKinds.IsAvailable(LocationKind.Packing));
        Assert.Contains(LocationKind.Output, LocationKinds.Automatic);
    }
}
