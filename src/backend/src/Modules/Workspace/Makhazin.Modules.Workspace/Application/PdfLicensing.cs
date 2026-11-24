using Microsoft.Extensions.Configuration;
using QuestPDF.Infrastructure;

namespace Makhazin.Modules.Workspace.Application;

/// <summary>
/// The QuestPDF licence of the process (ADR 0005), set once at start-up from <c>Pdf:License</c>: <c>Community</c> (the default, free while
/// the company's consolidated annual gross revenue is under USD 1M), <c>Professional</c> or <c>Enterprise</c> once one is bought
/// (<c>Pdf__License=Professional</c>, no code change). Any other value stops the start-up. Every PDF (printing, exports, labels, receipts)
/// renders under it; nothing else sets <c>QuestPDF.Settings.License</c>.
/// </summary>
public static class PdfLicensing
{
    public const string ConfigurationKey = "Pdf:License";

    private static readonly LicenseType[] Allowed = [LicenseType.Community, LicenseType.Professional, LicenseType.Enterprise];

    /// <summary>The licence a configuration value names (case-insensitive); empty means Community. Throws for anything else.</summary>
    public static LicenseType Parse(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return LicenseType.Community;
        }

        foreach (var license in Allowed)
        {
            if (string.Equals(value.Trim(), license.ToString(), StringComparison.OrdinalIgnoreCase))
            {
                return license;
            }
        }

        throw new InvalidOperationException(
            $"{ConfigurationKey} is \"{value}\": it must be Community, Professional or Enterprise (ADR 0005). Community is free only while the company's annual gross revenue is under USD 1M.");
    }

    /// <summary>Reads <c>Pdf:License</c> and sets it for the process; returns the licence in force.</summary>
    public static LicenseType Apply(IConfiguration configuration)
    {
        var license = Parse(configuration[ConfigurationKey]);
        QuestPDF.Settings.License = license;
        return license;
    }
}
