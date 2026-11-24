using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Tax.Contracts;

// ------------------------------------------------------------------------------------------------
// Egyptian e-receipts (ETA B2C, receipt and return receipt v1.2) issued offline (decision D11, ADR 0015 §14). Pure: no database, no clock.
// A POS device builds a receipt, serializes it in the ETA canonical form, hashes it into its UUID (chained to its previous receipt) and
// prints the UUID and the QR; the server recomputes the same and stores the device's JSON unchanged; P44 submits that JSON. The PWA
// ports this file to TypeScript: ADR 0015 §14 describes every rule and the test vectors (tests/Makhazin.UnitTests/EtaReceiptTests.cs).
// ------------------------------------------------------------------------------------------------

/// <summary>A receipt v1.2 (<c>receiptType</c> <c>s</c>) or a return receipt v1.2 (<c>r</c>). Every property is optional here; the validator says what is mandatory.</summary>
public sealed record EtaReceipt
{
    [JsonPropertyName("header")] public EtaReceiptHeader? Header { get; init; }
    [JsonPropertyName("documentType")] public EtaReceiptDocumentType? DocumentType { get; init; }
    [JsonPropertyName("seller")] public EtaReceiptSeller? Seller { get; init; }
    [JsonPropertyName("buyer")] public EtaReceiptBuyer? Buyer { get; init; }
    [JsonPropertyName("itemData")] public IReadOnlyList<EtaReceiptItem>? ItemData { get; init; }

    /// <summary>Σ the lines' <c>totalSale</c>.</summary>
    [JsonPropertyName("totalSales")] public decimal? TotalSales { get; init; }

    [JsonPropertyName("totalCommercialDiscount")] public decimal? TotalCommercialDiscount { get; init; }
    [JsonPropertyName("totalItemsDiscount")] public decimal? TotalItemsDiscount { get; init; }
    [JsonPropertyName("extraReceiptDiscountData")] public IReadOnlyList<EtaReceiptDiscount>? ExtraReceiptDiscountData { get; init; }

    /// <summary>Σ the lines' <c>netSale</c>.</summary>
    [JsonPropertyName("netAmount")] public decimal? NetAmount { get; init; }

    /// <summary>Reserved by the ETA: zero only.</summary>
    [JsonPropertyName("feesAmount")] public decimal? FeesAmount { get; init; }

    /// <summary>Σ the lines' <c>total</c> − the extra receipt discounts.</summary>
    [JsonPropertyName("totalAmount")] public decimal? TotalAmount { get; init; }

    [JsonPropertyName("taxTotals")] public IReadOnlyList<EtaTaxTotal>? TaxTotals { get; init; }

    /// <summary>ETA payment method code: C cash, V visa (card), CC / VC with a contractor, VO vouchers, PR promotion, GC gift card, P points, O others.</summary>
    [JsonPropertyName("paymentMethod")] public string? PaymentMethod { get; init; }

    /// <summary>Reserved by the ETA: zero only.</summary>
    [JsonPropertyName("adjustment")] public decimal? Adjustment { get; init; }

    [JsonPropertyName("contractor")] public EtaReceiptContractor? Contractor { get; init; }
    [JsonPropertyName("beneficiary")] public EtaReceiptBeneficiary? Beneficiary { get; init; }

    [JsonIgnore] public bool IsReturn => DocumentType?.ReceiptType == EtaReceiptTypes.Return;
}

public sealed record EtaReceiptHeader
{
    /// <summary>UTC, <c>yyyy-MM-ddTHH:mm:ssZ</c> (<see cref="EtaReceiptJson.Time"/>).</summary>
    [JsonPropertyName("dateTimeIssued")] public string? DateTimeIssued { get; init; }

    /// <summary>The device's receipt number (≤ 50; P13 <c>T01-02-000123</c>).</summary>
    [JsonPropertyName("receiptNumber")] public string? ReceiptNumber { get; init; }

    /// <summary>SHA-256 of the canonical receipt with this field "" (64 lower-case hex): <see cref="EtaReceiptUuid.Compute"/>.</summary>
    [JsonPropertyName("uuid")] public string? Uuid { get; init; }

    /// <summary>The UUID of the same POS's previous receipt or return receipt; "" only on its first one.</summary>
    [JsonPropertyName("previousUUID")] public string? PreviousUuid { get; init; }

    /// <summary>A corrected receipt: the UUID first printed for the consumer.</summary>
    [JsonPropertyName("referenceOldUUID")] public string? ReferenceOldUuid { get; init; }

    /// <summary>A return receipt: the sale receipt's UUID (mandatory).</summary>
    [JsonPropertyName("referenceUUID")] public string? ReferenceUuid { get; init; }

    /// <summary>A return receipt: the sale receipt's <c>dateTimeIssued</c> (optional).</summary>
    [JsonPropertyName("salesIssuedDateTime")] public string? SalesIssuedDateTime { get; init; }

    /// <summary>A return without a reference (not issued by Makhazin).</summary>
    [JsonPropertyName("documentUseReason")] public string? DocumentUseReason { get; init; }

    [JsonPropertyName("currency")] public string? Currency { get; init; }

    /// <summary>Mandatory when the currency is not EGP.</summary>
    [JsonPropertyName("exchangeRate")] public decimal? ExchangeRate { get; init; }

    [JsonPropertyName("sOrderNameCode")] public string? SOrderNameCode { get; init; }
    [JsonPropertyName("orderdeliveryMode")] public string? OrderDeliveryMode { get; init; }
    [JsonPropertyName("grossWeight")] public decimal? GrossWeight { get; init; }
    [JsonPropertyName("netWeight")] public decimal? NetWeight { get; init; }
}

public sealed record EtaReceiptDocumentType
{
    /// <summary><c>s</c> sale receipt, <c>r</c> return receipt.</summary>
    [JsonPropertyName("receiptType")] public string? ReceiptType { get; init; }

    [JsonPropertyName("typeVersion")] public string? TypeVersion { get; init; }
}

public sealed record EtaReceiptSeller
{
    /// <summary>The taxpayer's registration number (9 digits in Egypt).</summary>
    [JsonPropertyName("rin")] public string? Rin { get; init; }

    [JsonPropertyName("companyTradeName")] public string? CompanyTradeName { get; init; }

    /// <summary>The branch code registered at the ETA (P1 <c>TaxBranchCode</c>).</summary>
    [JsonPropertyName("branchCode")] public string? BranchCode { get; init; }

    [JsonPropertyName("branchAddress")] public EtaBranchAddress? BranchAddress { get; init; }

    /// <summary>The ETA POS serial of the device (P13 <c>Device.EtaSerial</c>).</summary>
    [JsonPropertyName("deviceSerialNumber")] public string? DeviceSerialNumber { get; init; }

    [JsonPropertyName("syndicateLicenseNumber")] public string? SyndicateLicenseNumber { get; init; }
    [JsonPropertyName("activityCode")] public string? ActivityCode { get; init; }
}

/// <summary>ETA branch address: governate is the branch's region, regionCity its city (ADR 0009 §6).</summary>
public sealed record EtaBranchAddress
{
    [JsonPropertyName("country")] public string? Country { get; init; }
    [JsonPropertyName("governate")] public string? Governate { get; init; }
    [JsonPropertyName("regionCity")] public string? RegionCity { get; init; }
    [JsonPropertyName("street")] public string? Street { get; init; }
    [JsonPropertyName("buildingNumber")] public string? BuildingNumber { get; init; }
    [JsonPropertyName("postalCode")] public string? PostalCode { get; init; }
    [JsonPropertyName("floor")] public string? Floor { get; init; }
    [JsonPropertyName("room")] public string? Room { get; init; }
    [JsonPropertyName("landmark")] public string? Landmark { get; init; }
    [JsonPropertyName("additionalInformation")] public string? AdditionalInformation { get; init; }
}

public sealed record EtaReceiptBuyer
{
    /// <summary><c>B</c> business, <c>P</c> person, <c>F</c> foreigner.</summary>
    [JsonPropertyName("type")] public string? Type { get; init; }

    /// <summary>B: its RIN (always); P: national ID from the threshold up; F: the foreigner's id.</summary>
    [JsonPropertyName("id")] public string? Id { get; init; }

    [JsonPropertyName("name")] public string? Name { get; init; }
    [JsonPropertyName("mobileNumber")] public string? MobileNumber { get; init; }
    [JsonPropertyName("paymentNumber")] public string? PaymentNumber { get; init; }
}

public sealed record EtaReceiptItem
{
    [JsonPropertyName("internalCode")] public string? InternalCode { get; init; }
    [JsonPropertyName("description")] public string? Description { get; init; }

    /// <summary><c>GS1</c> or <c>EGS</c> (P9 <c>ItemTaxCode</c>).</summary>
    [JsonPropertyName("itemType")] public string? ItemType { get; init; }

    [JsonPropertyName("itemCode")] public string? ItemCode { get; init; }

    /// <summary>The ETA unit type (P8 unit-code mapping).</summary>
    [JsonPropertyName("unitType")] public string? UnitType { get; init; }

    [JsonPropertyName("quantity")] public decimal? Quantity { get; init; }

    /// <summary>The unit price before tax (ETA 5 decimals: <c>TaxLineResult.UnitPrice</c>).</summary>
    [JsonPropertyName("unitPrice")] public decimal? UnitPrice { get; init; }

    /// <summary>totalSale − the commercial discounts.</summary>
    [JsonPropertyName("netSale")] public decimal? NetSale { get; init; }

    /// <summary>quantity × unitPrice.</summary>
    [JsonPropertyName("totalSale")] public decimal? TotalSale { get; init; }

    /// <summary>netSale + taxes − withholding (T4) − the item discounts.</summary>
    [JsonPropertyName("total")] public decimal? Total { get; init; }

    [JsonPropertyName("commercialDiscountData")] public IReadOnlyList<EtaReceiptDiscount>? CommercialDiscountData { get; init; }
    [JsonPropertyName("itemDiscountData")] public IReadOnlyList<EtaReceiptDiscount>? ItemDiscountData { get; init; }
    [JsonPropertyName("additionalCommercialDiscount")] public EtaReceiptDiscount? AdditionalCommercialDiscount { get; init; }
    [JsonPropertyName("additionalItemDiscount")] public EtaReceiptDiscount? AdditionalItemDiscount { get; init; }
    [JsonPropertyName("valueDifference")] public decimal? ValueDifference { get; init; }
    [JsonPropertyName("taxableItems")] public IReadOnlyList<EtaTaxableItem>? TaxableItems { get; init; }
}

public sealed record EtaReceiptDiscount
{
    [JsonPropertyName("amount")] public decimal? Amount { get; init; }
    [JsonPropertyName("description")] public string? Description { get; init; }
    [JsonPropertyName("rate")] public decimal? Rate { get; init; }
}

public sealed record EtaTaxableItem
{
    /// <summary>T1–T20 (P8 <c>AuthorityTaxType</c>); unique within a line.</summary>
    [JsonPropertyName("taxType")] public string? TaxType { get; init; }

    [JsonPropertyName("amount")] public decimal? Amount { get; init; }

    /// <summary>The subtype (P8 <c>AuthoritySubtype</c>: V009, Tbl01...).</summary>
    [JsonPropertyName("subType")] public string? SubType { get; init; }

    [JsonPropertyName("rate")] public decimal? Rate { get; init; }
}

public sealed record EtaTaxTotal
{
    [JsonPropertyName("taxType")] public string? TaxType { get; init; }
    [JsonPropertyName("amount")] public decimal? Amount { get; init; }
}

public sealed record EtaReceiptContractor
{
    [JsonPropertyName("name")] public string? Name { get; init; }
    [JsonPropertyName("amount")] public decimal? Amount { get; init; }
    [JsonPropertyName("rate")] public decimal? Rate { get; init; }
}

public sealed record EtaReceiptBeneficiary
{
    [JsonPropertyName("amount")] public decimal? Amount { get; init; }
    [JsonPropertyName("rate")] public decimal? Rate { get; init; }
}

public static class EtaReceiptTypes
{
    public const string Sale = "s";
    public const string Return = "r";
    public const string Version = "1.2";
    public const string BuyerBusiness = "B";
    public const string BuyerPerson = "P";
    public const string BuyerForeigner = "F";

    /// <summary>The ETA payment method of a tender kind: cash C, card V (visa), anything else O.</summary>
    public static readonly IReadOnlyDictionary<string, string> PaymentMethods = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        ["Cash"] = "C", ["Card"] = "V", ["Other"] = "O",
    };
}

/// <summary>A receipt's JSON and its UUID (the JSON carries the UUID in <c>header.uuid</c>).</summary>
public sealed record EtaSealedReceipt(string Json, string Uuid);

/// <summary>A missing or invalid field of a receipt, by its JSON path (<c>header.uuid</c>, <c>itemData[1].itemCode</c>).</summary>
public sealed record EtaReceiptIssue(string Field, string Code, string? Detail = null);

// ------------------------------------------------------------------------------------------------
// JSON text of a receipt
// ------------------------------------------------------------------------------------------------

/// <summary>
/// Writes and reads the receipt JSON. The writer leaves out null properties, writes the properties in the order of the records and every
/// number in plain notation with its trailing zeros dropped (<see cref="Number"/>). The hash never depends on the writer: it is computed on
/// the text that is sent, whatever its formatting (<see cref="EtaSerializer"/>).
/// </summary>
public static class EtaReceiptJson
{
    public static readonly JsonSerializerOptions Options = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        PropertyNameCaseInsensitive = false,
        Converters = { new DecimalConverter() },
    };

    public static string Write(EtaReceipt receipt) => JsonSerializer.Serialize(receipt, Options);

    /// <summary>The receipt's values (for checks and comparisons; never to write it again). Fails with <c>TAX_ETA_JSON_INVALID</c>.</summary>
    public static EtaReceipt Read(string json)
    {
        try
        {
            return JsonSerializer.Deserialize<EtaReceipt>(json, Options) ?? throw ApiException.BadRequest(TaxErrorCodes.EtaJsonInvalid, details: new { path = "$" });
        }
        catch (JsonException e)
        {
            throw ApiException.BadRequest(TaxErrorCodes.EtaJsonInvalid, e.Message, new { path = e.Path ?? "$" });
        }
    }

    /// <summary>A decimal in plain notation, without trailing zeros: 10.00000 → <c>10</c>, 11.40 → <c>11.4</c>, 0 → <c>0</c>.</summary>
    public static string Number(decimal value) => (value / 1.0000000000000000000000000000m).ToString(CultureInfo.InvariantCulture);

    /// <summary>An instant as the ETA writes it: UTC, seconds, <c>Z</c> (<c>2026-11-20T06:03:00Z</c>).</summary>
    public static string Time(DateTimeOffset instant) => instant.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);

    /// <summary>Reads an ETA time: ISO 8601 in UTC (ending with <c>Z</c>), with or without seconds and fractions.</summary>
    public static bool TryParseTime(string? text, out DateTimeOffset instant)
    {
        instant = default;
        return !string.IsNullOrWhiteSpace(text) && text.EndsWith('Z')
               && DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out instant);
    }

    private sealed class DecimalConverter : JsonConverter<decimal>
    {
        public override decimal Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) => reader.GetDecimal();

        public override void Write(Utf8JsonWriter writer, decimal value, JsonSerializerOptions options) => writer.WriteRawValue(Number(value), skipInputValidation: true);
    }
}

// ------------------------------------------------------------------------------------------------
// The canonical form and the UUID
// ------------------------------------------------------------------------------------------------

/// <summary>
/// The ETA serialization of a receipt ("Document serialization approach", JSON): starting at the receipt object, each property is its name in
/// upper case (invariant) in double quotes followed by its value; an object's value is its properties in the order written; a simple value is
/// its text in double quotes exactly as written (numbers as their JSON token: <c>0.0</c> stays <c>0.0</c>; strings JSON-escaped as
/// Newtonsoft <c>JsonConvert.ToString</c> writes them); an array is its name once, then each element preceded by the array's name again.
/// No whitespace, no separators. Refused (<c>TAX_ETA_*</c>): text that is not JSON or not an object, a <c>null</c>, a number with an exponent,
/// an array directly inside an array, and a property name used twice in an object (ignoring case).
/// </summary>
public static class EtaSerializer
{
    private static readonly JsonDocumentOptions Parsing = new() { AllowTrailingCommas = false, CommentHandling = JsonCommentHandling.Disallow, MaxDepth = 32 };

    private enum Blank
    {
        None,
        Root,
        Header,
    }

    /// <param name="blankUuid">Writes <c>header.uuid</c> as "" whatever it holds: the input of the UUID.</param>
    public static string Serialize(string json, bool blankUuid = false)
    {
        using var document = Parse(json);
        return Serialize(document.RootElement, blankUuid);
    }

    public static string Serialize(JsonElement receipt, bool blankUuid = false)
    {
        if (receipt.ValueKind != JsonValueKind.Object)
        {
            throw ApiException.BadRequest(TaxErrorCodes.EtaJsonInvalid, "A receipt is a JSON object.", new { path = "$" });
        }

        var text = new StringBuilder(4096);
        WriteObject(text, receipt, blankUuid ? Blank.Root : Blank.None, "");
        return text.ToString();
    }

    public static JsonDocument Parse(string json)
    {
        try
        {
            return JsonDocument.Parse(json, Parsing);
        }
        catch (JsonException e)
        {
            throw ApiException.BadRequest(TaxErrorCodes.EtaJsonInvalid, e.Message, new { path = e.Path ?? "$" });
        }
    }

    private static void WriteObject(StringBuilder text, JsonElement value, Blank blank, string path)
    {
        var names = new HashSet<string>(StringComparer.Ordinal);
        foreach (var property in value.EnumerateObject())
        {
            var name = property.Name.ToUpperInvariant();
            var at = path.Length == 0 ? property.Name : $"{path}.{property.Name}";
            if (!names.Add(name))
            {
                throw ApiException.BadRequest(TaxErrorCodes.EtaDuplicateProperty, details: new { path = at });
            }

            Quoted(text, name);
            if (property.Value.ValueKind == JsonValueKind.Array)
            {
                var index = 0;
                foreach (var element in property.Value.EnumerateArray())
                {
                    if (element.ValueKind == JsonValueKind.Array)
                    {
                        throw ApiException.BadRequest(TaxErrorCodes.EtaNestedArray, details: new { path = $"{at}[{index}]" });
                    }

                    Quoted(text, name);
                    WriteValue(text, element, Blank.None, $"{at}[{index++}]");
                }
            }
            else if (blank == Blank.Header && name == "UUID")
            {
                text.Append("\"\"");
            }
            else
            {
                WriteValue(text, property.Value, blank == Blank.Root && name == "HEADER" ? Blank.Header : Blank.None, at);
            }
        }
    }

    private static void WriteValue(StringBuilder text, JsonElement value, Blank blank, string path)
    {
        switch (value.ValueKind)
        {
            case JsonValueKind.Object:
                WriteObject(text, value, blank, path);
                break;
            case JsonValueKind.String:
                text.Append('"');
                Escape(text, value.GetString()!);
                text.Append('"');
                break;
            case JsonValueKind.Number:
                var raw = value.GetRawText();
                if (!IsPlainNumber(raw))
                {
                    throw ApiException.BadRequest(TaxErrorCodes.EtaNumberFormat, details: new { path, value = raw });
                }

                text.Append('"').Append(raw).Append('"');
                break;
            case JsonValueKind.True or JsonValueKind.False:
                text.Append('"').Append(value.GetRawText()).Append('"');
                break;
            default:
                throw ApiException.BadRequest(TaxErrorCodes.EtaNullValue, "Leave an absent field out instead of writing null.", new { path });
        }
    }

    private static void Quoted(StringBuilder text, string name) => text.Append('"').Append(name).Append('"');

    /// <summary>-?(0|[1-9][0-9]*)(.[0-9]+)? — what JSON allows, without an exponent.</summary>
    public static bool IsPlainNumber(string raw)
    {
        var i = 0;
        if (i < raw.Length && raw[i] == '-')
        {
            i++;
        }

        var start = i;
        while (i < raw.Length && char.IsAsciiDigit(raw[i]))
        {
            i++;
        }

        if (i == start || (raw[start] == '0' && i - start > 1))
        {
            return false;
        }

        if (i < raw.Length && raw[i] == '.')
        {
            var fraction = ++i;
            while (i < raw.Length && char.IsAsciiDigit(raw[i]))
            {
                i++;
            }

            if (i == fraction)
            {
                return false;
            }
        }

        return i == raw.Length;
    }

    /// <summary>
    /// The escaping of Newtonsoft's <c>JsonConvert.ToString</c>: <c>"</c> and <c>\</c> with a backslash, \b \f \n \r \t, the other control characters
    /// and U+0085, U+2028, U+2029 as <c>\u</c> + 4 lower-case hex digits; every other character as it is (UTF-8, Arabic included).
    /// </summary>
    public static void Escape(StringBuilder text, string value)
    {
        foreach (var c in value)
        {
            switch (c)
            {
                case '"': text.Append("\\\""); break;
                case '\\': text.Append("\\\\"); break;
                case '\b': text.Append("\\b"); break;
                case '\f': text.Append("\\f"); break;
                case '\n': text.Append("\\n"); break;
                case '\r': text.Append("\\r"); break;
                case '\t': text.Append("\\t"); break;
                default:
                    if (c < ' ' || c == (char)0x85 || c == (char)0x2028 || c == (char)0x2029)
                    {
                        text.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                    }
                    else
                    {
                        text.Append(c);
                    }

                    break;
            }
        }
    }
}

/// <summary>
/// The receipt UUID (ETA receipt issuance FAQ, "How to generate receipt UUID"): the receipt with <c>previousUUID</c> (and <c>referenceUUID</c> on
/// a return) in it and <c>uuid</c> "", serialized (<see cref="EtaSerializer"/>), SHA-256 of its UTF-8 bytes, as 64 lower-case hex digits.
/// </summary>
public static class EtaReceiptUuid
{
    public static string Compute(string json) => Hash(EtaSerializer.Serialize(json, blankUuid: true));

    public static string Hash(string canonical) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(canonical)));

    /// <summary>64 hex digits (the ETA: "a 64-character alphanumeric hash").</summary>
    public static bool IsValid(string? uuid) => uuid is { Length: 64 } && uuid.All(char.IsAsciiHexDigit);

    /// <summary>Computes the UUID of a receipt's JSON and writes it into <c>header.uuid</c> (the other values stay as written).</summary>
    public static EtaSealedReceipt Seal(string json)
    {
        var uuid = Compute(json);
        var node = JsonNode.Parse(json)?.AsObject() ?? throw ApiException.BadRequest(TaxErrorCodes.EtaJsonInvalid);
        var header = node["header"]?.AsObject() ?? throw ApiException.BadRequest(TaxErrorCodes.EtaRequired, details: new { path = "header" });
        header["uuid"] = uuid;
        return new EtaSealedReceipt(node.ToJsonString(EtaReceiptJson.Options), uuid);
    }

    /// <summary>Writes a receipt with its UUID: the record with <c>uuid</c> "", hashed, then written again with the UUID.</summary>
    public static EtaSealedReceipt Seal(EtaReceipt receipt)
    {
        var blank = receipt with { Header = (receipt.Header ?? new EtaReceiptHeader()) with { Uuid = "" } };
        var uuid = Compute(EtaReceiptJson.Write(blank));
        return new EtaSealedReceipt(EtaReceiptJson.Write(blank with { Header = blank.Header! with { Uuid = uuid } }), uuid);
    }
}

/// <summary>
/// The receipt's QR code (ETA receipt issuance FAQ): <c>{portal}/receipts/search/{uuid}/share/{dateTimeIssued}#Total:{totalAmount},IssuerRIN:{rin}</c>
/// on one line, the values as the receipt writes them. Print it as a QR image.
/// </summary>
public static class EtaReceiptQr
{
    public const string ProductionPortal = "https://invoicing.eta.gov.eg";
    public const string PreProductionPortal = "https://preprod.invoicing.eta.gov.eg";

    public static string Portal(EtaEnvironment environment) => environment == EtaEnvironment.Production ? ProductionPortal : PreProductionPortal;

    public static string Build(string portalUrl, string uuid, string dateTimeIssued, string totalAmount, string issuerRin) =>
        $"{portalUrl.TrimEnd('/')}/receipts/search/{uuid}/share/{dateTimeIssued}#Total:{totalAmount},IssuerRIN:{issuerRin}";

    /// <summary>The QR of a receipt's JSON: its <c>header.uuid</c>, <c>header.dateTimeIssued</c>, <c>totalAmount</c> (the number as written) and <c>seller.rin</c>.</summary>
    public static string FromJson(string portalUrl, string json)
    {
        using var document = EtaSerializer.Parse(json);
        var root = document.RootElement;
        string Text(JsonElement parent, string name) =>
            parent.ValueKind == JsonValueKind.Object && parent.TryGetProperty(name, out var v) && v.ValueKind is JsonValueKind.String or JsonValueKind.Number
                ? (v.ValueKind == JsonValueKind.String ? v.GetString()! : v.GetRawText())
                : "";
        var header = root.TryGetProperty("header", out var h) ? h : default;
        var seller = root.TryGetProperty("seller", out var s) ? s : default;
        return Build(portalUrl, Text(header, "uuid"), Text(header, "dateTimeIssued"), Text(root, "totalAmount"), Text(seller, "rin"));
    }
}

public enum EtaEnvironment
{
    Production,

    /// <summary>The ETA's pre-production (test) environment.</summary>
    PreProduction,
}

/// <summary>
/// The ETA's time limits on receipts (receipt issuance FAQ; e-receipt FAQ 22nd edition): submitted within 24 h of <c>dateTimeIssued</c>; a
/// correction (with <c>referenceOldUUID</c>) within 96 h (72 h when the old UUID was never invalidated); a Late Submission Request covers receipts
/// up to 30 days old, then submitted within 48 h. P13 alerts at 12 h and 20 h of the oldest unsynced receipt, and once 24 h are gone.
/// </summary>
public static class EtaReceiptDeadlines
{
    public static readonly TimeSpan SubmissionWindow = TimeSpan.FromHours(24);
    public static readonly TimeSpan CorrectionWindow = TimeSpan.FromHours(96);
    public static readonly TimeSpan CorrectionWithoutReferenceWindow = TimeSpan.FromHours(72);
    public static readonly TimeSpan LateRequestMaxAge = TimeSpan.FromDays(30);
    public static readonly TimeSpan LateRequestSubmitWindow = TimeSpan.FromHours(48);

    /// <summary>How far ahead of the server a device's clock may be before the receipt is noted (the ETA refuses a time in the future).</summary>
    public static readonly TimeSpan ClockTolerance = TimeSpan.FromMinutes(5);

    /// <summary>The ages (hours since the oldest unsynced receipt) at which the branch is alerted; 24 is the deadline itself.</summary>
    public static readonly IReadOnlyList<int> AlertHours = [12, 20, 24];

    public static DateTimeOffset SubmitBy(DateTimeOffset issued) => issued + SubmissionWindow;

    public static DateTimeOffset CorrectBy(DateTimeOffset issued) => issued + CorrectionWindow;

    /// <summary>It reached the server after its deadline: it needs a portal Late Submission Request before P44 sends it.</summary>
    public static bool IsLate(DateTimeOffset issued, DateTimeOffset receivedAt) => receivedAt > SubmitBy(issued);

    /// <summary>A Late Submission Request can still cover it (≤ 30 days old).</summary>
    public static bool LateRequestCovers(DateTimeOffset issued, DateTimeOffset now) => now - issued <= LateRequestMaxAge;

    public static bool IsAhead(DateTimeOffset issued, DateTimeOffset serverNow) => issued > serverNow + ClockTolerance;

    /// <summary>The alert level an unsynced receipt issued at <paramref name="oldest"/> has reached: 0, 12, 20 or 24 (hours).</summary>
    public static int AlertLevel(DateTimeOffset oldest, DateTimeOffset now)
    {
        var age = now - oldest;
        return AlertHours.LastOrDefault(h => age >= TimeSpan.FromHours(h));
    }
}

// ------------------------------------------------------------------------------------------------
// Mandatory fields
// ------------------------------------------------------------------------------------------------

/// <summary>
/// The mandatory fields of receipt and return receipt v1.2 and what the ETA checks on their values (the issuance FAQ's validation rules): lengths,
/// the UTC time, the UUIDs' form, EGP or an exchange rate, the seller, the buyer's id and name (B always; P from the threshold up: 150,000 EGP in
/// the ETA's example, configurable), 1–300 lines with their codes, one tax of a type per line, zero fees and adjustment, and the sums of the lines.
/// </summary>
public static class EtaReceiptValidator
{
    public const int MaxLines = 300;

    public static IReadOnlyList<EtaReceiptIssue> Validate(EtaReceipt r, decimal buyerIdThreshold)
    {
        var issues = new List<EtaReceiptIssue>();
        void Issue(string field, string code, string? detail = null) => issues.Add(new EtaReceiptIssue(field, code, detail));

        void Text(string field, string? value, int max, bool required = true)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                if (required)
                {
                    Issue(field, TaxErrorCodes.EtaRequired);
                }
            }
            else if (value.Length > max)
            {
                Issue(field, TaxErrorCodes.EtaTooLong, max.ToString(CultureInfo.InvariantCulture));
            }
        }

        void Amount(string field, decimal? value, bool required = true, bool positive = false)
        {
            if (value is null)
            {
                if (required)
                {
                    Issue(field, TaxErrorCodes.EtaRequired);
                }
            }
            else if (value < 0 || (positive && value == 0))
            {
                Issue(field, TaxErrorCodes.EtaInvalid);
            }
        }

        // Header
        var h = r.Header;
        if (h is null)
        {
            Issue("header", TaxErrorCodes.EtaRequired);
        }
        else
        {
            if (!EtaReceiptJson.TryParseTime(h.DateTimeIssued, out _))
            {
                Issue("header.dateTimeIssued", h.DateTimeIssued is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
            }

            Text("header.receiptNumber", h.ReceiptNumber, 50);
            if (!EtaReceiptUuid.IsValid(h.Uuid))
            {
                Issue("header.uuid", h.Uuid is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
            }

            if (h.PreviousUuid is null)
            {
                Issue("header.previousUUID", TaxErrorCodes.EtaRequired);
            }
            else if (h.PreviousUuid.Length > 0 && !EtaReceiptUuid.IsValid(h.PreviousUuid))
            {
                Issue("header.previousUUID", TaxErrorCodes.EtaInvalid);
            }

            if (h.ReferenceOldUuid is { } old && (!EtaReceiptUuid.IsValid(old) || string.Equals(old, h.Uuid, StringComparison.OrdinalIgnoreCase)))
            {
                Issue("header.referenceOldUUID", TaxErrorCodes.EtaInvalid);
            }

            if (r.IsReturn)
            {
                if (!EtaReceiptUuid.IsValid(h.ReferenceUuid))
                {
                    Issue("header.referenceUUID", h.ReferenceUuid is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
                }

                if (h.SalesIssuedDateTime is { } sold && !EtaReceiptJson.TryParseTime(sold, out _))
                {
                    Issue("header.salesIssuedDateTime", TaxErrorCodes.EtaInvalid);
                }
            }
            else if (h.ReferenceUuid is not null)
            {
                // Rule 21: a sale receipt cannot carry a reference sale receipt.
                Issue("header.referenceUUID", TaxErrorCodes.EtaInvalid);
            }

            if (h.Currency is not { Length: 3 })
            {
                Issue("header.currency", h.Currency is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
            }
            else if (!string.Equals(h.Currency, "EGP", StringComparison.OrdinalIgnoreCase) && h.ExchangeRate is not > 0)
            {
                Issue("header.exchangeRate", TaxErrorCodes.EtaRequired);
            }

            Text("header.sOrderNameCode", h.SOrderNameCode, 200, required: false);
            Text("header.orderdeliveryMode", h.OrderDeliveryMode, 30, required: false);
        }

        // Document type
        if (r.DocumentType is not { ReceiptType: EtaReceiptTypes.Sale or EtaReceiptTypes.Return })
        {
            Issue("documentType.receiptType", r.DocumentType?.ReceiptType is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
        }

        if (r.DocumentType?.TypeVersion != EtaReceiptTypes.Version)
        {
            Issue("documentType.typeVersion", r.DocumentType?.TypeVersion is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
        }

        // Seller
        var s = r.Seller;
        if (s is null)
        {
            Issue("seller", TaxErrorCodes.EtaRequired);
        }
        else
        {
            Text("seller.rin", s.Rin, 30);
            Text("seller.companyTradeName", s.CompanyTradeName, 200);
            Text("seller.branchCode", s.BranchCode, 50);
            Text("seller.deviceSerialNumber", s.DeviceSerialNumber, 100);
            Text("seller.activityCode", s.ActivityCode, 10);
            Text("seller.syndicateLicenseNumber", s.SyndicateLicenseNumber, 30, required: false);
            var a = s.BranchAddress;
            if (a is null)
            {
                Issue("seller.branchAddress", TaxErrorCodes.EtaRequired);
            }
            else
            {
                if (a.Country is not { Length: 2 })
                {
                    Issue("seller.branchAddress.country", a.Country is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
                }

                Text("seller.branchAddress.governate", a.Governate, 100);
                Text("seller.branchAddress.regionCity", a.RegionCity, 100);
                Text("seller.branchAddress.street", a.Street, 200);
                Text("seller.branchAddress.buildingNumber", a.BuildingNumber, 100);
                Text("seller.branchAddress.postalCode", a.PostalCode, 30, required: false);
                Text("seller.branchAddress.floor", a.Floor, 100, required: false);
                Text("seller.branchAddress.room", a.Room, 100, required: false);
                Text("seller.branchAddress.landmark", a.Landmark, 500, required: false);
                Text("seller.branchAddress.additionalInformation", a.AdditionalInformation, 500, required: false);
            }
        }

        // Buyer: B always names itself; a person from the threshold up (ETA receipt v1.2: 150,000 EGP in its example).
        var b = r.Buyer;
        if (b is null)
        {
            Issue("buyer", TaxErrorCodes.EtaRequired);
        }
        else
        {
            if (b.Type is not (EtaReceiptTypes.BuyerBusiness or EtaReceiptTypes.BuyerPerson or EtaReceiptTypes.BuyerForeigner))
            {
                Issue("buyer.type", b.Type is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
            }

            var needsId = b.Type == EtaReceiptTypes.BuyerBusiness || (b.Type == EtaReceiptTypes.BuyerPerson && (r.TotalAmount ?? 0) >= buyerIdThreshold);
            if (needsId && string.IsNullOrWhiteSpace(b.Id))
            {
                Issue("buyer.id", TaxErrorCodes.EtaBuyerIdRequired);
            }

            if (needsId && string.IsNullOrWhiteSpace(b.Name))
            {
                Issue("buyer.name", TaxErrorCodes.EtaBuyerIdRequired);
            }

            Text("buyer.id", b.Id, 30, required: false);
            Text("buyer.name", b.Name, 100, required: false);
            Text("buyer.mobileNumber", b.MobileNumber, 30, required: false);
            Text("buyer.paymentNumber", b.PaymentNumber, 30, required: false);
        }

        // Lines
        var lines = r.ItemData ?? [];
        if (lines.Count == 0)
        {
            Issue("itemData", TaxErrorCodes.EtaRequired);
        }
        else if (lines.Count > MaxLines)
        {
            Issue("itemData", TaxErrorCodes.EtaTooManyLines, MaxLines.ToString(CultureInfo.InvariantCulture));
        }

        for (var i = 0; i < lines.Count; i++)
        {
            var l = lines[i];
            var p = $"itemData[{i}]";
            Text($"{p}.internalCode", l.InternalCode, 50);
            Text($"{p}.description", l.Description, 500);
            if (l.ItemType is not ("GS1" or "EGS"))
            {
                Issue($"{p}.itemType", l.ItemType is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
            }
            else if (!ItemCodes.IsValid(l.ItemType == "GS1" ? ItemCodeType.GS1 : ItemCodeType.EGS, l.ItemCode))
            {
                Issue($"{p}.itemCode", string.IsNullOrWhiteSpace(l.ItemCode) ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
            }

            Text($"{p}.itemCode", l.ItemCode, 100, required: false);
            Text($"{p}.unitType", l.UnitType, 30);
            Amount($"{p}.quantity", l.Quantity, positive: true);
            Amount($"{p}.unitPrice", l.UnitPrice);
            Amount($"{p}.totalSale", l.TotalSale);
            Amount($"{p}.netSale", l.NetSale);
            Amount($"{p}.total", l.Total);
            foreach (var (d, k) in (l.CommercialDiscountData ?? []).Select((d, k) => (d, k)))
            {
                Amount($"{p}.commercialDiscountData[{k}].amount", d.Amount);
                Text($"{p}.commercialDiscountData[{k}].description", d.Description, 50);
            }

            foreach (var (d, k) in (l.ItemDiscountData ?? []).Select((d, k) => (d, k)))
            {
                Amount($"{p}.itemDiscountData[{k}].amount", d.Amount);
                Text($"{p}.itemDiscountData[{k}].description", d.Description, 50);
            }

            var types = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var (t, k) in (l.TaxableItems ?? []).Select((t, k) => (t, k)))
            {
                Text($"{p}.taxableItems[{k}].taxType", t.TaxType, 30);
                Text($"{p}.taxableItems[{k}].subType", t.SubType, 50);
                Amount($"{p}.taxableItems[{k}].amount", t.Amount);
                if (t.Rate is < 0 or > 100)
                {
                    Issue($"{p}.taxableItems[{k}].rate", TaxErrorCodes.EtaInvalid);
                }

                if (t.TaxType is { } type && !types.Add(type))
                {
                    Issue($"{p}.taxableItems[{k}].taxType", TaxErrorCodes.EtaInvalid, "duplicate");
                }
            }

            // The line's own sums (ETA: netSale = totalSale − discounts; total = netSale + taxes − T4 − item discounts).
            if (l is { TotalSale: { } sale, NetSale: { } net, Total: { } total })
            {
                if (l.CommercialDiscountData is { Count: > 0 } commercial && sale - commercial.Sum(d => d.Amount ?? 0) != net)
                {
                    Issue($"{p}.netSale", TaxErrorCodes.EtaInconsistent);
                }

                var taxes = (l.TaxableItems ?? []).Sum(t => IsWithholding(t.TaxType) ? -(t.Amount ?? 0) : t.Amount ?? 0);
                if (net + taxes - (l.ItemDiscountData ?? []).Sum(d => d.Amount ?? 0) != total)
                {
                    Issue($"{p}.total", TaxErrorCodes.EtaInconsistent);
                }
            }
        }

        // Totals
        Amount("totalSales", r.TotalSales);
        Amount("netAmount", r.NetAmount);
        Amount("totalAmount", r.TotalAmount);
        Text("paymentMethod", r.PaymentMethod, 50);
        if (r.FeesAmount is { } fees && fees != 0)
        {
            Issue("feesAmount", TaxErrorCodes.EtaInvalid);
        }

        if (r.Adjustment is { } adjustment && adjustment != 0)
        {
            Issue("adjustment", TaxErrorCodes.EtaInvalid);
        }

        if (lines.Count > 0 && lines.All(l => l is { TotalSale: not null, NetSale: not null, Total: not null }))
        {
            if (r.TotalSales is { } totalSales && totalSales != lines.Sum(l => l.TotalSale!.Value))
            {
                Issue("totalSales", TaxErrorCodes.EtaInconsistent);
            }

            if (r.NetAmount is { } netAmount && netAmount != lines.Sum(l => l.NetSale!.Value))
            {
                Issue("netAmount", TaxErrorCodes.EtaInconsistent);
            }

            if (r.TotalAmount is { } totalAmount && totalAmount != lines.Sum(l => l.Total!.Value) - (r.ExtraReceiptDiscountData ?? []).Sum(d => d.Amount ?? 0))
            {
                Issue("totalAmount", TaxErrorCodes.EtaInconsistent);
            }
        }

        var byType = lines.SelectMany(l => l.TaxableItems ?? []).Where(t => t.TaxType is not null).GroupBy(t => t.TaxType!, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.Sum(t => t.Amount ?? 0), StringComparer.OrdinalIgnoreCase);
        var totals = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (t, k) in (r.TaxTotals ?? []).Select((t, k) => (t, k)))
        {
            if (t.TaxType is null || !totals.Add(t.TaxType))
            {
                Issue($"taxTotals[{k}].taxType", t.TaxType is null ? TaxErrorCodes.EtaRequired : TaxErrorCodes.EtaInvalid);
            }
            else if (t.Amount is null)
            {
                Issue($"taxTotals[{k}].amount", TaxErrorCodes.EtaRequired);
            }
            else if (t.Amount != byType.GetValueOrDefault(t.TaxType))
            {
                Issue($"taxTotals[{k}].amount", TaxErrorCodes.EtaInconsistent);
            }
        }

        foreach (var type in byType.Keys.Where(k => !totals.Contains(k) && byType[k] != 0))
        {
            Issue("taxTotals", TaxErrorCodes.EtaInconsistent, type);
        }

        return issues;
    }

    /// <summary>T4 (withholding) is taken off the line's total; the others are added.</summary>
    public static bool IsWithholding(string? taxType) => string.Equals(taxType, "T4", StringComparison.OrdinalIgnoreCase);
}

// ------------------------------------------------------------------------------------------------
// From the tax calculation to the receipt, and back
// ------------------------------------------------------------------------------------------------

/// <summary>A line's identity on the receipt: the item's code and name, its GS1/EGS code and the ETA unit type.</summary>
public sealed record EtaReceiptLineIdentity(string InternalCode, string Description, string ItemType, string ItemCode, string UnitType);

/// <summary>A difference between a receipt and the calculation it should carry (<c>field</c>, the receipt's value, the calculation's).</summary>
public sealed record EtaReceiptDifference(string Field, decimal? Receipt, decimal Expected);

/// <summary>
/// Builds the lines and totals of a receipt from <see cref="TaxCalculator"/>'s result (ETA rounding: 5-decimal line values, 2-decimal taxes), the
/// way the till does offline; and compares a receipt with the result the server posted.
/// </summary>
public static class EtaReceiptBuilder
{
    public const string DiscountDescription = "Discount";

    /// <param name="lines">One per line of <paramref name="taxes"/>, in the same order.</param>
    public static EtaReceipt Build(EtaReceiptHeader header, EtaReceiptDocumentType type, EtaReceiptSeller seller, EtaReceiptBuyer buyer,
        IReadOnlyList<EtaReceiptLineIdentity> lines, TaxDocumentResult taxes, string paymentMethod)
    {
        if (lines.Count != taxes.Lines.Count)
        {
            throw ApiException.Validation("lines", TaxErrorCodes.InvalidLine);
        }

        var items = taxes.Lines.Select((l, i) => new EtaReceiptItem
        {
            InternalCode = lines[i].InternalCode, Description = lines[i].Description, ItemType = lines[i].ItemType, ItemCode = lines[i].ItemCode, UnitType = lines[i].UnitType,
            Quantity = l.Quantity, UnitPrice = l.UnitPrice, TotalSale = l.SalesTotal,
            CommercialDiscountData = l.Discount > 0 ? [new EtaReceiptDiscount { Amount = l.Discount, Description = DiscountDescription }] : null,
            NetSale = l.Net,
            ItemDiscountData = l.ItemsDiscount > 0 ? [new EtaReceiptDiscount { Amount = l.ItemsDiscount, Description = DiscountDescription }] : null,
            ValueDifference = l.ValueDifference != 0 ? l.ValueDifference : null,
            TaxableItems = l.Taxes.Where(t => t.Code.AuthorityTaxType is not null).Select(t => new EtaTaxableItem
            {
                TaxType = t.Code.AuthorityTaxType, Amount = t.Amount, SubType = t.Code.AuthoritySubtype ?? "",
                Rate = t.Code.RateKind == TaxRateKind.Percent ? t.Rate : null,
            }).ToList(),
            Total = l.Payable,
        }).ToList();
        return new EtaReceipt
        {
            Header = header, DocumentType = type, Seller = seller, Buyer = buyer, ItemData = items, TotalSales = taxes.SalesTotal,
            TotalCommercialDiscount = taxes.DiscountTotal > 0 ? taxes.DiscountTotal : null, TotalItemsDiscount = taxes.ItemsDiscountTotal > 0 ? taxes.ItemsDiscountTotal : null,
            ExtraReceiptDiscountData = taxes.ExtraDiscount > 0 ? [new EtaReceiptDiscount { Amount = taxes.ExtraDiscount, Description = DiscountDescription }] : null,
            NetAmount = taxes.NetAmount, FeesAmount = 0, TotalAmount = taxes.AuthorityTotal,
            TaxTotals = taxes.AuthorityTotals.Select(t => new EtaTaxTotal { TaxType = t.TaxType, Amount = t.Amount }).ToList(), PaymentMethod = paymentMethod, Adjustment = 0,
        };
    }

    /// <summary>
    /// Where a receipt's figures differ from the posted calculation (ETA values, compared at 5 decimals): the totals, each tax type, the number of
    /// lines and each line's quantity, sales total, net and total. Empty when they agree.
    /// </summary>
    public static IReadOnlyList<EtaReceiptDifference> Compare(EtaReceipt r, TaxDocumentResult taxes)
    {
        var result = new List<EtaReceiptDifference>();
        void Check(string field, decimal? actual, decimal expected)
        {
            if (actual is not { } a || TaxCalculator.Round(a, 5) != TaxCalculator.Round(expected, 5))
            {
                result.Add(new EtaReceiptDifference(field, actual, expected));
            }
        }

        Check("totalSales", r.TotalSales, taxes.SalesTotal);
        Check("totalCommercialDiscount", r.TotalCommercialDiscount ?? 0, taxes.DiscountTotal);
        Check("totalItemsDiscount", r.TotalItemsDiscount ?? 0, taxes.ItemsDiscountTotal);
        Check("netAmount", r.NetAmount, taxes.NetAmount);
        Check("totalAmount", r.TotalAmount, taxes.AuthorityTotal);
        var given = (r.TaxTotals ?? []).Where(t => t.TaxType is not null).GroupBy(t => t.TaxType!, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.Sum(t => t.Amount ?? 0), StringComparer.OrdinalIgnoreCase);
        var expected = taxes.AuthorityTotals.ToDictionary(t => t.TaxType, t => t.Amount, StringComparer.OrdinalIgnoreCase);
        foreach (var type in given.Keys.Union(expected.Keys, StringComparer.OrdinalIgnoreCase).Order(StringComparer.OrdinalIgnoreCase))
        {
            Check($"taxTotals[{type}]", given.GetValueOrDefault(type), expected.GetValueOrDefault(type));
        }

        var lines = r.ItemData ?? [];
        if (lines.Count != taxes.Lines.Count)
        {
            result.Add(new EtaReceiptDifference("itemData", lines.Count, taxes.Lines.Count));
            return result;
        }

        for (var i = 0; i < lines.Count; i++)
        {
            var l = taxes.Lines[i];
            Check($"itemData[{i}].quantity", lines[i].Quantity, l.Quantity);
            Check($"itemData[{i}].totalSale", lines[i].TotalSale, l.SalesTotal);
            Check($"itemData[{i}].netSale", lines[i].NetSale, l.Net);
            Check($"itemData[{i}].total", lines[i].Total, l.Payable);
        }

        return result;
    }
}

/// <summary>
/// A corrected receipt (ETA receipt issuance FAQ): its content fixed, a new UUID, the same <c>previousUUID</c> (later receipts are never
/// chained again) and <c>referenceOldUUID</c> = the UUID first printed for the consumer. Submitted within 96 h of its <c>dateTimeIssued</c>.
/// </summary>
public static class EtaReceiptCorrection
{
    /// <param name="fix">Changes the receipt's content (the parsed JSON); the header's <c>uuid</c>, <c>previousUUID</c> and <c>referenceOldUUID</c> are set afterwards.</param>
    public static EtaSealedReceipt Prepare(string originalJson, string firstPrintedUuid, Action<JsonObject>? fix = null)
    {
        if (!EtaReceiptUuid.IsValid(firstPrintedUuid))
        {
            throw ApiException.Validation("referenceOldUUID", TaxErrorCodes.EtaInvalid);
        }

        var node = JsonNode.Parse(originalJson)?.AsObject() ?? throw ApiException.BadRequest(TaxErrorCodes.EtaJsonInvalid);
        var header = node["header"]?.AsObject() ?? throw ApiException.BadRequest(TaxErrorCodes.EtaRequired, details: new { path = "header" });
        var previous = header["previousUUID"]?.DeepClone() ?? JsonValue.Create("");
        fix?.Invoke(node);
        header = node["header"]?.AsObject() ?? throw ApiException.BadRequest(TaxErrorCodes.EtaRequired, details: new { path = "header" });
        header["previousUUID"] = previous;
        header["referenceOldUUID"] = firstPrintedUuid;
        header["uuid"] = "";
        return EtaReceiptUuid.Seal(node.ToJsonString(EtaReceiptJson.Options));
    }
}

// ------------------------------------------------------------------------------------------------
// The company's e-receipt settings (Tax module, ADR 0015 §14): what a branch's devices put on their receipts
// ------------------------------------------------------------------------------------------------

/// <summary>
/// What a branch's tills need to issue e-receipts offline, resolved: the company's settings (enabled from a date, the RIN, the activity code, the
/// portal, the buyer-id threshold) and the branch's tax data (P1: registration, activity code, ETA branch code, address).
/// </summary>
/// <param name="Applies">Egypt and enabled (D11 applies to nothing else: ZATCA's offline simplified invoices are P45).</param>
/// <param name="Issues">The seller fields the ETA needs that are missing (<c>seller.rin</c>, <c>seller.branchCode</c>...).</param>
public sealed record EtaReceiptProfile(
    Guid CompanyId,
    Guid BranchId,
    string Country,
    bool Applies,
    DateOnly? EnabledFrom,
    EtaEnvironment Environment,
    string PortalUrl,
    decimal BuyerIdThreshold,
    string CurrencyCode,
    EtaReceiptSeller Seller,
    IReadOnlyList<EtaReceiptIssue> Issues)
{
    /// <summary>A receipt dated <paramref name="date"/> (the till's date) is an e-receipt.</summary>
    public bool AppliesOn(DateOnly date) => Applies && (EnabledFrom is not { } from || date >= from);
}

/// <summary>The e-receipt settings of a company and branch (P13 tills, P44 submission). Works whatever the plan.</summary>
public interface IEtaReceiptSettings
{
    Task<EtaReceiptProfile> ProfileAsync(Guid companyId, Guid branchId, CancellationToken ct = default);
}
