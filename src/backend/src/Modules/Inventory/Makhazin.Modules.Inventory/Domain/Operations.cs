using System.Globalization;
using System.Text;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Inventory.Domain;

// ------------------------------------------------------------------------------------------------
// Reservations and expected receipts, replenishment, barcodes and labels (P10, ADR 0011)
// ------------------------------------------------------------------------------------------------

/// <summary>
/// A reservation or an expected receipt of a source line (P10, SPEC §5.6), in base units. One row per source line and kind: calling again
/// re-sets it. <see cref="Quantity"/> is what is still open; consuming lowers it, releasing zeroes it.
/// </summary>
[SetBasedWrites]
public sealed class StockCommitment : Entity, IHasTimestamps
{
    public CommitmentKind Kind { get; set; }
    public CommitmentStatus Status { get; set; }
    public Guid CompanyId { get; set; }
    public Guid ItemId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid? BatchId { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string SourceLineKey { get; set; } = "";
    public string? SourceNumber { get; set; }
    public decimal Requested { get; set; }
    public decimal Quantity { get; set; }
    public decimal Consumed { get; set; }
    public DateOnly? Date { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public CommitmentInfo ToInfo() => new(Id, Kind, CompanyId, ItemId, WarehouseId, BatchId, SourceType, SourceId, SourceLineKey, SourceNumber, Requested, Quantity, Consumed,
        Status, Date);
}

/// <summary>
/// A minimum and maximum of an item in a warehouse (P10, SPEC §5.6): when what is available (on hand − reserved + expected) falls below the
/// reorder point (the minimum when not set), the suggestion brings it up to the maximum, by a transfer from <see cref="SourceWarehouseId"/>
/// or a purchase. The below-reorder alert is sent once until the item recovers.
/// </summary>
public sealed class ReorderRule : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid CompanyId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid ItemId { get; set; }
    public decimal MinQuantity { get; set; }
    public decimal? MaxQuantity { get; set; }
    public decimal? ReorderPoint { get; set; }

    /// <summary>Order in multiples of this many base units (a carton of 12).</summary>
    public decimal? OrderMultiple { get; set; }

    /// <summary>Replenished by a transfer from this warehouse; null: bought (P11 purchase requests).</summary>
    public Guid? SourceWarehouseId { get; set; }

    public Guid? PreferredVendorId { get; set; }
    public bool IsActive { get; set; } = true;

    /// <summary>Below the reorder point when last checked: the alert was sent and is not sent again until it recovers.</summary>
    public bool IsBelow { get; set; }

    public DateTimeOffset? AlertedAt { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

public enum ReplenishmentMethod
{
    Transfer,
    Purchase,
}

public enum SuggestionStatus
{
    Open,

    /// <summary>Turned into a transfer request or a purchase request.</summary>
    Converted,

    /// <summary>Recovered before anyone acted on it, or dismissed by a user.</summary>
    Dismissed,
}

/// <summary>A replenishment suggestion of a rule: the open one is refreshed by each run and replaced when the item recovers or it is converted.</summary>
public sealed class ReplenishmentSuggestion : Entity, IHasTimestamps
{
    public Guid RuleId { get; set; }
    public Guid CompanyId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid ItemId { get; set; }
    public ReplenishmentMethod Method { get; set; }
    public Guid? SourceWarehouseId { get; set; }
    public decimal OnHand { get; set; }
    public decimal Reserved { get; set; }
    public decimal Incoming { get; set; }
    public decimal Available { get; set; }
    public decimal ReorderPoint { get; set; }
    public decimal Target { get; set; }
    public decimal SuggestedQuantity { get; set; }
    public SuggestionStatus Status { get; set; }
    public string? TargetType { get; set; }
    public Guid? TargetId { get; set; }
    public string? TargetNumber { get; set; }
    public DateTimeOffset CalculatedAt { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>The tenant's in-store barcodes (P10, SPEC §5.9): an EAN-13 with a restricted-circulation prefix for items without a factory barcode.</summary>
public sealed class BarcodeSettings : Entity, IHasTimestamps
{
    /// <summary>GS1 restricted circulation (02, 04, 20–29); "04" by default, clear of the seeded scale-label prefix "2".</summary>
    public string InStorePrefix { get; set; } = "04";

    /// <summary>New items (and variants) without a barcode get one when they are created.</summary>
    public bool AutoGenerate { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

public enum LabelMedia
{
    /// <summary>A roll of labels on a thermal printer: one label per page of its size.</summary>
    Thermal,

    /// <summary>A sheet of labels (A4) in rows and columns.</summary>
    Sheet,
}

public enum LabelCode
{
    None,
    Code128,
    Ean13,
    Qr,
}

public enum LabelNameMode
{
    Arabic,
    English,
    Both,
}

/// <summary>
/// A label template of the label designer (P10, SPEC §5.9): the label's size in millimetres (a thermal roll of 50×25, 40×30, 58×40... or an A4
/// sheet in rows and columns with margins and gaps) and the fields it prints.
/// </summary>
public sealed class LabelTemplate : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable
{
    public const string EntityType = "inv.labelTemplate";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public LabelMedia Media { get; set; }
    public decimal WidthMm { get; set; } = 50;
    public decimal HeightMm { get; set; } = 25;
    public decimal PageWidthMm { get; set; } = 210;
    public decimal PageHeightMm { get; set; } = 297;
    public int Columns { get; set; } = 1;
    public int Rows { get; set; } = 1;
    public decimal MarginTopMm { get; set; }
    public decimal MarginLeftMm { get; set; }
    public decimal GapXMm { get; set; }
    public decimal GapYMm { get; set; }
    public LabelNameMode NameMode { get; set; } = LabelNameMode.Arabic;
    public LabelCode CodeKind { get; set; } = LabelCode.Code128;
    public bool ShowCodeText { get; set; } = true;
    public bool ShowItemCode { get; set; }
    public bool ShowPrice { get; set; } = true;
    public bool ShowBatch { get; set; }
    public bool ShowExpiry { get; set; }
    public bool ShowSerial { get; set; }
    public bool ShowVariant { get; set; } = true;
    public bool ShowUnit { get; set; }
    public bool ShowBranch { get; set; }
    public decimal FontSize { get; set; } = 7;
    public bool IsDefault { get; set; }
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

// ------------------------------------------------------------------------------------------------
// Pure rules (unit-tested)
// ------------------------------------------------------------------------------------------------

/// <summary>The min / max suggestion (SPEC §5.6).</summary>
public static class ReplenishmentMath
{
    public sealed record Suggestion(decimal Available, decimal ReorderPoint, decimal Target, bool IsBelow, decimal Quantity);

    /// <summary>
    /// Available = on hand − reserved + incoming. Below the reorder point (the minimum when not set), the suggestion brings it up to the maximum
    /// (the minimum when there is none), rounded up to the order multiple and to the base unit's decimals.
    /// </summary>
    public static Suggestion Suggest(decimal onHand, decimal reserved, decimal incoming, decimal min, decimal? max, decimal? reorderPoint, decimal? multiple, int baseDecimals)
    {
        var available = onHand - reserved + incoming;
        var point = reorderPoint ?? min;
        var target = max is { } m && m >= min ? m : min;
        if (target < point)
        {
            target = point;
        }

        var below = available < point;
        var quantity = below ? target - available : 0;
        if (quantity > 0 && multiple is > 0 and var step)
        {
            quantity = Math.Ceiling(quantity / step) * step;
        }

        if (quantity > 0)
        {
            var factor = Pow10(Math.Clamp(baseDecimals, 0, UnitConversion.QuantityDecimals));
            quantity = Math.Ceiling(quantity * factor) / factor;
        }

        return new Suggestion(available, point, target, below, quantity);
    }

    private static decimal Pow10(int n)
    {
        var r = 1m;
        for (var i = 0; i < n; i++)
        {
            r *= 10;
        }

        return r;
    }
}

/// <summary>
/// The count rules (ADR 0011 §3). A line is counted as what was there when it was counted: expected = the frozen book quantity + the
/// movements posted after the snapshot and before the line's count; the variance is counted − expected, so movements after the count stay.
/// </summary>
public static class CountMath
{
    /// <summary>A line's count in a round: the last Set entry (or zero) plus the Add entries after it; null when it has no entry.</summary>
    public static decimal? Counted(IEnumerable<(CountEntryMode Mode, decimal Quantity, DateTimeOffset At)> entries)
    {
        var ordered = entries.OrderBy(e => e.At).ToList();
        if (ordered.Count == 0)
        {
            return null;
        }

        var total = 0m;
        foreach (var e in ordered)
        {
            total = e.Mode == CountEntryMode.Set ? e.Quantity : total + e.Quantity;
        }

        return total;
    }

    /// <summary>The serials counted in a round: those scanned after the last Set entry (which clears the list).</summary>
    public static IReadOnlyCollection<string> CountedSerials(IEnumerable<(CountEntryMode Mode, string? Serial, DateTimeOffset At)> entries)
    {
        var set = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var e in entries.OrderBy(e => e.At))
        {
            if (e.Mode == CountEntryMode.Set)
            {
                set.Clear();
            }

            if (e.Serial is { } s)
            {
                set.Add(s);
            }
        }

        return set;
    }

    /// <summary>The book quantity at the snapshot plus the movements after it posted up to <paramref name="countedAt"/>.</summary>
    public static decimal Expected(decimal book, IEnumerable<(decimal Quantity, DateTimeOffset At)> movementsSinceSnapshot, DateTimeOffset countedAt) =>
        book + movementsSinceSnapshot.Where(m => m.At <= countedAt).Sum(m => m.Quantity);

    /// <summary>The serials expected in the location when it was counted: the book serials, moved in or out after the snapshot.</summary>
    public static IReadOnlyCollection<string> ExpectedSerials(IEnumerable<string> book, IEnumerable<(string Serial, decimal Quantity, DateTimeOffset At)> movements,
        DateTimeOffset countedAt)
    {
        var set = new SortedSet<string>(book, StringComparer.Ordinal);
        foreach (var m in movements.Where(m => m.At <= countedAt).OrderBy(m => m.At))
        {
            if (m.Quantity > 0)
            {
                set.Add(m.Serial);
            }
            else
            {
                set.Remove(m.Serial);
            }
        }

        return set;
    }

    public static (IReadOnlyList<string> Missing, IReadOnlyList<string> Extra) SerialVariance(IEnumerable<string> expected, IEnumerable<string> counted)
    {
        var e = expected.ToHashSet(StringComparer.Ordinal);
        var c = counted.ToHashSet(StringComparer.Ordinal);
        return (e.Where(s => !c.Contains(s)).Order(StringComparer.Ordinal).ToList(), c.Where(s => !e.Contains(s)).Order(StringComparer.Ordinal).ToList());
    }
}

/// <summary>Where labels go on a page (the label designer's layout, SPEC §5.9).</summary>
public static class LabelLayout
{
    public sealed record Slot(int Page, int Row, int Column, decimal XMm, decimal YMm);

    public static int PerPage(LabelTemplate t) => t.Media == LabelMedia.Sheet ? Math.Max(1, t.Rows) * Math.Max(1, t.Columns) : 1;

    /// <summary>The page size: a sheet's, or the label itself on a thermal roll.</summary>
    public static (decimal Width, decimal Height) Page(LabelTemplate t) => t.Media == LabelMedia.Sheet ? (t.PageWidthMm, t.PageHeightMm) : (t.WidthMm, t.HeightMm);

    /// <summary>Whether the labels, margins and gaps fit on the page.</summary>
    public static bool Fits(LabelTemplate t)
    {
        if (t.WidthMm is < 10 or > 300 || t.HeightMm is < 8 or > 300 || t.FontSize is < 4 or > 24)
        {
            return false;
        }

        if (t.Media == LabelMedia.Thermal)
        {
            return true;
        }

        return t.Rows is >= 1 and <= 40 && t.Columns is >= 1 and <= 10 && t.MarginLeftMm >= 0 && t.MarginTopMm >= 0 && t.GapXMm >= 0 && t.GapYMm >= 0
               && t.MarginLeftMm + t.Columns * t.WidthMm + (t.Columns - 1) * t.GapXMm <= t.PageWidthMm
               && t.MarginTopMm + t.Rows * t.HeightMm + (t.Rows - 1) * t.GapYMm <= t.PageHeightMm;
    }

    /// <summary>The slots of <paramref name="count"/> labels, skipping the first <paramref name="skip"/> slots of the first sheet (a sheet already partly used).</summary>
    public static IReadOnlyList<Slot> Slots(LabelTemplate t, int count, int skip = 0)
    {
        var perPage = PerPage(t);
        skip = t.Media == LabelMedia.Sheet ? Math.Clamp(skip, 0, perPage - 1) : 0;
        var columns = t.Media == LabelMedia.Sheet ? Math.Max(1, t.Columns) : 1;
        var slots = new List<Slot>(count);
        for (var i = 0; i < count; i++)
        {
            var index = i + skip;
            var page = index / perPage;
            var within = index % perPage;
            var row = within / columns;
            var column = within % columns;
            var x = t.Media == LabelMedia.Sheet ? t.MarginLeftMm + column * (t.WidthMm + t.GapXMm) : 0;
            var y = t.Media == LabelMedia.Sheet ? t.MarginTopMm + row * (t.HeightMm + t.GapYMm) : 0;
            slots.Add(new Slot(page, row, column, x, y));
        }

        return slots;
    }

    public static int Pages(LabelTemplate t, int count, int skip = 0) => count == 0 ? 0 : Slots(t, count, skip)[^1].Page + 1;
}

/// <summary>
/// 1D barcode symbols drawn as vectors (no third-party library): EAN-13 (GS1 General Specifications §5.2) and Code 128 (ISO/IEC 15417, sets B
/// and C). A symbol is a string of modules (1 = bar, 0 = space) rendered as an SVG of rectangles.
/// </summary>
public static class BarcodeSymbols
{
    private static readonly string[] L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
    private static readonly string[] Parity = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

    private static readonly string[] Code128Widths =
    [
        "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213", "221312", "231212", "112232", "122132", "122231",
        "113222", "123122", "123221", "223211", "221132", "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
        "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313", "231113", "231311", "112133", "112331", "132131",
        "113123", "113321", "133121", "313121", "211331", "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
        "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114", "122411", "142112", "142211",
        "241211", "221114", "413111", "241112", "134111", "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
        "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141", "114131", "311141", "411131", "211412", "211214",
        "211232", "2331112",
    ];

    private const int StartB = 104;
    private const int StartC = 105;
    private const int Stop = 106;

    private static string R(int digit) => new(L[digit].Select(c => c == '0' ? '1' : '0').ToArray());

    private static string G(int digit) => new(R(digit).Reverse().ToArray());

    /// <summary>The 95 modules of an EAN-13 (with its check digit), quiet zones not included.</summary>
    public static string Ean13Modules(string code)
    {
        if (code.Length != 13 || !Gtin.IsValid(code))
        {
            throw ApiException.BadRequest(InventoryErrorCodes.InvalidQrPayload, details: new { ean13 = code });
        }

        var digits = code.Select(c => c - '0').ToArray();
        var sb = new StringBuilder("101");
        var parity = Parity[digits[0]];
        for (var i = 1; i <= 6; i++)
        {
            sb.Append(parity[i - 1] == 'L' ? L[digits[i]] : G(digits[i]));
        }

        sb.Append("01010");
        for (var i = 7; i <= 12; i++)
        {
            sb.Append(R(digits[i]));
        }

        return sb.Append("101").ToString();
    }

    /// <summary>The symbol values of a Code 128 (start, data, check, stop): set C for an even run of digits, set B otherwise.</summary>
    public static IReadOnlyList<int> Code128Values(string text)
    {
        if (string.IsNullOrEmpty(text) || text.Length > 80 || text.Any(c => c is < ' ' or > '~'))
        {
            throw ApiException.BadRequest(InventoryErrorCodes.InvalidQrPayload, details: new { code128 = text });
        }

        var values = new List<int>();
        if (text.Length % 2 == 0 && text.Length >= 2 && text.All(char.IsAsciiDigit))
        {
            values.Add(StartC);
            for (var i = 0; i < text.Length; i += 2)
            {
                values.Add(int.Parse(text.AsSpan(i, 2), CultureInfo.InvariantCulture));
            }
        }
        else
        {
            values.Add(StartB);
            values.AddRange(text.Select(c => c - 32));
        }

        var sum = values[0];
        for (var i = 1; i < values.Count; i++)
        {
            sum += values[i] * i;
        }

        values.Add(sum % 103);
        values.Add(Stop);
        return values;
    }

    /// <summary>The modules of a Code 128 symbol.</summary>
    public static string Code128Modules(string text)
    {
        var sb = new StringBuilder();
        foreach (var value in Code128Values(text))
        {
            var widths = Code128Widths[value];
            for (var i = 0; i < widths.Length; i++)
            {
                sb.Append(i % 2 == 0 ? '1' : '0', widths[i] - '0');
            }
        }

        return sb.ToString();
    }

    /// <summary>An SVG of the modules (bars merged into rectangles), stretched to the box it is drawn in; <paramref name="quiet"/> modules of margin on each side.</summary>
    public static string Svg(string modules, int quiet = 7)
    {
        var width = modules.Length + 2 * quiet;
        var sb = new StringBuilder();
        sb.Append(CultureInfo.InvariantCulture, $"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {width} 40\" preserveAspectRatio=\"none\">");
        var i = 0;
        while (i < modules.Length)
        {
            if (modules[i] != '1')
            {
                i++;
                continue;
            }

            var start = i;
            while (i < modules.Length && modules[i] == '1')
            {
                i++;
            }

            sb.Append(CultureInfo.InvariantCulture, $"<rect x=\"{start + quiet}\" y=\"0\" width=\"{i - start}\" height=\"40\" fill=\"#000\"/>");
        }

        return sb.Append("</svg>").ToString();
    }
}
