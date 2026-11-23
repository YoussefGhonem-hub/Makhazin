using System.Globalization;
using System.Text;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Inventory.Contracts;

// ------------------------------------------------------------------------------------------------
// Barcodes and QR payloads (SPEC §5.9, ADR 0011 §6): pure, so the POS and the mobile app read them offline.
// ------------------------------------------------------------------------------------------------

/// <summary>Scanner input cleaned up: Arabic-Indic digits as 0-9, the AIM symbology identifier (<c>]C1</c>, <c>]Q3</c>...) and line breaks removed.</summary>
public static class ScanCodes
{
    /// <summary>The GS1 group separator (FNC1) scanners send between variable-length fields.</summary>
    public const char GroupSeparator = '\u001D';

    public static string Normalize(string? code)
    {
        if (string.IsNullOrEmpty(code))
        {
            return "";
        }

        var sb = new StringBuilder(code.Length);
        foreach (var c in code)
        {
            switch (c)
            {
                case >= '٠' and <= '٩':
                    sb.Append((char)('0' + (c - '٠')));
                    break;
                case >= '۰' and <= '۹':
                    sb.Append((char)('0' + (c - '۰')));
                    break;
                case GroupSeparator:
                    sb.Append(c);
                    break;
                case '\r' or '\n' or '\t':
                    break;
                default:
                    if (!char.IsControl(c))
                    {
                        sb.Append(c);
                    }

                    break;
            }
        }

        var result = sb.ToString().Trim();
        return result.Length >= 3 && result[0] == ']' ? result[3..] : result;
    }

    /// <summary>Whether the raw code says (by its symbology identifier) that it carries GS1 data: <c>]C1</c> GS1-128, <c>]e0</c> DataBar, <c>]Q3</c> GS1 QR, <c>]d2</c> GS1 DataMatrix.</summary>
    public static bool HasGs1Identifier(string? raw) =>
        raw is { Length: >= 3 } r && r.TrimStart() is var t && t.Length >= 3 && t[0] == ']' && t[1..3] is "C1" or "e0" or "Q3" or "d2" or "J1";
}

/// <summary>GTIN and EAN-13 rules (GS1 General Specifications §7.9: the check digit; §2.1.11: restricted circulation numbers).</summary>
public static class Gtin
{
    /// <summary>The GS1 check digit of the digits before it (weights 3, 1, 3... from the right).</summary>
    public static char CheckDigit(string body) => ScaleBarcodes.CheckDigit(body);

    /// <summary>A GTIN-8, UPC-A (12), EAN-13 or GTIN-14 with a valid check digit.</summary>
    public static bool IsValid(string? code) => code is { Length: 8 or 12 or 13 or 14 } && code.All(char.IsAsciiDigit) && CheckDigit(code[..^1]) == code[^1];

    /// <summary>The 14-digit form (left-padded with zeros), or null when the code is not a valid GTIN.</summary>
    public static string? ToGtin14(string? code) => IsValid(code) ? code!.PadLeft(14, '0') : null;

    /// <summary>The forms a GTIN-14 may be stored in as a barcode: 14, 13 (EAN-13), 12 (UPC-A) and 8 digits, without the leading zeros they drop.</summary>
    public static IReadOnlyList<string> StoredForms(string gtin14)
    {
        var forms = new List<string> { gtin14 };
        foreach (var length in new[] { 13, 12, 8 })
        {
            if (gtin14[..(14 - length)].All(c => c == '0'))
            {
                forms.Add(gtin14[(14 - length)..]);
            }
        }

        return forms;
    }

    /// <summary>
    /// Whether a prefix may number in-store barcodes: GS1 restricted circulation numbers (02, 04, 20–29), two or three digits. In-store EAN-13
    /// codes must not share their first digits with an active scale-label format (a label would read as an item, or the other way round).
    /// </summary>
    public static bool IsInStorePrefix(string? prefix) =>
        prefix is { Length: 2 or 3 } p && p.All(char.IsAsciiDigit) && (p.StartsWith("02", StringComparison.Ordinal) || p.StartsWith("04", StringComparison.Ordinal) || p[0] == '2');

    /// <summary>An in-store EAN-13: the prefix, the number left-padded to fill 12 digits, and the check digit. Fails when the number does not fit.</summary>
    public static string InStoreEan13(string prefix, long number)
    {
        if (!IsInStorePrefix(prefix))
        {
            throw ApiException.BadRequest(InventoryErrorCodes.BarcodePrefix, details: new { prefix });
        }

        var digits = 12 - prefix.Length;
        var body = number.ToString(CultureInfo.InvariantCulture);
        if (number < 0 || body.Length > digits)
        {
            throw ApiException.Conflict(InventoryErrorCodes.BarcodeExhausted, details: new { prefix, number });
        }

        body = prefix + body.PadLeft(digits, '0');
        return body + CheckDigit(body);
    }

    /// <summary>Whether two prefixes overlap (one starts with the other): codes of one could be read as the other.</summary>
    public static bool Overlaps(string a, string b) => a.StartsWith(b, StringComparison.Ordinal) || b.StartsWith(a, StringComparison.Ordinal);
}

/// <summary>A GS1 element string read: the Application Identifiers Makhazin uses, and every element as read.</summary>
public sealed record Gs1Reading(
    string? Gtin,
    string? BatchNumber,
    DateOnly? ExpiryDate,
    DateOnly? ProductionDate,
    DateOnly? BestBefore,
    string? SerialNumber,
    decimal? Count,
    decimal? NetWeightKg,
    decimal? Price,
    string? InternalItemCode,
    string? InternalUnitCode,
    IReadOnlyDictionary<string, string> Elements)
{
    /// <summary>The expiry date, else the best-before date.</summary>
    public DateOnly? EffectiveExpiry => ExpiryDate ?? BestBefore;
}

/// <summary>
/// GS1 element strings (GS1 General Specifications §3): the human-readable form with the AIs in brackets, <c>(01)06221234567890(10)LOT1(17)270131</c>,
/// and the raw form scanners send, AIs one after the other with a group separator (FNC1) after each variable-length field. Read with
/// <see cref="TryParse"/>; built with <see cref="Build"/>.
/// </summary>
public static class Gs1
{
    public const string Gtin = "01";
    public const string ContainedGtin = "02";
    public const string Batch = "10";
    public const string ProductionDate = "11";
    public const string BestBefore = "15";
    public const string Expiry = "17";
    public const string Serial = "21";
    public const string Count = "30";
    public const string ContainedCount = "37";

    /// <summary>Company internal (AI 91): the Makhazin item code, as <c>MK1:{code}</c>.</summary>
    public const string InternalItem = "91";

    /// <summary>Company internal (AI 92): the unit code when it is not the base unit.</summary>
    public const string InternalUnit = "92";

    /// <summary>Fixed-length AIs (data length without the AI) and the maximum length of the variable ones Makhazin reads.</summary>
    private static readonly Dictionary<string, (bool Fixed, int Length)> Known = new(StringComparer.Ordinal)
    {
        ["00"] = (true, 18), ["01"] = (true, 14), ["02"] = (true, 14), ["10"] = (false, 20), ["11"] = (true, 6), ["12"] = (true, 6), ["13"] = (true, 6),
        ["15"] = (true, 6), ["16"] = (true, 6), ["17"] = (true, 6), ["20"] = (true, 2), ["21"] = (false, 20), ["22"] = (false, 20), ["30"] = (false, 8),
        ["37"] = (false, 8), ["90"] = (false, 30), ["91"] = (false, 90), ["92"] = (false, 90), ["93"] = (false, 90), ["94"] = (false, 90), ["95"] = (false, 90),
        ["96"] = (false, 90), ["97"] = (false, 90), ["98"] = (false, 90), ["99"] = (false, 90), ["240"] = (false, 30), ["241"] = (false, 30), ["250"] = (false, 30),
        ["400"] = (false, 30),
    };

    /// <summary>The four-digit AIs with an implied decimal point (the fourth digit): net weight in kg (310n) and a price (392n).</summary>
    private static bool IsMeasure(string ai) => ai.Length == 4 && (ai.StartsWith("310", StringComparison.Ordinal) || ai.StartsWith("392", StringComparison.Ordinal))
                                                 && char.IsAsciiDigit(ai[3]);

    /// <summary>Reads a GS1 element string (bracketed or raw). False when it is not one, or an element is malformed.</summary>
    public static bool TryParse(string? code, out Gs1Reading? reading)
    {
        reading = null;
        var text = ScanCodes.Normalize(code);
        if (text.Length < 4)
        {
            return false;
        }

        var elements = new List<(string Ai, string Value)>();
        if (!(text[0] == '(' ? ReadBracketed(text, elements) : ReadRaw(text, elements)))
        {
            return false;
        }

        return elements.Count > 0 && TryInterpret(elements, out reading);
    }

    /// <summary>Whether a code is written as GS1 data on its face: bracketed AIs or group separators (a raw string without them is ambiguous).</summary>
    public static bool LooksLikeElementString(string? code)
    {
        var text = ScanCodes.Normalize(code);
        return text.Contains(ScanCodes.GroupSeparator) || (text.Length > 4 && text[0] == '(' && text.IndexOf(')') is 3 or 4 or 5);
    }

    /// <summary>
    /// The bracketed element string of <paramref name="elements"/>, in order. A value holding a bracket is written in the raw form instead
    /// (AIs with group separators), which every GS1 scanner reads too.
    /// </summary>
    public static string Build(IEnumerable<(string Ai, string Value)> elements)
    {
        var list = elements.Where(e => !string.IsNullOrEmpty(e.Value)).ToList();
        foreach (var (ai, value) in list)
        {
            if (!IsKnown(ai) || (Known.TryGetValue(ai, out var spec) && spec.Fixed && value.Length != spec.Length))
            {
                throw ApiException.BadRequest(InventoryErrorCodes.InvalidQrPayload, details: new { ai, value });
            }
        }

        if (list.Any(e => e.Value.Contains('(') || e.Value.Contains(')')))
        {
            var sb = new StringBuilder();
            for (var i = 0; i < list.Count; i++)
            {
                sb.Append(list[i].Ai).Append(list[i].Value);
                if (i < list.Count - 1 && !(Known.TryGetValue(list[i].Ai, out var s) && s.Fixed) && !IsMeasure(list[i].Ai))
                {
                    sb.Append(ScanCodes.GroupSeparator);
                }
            }

            return sb.ToString();
        }

        return string.Concat(list.Select(e => $"({e.Ai}){e.Value}"));
    }

    /// <summary>A GS1 date (YYMMDD; a day of 00 is the month's last day), in this century.</summary>
    public static bool TryDate(string value, out DateOnly date)
    {
        date = default;
        if (value.Length != 6 || !value.All(char.IsAsciiDigit))
        {
            return false;
        }

        var year = 2000 + int.Parse(value[..2], CultureInfo.InvariantCulture);
        var month = int.Parse(value[2..4], CultureInfo.InvariantCulture);
        var day = int.Parse(value[4..], CultureInfo.InvariantCulture);
        if (month is < 1 or > 12)
        {
            return false;
        }

        var last = DateTime.DaysInMonth(year, month);
        if (day > last)
        {
            return false;
        }

        date = new DateOnly(year, month, day == 0 ? last : day);
        return true;
    }

    public static string Date(DateOnly date) => date.ToString("yyMMdd", CultureInfo.InvariantCulture);

    private static bool IsKnown(string ai) => Known.ContainsKey(ai) || IsMeasure(ai);

    private static bool ReadBracketed(string text, List<(string Ai, string Value)> elements)
    {
        var i = 0;
        while (i < text.Length)
        {
            if (text[i] != '(')
            {
                return false;
            }

            var close = text.IndexOf(')', i);
            if (close < 0)
            {
                return false;
            }

            var ai = text[(i + 1)..close];
            if (ai.Length is < 2 or > 4 || !ai.All(char.IsAsciiDigit) || !IsKnown(ai))
            {
                return false;
            }

            var next = text.IndexOf('(', close + 1);
            var value = (next < 0 ? text[(close + 1)..] : text[(close + 1)..next]).Replace(ScanCodes.GroupSeparator.ToString(), "", StringComparison.Ordinal);
            elements.Add((ai, value));
            i = next < 0 ? text.Length : next;
        }

        return true;
    }

    private static bool ReadRaw(string text, List<(string Ai, string Value)> elements)
    {
        var i = 0;
        while (i < text.Length)
        {
            if (text[i] == ScanCodes.GroupSeparator)
            {
                i++;
                continue;
            }

            string? ai = null;
            foreach (var length in new[] { 2, 3, 4 })
            {
                if (i + length <= text.Length && text.Substring(i, length) is var candidate && candidate.All(char.IsAsciiDigit)
                    && (Known.ContainsKey(candidate) || IsMeasure(candidate)))
                {
                    ai = candidate;
                    break;
                }
            }

            if (ai is null)
            {
                return false;
            }

            i += ai.Length;
            int end;
            if (IsMeasure(ai))
            {
                end = i + 6;
                if (ai.StartsWith("392", StringComparison.Ordinal))
                {
                    var gs = text.IndexOf(ScanCodes.GroupSeparator, i);
                    end = gs < 0 ? text.Length : gs;
                }
            }
            else if (Known[ai].Fixed)
            {
                end = i + Known[ai].Length;
            }
            else
            {
                var gs = text.IndexOf(ScanCodes.GroupSeparator, i);
                end = gs < 0 ? text.Length : gs;
                if (end - i > Known[ai].Length)
                {
                    return false;
                }
            }

            if (end > text.Length || end <= i)
            {
                return false;
            }

            elements.Add((ai, text[i..end]));
            i = end;
        }

        return true;
    }

    private static bool TryInterpret(List<(string Ai, string Value)> elements, out Gs1Reading? reading)
    {
        reading = null;
        string? gtin = null, batch = null, serial = null, itemCode = null, unitCode = null;
        DateOnly? expiry = null, production = null, bestBefore = null;
        decimal? count = null, weight = null, price = null;
        var all = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (ai, value) in elements)
        {
            all[ai] = value;
            switch (ai)
            {
                case Gtin or ContainedGtin:
                    if (!Contracts.Gtin.IsValid(value))
                    {
                        return false;
                    }

                    gtin ??= value;
                    break;
                case Batch:
                    batch = TrackingNumbers.Normalize(value);
                    break;
                case Serial:
                    serial = TrackingNumbers.Normalize(value);
                    break;
                case Expiry or ProductionDate or BestBefore:
                    if (!TryDate(value, out var date))
                    {
                        return false;
                    }

                    if (ai == Expiry)
                    {
                        expiry = date;
                    }
                    else if (ai == ProductionDate)
                    {
                        production = date;
                    }
                    else
                    {
                        bestBefore = date;
                    }

                    break;
                case Count or ContainedCount:
                    if (!decimal.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var n) || n <= 0)
                    {
                        return false;
                    }

                    count = n;
                    break;
                case InternalItem:
                    if (!value.StartsWith(QrPayloads.Version + ":", StringComparison.Ordinal) || value.Length <= QrPayloads.Version.Length + 1)
                    {
                        // Another company's internal data: kept in the elements, not an item.
                        break;
                    }

                    itemCode = value[(QrPayloads.Version.Length + 1)..];
                    break;
                case InternalUnit:
                    unitCode = value;
                    break;
                default:
                    if (IsMeasure(ai))
                    {
                        if (!value.All(char.IsAsciiDigit) || value.Length == 0)
                        {
                            return false;
                        }

                        var measure = decimal.Parse(value, NumberStyles.None, CultureInfo.InvariantCulture) / Pow10(ai[3] - '0');
                        if (ai.StartsWith("310", StringComparison.Ordinal))
                        {
                            weight = measure;
                        }
                        else
                        {
                            price = measure;
                        }
                    }

                    break;
            }
        }

        reading = new Gs1Reading(gtin, batch, expiry, production, bestBefore, serial, count, weight, price, itemCode, unitCode, all);
        return gtin is not null || itemCode is not null || batch is not null || serial is not null;
    }

    private static decimal Pow10(int n)
    {
        var result = 1m;
        for (var i = 0; i < n; i++)
        {
            result *= 10;
        }

        return result;
    }
}

/// <summary>What a printed QR code identifies (SPEC §5.9).</summary>
public enum QrPayloadKind
{
    /// <summary>The item (in a unit).</summary>
    Item,

    /// <summary>The item with its batch and expiry: one scan picks the batch.</summary>
    ItemBatch,

    /// <summary>The item with its serial number.</summary>
    ItemSerial,
}

/// <summary>
/// The Makhazin QR payload, version 1 (ADR 0011 §6): a GS1 element string, so any GS1 scanner reads it too. The item is its GTIN (AI 01) when
/// it has one, else its code in the company-internal AI 91 as <c>MK1:{code}</c> (the version), with the unit code in AI 92 when the unit is not
/// the base unit; then the batch (10), expiry (17) and serial (21). Example: <c>(01)06221234567890(10)LOT-7(17)270131</c> or
/// <c>(91)MK1:ITM-00012(21)SN-55</c>.
/// </summary>
public static class QrPayloads
{
    public const string Version = "MK1";

    public static string Build(QrPayloadKind kind, string itemCode, string? gtin, string? unitCode = null, string? batchNumber = null, DateOnly? expiryDate = null,
        string? serialNumber = null)
    {
        var elements = new List<(string Ai, string Value)>();
        if (Gtin.ToGtin14(gtin) is { } gtin14)
        {
            elements.Add((Gs1.Gtin, gtin14));
        }
        else
        {
            if (string.IsNullOrWhiteSpace(itemCode) || itemCode.Length > 80)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.InvalidQrPayload, details: new { itemCode });
            }

            elements.Add((Gs1.InternalItem, $"{Version}:{itemCode.Trim()}"));
            if (!string.IsNullOrWhiteSpace(unitCode))
            {
                elements.Add((Gs1.InternalUnit, unitCode.Trim()));
            }
        }

        switch (kind)
        {
            case QrPayloadKind.ItemBatch:
                if (TrackingNumbers.Normalize(batchNumber) is not { } batch)
                {
                    throw ApiException.BadRequest(InventoryErrorCodes.BatchRequired);
                }

                elements.Add((Gs1.Batch, batch));
                if (expiryDate is { } expiry)
                {
                    elements.Add((Gs1.Expiry, Gs1.Date(expiry)));
                }

                break;
            case QrPayloadKind.ItemSerial:
                elements.Add((Gs1.Serial, TrackingNumbers.Normalize(serialNumber) ?? throw ApiException.BadRequest(InventoryErrorCodes.SerialRequired)));
                break;
        }

        return Gs1.Build(elements);
    }
}
