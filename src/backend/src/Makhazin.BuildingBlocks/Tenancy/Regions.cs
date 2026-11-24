using Makhazin.SharedKernel;
using Microsoft.Extensions.Configuration;

namespace Makhazin.BuildingBlocks.Tenancy;

/// <summary>
/// Region pinning (ADR 0002, decision D2). Makhazin runs as one identical stamp per region (Egyptian tenants in Azure UAE North, Saudi tenants
/// in Saudi Arabia East); every tenant is pinned to one region at sign-up from its company's country, and a stamp serves only its own
/// region's tenants. Configuration:
/// <list type="bullet">
/// <item><c>Hosting:Region</c>: the region this stamp serves, for example <c>uae-north</c>. Empty or <c>*</c> serves every region: development,
/// the tests and a single on-premise server keep working unchanged.</item>
/// <item><c>Hosting:CountryRegions:{country}</c>: the region of a company country (<c>EG</c> → <c>uae-north</c>, <c>SA</c> → <c>ksa-east</c>).</item>
/// <item><c>Hosting:Regions:{region}:Url</c>: the public URL of a region's stamp, given to a client that reached the wrong one (until a
/// global directory routes sign-ins by itself).</item>
/// </list>
/// </summary>
public static class TenantRegions
{
    /// <summary>The <c>Hosting:Region</c> value of a stamp that serves every region.</summary>
    public const string AllRegions = "*";

    /// <summary>The region this stamp serves; null when it serves every region.</summary>
    public static string? StampRegion(IConfiguration configuration) =>
        configuration["Hosting:Region"]?.Trim() is { Length: > 0 } region && region != AllRegions ? region : null;

    /// <summary>Whether this stamp serves a tenant pinned to <paramref name="region"/>.</summary>
    public static bool Serves(IConfiguration configuration, string? region) =>
        StampRegion(configuration) is not { } stamp || string.Equals(stamp, region?.Trim(), StringComparison.OrdinalIgnoreCase);

    /// <summary>The region of a company country from <c>Hosting:CountryRegions</c>, or null when the country has none.</summary>
    public static string? ForCountry(IConfiguration configuration, string? country) =>
        string.IsNullOrWhiteSpace(country) ? null
        : configuration[$"Hosting:CountryRegions:{country.Trim().ToUpperInvariant()}"]?.Trim() is { Length: > 0 } region ? region : null;

    /// <summary>The region a new tenant of <paramref name="country"/> is pinned to; a country without a region is a configuration error.</summary>
    public static string RequireForCountry(IConfiguration configuration, string country) =>
        ForCountry(configuration, country)
        ?? throw new InvalidOperationException($"Hosting:CountryRegions:{country} is not set: every company country needs the region its tenants live in (ADR 0002).");

    /// <summary>The public URL of a region's stamp (<c>Hosting:Regions:{region}:Url</c>), or null when it is not configured.</summary>
    public static string? UrlOf(IConfiguration configuration, string region) =>
        configuration[$"Hosting:Regions:{region}:Url"]?.Trim() is { Length: > 0 } url ? url : null;

    /// <summary>The answer for a tenant pinned to another region: 409 with the region and its stamp's URL in <c>details</c>.</summary>
    public static ApiException OtherRegion(IConfiguration configuration, string region, string code = ErrorCodes.TenantInOtherRegion) =>
        new(409, code, "This account is served from another region.", details: new { region, url = UrlOf(configuration, region) });

    /// <summary>Throws <see cref="OtherRegion"/> unless this stamp serves <paramref name="tenant"/>.</summary>
    public static void EnsureServed(IConfiguration configuration, TenantInfo tenant)
    {
        if (!Serves(configuration, tenant.Region))
        {
            throw OtherRegion(configuration, tenant.Region);
        }
    }
}
