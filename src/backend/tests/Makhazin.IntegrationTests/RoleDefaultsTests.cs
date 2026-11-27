using System.Text.Json;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Identity.Contracts;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// The role editor's comparison with today's defaults (ADR 0012 §1, §4): <c>GET /api/roles/{id}/defaults</c> lists a predefined
/// role's default grants, the defaults it misses and what it holds beyond them, so the screen can mark the matrix and offer
/// "reset to defaults".
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class RoleDefaultsTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    [Fact]
    public async Task A_predefined_role_is_compared_with_todays_defaults_and_a_reset_brings_it_back()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var roles = (await owner.GetAsync("/api/roles").OkJson()).EnumerateArray().ToList();
        var accountant = roles.Single(r => Key(r) == SystemRoles.Accountant);
        var id = accountant.GetProperty("id").GetGuid();
        var resolver = Factory.Services.GetRequiredService<DefaultGrantResolver>();
        var catalog = Factory.Services.GetRequiredService<PermissionCatalog>();
        var enabled = Strings((await owner.GetAsync("/api/me").OkJson()).GetProperty("modules")).ToHashSet();
        var expected = resolver.For(SystemRoles.Accountant).Where(k => enabled.Contains(catalog.ModuleOf(k)!)).Order(StringComparer.Ordinal).ToArray();

        // Fresh from the seeder: exactly the defaults, nothing missing, nothing extra.
        var fresh = await owner.GetAsync($"/api/roles/{id}/defaults").OkJson();
        Assert.True(fresh.GetProperty("isPredefined").GetBoolean());
        Assert.Equal(SystemRoles.Accountant, fresh.GetProperty("key").GetString());
        Assert.Equal(expected, Strings(fresh.GetProperty("permissions")));
        Assert.Empty(Strings(fresh.GetProperty("missing")));
        Assert.Empty(Strings(fresh.GetProperty("extra")));

        // The tenant takes a default away (a deny holds it back) and adds a grant of its own.
        var allows = Strings(accountant.GetProperty("permissions")).ToList();
        var removed = expected.First(k => k != "org.branches.view" && allows.Contains(k));
        allows.Remove(removed);
        var added = (await owner.GetAsync("/api/permissions/catalog").OkJson()).GetProperty("resources").EnumerateArray()
            .SelectMany(r => r.GetProperty("actions").EnumerateArray().Select(a => $"{r.GetProperty("key").GetString()}.{a.GetString()!.ToLowerInvariant()}"))
            .First(k => !expected.Contains(k) && !catalog.IsOwnerOnly(k));
        allows.Add(added);
        await owner.PutJson($"/api/roles/{id}", new
        {
            nameAr = accountant.GetProperty("nameAr").GetString(),
            nameEn = accountant.GetProperty("nameEn").GetString(),
            descriptionAr = (string?)null,
            descriptionEn = (string?)null,
            requiresTwoFactor = false,
            maxDiscountPercent = (decimal?)null,
            permissions = allows,
            denies = new[] { removed },
        }).OkJson();

        var changed = await owner.GetAsync($"/api/roles/{id}/defaults").OkJson();
        Assert.Equal(expected, Strings(changed.GetProperty("permissions")));
        Assert.Equal([removed], Strings(changed.GetProperty("missing")));
        Assert.Equal([added], Strings(changed.GetProperty("extra")));

        await owner.PostJson($"/api/roles/{id}/reset-defaults").OkJson();
        var reset = await owner.GetAsync($"/api/roles/{id}/defaults").OkJson();
        Assert.Empty(Strings(reset.GetProperty("missing")));
        Assert.Empty(Strings(reset.GetProperty("extra")));

        // The roles that hold everything, and custom roles, have no default list to compare with.
        var manager = roles.Single(r => Key(r) == SystemRoles.GeneralManager).GetProperty("id").GetGuid();
        var none = await owner.GetAsync($"/api/roles/{manager}/defaults").OkJson();
        Assert.False(none.GetProperty("isPredefined").GetBoolean());
        Assert.Empty(Strings(none.GetProperty("permissions")));
        var custom = (await owner.PostJson("/api/roles", new { nameAr = "مخصص", nameEn = "Custom", requiresTwoFactor = false, permissions = new[] { "org.branches.view" } })
            .OkJson()).GetProperty("id").GetGuid();
        Assert.False((await owner.GetAsync($"/api/roles/{custom}/defaults").OkJson()).GetProperty("isPredefined").GetBoolean());
        await owner.GetAsync($"/api/roles/{Guid.NewGuid()}/defaults").ExpectError(404, "NOT_FOUND");
    }

    private static string? Key(JsonElement role) => role.GetProperty("key").ValueKind == JsonValueKind.String ? role.GetProperty("key").GetString() : null;

    private static string[] Strings(JsonElement array) => array.EnumerateArray().Select(e => e.GetString()!).ToArray();
}
