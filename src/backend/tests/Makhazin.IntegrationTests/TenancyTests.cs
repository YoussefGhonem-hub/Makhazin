using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Identity;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>P1: sign-up and provisioning, tenant isolation, feature flags, suspension, the platform console and support access.</summary>
[Collection(ApiCollection.Name)]
public sealed class TenancyTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    [Fact]
    public async Task Signup_creates_the_tenant_database_with_its_first_company_branch_and_owner()
    {
        var tenant = await Factory.SignupAsync();

        var me = await tenant.Owner.GetAsync("/api/me").OkJson();
        Assert.Equal(tenant.TenantId, me.GetProperty("tenant").GetProperty("id").GetGuid());
        Assert.True(me.GetProperty("tenant").GetProperty("isOwner").GetBoolean());
        var permissions = me.GetProperty("permissions").EnumerateArray().Select(p => p.GetString()).ToList();
        Assert.Contains("org.branches.create", permissions);
        Assert.Contains("samples.requests.post", permissions);
        Assert.Contains("samples", me.GetProperty("modules").EnumerateArray().Select(m => m.GetString()));

        var companies = await tenant.Owner.GetAsync("/api/companies").OkJson();
        var company = Assert.Single(companies.EnumerateArray());
        Assert.StartsWith("شركة الاختبار", company.GetProperty("nameAr").GetString());
        Assert.Equal("EGP", company.GetProperty("baseCurrency").GetString());
        var branches = await tenant.Owner.GetAsync("/api/branches").OkJson();
        Assert.Equal("MAIN", Assert.Single(branches.EnumerateArray()).GetProperty("code").GetString());

        var roles = await tenant.Owner.GetAsync("/api/roles").OkJson();
        var keys = roles.EnumerateArray().Where(r => r.TryGetProperty("key", out var k) && k.ValueKind == System.Text.Json.JsonValueKind.String)
            .Select(r => r.GetProperty("key").GetString()).ToList();
        Assert.Equal(Makhazin.BuildingBlocks.Security.SystemRoles.All.Order(), keys.Intersect(Makhazin.BuildingBlocks.Security.SystemRoles.All).Order());
    }

    [Fact]
    public async Task A_token_for_one_tenant_never_reaches_another_tenant()
    {
        var a = await Factory.SignupAsync();
        var b = await Factory.SignupAsync();
        var branchOfB = (await b.Owner.GetAsync("/api/branches").OkJson())[0].GetProperty("id").GetGuid();
        var companyOfB = (await b.Owner.GetAsync("/api/companies").OkJson())[0].GetProperty("id").GetGuid();

        // A's lists contain only A's rows.
        var companiesOfA = await a.Owner.GetAsync("/api/companies").OkJson();
        Assert.DoesNotContain(companiesOfA.EnumerateArray(), c => c.GetProperty("id").GetGuid() == companyOfB);

        // B's ids are unknown inside A's database.
        await a.Owner.GetAsync($"/api/branches/{branchOfB}").ExpectError(404, "BRANCH_NOT_FOUND");
        await a.Owner.GetAsync($"/api/companies/{companyOfB}").ExpectError(404, "COMPANY_NOT_FOUND");

        // The X-Tenant header cannot override the token's tenant.
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/companies");
        request.Headers.Add("X-Tenant", b.Slug);
        var viaHeader = await (await a.Owner.SendAsync(request)).Json();
        Assert.DoesNotContain(viaHeader.EnumerateArray(), c => c.GetProperty("id").GetGuid() == companyOfB);

        // A's owner is not a member of B.
        await a.Owner.PostJson("/api/auth/switch-tenant", new { tenantId = b.TenantId }).ExpectError(403, "NOT_A_MEMBER");
    }

    [Fact]
    public async Task Turning_a_module_off_hides_its_permissions_and_blocks_its_api()
    {
        var tenant = await Factory.SignupAsync();
        await tenant.Owner.GetAsync("/api/samples/requests").OkJson();

        using var admin = await PlatformAdminAsync();
        await admin.PutJson($"/api/platform/tenants/{tenant.TenantId}/subscription",
            new { planKey = "standard", status = "Active", addOnModules = Array.Empty<string>() }).OkJsonOrEmpty();

        await tenant.Owner.GetAsync("/api/samples/requests").ExpectError(403, "MODULE_DISABLED");
        var me = await tenant.Owner.GetAsync("/api/me").OkJson();
        Assert.DoesNotContain("samples", me.GetProperty("modules").EnumerateArray().Select(m => m.GetString()));
        var catalog = await tenant.Owner.GetAsync("/api/permissions/catalog").OkJson();
        Assert.DoesNotContain(catalog.GetProperty("resources").EnumerateArray(), r => r.GetProperty("moduleKey").GetString() == "samples");

        // An add-on brings it back without changing the plan.
        await admin.PutJson($"/api/platform/tenants/{tenant.TenantId}/subscription",
            new { planKey = "standard", status = "Active", addOnModules = new[] { "samples" } }).OkJsonOrEmpty();
        await tenant.Owner.GetAsync("/api/samples/requests").OkJson();
    }

    [Fact]
    public async Task A_suspended_tenant_is_blocked_except_for_its_own_account_pages()
    {
        var tenant = await Factory.SignupAsync();
        using var admin = await PlatformAdminAsync();
        await admin.PostJson($"/api/platform/tenants/{tenant.TenantId}/suspend", new { reason = "Unpaid" }).OkJsonOrEmpty();

        await tenant.Owner.GetAsync("/api/companies").ExpectError(403, "TENANT_SUSPENDED");
        await tenant.Owner.GetAsync("/api/me").OkJson();
        await tenant.Owner.GetAsync("/api/subscription").OkJson();

        await admin.PostJson($"/api/platform/tenants/{tenant.TenantId}/reactivate").OkJsonOrEmpty();
        await tenant.Owner.GetAsync("/api/companies").OkJson();
    }

    [Fact]
    public async Task Support_can_enter_only_with_the_owners_active_consent()
    {
        var tenant = await Factory.SignupAsync();
        using var admin = await PlatformAdminAsync();
        await admin.PostJson($"/api/platform/tenants/{tenant.TenantId}/support-session").ExpectError(403, "NO_SUPPORT_ACCESS");

        var grant = await tenant.Owner.PostJson("/api/subscription/support-access", new { hours = 2, reason = "Help with setup" }).OkJson();
        var tokens = await admin.PostJson($"/api/platform/tenants/{tenant.TenantId}/support-session").OkJson();
        using var support = Factory.ClientWithToken(tokens.GetProperty("accessToken").GetString()!);
        var me = await support.GetAsync("/api/me").OkJson();
        Assert.True(me.GetProperty("isSupport").GetBoolean());
        await support.GetAsync("/api/companies").OkJson();

        // Revoking the consent stops new support sessions.
        // Revoking the consent ends the open support session and blocks new ones.
        await tenant.Owner.DeleteAsync($"/api/subscription/support-access/{grant.GetProperty("id").GetGuid()}");
        await support.GetAsync("/api/companies").ExpectError(401, "UNAUTHORIZED");
        await admin.PostJson($"/api/platform/tenants/{tenant.TenantId}/support-session").ExpectError(403, "NO_SUPPORT_ACCESS");

        var detail = await admin.GetAsync($"/api/platform/tenants/{tenant.TenantId}").OkJson();
        Assert.Equal("Active", detail.GetProperty("status").GetString());
        Assert.Equal(1, detail.GetProperty("usersUsed").GetInt32());
    }

    [Fact]
    public async Task Only_platform_admins_reach_the_platform_console()
    {
        var tenant = await Factory.SignupAsync();
        await tenant.Owner.GetAsync("/api/platform/tenants").ExpectError(403, "FORBIDDEN");
        using var anonymous = Factory.CreateClient();
        await anonymous.GetAsync("/api/platform/tenants").ExpectError(401, "UNAUTHORIZED");

        using var admin = await PlatformAdminAsync();
        var list = await admin.GetAsync($"/api/platform/tenants?q={tenant.Slug}").OkJson();
        Assert.Equal(tenant.TenantId, Assert.Single(list.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
    }

    [Fact]
    public async Task Signup_rejects_a_taken_slug_and_bad_input()
    {
        var first = await Factory.SignupAsync();
        using var client = Factory.CreateClient();
        await client.PostJson("/api/signup", new
        {
            companyNameAr = "شركة", companyNameEn = "Another", country = "EG", ownerName = "X Y",
            email = $"x-{Guid.NewGuid():N}@example.com", password = "Secret12345", slug = first.Slug,
        }).ExpectError(409, "SLUG_TAKEN");
        await client.PostJson("/api/signup", new
        {
            companyNameAr = "", companyNameEn = "", country = "FR", ownerName = "", email = "nope", password = "short",
        }).ExpectError(400, "VALIDATION_FAILED");
    }

    private async Task<HttpClient> PlatformAdminAsync()
    {
        var email = $"admin-{Guid.NewGuid():N}@makhazin.test";
        await using var scope = Factory.Services.CreateAsyncScope();
        var (_, password) = await scope.ServiceProvider.GetRequiredService<PlatformAdminSeeder>().SeedAsync(email, "Platform Admin", reset: false);
        return await Factory.LoginAsync(email, password);
    }
}

internal static class ResponseExtensions
{
    public static async Task OkJsonOrEmpty(this Task<HttpResponseMessage> call)
    {
        var response = await call;
        await response.EnsureOk();
    }
}
