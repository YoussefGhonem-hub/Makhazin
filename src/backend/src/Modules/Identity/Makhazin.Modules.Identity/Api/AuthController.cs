using FluentValidation;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Application;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Identity.Api;

/// <param name="DeviceKey">The key a trusted device received at registration (or the <c>X-Device-Key</c> header): required for users held to trusted devices.</param>
public sealed record LoginRequest(string Login, string Password, string? Tenant = null, string? DeviceName = null, string? DeviceKey = null);

public sealed class LoginRequestValidator : AbstractValidator<LoginRequest>
{
    public LoginRequestValidator()
    {
        RuleFor(x => x.Login).NotEmpty().MaximumLength(256);
        RuleFor(x => x.Password).NotEmpty().MaximumLength(256);
    }
}

public sealed record VerifyTwoFactorRequest(string Challenge, string Method, string Code);

public sealed record ChallengeRequest(string Challenge);

public sealed record SetupTwoFactorRequest(string? Challenge = null);

public sealed record ConfirmTwoFactorRequest(string Code, string? Challenge = null);

public sealed record PasswordRequest(string Password);

public sealed record RefreshRequest(string RefreshToken, string? DeviceKey = null);

public sealed record SwitchTenantRequest(Guid? TenantId, string? DeviceKey = null);

public sealed record ForgotPasswordRequest(string Email);

public sealed record ResetPasswordRequest(string Email, string Token, string NewPassword);

public sealed class ResetPasswordRequestValidator : AbstractValidator<ResetPasswordRequest>
{
    public ResetPasswordRequestValidator()
    {
        RuleFor(x => x.Email).NotEmpty().EmailAddress();
        RuleFor(x => x.Token).NotEmpty();
        RuleFor(x => x.NewPassword).NotEmpty().MinimumLength(10).WithErrorCode("PASSWORD_TOO_SHORT");
    }
}

public sealed record ChangePasswordRequest(string CurrentPassword, string NewPassword);

public sealed class ChangePasswordRequestValidator : AbstractValidator<ChangePasswordRequest>
{
    public ChangePasswordRequestValidator()
    {
        RuleFor(x => x.CurrentPassword).NotEmpty();
        RuleFor(x => x.NewPassword).NotEmpty().MinimumLength(10).WithErrorCode("PASSWORD_TOO_SHORT");
    }
}

public sealed record SessionDto(Guid Id, Guid? TenantId, string? DeviceName, string? UserAgent, string? IpAddress, DateTimeOffset CreatedAt, DateTimeOffset LastSeenAt, bool IsCurrent);

[ApiController]
[Route("api/auth")]
public sealed class AuthController(LoginService login, TokenService tokens, TrustedDeviceGuard devices, ICurrentUser user) : ControllerBase
{
    /// <summary>Signs in with email or mobile number and password. May ask for a 2FA code or setup next.</summary>
    [HttpPost("login")]
    [AllowAnonymous]
    [EnableRateLimiting("auth")]
    public Task<LoginResult> Login(LoginRequest request, CancellationToken ct) =>
        login.LoginAsync(request.Login, request.Password, request.Tenant, request.DeviceName, ct, request.DeviceKey ?? DeviceKeyHeader);

    /// <summary>A trusted device may send its key in a header instead of the body.</summary>
    private string? DeviceKeyHeader => Request.Headers["X-Device-Key"].ToString() is { Length: > 0 } key ? key : null;

    [HttpPost("2fa/verify")]
    [AllowAnonymous]
    [EnableRateLimiting("auth")]
    public Task<LoginResult> VerifyTwoFactor(VerifyTwoFactorRequest request, CancellationToken ct) =>
        login.VerifyTwoFactorAsync(request.Challenge, request.Method, request.Code, ct);

    [HttpPost("2fa/email-code")]
    [AllowAnonymous]
    [EnableRateLimiting("auth")]
    public async Task<IActionResult> SendEmailCode(ChallengeRequest request, CancellationToken ct)
    {
        await login.SendEmailCodeAsync(request.Challenge, ct);
        return NoContent();
    }

    /// <summary>Authenticator setup: while signed in, or during sign-in with a setup challenge.</summary>
    [HttpPost("2fa/setup")]
    [AllowAnonymous]
    public Task<TwoFactorSetup> SetupTwoFactor(SetupTwoFactorRequest request, CancellationToken ct) =>
        login.BeginSetupAsync(request.Challenge is null ? user.RequireUserId() : null, request.Challenge, ct);

    [HttpPost("2fa/setup/confirm")]
    [AllowAnonymous]
    [EnableRateLimiting("auth")]
    public Task<TwoFactorEnabled> ConfirmTwoFactor(ConfirmTwoFactorRequest request, CancellationToken ct) =>
        login.ConfirmSetupAsync(request.Challenge is null ? user.RequireUserId() : null, request.Challenge, request.Code, ct);

    [HttpPost("2fa/disable")]
    public async Task<IActionResult> DisableTwoFactor(PasswordRequest request, CancellationToken ct)
    {
        await login.DisableTwoFactorAsync(user.RequireUserId(), user.TenantId, request.Password, ct);
        return NoContent();
    }

    [HttpPost("refresh")]
    [AllowAnonymous]
    public Task<AuthTokens> Refresh(RefreshRequest request, CancellationToken ct) => tokens.RefreshAsync(request.RefreshToken, ct, request.DeviceKey ?? DeviceKeyHeader);

    [HttpPost("logout")]
    public async Task<IActionResult> Logout([FromServices] IdentityDbContext db, CancellationToken ct)
    {
        if (user.SessionId is { } sid && await db.Sessions.FirstOrDefaultAsync(s => s.Id == sid, ct) is { } session)
        {
            await tokens.RevokeSessionAsync(session, "logout", ct);
        }

        return NoContent();
    }

    [HttpPost("logout-all")]
    public async Task<IActionResult> LogoutAll(CancellationToken ct)
    {
        await tokens.RevokeAllAsync(user.RequireUserId(), "logout-all", null, ct);
        return NoContent();
    }

    /// <summary>Moves the session to another tenant the user belongs to (or to none, with a null id).</summary>
    [HttpPost("switch-tenant")]
    public async Task<AuthTokens> SwitchTenant(SwitchTenantRequest request, [FromServices] IdentityDbContext db,
        [FromServices] UserManager<User> users, [FromServices] ITenantStore tenants, CancellationToken ct)
    {
        var userId = user.RequireUserId();
        Guid? trustedDevice = null;
        if (request.TenantId is { } tenantId)
        {
            var membership = await db.Memberships.AsNoTracking().FirstOrDefaultAsync(m => m.UserId == userId && m.TenantId == tenantId, ct)
                             ?? throw ApiException.Forbidden(IdentityErrorCodes.NotAMember);
            if (membership.Status != MembershipStatus.Active)
            {
                throw ApiException.Forbidden(IdentityErrorCodes.MembershipDisabled);
            }

            if (await tenants.FindByIdAsync(tenantId, ct) is not { Status: TenantStatus.Active or TenantStatus.Suspended } info)
            {
                throw ApiException.Forbidden(SharedKernel.ErrorCodes.TenantNotReady);
            }

            // ADR 0002: a tenant pinned to another region is that region's stamp's.
            TenantRegions.EnsureServed(HttpContext.RequestServices.GetRequiredService<Microsoft.Extensions.Configuration.IConfiguration>(), info);

            var account = await users.FindByIdAsync(userId.ToString());
            if (account is { TwoFactorEnabled: false } && await login.IsTwoFactorMandatoryAsync(account, tenantId, ct))
            {
                throw ApiException.Conflict(IdentityErrorCodes.TwoFactorSetupRequired);
            }

            trustedDevice = await devices.CheckAsync(userId, tenantId, request.DeviceKey ?? DeviceKeyHeader, null, ct);
        }

        return await tokens.SwitchTenantAsync(user.SessionId ?? throw ApiException.Unauthorized(), request.TenantId, ct, trustedDevice);
    }

    [HttpPost("password/forgot")]
    [AllowAnonymous]
    [EnableRateLimiting("auth")]
    public async Task<IActionResult> ForgotPassword(ForgotPasswordRequest request, CancellationToken ct)
    {
        await login.ForgotPasswordAsync(request.Email, ct);
        return NoContent();
    }

    [HttpPost("password/reset")]
    [AllowAnonymous]
    [EnableRateLimiting("auth")]
    public async Task<IActionResult> ResetPassword(ResetPasswordRequest request, CancellationToken ct)
    {
        await login.ResetPasswordAsync(request.Email, request.Token, request.NewPassword, ct);
        return NoContent();
    }

    [HttpPost("password/change")]
    public async Task<IActionResult> ChangePassword(ChangePasswordRequest request, CancellationToken ct)
    {
        await login.ChangePasswordAsync(user.RequireUserId(), user.SessionId, request.CurrentPassword, request.NewPassword, ct);
        return NoContent();
    }

    [HttpGet("sessions")]
    public async Task<IReadOnlyList<SessionDto>> Sessions([FromServices] IdentityDbContext db, [FromServices] TimeProvider time, CancellationToken ct)
    {
        var userId = user.RequireUserId();
        var now = time.GetUtcNow();
        return await db.Sessions.AsNoTracking()
            .Where(s => s.UserId == userId && s.RevokedAt == null && s.ExpiresAt > now && !s.IsSupport)
            .OrderByDescending(s => s.LastSeenAt)
            .Select(s => new SessionDto(s.Id, s.TenantId, s.DeviceName, s.UserAgent, s.IpAddress, s.CreatedAt, s.LastSeenAt, s.Id == user.SessionId))
            .ToListAsync(ct);
    }

    [HttpDelete("sessions/{id:guid}")]
    public async Task<IActionResult> RevokeSession(Guid id, [FromServices] IdentityDbContext db, CancellationToken ct)
    {
        var userId = user.RequireUserId();
        var session = await db.Sessions.FirstOrDefaultAsync(s => s.Id == id && s.UserId == userId, ct) ?? throw ApiException.NotFound();
        await tokens.RevokeSessionAsync(session, "revoked-by-user", ct);
        return NoContent();
    }
}
