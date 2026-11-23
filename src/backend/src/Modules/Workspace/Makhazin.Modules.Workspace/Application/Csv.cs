using System.Globalization;
using System.Text;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Workspace.Application;

/// <summary>The records of a CSV file. The first record is the header row.</summary>
public sealed record CsvTable(char Separator, IReadOnlyList<string[]> Records);

/// <summary>
/// Reads CSV files for the import engine (SPEC §4.6): UTF-8 with or without a byte-order mark (UTF-16 with a mark is read
/// too), separated by commas, semicolons or tabs (detected from the header row), with RFC 4180 quoting: a quoted field may
/// hold separators, line breaks and doubled quotes. Blank records are skipped.
/// </summary>
public static class CsvReader
{
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    /// <summary>Decodes and splits a file. Throws <see cref="FormatException"/> when the bytes are not UTF-8.</summary>
    public static CsvTable Parse(byte[] content)
    {
        var text = Decode(content);
        var separator = DetectSeparator(text);
        return new CsvTable(separator, Split(text, separator));
    }

    public static string Decode(byte[] content)
    {
        try
        {
            if (content is [0xEF, 0xBB, 0xBF, ..])
            {
                return StrictUtf8.GetString(content, 3, content.Length - 3);
            }

            if (content is [0xFF, 0xFE, ..])
            {
                return Encoding.Unicode.GetString(content, 2, content.Length - 2);
            }

            if (content is [0xFE, 0xFF, ..])
            {
                return Encoding.BigEndianUnicode.GetString(content, 2, content.Length - 2);
            }

            return StrictUtf8.GetString(content);
        }
        catch (DecoderFallbackException e)
        {
            throw new FormatException("A CSV file must be UTF-8.", e);
        }
    }

    /// <summary>The separator of the header row: the most frequent of semicolon, tab and comma outside quotes (comma on a tie).</summary>
    public static char DetectSeparator(string text)
    {
        int commas = 0, semicolons = 0, tabs = 0;
        var quoted = false;
        foreach (var c in text)
        {
            if (c == '"')
            {
                quoted = !quoted;
            }
            else if (!quoted)
            {
                if (c is '\r' or '\n')
                {
                    break;
                }

                switch (c)
                {
                    case ',':
                        commas++;
                        break;
                    case ';':
                        semicolons++;
                        break;
                    case '\t':
                        tabs++;
                        break;
                }
            }
        }

        if (semicolons > commas && semicolons >= tabs)
        {
            return ';';
        }

        return tabs > commas && tabs > semicolons ? '\t' : ',';
    }

    public static List<string[]> Split(string text, char separator)
    {
        var records = new List<string[]>();
        var fields = new List<string>();
        var field = new StringBuilder();
        var quoted = false;
        var wasQuoted = false;

        void EndField()
        {
            fields.Add(field.ToString());
            field.Clear();
            wasQuoted = false;
        }

        void EndRecord()
        {
            EndField();
            if (fields.Count > 1 || fields[0].Length > 0)
            {
                records.Add([.. fields]);
            }

            fields.Clear();
        }

        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (quoted)
            {
                if (c == '"')
                {
                    if (i + 1 < text.Length && text[i + 1] == '"')
                    {
                        field.Append('"');
                        i++;
                    }
                    else
                    {
                        quoted = false;
                    }
                }
                else
                {
                    field.Append(c);
                }
            }
            else if (c == '"' && !wasQuoted && string.IsNullOrWhiteSpace(field.ToString()))
            {
                // A quote opens a field only at its start (leading blanks are dropped); elsewhere it is an ordinary character.
                field.Clear();
                quoted = true;
                wasQuoted = true;
            }
            else if (c == separator)
            {
                EndField();
            }
            else if (c is '\r' or '\n')
            {
                if (c == '\r' && i + 1 < text.Length && text[i + 1] == '\n')
                {
                    i++;
                }

                EndRecord();
            }
            else
            {
                field.Append(c);
            }
        }

        if (field.Length > 0 || fields.Count > 0 || wasQuoted)
        {
            EndRecord();
        }

        return records;
    }
}

/// <summary>
/// Turns a text cell (every CSV value, and Excel cells typed as text) into the form <see cref="ImportRow"/> reads: numbers
/// with Arabic digits and separators, parentheses or a trailing minus for negatives; dates written day first (dd/MM/yyyy,
/// as in Egypt and Saudi Arabia) or ISO, given back as yyyy-MM-dd.
/// </summary>
public static class ImportValues
{
    private static readonly string[] DateFormats =
    [
        "yyyy-MM-dd", "yyyy/MM/dd", "yyyy.MM.dd", "yyyyMMdd", "dd/MM/yyyy", "d/M/yyyy", "dd-MM-yyyy", "d-M-yyyy", "dd.MM.yyyy", "d.M.yyyy",
        "dd/MM/yy", "d/M/yy", "dd-MMM-yyyy", "d-MMM-yyyy", "dd MMM yyyy", "d MMM yyyy", "yyyy-MM-ddTHH:mm:ss", "yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd HH:mm",
        "dd/MM/yyyy HH:mm:ss", "dd/MM/yyyy HH:mm", "d/M/yyyy HH:mm:ss", "d/M/yyyy HH:mm", "dd/MM/yyyy h:mm:ss tt", "d/M/yyyy h:mm:ss tt",
    ];

    public static string? FromText(string? raw, ImportColumnType type)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        return type switch
        {
            ImportColumnType.Number => Number(raw),
            ImportColumnType.Date => Date(raw),
            _ => raw.Trim(),
        };
    }

    public static string Number(string raw)
    {
        var text = ArabicText.Normalize(raw).Replace('٫', '.').Replace('٬', ',').Replace(" ", "").Replace(" ", "");
        var negative = false;
        if (text.Length > 2 && text[0] == '(' && text[^1] == ')')
        {
            negative = true;
            text = text[1..^1];
        }
        else if (text.Length > 1 && text[^1] == '-')
        {
            negative = true;
            text = text[..^1];
        }

        return negative && !text.StartsWith('-') ? "-" + text : text;
    }

    public static string Date(string raw)
    {
        var text = ArabicText.Normalize(raw).Trim();
        return DateTime.TryParseExact(text, DateFormats, CultureInfo.InvariantCulture, DateTimeStyles.AllowWhiteSpaces, out var parsed)
            ? DateOnly.FromDateTime(parsed).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
            : text;
    }
}
