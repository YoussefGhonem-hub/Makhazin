using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Identity.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using OtpNet;

namespace Makhazin.IntegrationTests;

/// <summary>P2: sign-in, lockout, sessions and refresh, invitations, permissions, data scope, user limits, password reset.</summary>
[Collection(ApiCollection.Name)]
public sealed class IdentityTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    [Fact]
    public async Task Sign_in_works_with_email_or_mobile_and_locks_after_five_failures()
    {
        var tenant = await Factory.SignupAsync();
        var phone = $"+2010{Random.Shared.Next(10000000, 99999999)}";
        await tenant.Owner.PutJson("/api/me/profile", new { displayName = "Owner", phone }).OkJsonOrEmpty();

        using var byEmail = await Factory.LoginAsync(tenant.OwnerEmail, tenant.OwnerPassword);
        using var byPhone = await Factory.LoginAsync(phone, tenant.OwnerPassword);
        Assert.Equal(tenant.TenantId, (await byPhone.GetAsync("/api/me").OkJson()).GetProperty("tenant").GetProperty("id").GetGuid());

        using var anonymous = Factory.CreateClient();
        for (var i = 0; i < 4; i++)
        {
            await anonymous.PostJson("/api/auth/login", new { login = tenant.OwnerEmail, password = "wrong-password-1" }).ExpectError(401, "INVALID_CREDENTIALS");
        }

        await anonymous.PostJson("/api/auth/login", new { login = tenant.OwnerEmail, password = "wrong-password-1" }).ExpectError(423, "ACCOUNT_LOCKED");
        // Even the right password is refused while locked.
        await anonymous.PostJson("/api/auth/login", new { login = tenant.OwnerEmail, password = tenant.OwnerPassword }).ExpectError(423, "ACCOUNT_LOCKED");
    }

    [Fact]
    public async Task Refresh_tokens_rotate_and_a_replayed_token_ends_the_session()
    {
        var tenant = await Factory.SignupAsync();
        using var anonymous = Factory.CreateClient();
        var login = await anonymous.PostJson("/api/auth/login", new { login = tenant.OwnerEmail, password = tenant.OwnerPassword }).OkJson();
        var first = login.GetProperty("tokens").GetProperty("refreshToken").GetString();

        var rotated = await anonymous.PostJson("/api/auth/refresh", new { refreshToken = first }).OkJson();
        var second = rotated.GetProperty("refreshToken").GetString();
        Assert.NotEqual(first, second);

        // Two tabs refreshing at once get a "try again", not a sign-out.
        await anonymous.PostJson("/api/auth/refresh", new { refreshToken = first }).ExpectError(409, "REFRESH_IN_PROGRESS");

        // A replay after the grace window is treated as theft: the session ends.
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
            var hash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(first!)));
            await db.RefreshTokens.Where(t => t.TokenHash == hash).ExecuteUpdateAsync(s => s.SetProperty(t => t.UsedAt, DateTimeOffset.UtcNow.AddMinutes(-5)));
        }

        await anonymous.PostJson("/api/auth/refresh", new { refreshToken = first }).ExpectError(401, "INVALID_REFRESH_TOKEN");
        await anonymous.PostJson("/api/auth/refresh", new { refreshToken = second }).ExpectError(401, "SESSION_REVOKED");
    }

    [Fact]
    public async Task Invited_users_get_exactly_their_roles_permissions_and_branch_scope()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var company = (await owner.GetAsync("/api/companies").OkJson())[0].GetProperty("id").GetGuid();
        var main = (await owner.GetAsync("/api/branches").OkJson())[0].GetProperty("id").GetGuid();
        var second = (await owner.PostJson("/api/branches", new { companyId = company, code = "ALX", nameAr = "الإسكندرية", nameEn = "Alexandria" }).OkJson())
            .GetProperty("id").GetGuid();

        var role = await owner.PostJson("/api/roles", new
        {
            nameAr = "مراجع الفروع", nameEn = "Branch viewer", requiresTwoFactor = false,
            permissions = new[] { "org.branches.view" },
        }).OkJson();
        var email = $"clerk-{Guid.NewGuid():N}@example.com";
        await owner.PostJson("/api/users/invitations", new
        {
            email, displayName = "Clerk", roleIds = new[] { role.GetProperty("id").GetGuid() }, allBranches = false, branchIds = new[] { second }, ownCustomersOnly = false,
        }).OkJson();

        var token = TestApi.LinkToken(Factory.Emails.Last(email), "/invite/");
        using var anonymous = Factory.CreateClient();
        var info = await anonymous.GetAsync($"/api/invitations/{token}").OkJson();
        Assert.False(info.GetProperty("hasAccount").GetBoolean());
        await anonymous.PostJson($"/api/invitations/{token}/accept", new { password = "Clerk123456", displayName = "Clerk One" }).OkJsonOrEmpty();
        await anonymous.PostJson($"/api/invitations/{token}/accept", new { password = "Clerk123456" }).ExpectError(404, "INVITATION_NOT_FOUND");

        using var clerk = await Factory.LoginAsync(email, "Clerk123456");
        var me = await clerk.GetAsync("/api/me").OkJson();
        Assert.Equal(["org.branches.view"], me.GetProperty("permissions").EnumerateArray().Select(p => p.GetString()!).ToArray());

        // Data scope: only the Alexandria branch is visible.
        var visible = await clerk.GetAsync("/api/branches").OkJson();
        Assert.Equal(second, Assert.Single(visible.EnumerateArray()).GetProperty("id").GetGuid());
        await clerk.GetAsync($"/api/branches/{main}").ExpectError(404, "BRANCH_NOT_FOUND");

        // Permissions: viewing yes, changing no.
        await clerk.PostJson("/api/branches", new { companyId = company, code = "X1", nameAr = "س", nameEn = "X" }).ExpectError(403, "PERMISSION_DENIED");
        await clerk.GetAsync("/api/users").ExpectError(403, "PERMISSION_DENIED");

        // Changing the role takes effect on the next request.
        await owner.PutJson($"/api/roles/{role.GetProperty("id").GetGuid()}", new
        {
            nameAr = "مراجع الفروع", nameEn = "Branch viewer", requiresTwoFactor = false,
            permissions = new[] { "org.branches.view", "org.branches.create" },
        }).OkJson();
        await clerk.PostJson("/api/branches", new { companyId = company, code = "X1", nameAr = "س", nameEn = "X" }).OkJson();
    }

    [Fact]
    public async Task Disabling_a_member_signs_them_out_at_once_and_the_owner_is_protected()
    {
        var tenant = await Factory.SignupAsync();
        var (userId, client) = await InviteAndLoginAsync(tenant, []);
        await client.GetAsync("/api/me").OkJson();

        await tenant.Owner.PostJson($"/api/users/{userId}/disable").OkJsonOrEmpty();
        await client.GetAsync("/api/me").ExpectError(401, "UNAUTHORIZED");
        await tenant.Owner.PostJson($"/api/users/{tenant.OwnerId}/disable").ExpectError(409, "OWNER_PROTECTED");
    }

    [Fact]
    public async Task Invitations_respect_the_plan_user_limit()
    {
        var tenant = await Factory.SignupAsync();
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var platform = scope.ServiceProvider.GetRequiredService<Makhazin.Modules.Platform.Infrastructure.PlatformDbContext>();
            await platform.Subscriptions.Where(s => s.TenantId == tenant.TenantId).ExecuteUpdateAsync(s => s.SetProperty(x => x.UserLimitOverride, 2));
        }

        await tenant.Owner.PostJson("/api/users/invitations", new { email = $"a-{Guid.NewGuid():N}@example.com", roleIds = Array.Empty<Guid>(), allBranches = true }).OkJson();
        await tenant.Owner.PostJson("/api/users/invitations", new { email = $"b-{Guid.NewGuid():N}@example.com", roleIds = Array.Empty<Guid>(), allBranches = true })
            .ExpectError(409, "USER_LIMIT_REACHED");
    }

    [Fact]
    public async Task Password_reset_by_email_signs_out_every_session()
    {
        var tenant = await Factory.SignupAsync();
        using var anonymous = Factory.CreateClient();
        await anonymous.PostJson("/api/auth/password/forgot", new { email = tenant.OwnerEmail }).OkJsonOrEmpty();
        await anonymous.PostJson("/api/auth/password/forgot", new { email = "nobody@example.com" }).OkJsonOrEmpty();

        var link = Factory.Emails.Last(tenant.OwnerEmail).HtmlBody.Replace("&amp;", "&");
        var token = Uri.UnescapeDataString(link[(link.IndexOf("token=", StringComparison.Ordinal) + 6)..].Split('"')[0]);
        await anonymous.PostJson("/api/auth/password/reset", new { email = tenant.OwnerEmail, token, newPassword = "NewSecret12345" }).OkJsonOrEmpty();

        await tenant.Owner.GetAsync("/api/me").ExpectError(401, "UNAUTHORIZED");
        using var again = await Factory.LoginAsync(tenant.OwnerEmail, "NewSecret12345");
        await anonymous.PostJson("/api/auth/password/reset", new { email = tenant.OwnerEmail, token, newPassword = "Another12345" }).ExpectError(400, "INVALID_TOKEN");
    }

    [Fact]
    public async Task Cost_fields_disappear_for_users_without_view_cost()
    {
        var tenant = await Factory.SignupAsync();
        var branch = (await tenant.Owner.GetAsync("/api/branches").OkJson())[0].GetProperty("id").GetGuid();
        var request = await tenant.Owner.PostJson("/api/samples/requests", new
        {
            documentDate = "2026-11-22", branchId = branch, partnerName = "Cost check",
            lines = new[] { new { description = "Item", quantity = 1, unitPrice = 100, discountPercent = 0, unitCost = 60 } },
        }).OkJson();
        Assert.Equal(60, request.GetProperty("lines")[0].GetProperty("unitCost").GetDecimal());

        var role = await tenant.Owner.PostJson("/api/roles", new
        {
            nameAr = "مشاهد", nameEn = "Viewer", requiresTwoFactor = false, permissions = new[] { "samples.requests.view" },
        }).OkJson();
        var (_, viewer) = await InviteAndLoginAsync(tenant, [role.GetProperty("id").GetGuid()]);
        var seen = await viewer.GetAsync($"/api/samples/requests/{request.GetProperty("id").GetGuid()}").OkJson();
        Assert.False(seen.GetProperty("lines")[0].TryGetProperty("unitCost", out _));
        Assert.Equal(100, seen.GetProperty("lines")[0].GetProperty("unitPrice").GetDecimal());

        // An editor who cannot see costs cannot change them: the edited line keeps its cost, a new line gets zero.
        var editorRole = await tenant.Owner.PostJson("/api/roles", new
        {
            nameAr = "محرر", nameEn = "Editor", requiresTwoFactor = false, permissions = new[] { "samples.requests.view", "samples.requests.edit" },
        }).OkJson();
        var (_, editor) = await InviteAndLoginAsync(tenant, [editorRole.GetProperty("id").GetGuid()]);
        var id = request.GetProperty("id").GetGuid();
        var lineId = request.GetProperty("lines")[0].GetProperty("id").GetGuid();
        await editor.PutJson($"/api/samples/requests/{id}", new
        {
            documentDate = "2026-11-22", branchId = branch, partnerName = "Cost check",
            lines = new object[]
            {
                new { id = lineId, description = "Item", quantity = 2, unitPrice = 100, discountPercent = 0, unitCost = 0 },
                new { id = (Guid?)null, description = "New", quantity = 1, unitPrice = 10, discountPercent = 0, unitCost = 999 },
            },
        }).OkJson();
        var stored = await tenant.Owner.GetAsync($"/api/samples/requests/{id}").OkJson();
        Assert.Equal(60, stored.GetProperty("lines")[0].GetProperty("unitCost").GetDecimal());
        Assert.Equal(2, stored.GetProperty("lines")[0].GetProperty("quantity").GetDecimal());
        Assert.Equal(0, stored.GetProperty("lines")[1].GetProperty("unitCost").GetDecimal());
    }

    [Fact]
    public async Task Managers_must_set_up_two_factor_and_then_use_it()
    {
        await using var strict = new ApiFactory(new Dictionary<string, string?> { ["Identity:EnforceTwoFactorForAdmins"] = "true" });
        var tenant = await strict.SignupAsync();
        using var anonymous = strict.CreateClient();

        var first = await anonymous.PostJson("/api/auth/login", new { login = tenant.OwnerEmail, password = tenant.OwnerPassword }).OkJson();
        Assert.Equal("TwoFactorSetupRequired", first.GetProperty("status").GetString());
        var challenge = first.GetProperty("challenge").GetString();
        var setup = await anonymous.PostJson("/api/auth/2fa/setup", new { challenge }).OkJson();
        var totp = new Totp(Base32Encoding.ToBytes(setup.GetProperty("sharedKey").GetString()));
        await anonymous.PostJson("/api/auth/2fa/setup/confirm", new { challenge, code = "000000" }).ExpectError(400, "INVALID_CODE");
        var enabled = await anonymous.PostJson("/api/auth/2fa/setup/confirm", new { challenge, code = totp.ComputeTotp() }).OkJson();
        Assert.Equal(10, enabled.GetProperty("recoveryCodes").GetArrayLength());
        Assert.False(string.IsNullOrEmpty(enabled.GetProperty("tokens").GetProperty("accessToken").GetString()));

        var second = await anonymous.PostJson("/api/auth/login", new { login = tenant.OwnerEmail, password = tenant.OwnerPassword }).OkJson();
        Assert.Equal("TwoFactorRequired", second.GetProperty("status").GetString());
        var verified = await anonymous.PostJson("/api/auth/2fa/verify", new
        {
            challenge = second.GetProperty("challenge").GetString(), method = "recovery", code = enabled.GetProperty("recoveryCodes")[0].GetString(),
        }).OkJson();
        Assert.Equal("Ok", verified.GetProperty("status").GetString());

        // A recovery code works once.
        var third = await anonymous.PostJson("/api/auth/login", new { login = tenant.OwnerEmail, password = tenant.OwnerPassword }).OkJson();
        await anonymous.PostJson("/api/auth/2fa/verify", new
        {
            challenge = third.GetProperty("challenge").GetString(), method = "recovery", code = enabled.GetProperty("recoveryCodes")[0].GetString(),
        }).ExpectError(400, "INVALID_CODE");

        // The owner cannot switch 2FA off while their role requires it.
        using var owner = strict.ClientWithToken(verified.GetProperty("tokens").GetProperty("accessToken").GetString()!);
        await owner.PostJson("/api/auth/2fa/disable", new { password = tenant.OwnerPassword }).ExpectError(409, "TWO_FACTOR_SETUP_REQUIRED");
    }

    private async Task<(Guid UserId, HttpClient Client)> InviteAndLoginAsync(TestTenant tenant, Guid[] roleIds)
    {
        var email = $"user-{Guid.NewGuid():N}@example.com";
        await tenant.Owner.PostJson("/api/users/invitations", new { email, roleIds, allBranches = true }).OkJson();
        var token = TestApi.LinkToken(Factory.Emails.Last(email), "/invite/");
        using var anonymous = Factory.CreateClient();
        await anonymous.PostJson($"/api/invitations/{token}/accept", new { password = "Member12345", displayName = "Member" }).OkJsonOrEmpty();
        var client = await Factory.LoginAsync(email, "Member12345", tenant.Slug);
        var me = await client.GetAsync("/api/me").OkJson();
        return (me.GetProperty("user").GetProperty("id").GetGuid(), client);
    }
}
