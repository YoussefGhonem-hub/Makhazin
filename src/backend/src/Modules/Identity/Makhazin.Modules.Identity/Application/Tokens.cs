using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;

namespace Makhazin.Modules.Identity.Application;

public sealed class JwtOptions
{
    public string Issuer { get; set; } = "makhazin";
    public string Audience { get; set; } = "makhazin";

    /// <summary>At least 32 bytes. Kept out of the repo (user-secrets in development, as in Doctory).</summary>
    public string SigningKey { get; set; } = "";
    public int AccessTokenMinutes { get; set; } = 15;
    public int RefreshTokenDays { get; set; } = 14;
    public int SessionDays { get; set; } = 90;

    public SymmetricSecurityKey Key() => new(Encoding.UTF8.GetBytes(SigningKey));
}

internal static class Secrets
{
    public static string NewToken() => Base64UrlEncoder.Encode(RandomNumberGenerator.GetBytes(32));

    public static string Hash(string token) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
}

/// <summary>Sessions, rotating refresh tokens and 15-minute access tokens.</summary>
public sealed class TokenService(
    IdentityDbContext db,
    IOptions<JwtOptions> options,
    TimeProvider time,
    IRequestInfo request,
    SessionGuard guard) : ITokenIssuer
{
    private JwtOptions Options => options.Value;

    public async Task<AuthTokens> IssueAsync(Guid userId, Guid? tenantId, SessionRequest sessionRequest, CancellationToken ct = default)
    {
        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct) ?? throw ApiException.NotFound();
        var now = time.GetUtcNow();
        var session = new Session
        {
            UserId = userId,
            TenantId = tenantId,
            CreatedAt = now,
            LastSeenAt = now,
            ExpiresAt = sessionRequest.ExpiresAt is { } end && end < now.AddDays(Options.SessionDays) ? end : now.AddDays(Options.SessionDays),
            DeviceName = sessionRequest.DeviceName is { Length: > 100 } name ? name[..100] : sessionRequest.DeviceName,
            UserAgent = request.UserAgent,
            IpAddress = request.IpAddress,
            IsSupport = sessionRequest.Support,
        };
        db.Sessions.Add(session);
        var refresh = NewRefreshToken(session.Id, now);
        user.LastLoginAt = now;
        if (tenantId is not null && !sessionRequest.Support)
        {
            user.LastTenantId = tenantId;
        }

        await db.SaveChangesAsync(ct);
        return Build(user, session, refresh.Raw, refresh.Entity.ExpiresAt);
    }

    public async Task<AuthTokens> RefreshAsync(string rawToken, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var hash = Secrets.Hash(rawToken);
        var token = await db.RefreshTokens.FirstOrDefaultAsync(t => t.TokenHash == hash, ct)
                    ?? throw ApiException.Unauthorized(IdentityErrorCodes.InvalidRefreshToken);
        var session = await db.Sessions.FirstAsync(s => s.Id == token.SessionId, ct);
        if (!session.IsActiveAt(now))
        {
            throw ApiException.Unauthorized(IdentityErrorCodes.SessionRevoked);
        }

        if (token.UsedAt is { } usedAt)
        {
            // Two tabs refreshing at once: the client retries with the newest token it stored.
            if (now - usedAt < TimeSpan.FromSeconds(20))
            {
                throw ApiException.Conflict("REFRESH_IN_PROGRESS");
            }

            // A refresh token used twice was stolen or replayed: end the session.
            await RevokeSessionAsync(session, "refresh-reuse", ct);
            throw ApiException.Unauthorized(IdentityErrorCodes.InvalidRefreshToken);
        }

        if (token.ExpiresAt <= now)
        {
            throw ApiException.Unauthorized(IdentityErrorCodes.InvalidRefreshToken);
        }

        if (!await guard.IsValidAsync(session.Id, session.UserId, session.TenantId, ct, bypassCache: true))
        {
            await RevokeSessionAsync(session, "access-removed", ct);
            throw ApiException.Unauthorized(IdentityErrorCodes.SessionRevoked);
        }

        var user = await db.Users.FirstAsync(u => u.Id == session.UserId, ct);
        var next = NewRefreshToken(session.Id, now);
        token.UsedAt = now;
        token.ReplacedById = next.Entity.Id;
        session.LastSeenAt = now;
        await db.SaveChangesAsync(ct);
        return Build(user, session, next.Raw, next.Entity.ExpiresAt);
    }

    /// <summary>Moves the session to another tenant and rotates its tokens.</summary>
    public async Task<AuthTokens> SwitchTenantAsync(Guid sessionId, Guid? tenantId, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var session = await db.Sessions.FirstOrDefaultAsync(s => s.Id == sessionId, ct) ?? throw ApiException.Unauthorized(IdentityErrorCodes.SessionRevoked);
        if (!session.IsActiveAt(now))
        {
            throw ApiException.Unauthorized(IdentityErrorCodes.SessionRevoked);
        }

        var user = await db.Users.FirstAsync(u => u.Id == session.UserId, ct);
        await db.RefreshTokens.Where(t => t.SessionId == sessionId && t.UsedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.UsedAt, now), ct);
        session.TenantId = tenantId;
        session.LastSeenAt = now;
        if (tenantId is not null)
        {
            user.LastTenantId = tenantId;
        }

        var next = NewRefreshToken(session.Id, now);
        await db.SaveChangesAsync(ct);
        guard.Forget(session.Id);
        return Build(user, session, next.Raw, next.Entity.ExpiresAt);
    }

    public async Task RevokeSessionAsync(Session session, string reason, CancellationToken ct)
    {
        session.RevokedAt ??= time.GetUtcNow();
        session.RevokedReason ??= reason;
        await db.SaveChangesAsync(ct);
        guard.Forget(session.Id);
    }

    public async Task RevokeSupportSessionsAsync(Guid tenantId, CancellationToken ct = default)
    {
        var now = time.GetUtcNow();
        foreach (var session in await db.Sessions.Where(s => s.TenantId == tenantId && s.IsSupport && s.RevokedAt == null).ToListAsync(ct))
        {
            session.RevokedAt = now;
            session.RevokedReason = "support-consent-revoked";
            guard.Forget(session.Id);
        }

        await db.SaveChangesAsync(ct);
    }

    /// <summary>Signs a user out everywhere (password change, disabled account), optionally keeping one session.</summary>
    public async Task RevokeAllAsync(Guid userId, string reason, Guid? exceptSessionId, CancellationToken ct, Guid? tenantId = null)
    {
        var now = time.GetUtcNow();
        var sessions = await db.Sessions
            .Where(s => s.UserId == userId && s.RevokedAt == null && s.Id != exceptSessionId && (tenantId == null || s.TenantId == tenantId))
            .ToListAsync(ct);
        foreach (var session in sessions)
        {
            session.RevokedAt = now;
            session.RevokedReason = reason;
            guard.Forget(session.Id);
        }

        await db.SaveChangesAsync(ct);
    }

    private (string Raw, RefreshToken Entity) NewRefreshToken(Guid sessionId, DateTimeOffset now)
    {
        var raw = Secrets.NewToken();
        var entity = new RefreshToken
        {
            SessionId = sessionId,
            TokenHash = Secrets.Hash(raw),
            CreatedAt = now,
            ExpiresAt = now.AddDays(Options.RefreshTokenDays),
        };
        db.RefreshTokens.Add(entity);
        return (raw, entity);
    }

    private AuthTokens Build(User user, Session session, string refresh, DateTimeOffset refreshExpires)
    {
        var expires = time.GetUtcNow().AddMinutes(Options.AccessTokenMinutes);
        var claims = new List<Claim>
        {
            new(MakhazinClaims.UserId, user.Id.ToString()),
            new(MakhazinClaims.Session, session.Id.ToString()),
            new(MakhazinClaims.Name, user.DisplayName),
        };
        if (session.TenantId is { } tid)
        {
            claims.Add(new Claim(MakhazinClaims.Tenant, tid.ToString()));
        }

        if (user.IsPlatformAdmin)
        {
            claims.Add(new Claim(MakhazinClaims.PlatformAdmin, "true"));
        }

        if (session.IsSupport)
        {
            claims.Add(new Claim(MakhazinClaims.Support, "true"));
        }

        var jwt = new JwtSecurityToken(
            Options.Issuer,
            Options.Audience,
            claims,
            notBefore: time.GetUtcNow().UtcDateTime,
            expires: expires.UtcDateTime,
            signingCredentials: new SigningCredentials(Options.Key(), SecurityAlgorithms.HmacSha256));
        return new AuthTokens(new JwtSecurityTokenHandler().WriteToken(jwt), expires, refresh, refreshExpires, session.TenantId);
    }
}

/// <summary>
/// Checks on every request that the token's session, account and membership are still valid
/// (cached for 30 seconds), so revoking a session or disabling a user takes effect at once.
/// </summary>
public sealed class SessionGuard(IServiceScopeFactory scopes, IMemoryCache cache, TimeProvider time)
{
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(30);

    public async Task<bool> IsValidAsync(Guid sessionId, Guid userId, Guid? tenantId, CancellationToken ct, bool bypassCache = false)
    {
        var key = Key(sessionId);
        if (!bypassCache && cache.TryGetValue(key, out bool cached))
        {
            return cached;
        }

        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
        var now = time.GetUtcNow();
        var session = await db.Sessions.FirstOrDefaultAsync(s => s.Id == sessionId, ct);
        var valid = session is not null && session.UserId == userId && session.TenantId == tenantId && session.IsActiveAt(now)
                    && await db.Users.AnyAsync(u => u.Id == userId && u.Status == UserStatus.Active, ct);
        if (valid && tenantId is not null)
        {
            valid = session!.IsSupport
                ? await db.Users.AnyAsync(u => u.Id == userId && u.IsPlatformAdmin, ct)
                : await db.Memberships.AnyAsync(m => m.UserId == userId && m.TenantId == tenantId && m.Status == MembershipStatus.Active, ct);
        }

        if (valid && now - session!.LastSeenAt > TimeSpan.FromMinutes(5))
        {
            await db.Sessions.Where(s => s.Id == sessionId).ExecuteUpdateAsync(s => s.SetProperty(x => x.LastSeenAt, now), ct);
        }

        cache.Set(key, valid, Ttl);
        return valid;
    }

    public void Forget(Guid sessionId) => cache.Remove(Key(sessionId));

    private static string Key(Guid sessionId) => $"session:{sessionId}";
}
