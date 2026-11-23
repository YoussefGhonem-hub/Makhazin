using System.Security.Claims;
using Microsoft.AspNetCore.Http;

namespace Makhazin.BuildingBlocks.Security;

/// <summary>Claim names in Makhazin access tokens.</summary>
public static class MakhazinClaims
{
    public const string UserId = "sub";
    public const string Tenant = "tid";
    public const string Session = "sid";
    public const string Name = "name";
    public const string PlatformAdmin = "pa";
    public const string Support = "sup";

    /// <summary>A support session in which the owner allowed changes ("true"); without it support is read-only.</summary>
    public const string SupportWrite = "supw";

    /// <summary>The platform roles of Makhazin staff (space separated, see <see cref="Security.PlatformRoles"/>).</summary>
    public const string PlatformRoles = "prl";
}

/// <summary>Who is acting in the current scope: a signed-in user, or a background job.</summary>
public interface ICurrentUser
{
    bool IsAuthenticated { get; }
    Guid? UserId { get; }
    Guid? TenantId { get; }
    Guid? SessionId { get; }
    string? DisplayName { get; }
    bool IsPlatformAdmin { get; }
    bool IsSupport { get; }

    /// <summary>A support session in which the owner allowed changes (support is read-only by default).</summary>
    bool SupportCanWrite => false;

    /// <summary>The platform roles of a Makhazin staff account (empty for tenant users).</summary>
    IReadOnlySet<string> PlatformRoles => new HashSet<string>();

    /// <summary>A background job or public link acting for the tenant itself, with no user.</summary>
    bool IsSystem { get; }

    /// <summary>The user's id; throws 401 when nobody is signed in.</summary>
    Guid RequireUserId() => UserId ?? throw SharedKernel.ApiException.Unauthorized();
}

/// <summary>
/// Reads the user from the access token. Background jobs and provisioning set an explicit actor with
/// <see cref="Impersonate"/> (a system run has no user id).
/// </summary>
public sealed class CurrentUser(IHttpContextAccessor accessor) : ICurrentUser
{
    private Actor? _override;

    private ClaimsPrincipal? Principal => accessor.HttpContext?.User;

    public bool IsAuthenticated => _override is not null ? _override.UserId is not null : Principal?.Identity?.IsAuthenticated == true;

    public Guid? UserId => _override is not null ? _override.UserId : ParseGuid(MakhazinClaims.UserId);

    public Guid? TenantId => _override is not null ? _override.TenantId : ParseGuid(MakhazinClaims.Tenant);

    public Guid? SessionId => _override is not null ? null : ParseGuid(MakhazinClaims.Session);

    public string? DisplayName => _override is not null ? _override.DisplayName : Principal?.FindFirstValue(MakhazinClaims.Name);

    public bool IsPlatformAdmin => _override is null && Principal?.FindFirstValue(MakhazinClaims.PlatformAdmin) == "true";

    public bool IsSupport => _override is null && Principal?.FindFirstValue(MakhazinClaims.Support) == "true";

    public bool SupportCanWrite => IsSupport && Principal?.FindFirstValue(MakhazinClaims.SupportWrite) == "true";

    public IReadOnlySet<string> PlatformRoles => _override is not null
        ? new HashSet<string>()
        : (Principal?.FindFirstValue(MakhazinClaims.PlatformRoles) ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries).ToHashSet(StringComparer.Ordinal);

    public bool IsSystem => _override is { UserId: null };

    /// <summary>Acts as <paramref name="userId"/> (or the system when null) for the rest of the scope.</summary>
    public void Impersonate(Guid? userId, Guid? tenantId, string? displayName = null) =>
        _override = new Actor(userId, tenantId, displayName ?? (userId is null ? "System" : null));

    private Guid? ParseGuid(string claim) =>
        Guid.TryParse(Principal?.FindFirstValue(claim), out var id) ? id : null;

    private sealed record Actor(Guid? UserId, Guid? TenantId, string? DisplayName);
}

/// <summary>Where a request came from, for the audit log.</summary>
public interface IRequestInfo
{
    string? IpAddress { get; }
    string? UserAgent { get; }
    string? DeviceId { get; }
    string? CorrelationId { get; }
}

public sealed class HttpRequestInfo(IHttpContextAccessor accessor) : IRequestInfo
{
    private HttpContext? Context => accessor.HttpContext;

    public string? IpAddress => Context?.Connection.RemoteIpAddress?.ToString();

    public string? UserAgent => Truncate(Context?.Request.Headers.UserAgent.ToString(), 512);

    public string? DeviceId => Truncate(Context?.Request.Headers["X-Device-Id"].ToString(), 100);

    public string? CorrelationId => Context?.TraceIdentifier;

    private static string? Truncate(string? value, int max) =>
        string.IsNullOrEmpty(value) ? null : value.Length <= max ? value : value[..max];
}
