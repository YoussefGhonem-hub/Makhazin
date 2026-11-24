using System.Net.Http.Json;
using System.Text.Json;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Platform.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// Region pinning (ADR 0002, decision D2): sign-up pins a tenant to its company country's region; a regional stamp serves only its own
/// region's tenants and refuses the others (sign-up, requests, sign-in) with the other region's URL; a development stamp serves every region.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class RegionTests(ApiHostFixture host)
{
    private const string SaudiUrl = "https://sa.makhazin.test";

    [Fact]
    public async Task Sign_up_pins_the_tenant_to_its_countrys_region_and_a_development_stamp_serves_every_region()
    {
        var factory = host.Factory;
        var egypt = await factory.SignupAsync(country: "EG");
        var saudi = await factory.SignupAsync(country: "SA");

        Assert.Equal("uae-north", await RegionAsync(factory, egypt.TenantId));
        Assert.Equal("ksa-east", await RegionAsync(factory, saudi.TenantId));
        var store = factory.Services.GetRequiredService<ITenantStore>();
        Assert.Equal("ksa-east", (await store.FindByIdAsync(saudi.TenantId))!.Region);

        // The shared development stamp (Hosting:Region empty) serves both, and its jobs see both.
        await egypt.Owner.GetAsync("/api/me").OkJson();
        await saudi.Owner.GetAsync("/api/me").OkJson();
        var active = (await store.ListActiveAsync()).Select(t => t.Id).ToList();
        Assert.Contains(egypt.TenantId, active);
        Assert.Contains(saudi.TenantId, active);
    }

    [Fact]
    public async Task A_regional_stamp_serves_only_its_regions_tenants_and_sends_the_others_to_their_regions_url()
    {
        await using var factory = new ApiFactory(new Dictionary<string, string?>
        {
            ["Hosting:Region"] = "uae-north",
            ["Hosting:Regions:ksa-east:Url"] = SaudiUrl,
        });
        using (var probe = factory.CreateClient())
        {
            await (await probe.GetAsync("/health")).EnsureOk();
        }

        // An Egyptian company signs up here; a Saudi one belongs to the Saudi stamp.
        var egypt = await factory.SignupAsync(country: "EG");
        Assert.Equal("uae-north", await RegionAsync(factory, egypt.TenantId));
        using var anonymous = factory.CreateClient();
        var signup = await anonymous.PostAsJsonAsync("/api/signup", new
        {
            companyNameAr = "شركة سعودية", companyNameEn = "Saudi Co", country = "SA", ownerName = "Owner", email = $"sa-{Guid.NewGuid():N}@example.com",
            password = "Secret12345",
        }, TestApi.JsonOptions);
        await ExpectOtherRegionAsync(signup, "SIGNUP_IN_OTHER_REGION");

        // The Egyptian tenant moves to the Saudi stamp (the runbook repins its catalog row): this stamp refuses its requests and its sign-in
        // with the Saudi URL, and its jobs no longer see it.
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            await scope.ServiceProvider.GetRequiredService<PlatformDbContext>().Tenants.Where(t => t.Id == egypt.TenantId)
                .ExecuteUpdateAsync(s => s.SetProperty(t => t.Region, "ksa-east"));
        }

        var store = factory.Services.GetRequiredService<ITenantStore>();
        store.Invalidate(egypt.TenantId);
        await ExpectOtherRegionAsync(await egypt.Owner.GetAsync("/api/me"), "TENANT_IN_OTHER_REGION");
        await ExpectOtherRegionAsync(await anonymous.PostAsJsonAsync("/api/auth/login",
            new { login = egypt.OwnerEmail, password = egypt.OwnerPassword, tenant = egypt.Slug }, TestApi.JsonOptions), "TENANT_IN_OTHER_REGION");
        await ExpectOtherRegionAsync(await anonymous.PostAsJsonAsync("/api/auth/login",
            new { login = egypt.OwnerEmail, password = egypt.OwnerPassword }, TestApi.JsonOptions), "TENANT_IN_OTHER_REGION");
        Assert.DoesNotContain(await store.ListActiveAsync(), t => t.Id == egypt.TenantId);

        // Back in its region, it is served again.
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            await scope.ServiceProvider.GetRequiredService<PlatformDbContext>().Tenants.Where(t => t.Id == egypt.TenantId)
                .ExecuteUpdateAsync(s => s.SetProperty(t => t.Region, "uae-north"));
        }

        store.Invalidate(egypt.TenantId);
        await egypt.Owner.GetAsync("/api/me").OkJson();
    }

    private static async Task ExpectOtherRegionAsync(HttpResponseMessage response, string code)
    {
        var text = await response.Content.ReadAsStringAsync();
        Assert.True((int)response.StatusCode == 409, $"Expected 409 {code}, got {(int)response.StatusCode}: {text}");
        var problem = JsonDocument.Parse(text).RootElement;
        Assert.Equal(code, problem.GetProperty("code").GetString());
        var details = problem.GetProperty("details");
        Assert.Equal(("ksa-east", SaudiUrl), (details.GetProperty("region").GetString(), details.GetProperty("url").GetString()));
    }

    private static async Task<string> RegionAsync(ApiFactory factory, Guid tenantId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<PlatformDbContext>().Tenants.Where(t => t.Id == tenantId).Select(t => t.Region).SingleAsync();
    }
}
