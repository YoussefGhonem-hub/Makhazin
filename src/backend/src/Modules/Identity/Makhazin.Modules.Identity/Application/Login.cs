using System.Net;
using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Identity.Application;

public enum LoginStatus
{
    /// <summary>Signed in; <see cref="LoginResult.Tokens"/> is set.</summary>
    Ok,

    /// <summary>Enter a code from the authenticator app or email, with <see cref="LoginResult.Challenge"/>.</summary>
    TwoFactorRequired,

    /// <summary>The user's role needs 2FA and none is set up: run the setup with <see cref="LoginResult.Challenge"/>.</summary>
    TwoFactorSetupRequired,
}

public sealed record LoginResult(LoginStatus Status, AuthTokens? Tokens = null, string? Challenge = null, IReadOnlyList<string>? Methods = null);

public sealed record TwoFactorSetup(string SharedKey, string AuthenticatorUri);

public sealed record TwoFactorEnabled(IReadOnlyList<string> RecoveryCodes, AuthTokens? Tokens);

internal sealed record Challenge(Guid UserId, Guid? TenantId, string? DeviceName, string Purpose, Guid? TrustedDeviceId = null);

/// <summary>
/// Sign-in (P2): password with lockout, then two-factor when the user has it or their role demands
/// it (mandatory for admins and platform staff), then a session. Every attempt is audited.
/// </summary>
public sealed class LoginService(
    UserManager<User> users,
    IdentityDbContext db,
    TokenService tokens,
    IDataProtectionProvider protection,
    ITenantStore tenants,
    ITenantScopeFactory tenantScopes,
    IEmailSender email,
    IAuditLogger audit,
    TrustedDeviceGuard devices,
    IConfiguration configuration)
{
    public const string AuthenticatorMethod = "authenticator";
    public const string EmailMethod = "email";
    public const string RecoveryMethod = "recovery";
    private const string SignInPurpose = "signin";
    private const string SetupPurpose = "setup";

    private ITimeLimitedDataProtector Protector => protection.CreateProtector("Makhazin.Identity.Challenge").ToTimeLimitedDataProtector();

    private bool EnforceTwoFactor => configuration.GetValue("Identity:EnforceTwoFactorForAdmins", true);

    /// <param name="deviceKey">The trusted device's key (cashier device restriction); checked before any 2FA step.</param>
    public async Task<LoginResult> LoginAsync(string login, string password, string? tenantHint, string? deviceName, CancellationToken ct, string? deviceKey = null)
    {
        var user = await FindByLoginAsync(login, ct);
        if (user is null)
        {
            await AuditAsync(null, "SignInFailed", login, ct);
            throw ApiException.Unauthorized(IdentityErrorCodes.InvalidCredentials);
        }

        if (await users.IsLockedOutAsync(user))
        {
            throw new ApiException(423, IdentityErrorCodes.AccountLocked, details: new { until = user.LockoutEnd });
        }

        if (!await users.CheckPasswordAsync(user, password))
        {
            await users.AccessFailedAsync(user);
            await AuditAsync(user.Id, "SignInFailed", login, ct);
            if (await users.IsLockedOutAsync(user))
            {
                throw new ApiException(423, IdentityErrorCodes.AccountLocked, details: new { until = user.LockoutEnd });
            }

            throw ApiException.Unauthorized(IdentityErrorCodes.InvalidCredentials);
        }

        if (user.Status != UserStatus.Active)
        {
            throw ApiException.Forbidden(IdentityErrorCodes.AccountDisabled);
        }

        await users.ResetAccessFailedCountAsync(user);
        var tenantId = await ChooseTenantAsync(user, tenantHint, ct);
        Guid? trustedDevice = null;
        if (tenantId is { } chosen)
        {
            try
            {
                trustedDevice = await devices.CheckAsync(user.Id, chosen, deviceKey, null, ct);
            }
            catch (ApiException e) when (e.Code == IdentityErrorCodes.DeviceNotTrusted)
            {
                await AuditAsync(user.Id, "SignInRefusedDevice", chosen.ToString(), ct);
                throw;
            }
        }

        return await ContinueAsync(user, tenantId, deviceName, ct, trustedDevice);
    }

    public async Task<LoginResult> VerifyTwoFactorAsync(string challengeToken, string method, string code, CancellationToken ct)
    {
        var challenge = Read(challengeToken, SignInPurpose);
        var user = await users.FindByIdAsync(challenge.UserId.ToString()) ?? throw ApiException.Unauthorized(IdentityErrorCodes.InvalidChallenge);
        if (await users.IsLockedOutAsync(user))
        {
            throw new ApiException(423, IdentityErrorCodes.AccountLocked, details: new { until = user.LockoutEnd });
        }

        code = method == RecoveryMethod ? code.Trim() : code.Replace(" ", "").Replace("-", "");
        var ok = method switch
        {
            AuthenticatorMethod => await users.VerifyTwoFactorTokenAsync(user, users.Options.Tokens.AuthenticatorTokenProvider, code),
            EmailMethod => await users.VerifyTwoFactorTokenAsync(user, TokenOptions.DefaultEmailProvider, code),
            RecoveryMethod => (await users.RedeemTwoFactorRecoveryCodeAsync(user, code)).Succeeded,
            _ => false,
        };
        if (!ok)
        {
            await users.AccessFailedAsync(user);
            await AuditAsync(user.Id, "TwoFactorFailed", method, ct);
            throw ApiException.BadRequest(IdentityErrorCodes.InvalidCode);
        }

        await users.ResetAccessFailedCountAsync(user);
        return await SignInAsync(user, challenge.TenantId, challenge.DeviceName, ct, challenge.TrustedDeviceId);
    }

    public async Task SendEmailCodeAsync(string challengeToken, CancellationToken ct)
    {
        var challenge = Read(challengeToken, SignInPurpose);
        var user = await users.FindByIdAsync(challenge.UserId.ToString()) ?? throw ApiException.Unauthorized(IdentityErrorCodes.InvalidChallenge);
        var code = await users.GenerateTwoFactorTokenAsync(user, TokenOptions.DefaultEmailProvider);
        await email.SendAsync(IdentityEmails.TwoFactorCode(user, code), ct);
    }

    /// <summary>Starts authenticator setup, for a signed-in user or during sign-in (with a setup challenge).</summary>
    public async Task<TwoFactorSetup> BeginSetupAsync(Guid? signedInUserId, string? challengeToken, CancellationToken ct)
    {
        var user = await ResolveSetupUserAsync(signedInUserId, challengeToken);
        var key = await users.GetAuthenticatorKeyAsync(user);
        if (string.IsNullOrEmpty(key))
        {
            await users.ResetAuthenticatorKeyAsync(user);
            key = await users.GetAuthenticatorKeyAsync(user);
        }

        var label = Uri.EscapeDataString($"Makhazin:{user.Email}");
        return new TwoFactorSetup(key!, $"otpauth://totp/{label}?secret={key}&issuer=Makhazin&digits=6");
    }

    public async Task<TwoFactorEnabled> ConfirmSetupAsync(Guid? signedInUserId, string? challengeToken, string code, CancellationToken ct)
    {
        var user = await ResolveSetupUserAsync(signedInUserId, challengeToken);
        if (!await users.VerifyTwoFactorTokenAsync(user, users.Options.Tokens.AuthenticatorTokenProvider, code.Replace(" ", "")))
        {
            throw ApiException.BadRequest(IdentityErrorCodes.InvalidCode);
        }

        await users.SetTwoFactorEnabledAsync(user, true);
        var recovery = (await users.GenerateNewTwoFactorRecoveryCodesAsync(user, 10))!.ToList();
        await AuditAsync(user.Id, "TwoFactorEnabled", null, ct);

        AuthTokens? issued = null;
        if (signedInUserId is null && challengeToken is not null)
        {
            var challenge = Read(challengeToken, SetupPurpose);
            issued = (await SignInAsync(user, challenge.TenantId, challenge.DeviceName, ct, challenge.TrustedDeviceId)).Tokens;
        }

        return new TwoFactorEnabled(recovery, issued);
    }

    public async Task DisableTwoFactorAsync(Guid userId, Guid? tenantId, string password, CancellationToken ct)
    {
        var user = await users.FindByIdAsync(userId.ToString()) ?? throw ApiException.NotFound();
        if (!await users.CheckPasswordAsync(user, password))
        {
            throw ApiException.BadRequest(IdentityErrorCodes.WrongPassword);
        }

        if (await IsTwoFactorMandatoryAsync(user, tenantId, ct))
        {
            throw ApiException.Conflict(IdentityErrorCodes.TwoFactorSetupRequired);
        }

        await users.SetTwoFactorEnabledAsync(user, false);
        await users.ResetAuthenticatorKeyAsync(user);
        await AuditAsync(user.Id, "TwoFactorDisabled", null, ct);
    }

    /// <summary>Always succeeds, so the answer never reveals whether an account exists.</summary>
    public async Task ForgotPasswordAsync(string emailAddress, CancellationToken ct)
    {
        var user = await users.FindByEmailAsync(emailAddress.Trim());
        if (user is null || user.Status != UserStatus.Active)
        {
            return;
        }

        var token = await users.GeneratePasswordResetTokenAsync(user);
        var link = $"{PublicUrl}/reset-password?email={WebUtility.UrlEncode(user.Email)}&token={WebUtility.UrlEncode(token)}";
        await email.SendAsync(IdentityEmails.PasswordReset(user, link), ct);
        await AuditAsync(user.Id, "PasswordResetRequested", null, ct);
    }

    public async Task ResetPasswordAsync(string emailAddress, string token, string newPassword, CancellationToken ct)
    {
        var user = await users.FindByEmailAsync(emailAddress.Trim()) ?? throw ApiException.BadRequest(IdentityErrorCodes.InvalidToken);
        IdentityResults.ThrowIfFailed(await users.ResetPasswordAsync(user, token, newPassword));
        user.MustChangePassword = false;
        await users.UpdateAsync(user);
        await users.SetLockoutEndDateAsync(user, null);
        await tokens.RevokeAllAsync(user.Id, "password-reset", null, ct);
        await AuditAsync(user.Id, "PasswordReset", null, ct);
    }

    public async Task ChangePasswordAsync(Guid userId, Guid? currentSessionId, string currentPassword, string newPassword, CancellationToken ct)
    {
        var user = await users.FindByIdAsync(userId.ToString()) ?? throw ApiException.NotFound();
        var result = await users.ChangePasswordAsync(user, currentPassword, newPassword);
        if (!result.Succeeded && result.Errors.Any(e => e.Code == "PasswordMismatch"))
        {
            throw ApiException.BadRequest(IdentityErrorCodes.WrongPassword);
        }

        IdentityResults.ThrowIfFailed(result);
        user.MustChangePassword = false;
        await users.UpdateAsync(user);
        await tokens.RevokeAllAsync(user.Id, "password-changed", currentSessionId, ct);
        await AuditAsync(user.Id, "PasswordChanged", null, ct);
    }

    /// <summary>Whether the user must use 2FA: platform staff always; tenant users whose role (or ownership) needs it.</summary>
    public async Task<bool> IsTwoFactorMandatoryAsync(User user, Guid? tenantId, CancellationToken ct)
    {
        if (!EnforceTwoFactor)
        {
            return false;
        }

        // P1: every platform staff account (admin, support, billing, partners) uses two-factor sign-in.
        if (user.IsPlatformStaff)
        {
            return true;
        }

        if (tenantId is null)
        {
            return false;
        }

        await using var scope = await tenantScopes.CreateAsync(tenantId.Value, user.Id, ct);
        var access = scope.ServiceProvider.GetRequiredService<AccessDbContext>();
        return await (from a in access.RoleAssignments
                      join r in access.Roles on a.RoleId equals r.Id
                      where a.UserId == user.Id && r.RequiresTwoFactor
                      select a).AnyAsync(ct);
    }

    internal async Task<LoginResult> ContinueAsync(User user, Guid? tenantId, string? deviceName, CancellationToken ct, Guid? trustedDeviceId = null)
    {
        if (user.TwoFactorEnabled)
        {
            var methods = new List<string> { AuthenticatorMethod, EmailMethod, RecoveryMethod };
            return new LoginResult(LoginStatus.TwoFactorRequired,
                Challenge: Protect(new Challenge(user.Id, tenantId, deviceName, SignInPurpose, trustedDeviceId)), Methods: methods);
        }

        if (await IsTwoFactorMandatoryAsync(user, tenantId, ct))
        {
            return new LoginResult(LoginStatus.TwoFactorSetupRequired, Challenge: Protect(new Challenge(user.Id, tenantId, deviceName, SetupPurpose, trustedDeviceId)));
        }

        return await SignInAsync(user, tenantId, deviceName, ct, trustedDeviceId);
    }

    private async Task<LoginResult> SignInAsync(User user, Guid? tenantId, string? deviceName, CancellationToken ct, Guid? trustedDeviceId = null)
    {
        var issued = await tokens.IssueAsync(user.Id, tenantId, new SessionRequest(deviceName, TrustedDeviceId: trustedDeviceId), ct);
        await AuditAsync(user.Id, "SignIn", tenantId?.ToString(), ct);
        return new LoginResult(LoginStatus.Ok, issued);
    }

    private async Task<User?> FindByLoginAsync(string login, CancellationToken ct)
    {
        login = login.Trim();
        if (login.Contains('@'))
        {
            return await users.FindByEmailAsync(login);
        }

        var phone = Phones.Normalize(login);
        return phone is null ? null : await db.Users.FirstOrDefaultAsync(u => u.PhoneNumber == phone, ct);
    }

    /// <summary>
    /// The requested tenant if the user belongs to it, else their only or last-used tenant, else none (pick later). Tenants pinned to another
    /// region are not this stamp's (ADR 0002): asking for one, or having only such tenants, answers 409 <c>TENANT_IN_OTHER_REGION</c> with
    /// that region's URL.
    /// </summary>
    private async Task<Guid?> ChooseTenantAsync(User user, string? hint, CancellationToken ct)
    {
        var memberships = await db.Memberships.AsNoTracking()
            .Where(m => m.UserId == user.Id && m.Status == MembershipStatus.Active).Select(m => m.TenantId).ToListAsync(ct);
        var active = new List<Guid>();
        var elsewhere = new List<TenantInfo>();
        foreach (var id in memberships)
        {
            if (await tenants.FindByIdAsync(id, ct) is { Status: TenantStatus.Active or TenantStatus.Suspended } info)
            {
                if (TenantRegions.Serves(configuration, info.Region))
                {
                    active.Add(id);
                }
                else
                {
                    elsewhere.Add(info);
                }
            }
        }

        if (!string.IsNullOrWhiteSpace(hint))
        {
            var tenant = Guid.TryParse(hint, out var hintId) ? await tenants.FindByIdAsync(hintId, ct) : await tenants.FindBySlugAsync(hint, ct);
            if (tenant is not null && active.Contains(tenant.Id))
            {
                return tenant.Id;
            }

            if (tenant is not null && elsewhere.Any(e => e.Id == tenant.Id))
            {
                await AuditAsync(user.Id, "SignInOtherRegion", tenant.Id.ToString(), ct);
                throw TenantRegions.OtherRegion(configuration, tenant.Region);
            }
        }

        if (active.Count == 0 && elsewhere.Count > 0)
        {
            var target = elsewhere.FirstOrDefault(e => e.Id == user.LastTenantId) ?? elsewhere[0];
            await AuditAsync(user.Id, "SignInOtherRegion", target.Id.ToString(), ct);
            throw TenantRegions.OtherRegion(configuration, target.Region);
        }

        if (active.Count == 1)
        {
            return active[0];
        }

        return user.LastTenantId is { } last && active.Contains(last) ? last : null;
    }

    private async Task<User> ResolveSetupUserAsync(Guid? signedInUserId, string? challengeToken)
    {
        var id = signedInUserId ?? (challengeToken is null ? throw ApiException.Unauthorized() : Read(challengeToken, SetupPurpose).UserId);
        return await users.FindByIdAsync(id.ToString()) ?? throw ApiException.Unauthorized(IdentityErrorCodes.InvalidChallenge);
    }

    private string Protect(Challenge challenge) =>
        Protector.Protect(JsonSerializer.Serialize(challenge, OutboxExtensions.Json), TimeSpan.FromMinutes(10));

    private Challenge Read(string token, string purpose)
    {
        try
        {
            var challenge = JsonSerializer.Deserialize<Challenge>(Protector.Unprotect(token), OutboxExtensions.Json);
            if (challenge is null || challenge.Purpose != purpose)
            {
                throw ApiException.Unauthorized(IdentityErrorCodes.InvalidChallenge);
            }

            return challenge;
        }
        catch (System.Security.Cryptography.CryptographicException)
        {
            throw ApiException.Unauthorized(IdentityErrorCodes.InvalidChallenge);
        }
    }

    private string PublicUrl => (configuration["App:PublicUrl"] ?? "http://localhost:4200").TrimEnd('/');

    private async Task AuditAsync(Guid? userId, string action, string? summary, CancellationToken ct)
    {
        audit.Log(db, action, nameof(User), userId?.ToString() ?? "-", summary);
        await db.SaveChangesAsync(ct);
    }
}

/// <summary>Account emails, Arabic first with the English below (SPEC §1: Arabic-first).</summary>
internal static class IdentityEmails
{
    private static string Layout(string titleAr, string bodyAr, string titleEn, string bodyEn) =>
        $"""
         <div dir="rtl" style="font-family:Segoe UI,Tahoma,sans-serif;color:#12312C">
           <h2 style="color:#0F4C45">{titleAr}</h2>
           {bodyAr}
         </div>
         <hr style="border:none;border-top:1px solid #C9DED5;margin:24px 0">
         <div dir="ltr" style="font-family:Segoe UI,Tahoma,sans-serif;color:#12312C">
           <h2 style="color:#0F4C45">{titleEn}</h2>
           {bodyEn}
         </div>
         """;

    private static string Button(string href, string label) =>
        $"""<p><a href="{WebUtility.HtmlEncode(href)}" style="background:#0F4C45;color:#fff;padding:10px 20px;border-radius:999px;text-decoration:none">{label}</a></p>""";

    public static EmailMessage TwoFactorCode(User user, string code) => new(
        [user.Email!],
        "رمز الدخول إلى مخازن | Makhazin sign-in code",
        Layout("رمز الدخول", $"<p>رمز الدخول الخاص بك: <b dir=\"ltr\">{code}</b></p><p>صالح لدقائق قليلة.</p>",
               "Your sign-in code", $"<p>Your code is <b>{code}</b>. It is valid for a few minutes.</p>"));

    public static EmailMessage PasswordReset(User user, string link) => new(
        [user.Email!],
        "إعادة تعيين كلمة المرور | Reset your password",
        Layout("إعادة تعيين كلمة المرور", $"<p>اضغط الزر لاختيار كلمة مرور جديدة.</p>{Button(link, "تعيين كلمة مرور جديدة")}",
               "Reset your password", $"<p>Use the button to choose a new password.</p>{Button(link, "Set a new password")}"));

    public static EmailMessage Invitation(string to, string tenantName, string inviter, string link) => new(
        [to],
        $"دعوة للانضمام إلى {tenantName} على مخازن | Join {tenantName} on Makhazin",
        Layout("دعوة للانضمام", $"<p>{WebUtility.HtmlEncode(inviter)} دعاك للانضمام إلى <b>{WebUtility.HtmlEncode(tenantName)}</b>.</p>{Button(link, "قبول الدعوة")}",
               "You're invited", $"<p>{WebUtility.HtmlEncode(inviter)} invited you to join <b>{WebUtility.HtmlEncode(tenantName)}</b>.</p>{Button(link, "Accept the invitation")}"));
}
