using System.Text;

namespace Makhazin.SharedKernel;

/// <summary>
/// Normalizes text for search, so that the alef forms, alef maqsura / ya, ta marbuta / ha and
/// hamza carriers all match, diacritics and tatweel are ignored, and Arabic-Indic digits equal 0-9.
/// Same rules as Doctory's catalog search (packages/catalog_core/lib/src/normalize.dart).
/// </summary>
public static class ArabicText
{
    public static string Normalize(string? input)
    {
        if (string.IsNullOrWhiteSpace(input))
        {
            return string.Empty;
        }

        var sb = new StringBuilder(input.Length);
        foreach (var raw in input.Normalize(NormalizationForm.FormC))
        {
            var c = char.ToLowerInvariant(raw);
            switch (c)
            {
                // Diacritics (tashkeel), superscript alef and tatweel are dropped.
                case >= 'ً' and <= 'ٟ':
                case 'ٰ':
                case 'ـ':
                    continue;
                // Alef with hamza above / below, alef madda, alef wasla -> bare alef.
                case 'أ' or 'إ' or 'آ' or 'ٱ':
                    sb.Append('ا');
                    break;
                // Alef maqsura -> ya.
                case 'ى':
                    sb.Append('ي');
                    break;
                // Ta marbuta -> ha.
                case 'ة':
                    sb.Append('ه');
                    break;
                // Waw with hamza -> waw; ya with hamza -> ya.
                case 'ؤ':
                    sb.Append('و');
                    break;
                case 'ئ':
                    sb.Append('ي');
                    break;
                // Arabic-Indic and Eastern Arabic-Indic digits -> 0-9.
                case >= '٠' and <= '٩':
                    sb.Append((char)('0' + (c - '٠')));
                    break;
                case >= '۰' and <= '۹':
                    sb.Append((char)('0' + (c - '۰')));
                    break;
                default:
                    sb.Append(char.IsWhiteSpace(c) ? ' ' : c);
                    break;
            }
        }

        return string.Join(' ', sb.ToString().Split(' ', StringSplitOptions.RemoveEmptyEntries));
    }
}
