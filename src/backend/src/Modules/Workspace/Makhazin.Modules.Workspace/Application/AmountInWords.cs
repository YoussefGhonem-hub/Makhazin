using System.Text;

namespace Makhazin.Modules.Workspace.Application;

/// <summary>
/// Writes an amount in words for invoices and cheques, for example
/// «فقط ألف ومائتان وخمسون جنيهاً مصرياً وخمسون قرشاً لا غير» and
/// "Only one thousand two hundred fifty Egyptian pounds and fifty piasters".
/// Arabic follows the usual invoice wording: the counted noun is masculine for pounds, riyals and
/// piasters, and feminine for halalas.
/// </summary>
public static class AmountInWords
{
    private sealed record Unit(string Singular, string Dual, string Plural, string Accusative, bool Feminine, string? Adjective = null, string? AdjectiveAccusative = null);

    private sealed record CurrencyWords(Unit Main, Unit Sub, string English, string EnglishSub, int SubPerUnit);

    private static readonly Dictionary<string, CurrencyWords> Currencies = new(StringComparer.OrdinalIgnoreCase)
    {
        ["EGP"] = new(new Unit("جنيه", "جنيهان", "جنيهات", "جنيهاً", false, "مصري", "مصرياً"), new Unit("قرش", "قرشان", "قروش", "قرشاً", false),
            "Egyptian pounds", "piasters", 100),
        ["SAR"] = new(new Unit("ريال", "ريالان", "ريالات", "ريالاً", false, "سعودي", "سعودياً"), new Unit("هللة", "هللتان", "هللات", "هللة", true),
            "Saudi riyals", "halalas", 100),
    };

    public static string Arabic(decimal amount, string currency)
    {
        var words = Currencies.GetValueOrDefault(currency) ?? Currencies["EGP"];
        amount = Math.Round(Math.Abs(amount), 2, MidpointRounding.AwayFromZero);
        var whole = (long)Math.Floor(amount);
        var fraction = (int)Math.Round((amount - whole) * words.SubPerUnit);
        var sb = new StringBuilder("فقط ");
        sb.Append(Counted(whole, words.Main));
        if (fraction > 0)
        {
            sb.Append(" و").Append(Counted(fraction, words.Sub));
        }

        return sb.Append(" لا غير").ToString();
    }

    public static string English(decimal amount, string currency)
    {
        var words = Currencies.GetValueOrDefault(currency) ?? Currencies["EGP"];
        amount = Math.Round(Math.Abs(amount), 2, MidpointRounding.AwayFromZero);
        var whole = (long)Math.Floor(amount);
        var fraction = (int)Math.Round((amount - whole) * words.SubPerUnit);
        var text = $"Only {EnglishNumber(whole)} {words.English}";
        if (fraction > 0)
        {
            text += $" and {EnglishNumber(fraction)} {words.EnglishSub}";
        }

        return text;
    }

    // --------------------------------------------------------------------------------------------
    // Arabic

    private static readonly string[] OnesMasculine = ["", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة", "عشرة"];
    private static readonly string[] OnesFeminine = ["", "واحدة", "اثنتان", "ثلاث", "أربع", "خمس", "ست", "سبع", "ثمان", "تسع", "عشر"];
    private static readonly string[] Tens = ["", "", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"];
    private static readonly string[] Hundreds = ["", "مائة", "مائتان", "ثلاثمائة", "أربعمائة", "خمسمائة", "ستمائة", "سبعمائة", "ثمانمائة", "تسعمائة"];

    private static readonly (long Value, string One, string Two, string Plural, string Many)[] Scales =
    [
        (1_000_000_000, "مليار", "ملياران", "مليارات", "مليار"),
        (1_000_000, "مليون", "مليونان", "ملايين", "مليون"),
        (1_000, "ألف", "ألفان", "آلاف", "ألف"),
    ];

    /// <summary>«خمسون جنيهاً مصرياً», «جنيهان مصريان», «ثلاثة جنيهات».</summary>
    private static string Counted(long n, Unit unit)
    {
        if (n == 0)
        {
            return $"صفر {unit.Singular}" + (unit.Adjective is null ? "" : $" {unit.Adjective}");
        }

        if (n == 1)
        {
            return $"{unit.Singular}{(unit.Adjective is null ? "" : $" {unit.Adjective}")} {(unit.Feminine ? "واحدة" : "واحد")}";
        }

        if (n == 2)
        {
            return unit.Dual + (unit.Adjective is null ? "" : unit.Feminine ? "" : $" {unit.Adjective}ان");
        }

        var number = Number(n, unit.Feminine);
        var lastTwo = n % 100;
        return lastTwo switch
        {
            >= 3 and <= 10 => $"{number} {unit.Plural}",
            >= 11 and <= 99 => $"{number} {unit.Accusative}" + (unit.AdjectiveAccusative is null ? "" : $" {unit.AdjectiveAccusative}"),
            _ => $"{number} {unit.Singular}" + (unit.Adjective is null ? "" : $" {unit.Adjective}"),
        };
    }

    /// <summary>The number in words, for a masculine or feminine counted noun.</summary>
    internal static string Number(long n, bool feminine = false)
    {
        if (n == 0)
        {
            return "صفر";
        }

        var parts = new List<string>();
        foreach (var (value, one, two, plural, many) in Scales)
        {
            var count = n / value;
            n %= value;
            if (count == 0)
            {
                continue;
            }

            parts.Add(count switch
            {
                1 => one,
                2 => two,
                >= 3 and <= 10 => $"{Below1000(count, feminine: false)} {plural}",
                _ => $"{Below1000(count, feminine: false)} {many}",
            });
        }

        if (n > 0)
        {
            parts.Add(Below1000(n, feminine));
        }

        return string.Join(" و", parts);
    }

    private static string Below1000(long n, bool feminine)
    {
        var parts = new List<string>();
        var hundreds = n / 100;
        var rest = n % 100;
        if (hundreds > 0)
        {
            parts.Add(Hundreds[hundreds]);
        }

        if (rest > 0)
        {
            parts.Add(Below100(rest, feminine));
        }

        return string.Join(" و", parts);
    }

    private static string Below100(long n, bool feminine)
    {
        var ones = feminine ? OnesFeminine : OnesMasculine;
        return n switch
        {
            <= 10 => ones[n],
            11 => feminine ? "إحدى عشرة" : "أحد عشر",
            12 => feminine ? "اثنتا عشرة" : "اثنا عشر",
            < 20 => $"{ones[n - 10]} {(feminine ? "عشرة" : "عشر")}",
            _ when n % 10 == 0 => Tens[n / 10],
            _ => $"{(n % 10 == 1 ? (feminine ? "إحدى" : "واحد") : ones[n % 10])} و{Tens[n / 10]}",
        };
    }

    // --------------------------------------------------------------------------------------------
    // English

    private static readonly string[] EnglishOnes =
    [
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
        "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
    ];

    private static readonly string[] EnglishTens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

    internal static string EnglishNumber(long n)
    {
        if (n < 20)
        {
            return EnglishOnes[n];
        }

        if (n < 100)
        {
            return EnglishTens[n / 10] + (n % 10 > 0 ? "-" + EnglishOnes[n % 10] : "");
        }

        if (n < 1000)
        {
            return $"{EnglishOnes[n / 100]} hundred" + (n % 100 > 0 ? $" {EnglishNumber(n % 100)}" : "");
        }

        foreach (var (value, name) in new[] { (1_000_000_000L, "billion"), (1_000_000L, "million"), (1_000L, "thousand") })
        {
            if (n >= value)
            {
                return $"{EnglishNumber(n / value)} {name}" + (n % value > 0 ? $" {EnglishNumber(n % value)}" : "");
            }
        }

        return n.ToString();
    }
}
