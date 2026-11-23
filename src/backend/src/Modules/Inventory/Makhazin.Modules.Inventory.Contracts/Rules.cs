using System.Globalization;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Inventory.Contracts;

// ------------------------------------------------------------------------------------------------
// Pure rules shared by the module, the later phases and the offline POS (no database, no clock).
// ------------------------------------------------------------------------------------------------

/// <summary>Unit conversions (SPEC §5.1: carton = 12 packs, ton = 1000 kg). Quantities keep 6 decimals (decimal(19,6)).</summary>
public static class UnitConversion
{
    public const int QuantityDecimals = 6;

    /// <summary>
    /// <paramref name="quantity"/> of a unit holding <paramref name="factor"/> base units, in base units. The result must fit the base
    /// unit's <paramref name="baseDecimals"/> (0 for pieces: half a carton of 12 is 6 pieces, a third of one is refused).
    /// </summary>
    public static decimal ToBase(decimal quantity, decimal factor, int baseDecimals)
    {
        if (factor <= 0)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.UnitNotAllowed, "A unit holds a positive number of base units.");
        }

        var exact = quantity * factor;
        var rounded = Math.Round(exact, QuantityDecimals, MidpointRounding.AwayFromZero);
        if (rounded != exact || Math.Round(rounded, Math.Clamp(baseDecimals, 0, QuantityDecimals), MidpointRounding.AwayFromZero) != rounded)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.InvalidQuantity, details: new { quantity, factor, baseDecimals });
        }

        return rounded;
    }

    /// <summary><paramref name="baseQuantity"/> in a unit of <paramref name="factor"/>, rounded to 6 decimals.</summary>
    public static decimal FromBase(decimal baseQuantity, decimal factor) =>
        factor <= 0 ? throw ApiException.BadRequest(InventoryErrorCodes.UnitNotAllowed) : Math.Round(baseQuantity / factor, QuantityDecimals, MidpointRounding.AwayFromZero);

    /// <summary>From one unit to another of the same item, through the base unit.</summary>
    public static decimal Convert(decimal quantity, decimal fromFactor, decimal toFactor) =>
        FromBase(Math.Round(quantity * fromFactor, QuantityDecimals, MidpointRounding.AwayFromZero), toFactor);

    /// <summary>Whether a quantity fits a unit's decimals.</summary>
    public static bool Fits(decimal quantity, int decimals) => Math.Round(quantity, Math.Clamp(decimals, 0, QuantityDecimals), MidpointRounding.AwayFromZero) == quantity;
}

/// <summary>Whether a scale label carries the weight or the price of what was weighed (§5.8).</summary>
public enum ScaleValueKind
{
    Weight,
    Price,
}

/// <summary>
/// A scale-barcode format (§5.8, per scale brand): an EAN-13 (or other length) label that starts with <see cref="Prefix"/>, then
/// <see cref="ItemCodeLength"/> digits of the item's scale code (PLU), then <see cref="ValueLength"/> digits of the weight or price with
/// <see cref="ValueDecimals"/> decimals, then the check digit when <see cref="HasCheckDigit"/>. Weights are in <see cref="WeightUnitCode"/>.
/// P10 adds the screens per scale brand; P13 reads labels offline with <see cref="ScaleBarcodes.TryParse"/>.
/// </summary>
public sealed record ScaleBarcodeFormatInfo(
    Guid Id,
    string Code,
    string NameAr,
    string NameEn,
    string Prefix,
    int ItemCodeLength,
    ScaleValueKind ValueKind,
    int ValueLength,
    int ValueDecimals,
    bool HasCheckDigit,
    int TotalLength = 13,
    string WeightUnitCode = "KG",
    bool IsActive = true);

/// <summary>A label read with a format: the item's scale code and the weight (in the format's weight unit) or the price.</summary>
public sealed record ScaleBarcodeReading(string FormatCode, string ItemCode, ScaleValueKind ValueKind, decimal Value, string WeightUnitCode);

public static class ScaleBarcodes
{
    /// <summary>A format's lengths must add up: prefix + item code + value + check digit = total length.</summary>
    public static bool IsValid(ScaleBarcodeFormatInfo f) =>
        f.Prefix.Length is >= 1 and <= 3 && f.Prefix.All(char.IsAsciiDigit) && f.ItemCodeLength is >= 1 and <= 8 && f.ValueLength is >= 3 and <= 7
        && f.ValueDecimals >= 0 && f.ValueDecimals < f.ValueLength && f.TotalLength is >= 8 and <= 14
        && f.Prefix.Length + f.ItemCodeLength + f.ValueLength + (f.HasCheckDigit ? 1 : 0) == f.TotalLength;

    /// <summary>
    /// Reads a scanned code with the first active format whose prefix and length match. With a check digit the whole code must be a
    /// valid GS1 code (EAN-13 check digit), so a misread label is refused rather than sold at a wrong weight.
    /// </summary>
    public static bool TryParse(string? barcode, IEnumerable<ScaleBarcodeFormatInfo> formats, out ScaleBarcodeReading? reading)
    {
        reading = null;
        var code = ArabicText.Normalize(barcode).Replace(" ", "", StringComparison.Ordinal);
        if (code.Length == 0 || !code.All(char.IsAsciiDigit))
        {
            return false;
        }

        foreach (var f in formats.Where(f => f.IsActive && IsValid(f)).OrderByDescending(f => f.Prefix.Length))
        {
            if (code.Length != f.TotalLength || !code.StartsWith(f.Prefix, StringComparison.Ordinal))
            {
                continue;
            }

            if (f.HasCheckDigit && !ItemCodes.IsValidGs1(code))
            {
                continue;
            }

            var item = code.Substring(f.Prefix.Length, f.ItemCodeLength);
            var digits = code.Substring(f.Prefix.Length + f.ItemCodeLength, f.ValueLength);
            var value = decimal.Parse(digits, NumberStyles.None, CultureInfo.InvariantCulture) / Pow10(f.ValueDecimals);
            reading = new ScaleBarcodeReading(f.Code, item, f.ValueKind, value, f.WeightUnitCode);
            return true;
        }

        return false;
    }

    /// <summary>Builds a label (the check digit computed), for tests and for the PLU export to scales.</summary>
    public static string Build(ScaleBarcodeFormatInfo f, string itemCode, decimal value)
    {
        if (!IsValid(f) || itemCode.Length > f.ItemCodeLength || !itemCode.All(char.IsAsciiDigit))
        {
            throw ApiException.BadRequest(InventoryErrorCodes.InvalidScaleFormat);
        }

        var scaled = Math.Round(value * Pow10(f.ValueDecimals), 0, MidpointRounding.AwayFromZero);
        var digits = ((long)scaled).ToString(CultureInfo.InvariantCulture);
        if (scaled < 0 || digits.Length > f.ValueLength)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.InvalidScaleFormat, details: new { value });
        }

        var body = f.Prefix + itemCode.PadLeft(f.ItemCodeLength, '0') + digits.PadLeft(f.ValueLength, '0');
        return f.HasCheckDigit ? body + CheckDigit(body) : body;
    }

    /// <summary>The GS1 check digit of a code without it (weights 3, 1, 3… from the right).</summary>
    public static char CheckDigit(string body)
    {
        var sum = 0;
        for (var i = body.Length - 1; i >= 0; i--)
        {
            var digit = body[i] - '0';
            sum += (body.Length - 1 - i) % 2 == 0 ? digit * 3 : digit;
        }

        return (char)('0' + (10 - sum % 10) % 10);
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

/// <summary>A batch that can be picked: its expiry and what it has in the location.</summary>
public sealed record FefoCandidate(Guid BatchId, string Number, DateOnly? ExpiryDate, decimal Available, Guid? LocationId = null, DateOnly? ReceivedOn = null);

public sealed record BatchAllocation(Guid BatchId, string Number, DateOnly? ExpiryDate, decimal Quantity, Guid? LocationId = null);

/// <summary>
/// FEFO (first expired, first out, SPEC §5.6): the batches to issue a quantity from, the nearest expiry first (batches without expiry
/// last, then by number). Expired batches (expiry before <c>today</c>) are skipped unless allowed. P10 and P12 pick with it.
/// </summary>
public static class Fefo
{
    /// <returns>The allocations and the quantity no batch could cover (zero when fully allocated).</returns>
    public static (IReadOnlyList<BatchAllocation> Allocations, decimal Short) Allocate(IEnumerable<FefoCandidate> candidates, decimal quantity, DateOnly today,
        bool allowExpired = false)
    {
        var left = quantity;
        var result = new List<BatchAllocation>();
        var ordered = candidates.Where(c => c.Available > 0 && (allowExpired || c.ExpiryDate is null || c.ExpiryDate >= today))
            .OrderBy(c => c.ExpiryDate is null).ThenBy(c => c.ExpiryDate).ThenBy(c => c.Number, StringComparer.Ordinal);
        foreach (var c in ordered)
        {
            if (left <= 0)
            {
                break;
            }

            var take = Math.Min(left, c.Available);
            result.Add(new BatchAllocation(c.BatchId, c.Number, c.ExpiryDate, take, c.LocationId));
            left -= take;
        }

        return (result, Math.Max(left, 0));
    }

    /// <summary>A batch is expired the day after its expiry date.</summary>
    public static bool IsExpired(DateOnly? expiry, DateOnly today) => expiry is { } e && e < today;

    /// <summary>
    /// The batches to issue a quantity from under a policy (P10 issue rules): FEFO as <see cref="Allocate(IEnumerable{FefoCandidate}, decimal, DateOnly, bool)"/>;
    /// FIFO by the date the batch was first received (batches without one last), then by number. Within a batch the larger location stock goes
    /// first, so a pick visits fewer bins. Expired batches are skipped under both.
    /// </summary>
    public static (IReadOnlyList<BatchAllocation> Allocations, decimal Short) Allocate(IEnumerable<FefoCandidate> candidates, decimal quantity, DateOnly today, IssuePolicy policy,
        bool allowExpired = false)
    {
        var usable = candidates.Where(c => c.Available > 0 && (allowExpired || c.ExpiryDate is null || c.ExpiryDate >= today));
        var ordered = policy == IssuePolicy.Fifo
            ? usable.OrderBy(c => c.ReceivedOn is null).ThenBy(c => c.ReceivedOn).ThenBy(c => c.Number, StringComparer.Ordinal).ThenByDescending(c => c.Available)
            : usable.OrderBy(c => c.ExpiryDate is null).ThenBy(c => c.ExpiryDate).ThenBy(c => c.Number, StringComparer.Ordinal).ThenByDescending(c => c.Available);
        var left = quantity;
        var result = new List<BatchAllocation>();
        foreach (var c in ordered)
        {
            if (left <= 0)
            {
                break;
            }

            var take = Math.Min(left, c.Available);
            result.Add(new BatchAllocation(c.BatchId, c.Number, c.ExpiryDate, take, c.LocationId));
            left -= take;
        }

        return (result, Math.Max(left, 0));
    }

    /// <summary>The default policy of an item: FEFO when it has expiry dates, FIFO otherwise (SPEC §5.6).</summary>
    public static IssuePolicy DefaultPolicy(bool hasExpiry) => hasExpiry ? IssuePolicy.Fefo : IssuePolicy.Fifo;
}

/// <summary>Serial and batch number rules.</summary>
public static class TrackingNumbers
{
    /// <summary>Trimmed, Arabic-Indic digits as 0-9, upper case; null when empty.</summary>
    public static string? Normalize(string? number)
    {
        var n = ArabicText.Normalize(number).Trim();
        return n.Length == 0 ? null : n.ToUpperInvariant();
    }

    /// <summary>
    /// Checks the serials of a line: one per base unit, each once, for a serial item only. Throws <c>INV_SERIAL_REQUIRED</c>,
    /// <c>INV_SERIAL_COUNT</c>, <c>INV_SERIAL_DUPLICATE</c> or <c>INV_TRACKING_NOT_ALLOWED</c>.
    /// </summary>
    public static IReadOnlyList<string> CheckSerials(ItemTracking tracking, decimal baseQuantity, IReadOnlyList<string>? serials)
    {
        var normalized = (serials ?? []).Select(Normalize).Where(s => s is not null).Select(s => s!).ToList();
        if (tracking != ItemTracking.Serial)
        {
            return normalized.Count > 0 ? throw ApiException.BadRequest(InventoryErrorCodes.TrackingNotAllowed, details: new { serials = normalized.Take(5) }) : [];
        }

        if (normalized.Count == 0)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.SerialRequired);
        }

        if (baseQuantity != normalized.Count)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.SerialCount, details: new { quantity = baseQuantity, serials = normalized.Count });
        }

        var duplicate = normalized.GroupBy(s => s, StringComparer.Ordinal).FirstOrDefault(g => g.Count() > 1);
        if (duplicate is not null)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.SerialDuplicate, details: new { serial = duplicate.Key });
        }

        return normalized;
    }
}
