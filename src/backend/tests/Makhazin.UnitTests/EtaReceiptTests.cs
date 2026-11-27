using System.Text.Json.Nodes;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

/// <summary>
/// D11 (ADR 0015 §14): the ETA receipt serialization, UUID, QR, mandatory fields and deadlines. The ETA publishes the algorithm but no worked
/// receipt with its UUID; the vectors below were computed with an independent JavaScript implementation of the published rules and checked with
/// a third SHA-256 (PowerShell <c>Get-FileHash</c> over the canonical text). The PWA's TypeScript port must reproduce every one of them.
/// </summary>
public sealed class EtaReceiptTests
{
    // A JSON escape written without the two characters in this source file (the C# literal would be the character itself).
    private const string U = "\\u";

    // --------------------------------------------------------------------------------------------
    // Vectors (ADR 0015 §14.3)
    // --------------------------------------------------------------------------------------------

    public const string V1Uuid = "1d0cf81f558b1f989a9ce447711fa6f89f35d0243d2e7a02f4e7dfe8b3c01c1d";
    public const string V2Uuid = "c3420ab8c20f91d93b25be99217a591e1fcd42433c2d236761082255d7f45404";
    public const string V3Uuid = "90780fcdde5d2c953f96dd80c60968f58b7ee7801afefd928d5bc4e230d0ec90";
    public const string V4Uuid = "c5aba4b0aa1919f228d1fefd879512e28f8a17fc567d5eb5f61d413a1c932648";
    public const string V5Uuid = "d53c88e544f54c102429d2331f7b9ceae6a659e34bd8d93a523d05453389deec";

    /// <summary>V1: the rules on a small object (values as written, nested objects, arrays, an empty array, escapes).</summary>
    private static readonly string V1 = $$"""{"a":"0.0","b":{"c":1.10,"d":-0.5},"items":[{"x":"y"},{"x":"z"}],"empty":[],"q":"say \"hi\"","s":"a\nb{{U}}2028c\/d\\e {{U}}0645"}""";

    private static readonly string V1Canonical =
        "\"A\"\"0.0\"\"B\"\"C\"\"1.10\"\"D\"\"-0.5\"\"ITEMS\"\"ITEMS\"\"X\"\"y\"\"ITEMS\"\"X\"\"z\"\"EMPTY\"\"Q\"\"say \\\"hi\\\"\"\"S\"\"a\\nb" + U + "2028c/d\\\\e م\"";

    private const string Seller = """
        "seller": {
            "rin": "123456789",
            "companyTradeName": "شركة مخازن للتجارة",
            "branchCode": "0",
            "branchAddress": { "country": "EG", "governate": "القاهرة", "regionCity": "مدينة نصر", "street": "عباس العقاد", "buildingNumber": "12" },
            "deviceSerialNumber": "MKZ-3F9A0C51D2E47B86",
            "activityCode": "4711"
          }
        """;

    /// <summary>V2: the device's first receipt (<c>previousUUID</c> ""), two lines, numbers written with trailing zeros.</summary>
    private static string V2(string uuid = "") => $$"""
        {
          "header": {
            "dateTimeIssued": "2026-11-20T06:03:00Z",
            "receiptNumber": "T01-01-000001",
            "uuid": "{{uuid}}",
            "previousUUID": "",
            "currency": "EGP"
          },
          "documentType": { "receiptType": "s", "typeVersion": "1.2" },
          {{Seller}},
          "buyer": { "type": "P" },
          "itemData": [
            {
              "internalCode": "BREAD", "description": "خبز \"بلدي\"", "itemType": "EGS", "itemCode": "EG-123456789-BREAD", "unitType": "EA",
              "quantity": 2, "unitPrice": 10.00000, "netSale": 20.00000, "totalSale": 20.00000, "total": 22.80000,
              "taxableItems": [ { "taxType": "T1", "amount": 2.80, "subType": "V009", "rate": 14 } ]
            },
            {
              "internalCode": "MILK", "description": "Milk 1L", "itemType": "EGS", "itemCode": "EG-123456789-MILK", "unitType": "EA",
              "quantity": 1, "unitPrice": 20, "commercialDiscountData": [ { "amount": 2, "description": "Promo", "rate": 10 } ],
              "netSale": 18, "totalSale": 20, "total": 20.52,
              "taxableItems": [ { "taxType": "T1", "amount": 2.52, "subType": "V009", "rate": 14 } ]
            }
          ],
          "totalSales": 40.00000,
          "totalCommercialDiscount": 2,
          "netAmount": 38,
          "feesAmount": 0.0,
          "totalAmount": 43.32,
          "taxTotals": [ { "taxType": "T1", "amount": 5.32 } ],
          "paymentMethod": "C",
          "adjustment": 0.0
        }
        """;

    private const string V2Canonical =
        "\"HEADER\"\"DATETIMEISSUED\"\"2026-11-20T06:03:00Z\"\"RECEIPTNUMBER\"\"T01-01-000001\"\"UUID\"\"\"\"PREVIOUSUUID\"\"\"\"CURRENCY\"\"EGP\"" +
        "\"DOCUMENTTYPE\"\"RECEIPTTYPE\"\"s\"\"TYPEVERSION\"\"1.2\"" +
        "\"SELLER\"\"RIN\"\"123456789\"\"COMPANYTRADENAME\"\"شركة مخازن للتجارة\"\"BRANCHCODE\"\"0\"\"BRANCHADDRESS\"\"COUNTRY\"\"EG\"\"GOVERNATE\"\"القاهرة\"" +
        "\"REGIONCITY\"\"مدينة نصر\"\"STREET\"\"عباس العقاد\"\"BUILDINGNUMBER\"\"12\"\"DEVICESERIALNUMBER\"\"MKZ-3F9A0C51D2E47B86\"\"ACTIVITYCODE\"\"4711\"" +
        "\"BUYER\"\"TYPE\"\"P\"" +
        "\"ITEMDATA\"\"ITEMDATA\"\"INTERNALCODE\"\"BREAD\"\"DESCRIPTION\"\"خبز \\\"بلدي\\\"\"\"ITEMTYPE\"\"EGS\"\"ITEMCODE\"\"EG-123456789-BREAD\"\"UNITTYPE\"\"EA\"" +
        "\"QUANTITY\"\"2\"\"UNITPRICE\"\"10.00000\"\"NETSALE\"\"20.00000\"\"TOTALSALE\"\"20.00000\"\"TOTAL\"\"22.80000\"" +
        "\"TAXABLEITEMS\"\"TAXABLEITEMS\"\"TAXTYPE\"\"T1\"\"AMOUNT\"\"2.80\"\"SUBTYPE\"\"V009\"\"RATE\"\"14\"" +
        "\"ITEMDATA\"\"INTERNALCODE\"\"MILK\"\"DESCRIPTION\"\"Milk 1L\"\"ITEMTYPE\"\"EGS\"\"ITEMCODE\"\"EG-123456789-MILK\"\"UNITTYPE\"\"EA\"" +
        "\"QUANTITY\"\"1\"\"UNITPRICE\"\"20\"\"COMMERCIALDISCOUNTDATA\"\"COMMERCIALDISCOUNTDATA\"\"AMOUNT\"\"2\"\"DESCRIPTION\"\"Promo\"\"RATE\"\"10\"" +
        "\"NETSALE\"\"18\"\"TOTALSALE\"\"20\"\"TOTAL\"\"20.52\"\"TAXABLEITEMS\"\"TAXABLEITEMS\"\"TAXTYPE\"\"T1\"\"AMOUNT\"\"2.52\"\"SUBTYPE\"\"V009\"\"RATE\"\"14\"" +
        "\"TOTALSALES\"\"40.00000\"\"TOTALCOMMERCIALDISCOUNT\"\"2\"\"NETAMOUNT\"\"38\"\"FEESAMOUNT\"\"0.0\"\"TOTALAMOUNT\"\"43.32\"" +
        "\"TAXTOTALS\"\"TAXTOTALS\"\"TAXTYPE\"\"T1\"\"AMOUNT\"\"5.32\"\"PAYMENTMETHOD\"\"C\"\"ADJUSTMENT\"\"0.0\"";

    private const string Bread = """
        "buyer":{"type":"P"},"itemData":[{"internalCode":"BREAD","description":"خبز","itemType":"EGS","itemCode":"EG-123456789-BREAD","unitType":"EA","quantity":1,"unitPrice":10,"netSale":10,"totalSale":10,"total":11.4,"taxableItems":[{"taxType":"T1","amount":1.4,"subType":"V009","rate":14}]}],"totalSales":10,"netAmount":10,"totalAmount":11.4,"taxTotals":[{"taxType":"T1","amount":1.4}],"paymentMethod":"C"}
        """;

    /// <summary>V3: the next sale, chained to V2.</summary>
    private static string V3(string uuid = "") =>
        $$"""{"header":{"dateTimeIssued":"2026-11-20T06:09:00Z","receiptNumber":"T01-01-000002","uuid":"{{uuid}}","previousUUID":"{{V2Uuid}}","currency":"EGP"},"documentType":{"receiptType":"s","typeVersion":"1.2"},{{Seller}},{{Bread}}""";

    /// <summary>V4: a return of one loaf of V2, next in the chain after V3.</summary>
    private static readonly string V4 =
        $$"""{"header":{"dateTimeIssued":"2026-11-20T06:15:00Z","receiptNumber":"T01-01-000003","uuid":"","previousUUID":"{{V3Uuid}}","referenceUUID":"{{V2Uuid}}","salesIssuedDateTime":"2026-11-20T06:03:00Z","currency":"EGP"},"documentType":{"receiptType":"r","typeVersion":"1.2"},{{Seller}},{{Bread}}""";

    private static readonly string NamedBread = Bread.Replace("\"buyer\":{\"type\":\"P\"}", "\"buyer\":{\"type\":\"P\",\"name\":\"أحمد علي\"}", StringComparison.Ordinal);

    /// <summary>V5: V3 corrected (a named buyer): a new UUID, the same previousUUID, referenceOldUUID = V3's UUID.</summary>
    private static readonly string V5 =
        $$"""{"header":{"dateTimeIssued":"2026-11-20T06:09:00Z","receiptNumber":"T01-01-000002","uuid":"","previousUUID":"{{V2Uuid}}","currency":"EGP","referenceOldUUID":"{{V3Uuid}}"},"documentType":{"receiptType":"s","typeVersion":"1.2"},{{Seller}},{{NamedBread}}""";

    // --------------------------------------------------------------------------------------------
    // Serialization and UUID
    // --------------------------------------------------------------------------------------------

    [Fact]
    public void Names_are_upper_cased_values_quoted_as_written_and_arrays_prefixed_with_their_name()
    {
        Assert.Equal(V1Canonical, EtaSerializer.Serialize(V1));
        Assert.Equal(V1Uuid, EtaReceiptUuid.Hash(EtaSerializer.Serialize(V1)));
        Assert.Equal(V1Uuid, EtaReceiptUuid.Compute(V1));
    }

    [Fact]
    public void Whitespace_and_the_escapes_a_writer_chose_do_not_change_the_canonical_form()
    {
        var pretty = V1.Replace(",", ",\n   ", StringComparison.Ordinal).Replace(":", " : ", StringComparison.Ordinal);
        var literal = V1.Replace(U + "0645", "م", StringComparison.Ordinal).Replace("\\/", "/", StringComparison.Ordinal);
        Assert.Equal(V1Canonical, EtaSerializer.Serialize(pretty));
        Assert.Equal(V1Canonical, EtaSerializer.Serialize(literal));
    }

    [Fact]
    public void The_first_receipt_of_a_device_hashes_with_an_empty_previous_uuid_and_its_numbers_as_written()
    {
        Assert.Equal(V2Canonical, EtaSerializer.Serialize(V2(), blankUuid: true));
        Assert.Contains("\"PREVIOUSUUID\"\"\"", V2Canonical, StringComparison.Ordinal);
        Assert.Equal(V2Uuid, EtaReceiptUuid.Compute(V2()));

        // The UUID is computed with header.uuid blank: the receipt carrying its own UUID hashes to the same value.
        Assert.Equal(V2Uuid, EtaReceiptUuid.Compute(V2(V2Uuid)));
        Assert.Equal(V2Uuid, EtaReceiptUuid.Compute(V2("not-the-uuid")));
        Assert.NotEqual(EtaSerializer.Serialize(V2(V2Uuid)), EtaSerializer.Serialize(V2()));

        // Values are hashed as written: 10.00000 is not 10, and 0.0 is not 0.
        Assert.NotEqual(V2Uuid, EtaReceiptUuid.Compute(V2().Replace("\"unitPrice\": 10.00000", "\"unitPrice\": 10", StringComparison.Ordinal)));
        Assert.NotEqual(V2Uuid, EtaReceiptUuid.Compute(V2().Replace("\"feesAmount\": 0.0", "\"feesAmount\": 0", StringComparison.Ordinal)));

        // Seal writes the UUID into the header and keeps every other value as written.
        var sealedV2 = EtaReceiptUuid.Seal(V2());
        Assert.Equal(V2Uuid, sealedV2.Uuid);
        Assert.Equal(V2Uuid, EtaReceiptUuid.Compute(sealedV2.Json));
        Assert.Contains("\"unitPrice\":10.00000", sealedV2.Json, StringComparison.Ordinal);
        Assert.Equal(V2Uuid, JsonNode.Parse(sealedV2.Json)!["header"]!["uuid"]!.GetValue<string>());
    }

    [Fact]
    public void Sales_and_returns_share_one_chain_and_a_return_names_its_sale()
    {
        Assert.Equal(V3Uuid, EtaReceiptUuid.Compute(V3()));
        Assert.Equal(V4Uuid, EtaReceiptUuid.Compute(V4));
        var canonical = EtaSerializer.Serialize(V4, blankUuid: true);
        Assert.Contains($"\"PREVIOUSUUID\"\"{V3Uuid}\"\"REFERENCEUUID\"\"{V2Uuid}\"", canonical, StringComparison.Ordinal);
        Assert.Contains("\"RECEIPTTYPE\"\"r\"", canonical, StringComparison.Ordinal);

        // The same content with another previousUUID is another receipt.
        Assert.NotEqual(V4Uuid, EtaReceiptUuid.Compute(V4.Replace(V3Uuid, V2Uuid, StringComparison.Ordinal)));
    }

    [Fact]
    public void A_correction_gets_a_new_uuid_keeps_the_previous_uuid_and_names_the_first_printed_one()
    {
        Assert.Equal(V5Uuid, EtaReceiptUuid.Compute(V5));
        var corrected = EtaReceiptCorrection.Prepare(V3(V3Uuid), V3Uuid, receipt => receipt["buyer"]!["name"] = "أحمد علي");
        Assert.Equal(V5Uuid, corrected.Uuid);
        var header = JsonNode.Parse(corrected.Json)!["header"]!;
        Assert.Equal((V2Uuid, V3Uuid, V5Uuid), (header["previousUUID"]!.GetValue<string>(), header["referenceOldUUID"]!.GetValue<string>(), header["uuid"]!.GetValue<string>()));

        // A fix cannot move the receipt in the chain.
        var moved = EtaReceiptCorrection.Prepare(V3(V3Uuid), V3Uuid, receipt => receipt["header"]!["previousUUID"] = V4Uuid);
        Assert.Equal(V2Uuid, JsonNode.Parse(moved.Json)!["header"]!["previousUUID"]!.GetValue<string>());
        Assert.Equal(TaxErrorCodes.EtaInvalid, Assert.Throws<ApiException>(() => EtaReceiptCorrection.Prepare(V3(), "short")).Errors!.Values.Single().Single());
    }

    [Theory]
    [InlineData("""{"header":{"uuid":null}}""", TaxErrorCodes.EtaNullValue)]
    [InlineData("""{"totalAmount":1e3}""", TaxErrorCodes.EtaNumberFormat)]
    [InlineData("""{"totalAmount":1E-2}""", TaxErrorCodes.EtaNumberFormat)]
    [InlineData("""{"lines":[[1,2]]}""", TaxErrorCodes.EtaNestedArray)]
    [InlineData("""{"rin":"1","RIN":"2"}""", TaxErrorCodes.EtaDuplicateProperty)]
    [InlineData("""{"rin":"1","rin":"1"}""", TaxErrorCodes.EtaDuplicateProperty)]
    [InlineData("""[{"rin":"1"}]""", TaxErrorCodes.EtaJsonInvalid)]
    [InlineData("""{"rin":"1",}""", TaxErrorCodes.EtaJsonInvalid)]
    [InlineData("not json", TaxErrorCodes.EtaJsonInvalid)]
    public void What_the_canonical_form_cannot_say_is_refused(string json, string code) =>
        Assert.Equal(code, Assert.Throws<ApiException>(() => EtaSerializer.Serialize(json)).Code);

    [Theory]
    [InlineData("0", true)]
    [InlineData("-0.5", true)]
    [InlineData("10.00000", true)]
    [InlineData("1e3", false)]
    [InlineData("01", false)]
    [InlineData("1.", false)]
    [InlineData("-", false)]
    public void Numbers_are_plain_json_numbers(string raw, bool plain) => Assert.Equal(plain, EtaSerializer.IsPlainNumber(raw));

    [Fact]
    public void Control_characters_and_line_separators_are_escaped_as_newtonsoft_writes_them()
    {
        var json = "{\"s\":\"tab\\there " + U + "0001 " + U + "2029 " + U + "0085 /\"}";
        Assert.Equal("\"S\"\"tab\\there " + U + "0001 " + U + "2029 " + U + "0085 /\"", EtaSerializer.Serialize(json));
    }

    // --------------------------------------------------------------------------------------------
    // QR
    // --------------------------------------------------------------------------------------------

    [Fact]
    public void The_qr_is_the_portal_link_with_the_total_and_the_issuer()
    {
        // The ETA receipt issuance FAQ's example.
        Assert.Equal($"http://invoicing.eta.gov.eg/receipts/search/{V2Uuid}/share/2022-02-19T02:00Z#Total:1000.000,IssuerRIN:674859545",
            EtaReceiptQr.Build("http://invoicing.eta.gov.eg/", V2Uuid, "2022-02-19T02:00Z", "1000.000", "674859545"));

        // From a receipt: its uuid, time and total as written.
        Assert.Equal($"https://invoicing.eta.gov.eg/receipts/search/{V2Uuid}/share/2026-11-20T06:03:00Z#Total:43.32,IssuerRIN:123456789",
            EtaReceiptQr.FromJson(EtaReceiptQr.Portal(EtaEnvironment.Production), V2(V2Uuid)));
        Assert.StartsWith("https://preprod.invoicing.eta.gov.eg/receipts/search/", EtaReceiptQr.FromJson(EtaReceiptQr.Portal(EtaEnvironment.PreProduction), V2(V2Uuid)),
            StringComparison.Ordinal);
    }

    // --------------------------------------------------------------------------------------------
    // Mandatory fields
    // --------------------------------------------------------------------------------------------

    private static IReadOnlyList<EtaReceiptIssue> Check(string json, decimal threshold = 150_000m) => EtaReceiptValidator.Validate(EtaReceiptJson.Read(json), threshold);

    private static string Codes(IReadOnlyList<EtaReceiptIssue> issues) => string.Join(" ", issues.Select(i => $"{i.Field}:{i.Code}"));

    [Fact]
    public void The_vectors_carry_every_mandatory_field()
    {
        Assert.Empty(Check(V2(V2Uuid)));
        Assert.Empty(Check(V3(V3Uuid)));
        Assert.Empty(Check(V4.Replace("\"uuid\":\"\"", $"\"uuid\":\"{V4Uuid}\"", StringComparison.Ordinal)));
    }

    [Fact]
    public void A_person_buyer_needs_an_id_and_a_name_from_the_threshold_and_a_business_always()
    {
        static string Big(string buyer, string total) => V3(V3Uuid).Replace("\"buyer\":{\"type\":\"P\"}", buyer, StringComparison.Ordinal)
            .Replace("\"total\":11.4", $"\"total\":{total}", StringComparison.Ordinal).Replace("\"totalAmount\":11.4", $"\"totalAmount\":{total}", StringComparison.Ordinal);

        Assert.DoesNotContain(Check(Big("\"buyer\":{\"type\":\"P\"}", "149999.99")), i => i.Code == TaxErrorCodes.EtaBuyerIdRequired);
        var at = Check(Big("\"buyer\":{\"type\":\"P\"}", "150000"));
        Assert.Equal(["buyer.id", "buyer.name"], at.Where(i => i.Code == TaxErrorCodes.EtaBuyerIdRequired).Select(i => i.Field));
        Assert.DoesNotContain(Check(Big("\"buyer\":{\"type\":\"P\",\"id\":\"29001011234567\",\"name\":\"أحمد\"}", "150000")), i => i.Code == TaxErrorCodes.EtaBuyerIdRequired);

        // The threshold is the company's setting.
        Assert.Contains(Check(Big("\"buyer\":{\"type\":\"P\"}", "60000"), threshold: 50_000m), i => i.Code == TaxErrorCodes.EtaBuyerIdRequired);
        Assert.Equal(2, Check(V3(V3Uuid).Replace("\"buyer\":{\"type\":\"P\"}", "\"buyer\":{\"type\":\"B\"}", StringComparison.Ordinal))
            .Count(i => i.Code == TaxErrorCodes.EtaBuyerIdRequired));
    }

    [Fact]
    public void Missing_or_malformed_fields_are_named_by_their_path()
    {
        Assert.Contains("header.uuid:TAX_ETA_INVALID", Codes(Check(V3("abc"))), StringComparison.Ordinal);
        Assert.Contains("header.uuid:TAX_ETA_INVALID", Codes(Check(V3())), StringComparison.Ordinal);
        Assert.Contains("header.referenceUUID:TAX_ETA_REQUIRED",
            Codes(Check(V4.Replace($"\"referenceUUID\":\"{V2Uuid}\",", "", StringComparison.Ordinal))), StringComparison.Ordinal);
        Assert.Contains("header.referenceUUID:TAX_ETA_INVALID",
            Codes(Check(V3(V3Uuid).Replace("\"currency\":\"EGP\"", $"\"currency\":\"EGP\",\"referenceUUID\":\"{V2Uuid}\"", StringComparison.Ordinal))), StringComparison.Ordinal);
        Assert.Contains("header.exchangeRate:TAX_ETA_REQUIRED", Codes(Check(V3(V3Uuid).Replace("\"EGP\"", "\"USD\"", StringComparison.Ordinal))), StringComparison.Ordinal);
        Assert.Contains("header.dateTimeIssued:TAX_ETA_INVALID",
            Codes(Check(V3(V3Uuid).Replace("2026-11-20T06:09:00Z", "2026-11-20T08:09:00+02:00", StringComparison.Ordinal))), StringComparison.Ordinal);
        Assert.Contains("seller.deviceSerialNumber:TAX_ETA_REQUIRED",
            Codes(Check(V3(V3Uuid).Replace("\"deviceSerialNumber\": \"MKZ-3F9A0C51D2E47B86\",", "", StringComparison.Ordinal))), StringComparison.Ordinal);
        Assert.Contains("itemData[0].itemCode:TAX_ETA_INVALID", Codes(Check(V3(V3Uuid).Replace("EG-123456789-BREAD", "BREAD-1", StringComparison.Ordinal))),
            StringComparison.Ordinal);
        Assert.Contains("feesAmount:TAX_ETA_INVALID", Codes(Check(V3(V3Uuid).Replace("\"paymentMethod\"", "\"feesAmount\":1,\"paymentMethod\"", StringComparison.Ordinal))),
            StringComparison.Ordinal);
        Assert.Contains("documentType.typeVersion:TAX_ETA_INVALID", Codes(Check(V3(V3Uuid).Replace("\"1.2\"", "\"1.0\"", StringComparison.Ordinal))), StringComparison.Ordinal);
    }

    [Fact]
    public void Totals_must_be_the_sums_of_their_lines()
    {
        Assert.Contains("totalAmount:TAX_ETA_INCONSISTENT", Codes(Check(V3(V3Uuid).Replace("\"totalAmount\":11.4", "\"totalAmount\":11.5", StringComparison.Ordinal))),
            StringComparison.Ordinal);
        Assert.Contains("taxTotals[0].amount:TAX_ETA_INCONSISTENT",
            Codes(Check(V3(V3Uuid).Replace("\"taxTotals\":[{\"taxType\":\"T1\",\"amount\":1.4}]", "\"taxTotals\":[{\"taxType\":\"T1\",\"amount\":1.41}]", StringComparison.Ordinal))),
            StringComparison.Ordinal);
        Assert.Contains("itemData[0].total:TAX_ETA_INCONSISTENT",
            Codes(Check(V3(V3Uuid).Replace("\"total\":11.4", "\"total\":11.3", StringComparison.Ordinal))), StringComparison.Ordinal);
        var tooMany = EtaReceiptJson.Read(V3(V3Uuid));
        tooMany = tooMany with { ItemData = Enumerable.Repeat(tooMany.ItemData![0], 301).ToList() };
        Assert.Contains(EtaReceiptValidator.Validate(tooMany, 150_000m), i => i.Code == TaxErrorCodes.EtaTooManyLines);
    }

    // --------------------------------------------------------------------------------------------
    // The till's builder and the server's comparison
    // --------------------------------------------------------------------------------------------

    private static readonly TaxCodeSnapshot Vat14 = new()
    {
        Id = Guid.NewGuid(), Code = "VAT14", Kind = TaxKind.Vat, CompoundBase = true, CalculationOrder = 100, AuthorityTaxType = "T1", AuthoritySubtype = "V009",
        OutputPurpose = "outputVat", InputPurpose = "inputVat",
    };

    private static TaxDocumentResult Calculate(params (decimal Quantity, decimal Price, decimal? Discount)[] lines) => TaxCalculator.Calculate(new TaxCalculationInput
    {
        Rules = TaxRoundingRules.For("EG"), PricesIncludeTax = true,
        Lines = lines.Select(l => new TaxCalculationLine { Quantity = l.Quantity, UnitPrice = l.Price, DiscountPercent = l.Discount, Taxes = [new TaxCalculationTax(Vat14, 14m)] }).ToList(),
    });

    private static EtaReceipt Build(TaxDocumentResult taxes, string number = "T01-01-000001", string previous = "") => EtaReceiptBuilder.Build(
        new EtaReceiptHeader { DateTimeIssued = EtaReceiptJson.Time(new DateTimeOffset(2026, 11, 20, 8, 3, 0, TimeSpan.FromHours(2))), ReceiptNumber = number, Uuid = "", PreviousUuid = previous, Currency = "EGP" },
        new EtaReceiptDocumentType { ReceiptType = EtaReceiptTypes.Sale, TypeVersion = EtaReceiptTypes.Version },
        EtaReceiptJson.Read(V2()).Seller!, new EtaReceiptBuyer { Type = EtaReceiptTypes.BuyerPerson },
        taxes.Lines.Select((_, i) => new EtaReceiptLineIdentity($"ITEM{i}", $"صنف {i}", "EGS", $"EG-123456789-ITEM{i}", "EA")).ToList(), taxes, "C");

    [Fact]
    public void The_till_builds_a_valid_receipt_from_the_tax_calculation_and_the_server_finds_no_difference()
    {
        var taxes = Calculate((2m, 11.4m, null), (3m, 7.25m, 10m));
        var sealedReceipt = EtaReceiptUuid.Seal(Build(taxes));
        Assert.Equal("2026-11-20T06:03:00Z", JsonNode.Parse(sealedReceipt.Json)!["header"]!["dateTimeIssued"]!.GetValue<string>());
        Assert.Equal(sealedReceipt.Uuid, EtaReceiptUuid.Compute(sealedReceipt.Json));
        var read = EtaReceiptJson.Read(sealedReceipt.Json);
        Assert.Empty(EtaReceiptValidator.Validate(read, 150_000m));
        Assert.Empty(EtaReceiptBuilder.Compare(read, taxes));
        Assert.Equal(taxes.AuthorityTotal, read.TotalAmount);
        Assert.Equal(2, read.ItemData!.Count);
        Assert.Equal(taxes.Lines[1].Discount, read.ItemData[1].CommercialDiscountData!.Single().Amount);

        // The posting computed something else (a rate changed since the till cached it): the differences are named.
        var other = TaxCalculator.Calculate(new TaxCalculationInput
        {
            Rules = TaxRoundingRules.For("EG"), PricesIncludeTax = true,
            Lines = [new TaxCalculationLine { Quantity = 2m, UnitPrice = 11.4m, Taxes = [new TaxCalculationTax(Vat14, 5m)] }, new TaxCalculationLine
            {
                Quantity = 3m, UnitPrice = 7.25m, DiscountPercent = 10m, Taxes = [new TaxCalculationTax(Vat14, 5m)],
            }],
        });
        var differences = EtaReceiptBuilder.Compare(read, other);
        Assert.Contains(differences, d => d.Field == "netAmount");
        Assert.Contains(differences, d => d.Field == "taxTotals[T1]");
        Assert.Contains(differences, d => d.Field == "itemData[0].netSale");
        Assert.Contains(EtaReceiptBuilder.Compare(read, Calculate((2m, 11.4m, null))), d => d.Field == "itemData");
    }

    // The till's port (src/frontend/src/app/features/pos/till/engine/eta-receipt.spec.ts) builds these two receipts with its own tax calculator and
    // asserts the same texts and UUIDs: the JSON a till sends is, byte for byte, the JSON this builder writes.
    // (Each piece starts and ends with a character other than a quote, as a one-line raw string must.)
    private const string BuiltSeller =
        ""","seller":{"rin":"123456789","companyTradeName":"شركة مخازن للتجارة","branchCode":"0","branchAddress":{"country":"EG","governate":"القاهرة","regionCity":"مدينة نصر","street":"عباس العقاد","buildingNumber":"12"}""" +
        ""","deviceSerialNumber":"MKZ-3F9A0C51D2E47B86","activityCode":"4711"},"buyer":{"type":"P"}""";

    private const string BuiltSaleJson =
        """{"header":{"dateTimeIssued":"2026-11-20T06:03:00Z","receiptNumber":"T01-01-000001","uuid":"","previousUUID":"","currency":"EGP"},"documentType":{"receiptType":"s","typeVersion":"1.2"}""" +
        BuiltSeller +
        ""","itemData":[{"internalCode":"ITEM0","description":"صنف 0","itemType":"EGS","itemCode":"EG-123456789-ITEM0","unitType":"EA","quantity":2,"unitPrice":10,"netSale":20,"totalSale":20,"total":22.8""" +
        ""","taxableItems":[{"taxType":"T1","amount":2.8,"subType":"V009","rate":14}]}""" +
        """,{"internalCode":"ITEM1","description":"صنف 1","itemType":"EGS","itemCode":"EG-123456789-ITEM1","unitType":"EA","quantity":3,"unitPrice":6.35965,"netSale":17.17105,"totalSale":19.07895,"total":19.57105""" +
        ""","commercialDiscountData":[{"amount":1.9079,"description":"Discount"}],"taxableItems":[{"taxType":"T1","amount":2.4,"subType":"V009","rate":14}]}]""" +
        ""","totalSales":39.07895,"totalCommercialDiscount":1.9079,"netAmount":37.17105,"feesAmount":0,"totalAmount":42.37105""" +
        ""","taxTotals":[{"taxType":"T1","amount":5.2}],"paymentMethod":"C","adjustment":0}""";

    private const string BuiltSaleUuid = "56fe25ccf7527f0dd3750a560836448949e8668e42f2343c1c104df041864d3c";

    private const string BuiltReturnJson =
        $$"""{"header":{"dateTimeIssued":"2026-11-20T06:09:00Z","receiptNumber":"T01-01-000002","uuid":"","previousUUID":"{{BuiltSaleUuid}}","referenceUUID":"{{BuiltSaleUuid}}","salesIssuedDateTime":"2026-11-20T06:03:00Z","currency":"EGP"}""" +
        ""","documentType":{"receiptType":"r","typeVersion":"1.2"}""" + BuiltSeller +
        ""","itemData":[{"internalCode":"ITEM1","description":"صنف 1","itemType":"EGS","itemCode":"EG-123456789-ITEM1","unitType":"EA","quantity":1,"unitPrice":5.723333,"netSale":5.72333,"totalSale":5.72333,"total":6.52333""" +
        ""","taxableItems":[{"taxType":"T1","amount":0.8,"subType":"V009","rate":14}]}]""" +
        ""","totalSales":5.72333,"netAmount":5.72333,"feesAmount":0,"totalAmount":6.52333,"taxTotals":[{"taxType":"T1","amount":0.8}],"paymentMethod":"C","adjustment":0}""";

    private const string BuiltReturnUuid = "601699faf10d96de2a7b1731449ae75f5aa4aa8bdd586b167a892cd5588deaf0";

    [Fact]
    public void A_built_receipt_and_its_return_are_written_and_sealed_to_the_texts_the_till_port_asserts()
    {
        // Two lines at tax-inclusive shelf prices, the second with a 10% discount (VAT 14%, T1/V009, ETA rounding).
        var taxes = Calculate((2m, 11.4m, null), (3m, 7.25m, 10m));
        var sale = Build(taxes);
        Assert.Equal(BuiltSaleJson, EtaReceiptJson.Write(sale));
        var sealedSale = EtaReceiptUuid.Seal(sale);
        Assert.Equal(BuiltSaleUuid, sealedSale.Uuid);
        Assert.Equal(BuiltSaleUuid, EtaReceiptUuid.Compute(BuiltSaleJson));
        Assert.Equal(BuiltSaleJson.Replace("\"uuid\":\"\"", $"\"uuid\":\"{BuiltSaleUuid}\"", StringComparison.Ordinal), sealedSale.Json);
        Assert.Equal($"https://preprod.invoicing.eta.gov.eg/receipts/search/{BuiltSaleUuid}/share/2026-11-20T06:03:00Z#Total:42.37105,IssuerRIN:123456789",
            EtaReceiptQr.FromJson(EtaReceiptQr.Portal(EtaEnvironment.PreProduction), sealedSale.Json));

        // One of the second line returned as the till returns it (PosFixtures' Till.Return): the sale line's posting net per unit (6 decimals), before
        // tax, naming the sale's UUID and chained to it.
        var line = taxes.Lines[1];
        var credited = TaxCalculator.Calculate(new TaxCalculationInput
        {
            Rules = TaxRoundingRules.For("EG"), PricesIncludeTax = false,
            Lines =
            [
                new TaxCalculationLine
                {
                    Quantity = 1m, UnitPrice = Math.Round(line.PostingNet / line.Quantity, 6, MidpointRounding.AwayFromZero), Taxes = [new TaxCalculationTax(Vat14, 14m)],
                },
            ],
        });
        var refund = EtaReceiptBuilder.Build(
            new EtaReceiptHeader
            {
                DateTimeIssued = "2026-11-20T06:09:00Z", ReceiptNumber = "T01-01-000002", Uuid = "", PreviousUuid = sealedSale.Uuid, ReferenceUuid = sealedSale.Uuid,
                SalesIssuedDateTime = "2026-11-20T06:03:00Z", Currency = "EGP",
            },
            new EtaReceiptDocumentType { ReceiptType = EtaReceiptTypes.Return, TypeVersion = EtaReceiptTypes.Version }, EtaReceiptJson.Read(V2()).Seller!,
            new EtaReceiptBuyer { Type = EtaReceiptTypes.BuyerPerson }, [new EtaReceiptLineIdentity("ITEM1", "صنف 1", "EGS", "EG-123456789-ITEM1", "EA")], credited, "C");
        Assert.Equal(BuiltReturnJson, EtaReceiptJson.Write(refund));
        Assert.Equal(BuiltReturnUuid, EtaReceiptUuid.Seal(refund).Uuid);
    }

    [Fact]
    public void Numbers_and_times_are_written_plainly()
    {
        Assert.Equal(("10", "11.4", "0", "0.00001", "150000"),
            (EtaReceiptJson.Number(10.00000m), EtaReceiptJson.Number(11.40m), EtaReceiptJson.Number(0.000m), EtaReceiptJson.Number(0.00001m), EtaReceiptJson.Number(150_000m)));
        Assert.Equal("2026-11-20T06:03:00Z", EtaReceiptJson.Time(new DateTimeOffset(2026, 11, 20, 8, 3, 0, TimeSpan.FromHours(2))));
        Assert.True(EtaReceiptJson.TryParseTime("2022-02-19T02:00Z", out var t));
        Assert.Equal(new DateTimeOffset(2022, 2, 19, 2, 0, 0, TimeSpan.Zero), t);
        Assert.False(EtaReceiptJson.TryParseTime("2022-02-19T02:00:00+02:00", out _));
        Assert.DoesNotContain("null", EtaReceiptJson.Write(new EtaReceipt { Header = new EtaReceiptHeader { Uuid = "" } }), StringComparison.Ordinal);
    }

    // --------------------------------------------------------------------------------------------
    // Deadlines
    // --------------------------------------------------------------------------------------------

    private static readonly DateTimeOffset Issued = new(2026, 11, 20, 6, 3, 0, TimeSpan.Zero);

    [Fact]
    public void A_receipt_is_due_24_hours_after_it_was_issued_and_a_correction_96()
    {
        Assert.Equal(Issued.AddHours(24), EtaReceiptDeadlines.SubmitBy(Issued));
        Assert.Equal(Issued.AddHours(96), EtaReceiptDeadlines.CorrectBy(Issued));
        Assert.False(EtaReceiptDeadlines.IsLate(Issued, Issued.AddHours(24)));
        Assert.True(EtaReceiptDeadlines.IsLate(Issued, Issued.AddHours(24).AddSeconds(1)));
        Assert.True(EtaReceiptDeadlines.LateRequestCovers(Issued, Issued.AddDays(30)));
        Assert.False(EtaReceiptDeadlines.LateRequestCovers(Issued, Issued.AddDays(30).AddMinutes(1)));
        Assert.False(EtaReceiptDeadlines.IsAhead(Issued.AddMinutes(5), Issued));
        Assert.True(EtaReceiptDeadlines.IsAhead(Issued.AddMinutes(6), Issued));
    }

    [Theory]
    [InlineData(0, 0)]
    [InlineData(11.99, 0)]
    [InlineData(12, 12)]
    [InlineData(19.99, 12)]
    [InlineData(20, 20)]
    [InlineData(23.99, 20)]
    [InlineData(24, 24)]
    [InlineData(100, 24)]
    public void The_branch_is_alerted_at_12_and_20_hours_and_when_the_deadline_passes(double hours, int level) =>
        Assert.Equal(level, EtaReceiptDeadlines.AlertLevel(Issued, Issued.AddHours(hours)));
}
