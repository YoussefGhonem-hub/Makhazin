using System.Text.Json;
using System.Text.Json.Nodes;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Core.Application;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Platform.Application;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// The seeded approval rules of P12's exceptions (ADR 0014 §17): every tenant starts with one rule per type and fact (credit limit, discount
/// above the role's limit, price below the minimum) routed to the Sales Manager and escalating after 24 hours to the General Manager or the
/// owner; existing tenants receive them once at start-up, and a rule the tenant changed or deleted is left alone.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class ApprovalDefaultsTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    private static readonly string[] SeedKeys =
    [
        "sa.invoice:belowMinimum", "sa.invoice:creditExceeded", "sa.invoice:discountAboveLimit",
        "sa.order:belowMinimum", "sa.order:creditExceeded", "sa.order:discountAboveLimit",
        "sa.quotation:belowMinimum", "sa.quotation:discountAboveLimit",
    ];

    [Fact]
    public async Task Each_exception_goes_through_its_seeded_rule_to_the_sales_manager_and_the_document_posts_once_approved()
    {
        var sa = await Sa.SetupAsync(Factory);
        var owner = sa.Owner;
        var roles = await RoleIdsAsync(owner);

        // Every tenant starts with the rules: the fact above zero, ahead of the tenant's own rules, the Sales Manager deciding, 24 hours to the
        // General Manager, and never the submitter.
        var seeded = await SeededRulesAsync(owner);
        Assert.Equal(SeedKeys, seeded.Keys.Order());
        foreach (var (key, rule) in seeded)
        {
            Assert.Equal(key[..key.IndexOf(':')], rule.GetProperty("documentTypeKey").GetString());
            Assert.True(rule.GetProperty("isActive").GetBoolean());
            Assert.False(rule.GetProperty("allowSelfApproval").GetBoolean());
            Assert.InRange(rule.GetProperty("priority").GetInt32(), 1, 99);
            Assert.False(string.IsNullOrWhiteSpace(rule.GetProperty("nameAr").GetString()));
            var condition = Assert.Single(rule.GetProperty("conditions").EnumerateArray());
            Assert.Equal((key[(key.IndexOf(':') + 1)..], "GreaterThan", 0m),
                (condition.GetProperty("fact").GetString(), condition.GetProperty("operator").GetString(), condition.GetProperty("value").GetDecimal()));
            var step = Assert.Single(rule.GetProperty("steps").EnumerateArray());
            Assert.Equal((roles[SystemRoles.SalesManager], 24, roles[SystemRoles.GeneralManager]),
                (step.GetProperty("approverRoleId").GetGuid(), step.GetProperty("escalateAfterHours").GetInt32(), step.GetProperty("escalateToRoleId").GetGuid()));
        }

        // The company sends discounts and minimum prices for approval; one customer sends the credit limit for approval too.
        await sa.SettingsAsync(new { reservation = "None", discountLimitAction = "Approval", belowMinimumAction = "Approval" });
        await owner.PutJson($"/api/roles/{roles[SystemRoles.SalesRep]}/limits", new { limits = new[] { new { kind = "discount", amount = 10m } } }).OkJson();
        var plain = await sa.Inv.ItemAsync("AD-PLAIN", "صنف بلا حد قريب");
        var tight = await sa.Inv.ItemAsync("AD-TIGHT", "صنف بحد أدنى قريب");
        await sa.PriceListAsync("AD", true, (plain, 100m, 80m), (tight, 100m, 95m));
        var (rep, repClient) = await sa.RepAsync("REP-AD");
        var limited = await sa.CustomerAsync("عميل بحد ائتمان", new { salesRepId = rep, creditLimit = 1_000m, creditControl = "Approval" });
        var regular = await sa.CustomerAsync("عميل عادي", new { salesRepId = rep });
        using var manager = await sa.Inv.InviteAsync(SystemRoles.SalesManager);

        // The credit limit (an order): 10 × 100 + 14% = 1,140 above 1,000.
        var credit = await sa.OrderAsync(repClient, limited, "2026-11-10", (plain, 10m, null));
        await ThroughApprovalAsync(sa, "sa.order", credit, repClient, manager, "Credit limit exceeded");

        // A discount above the rep's 10% (a quotation): 15% off 100 is 85, above the minimum of 80.
        var quotation = Sa.Id(await repClient.PostJson("/api/sales/quotations", new
        {
            documentDate = "2026-11-10", branchId = sa.BranchId, customerId = regular, validUntil = "2027-12-31",
            lines = new[] { new { itemId = plain, quantity = 1m, discountPercent = 15m } },
        }).OkJson());
        await ThroughApprovalAsync(sa, "sa.quotation", quotation, repClient, manager, "Discount above the role's limit");

        // A price below the minimum (an order): 8% off 100 is 92, within the rep's discount but below the minimum of 95.
        var minimum = await sa.OrderAsync(repClient, regular, "2026-11-10", (tight, 1m, 8m));
        await ThroughApprovalAsync(sa, "sa.order", minimum, repClient, manager, "Price below the minimum");

        // The seeded rules are ordinary rules: deactivated, the approval has no rule again and the submission is refused.
        var deactivated = JsonNode.Parse(seeded["sa.order:belowMinimum"].GetRawText())!.AsObject();
        deactivated["isActive"] = false;
        await owner.PutJson($"/api/approval-rules/{Guid.Parse(deactivated["id"]!.GetValue<string>())}", deactivated).OkJson();
        var refused = await sa.OrderAsync(repClient, regular, "2026-11-11", (tight, 1m, 8m));
        await repClient.PostJson($"/api/documents/sa.order/{refused}/submit").ExpectError(409, "APPROVAL_RULE_REQUIRED");
    }

    [Fact]
    public async Task An_overdue_seeded_step_escalates_to_the_general_manager_or_else_to_the_owner()
    {
        var sa = await Sa.SetupAsync(Factory);
        var owner = sa.Owner;
        var roles = await RoleIdsAsync(owner);
        await sa.SettingsAsync(new { reservation = "None", discountLimitAction = "Approval" });
        await owner.PutJson($"/api/roles/{roles[SystemRoles.SalesRep]}/limits", new { limits = new[] { new { kind = "discount", amount = 10m } } }).OkJson();
        var item = await sa.Inv.ItemAsync("AD-ESC", "صنف التصعيد");
        await sa.PriceListAsync("ESC", true, (item, 100m, null));
        var (rep, repClient) = await sa.RepAsync("REP-ESC");
        var customer = await sa.CustomerAsync("عميل التصعيد", new { salesRepId = rep });
        using var manager = await sa.Inv.InviteAsync(SystemRoles.SalesManager);

        // Nobody decided in 24 hours and the tenant has no General Manager: the step goes to the owner.
        var first = await sa.OrderAsync(repClient, customer, "2026-11-10", (item, 1m, 15m));
        Assert.Equal("PendingApproval", (await repClient.PostJson($"/api/documents/sa.order/{first}/submit").OkJson()).GetProperty("status").GetString());
        Assert.Equal(JsonValueKind.Null, (await CurrentStepAsync(owner, "sa.order", first)).GetProperty("assignedUserId").ValueKind);
        Assert.Equal(0, await EscalateAsync(sa, TimeSpan.FromHours(23)));
        Assert.Equal(1, await EscalateAsync(sa, TimeSpan.FromHours(25)));
        var step = await CurrentStepAsync(owner, "sa.order", first);
        Assert.Equal((sa.Tr.Bp.Tenant.OwnerId, "overdue"), (step.GetProperty("assignedUserId").GetGuid(), step.GetProperty("escalationReason").GetString()));
        await manager.PostJson($"/api/documents/sa.order/{first}/approve", new { comment = "late" }).ExpectError(403, "NOT_AN_APPROVER");
        Assert.Equal("Approved", (await owner.PostJson($"/api/documents/sa.order/{first}/approve", new { comment = "escalated" }).OkJson()).GetProperty("status").GetString());

        // With a General Manager, the overdue step goes to them.
        using var general = await sa.Inv.InviteAsync(SystemRoles.GeneralManager);
        var generalId = (await general.GetAsync("/api/me").OkJson()).GetProperty("user").GetProperty("id").GetGuid();
        var second = await sa.OrderAsync(repClient, customer, "2026-11-10", (item, 1m, 15m));
        await repClient.PostJson($"/api/documents/sa.order/{second}/submit").OkJson();
        Assert.Equal(1, await EscalateAsync(sa, TimeSpan.FromHours(25)));
        step = await CurrentStepAsync(owner, "sa.order", second);
        Assert.Equal((generalId, "overdue"), (step.GetProperty("assignedUserId").GetGuid(), step.GetProperty("escalationReason").GetString()));
        await manager.PostJson($"/api/documents/sa.order/{second}/approve", new { comment = "late" }).ExpectError(403, "NOT_AN_APPROVER");
        Assert.Equal("Approved", (await general.PostJson($"/api/documents/sa.order/{second}/approve", new { comment = "ok" }).OkJson()).GetProperty("status").GetString());
        await sa.PostAsync("sa.order", second, repClient);
    }

    [Fact]
    public async Task An_existing_tenant_gets_the_seeded_rules_once_and_a_rule_it_changed_or_deleted_is_left_alone()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;

        // The tenant as P12 left it: no seeded rules and no seed markers, one rule of its own.
        await using (var scope = await Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(tenant.TenantId))
        {
            var core = scope.ServiceProvider.GetRequiredService<CoreDbContext>();
            await core.ApprovalRules.Where(r => r.SeedKey != null).ExecuteDeleteAsync();
            await core.SeedMarkers.ExecuteDeleteAsync();
        }

        Assert.Empty(await SeededRulesAsync(owner));
        var own = Sa.Id(await owner.PostJson("/api/approval-rules", new
        {
            documentTypeKey = "sa.order", nameAr = "مبالغ كبيرة", nameEn = "Large orders", priority = 100, isActive = true, allowSelfApproval = true,
            conditions = new[] { new { fact = "amount", @operator = "GreaterThan", value = 50_000m } }, steps = new object[] { new { order = 1, approverUserId = tenant.OwnerId } },
        }).OkJson());

        // The start-up upgrade (twice: it is idempotent) adds every rule once.
        await UpgradeAsync(tenant.TenantId, times: 2);
        var rules = (await owner.GetAsync("/api/approval-rules").OkJson()).EnumerateArray().ToList();
        Assert.Equal(SeedKeys, rules.Where(IsSeeded).Select(r => r.GetProperty("seedKey").GetString()!).Order());
        Assert.Equal("Large orders", rules.Single(r => Sa.Id(r) == own).GetProperty("nameEn").GetString());

        // The tenant changes one (name, priority, inactive, its own approver) and deletes another; the next upgrades leave both alone.
        var seeded = await SeededRulesAsync(owner);
        var changed = JsonNode.Parse(seeded["sa.order:creditExceeded"].GetRawText())!.AsObject();
        changed["nameEn"] = "Credit (our way)";
        changed["priority"] = 5;
        changed["isActive"] = false;
        changed["steps"] = new JsonArray(new JsonObject { ["order"] = 1, ["approverUserId"] = tenant.OwnerId });
        await owner.PutJson($"/api/approval-rules/{Guid.Parse(changed["id"]!.GetValue<string>())}", changed).OkJson();
        await owner.DeleteAsync($"/api/approval-rules/{Sa.Id(seeded["sa.quotation:discountAboveLimit"])}").OkJsonOrEmpty();
        await UpgradeAsync(tenant.TenantId, times: 2);

        seeded = await SeededRulesAsync(owner);
        Assert.Equal(SeedKeys.Where(k => k != "sa.quotation:discountAboveLimit"), seeded.Keys.Order());
        var kept = seeded["sa.order:creditExceeded"];
        Assert.Equal(("Credit (our way)", 5, false), (kept.GetProperty("nameEn").GetString(), kept.GetProperty("priority").GetInt32(), kept.GetProperty("isActive").GetBoolean()));
        var keptStep = Assert.Single(kept.GetProperty("steps").EnumerateArray());
        Assert.Equal((tenant.OwnerId, JsonValueKind.Null), (keptStep.GetProperty("approverUserId").GetGuid(), keptStep.GetProperty("approverRoleId").ValueKind));
        // Seven seeded rules and the tenant's own.
        Assert.Equal(SeedKeys.Length, (await owner.GetAsync("/api/approval-rules").OkJson()).GetArrayLength());
    }

    /// <summary>Submits, checks the seeded rule that matched, approves as the sales manager, then posts as the submitter.</summary>
    private static async Task ThroughApprovalAsync(Sa sa, string type, Guid id, HttpClient submitter, HttpClient manager, string ruleNameEn)
    {
        Assert.Equal("PendingApproval", (await submitter.PostJson($"/api/documents/{type}/{id}/submit").OkJson()).GetProperty("status").GetString());
        var request = Assert.Single((await sa.Owner.GetAsync($"/api/documents/{type}/{id}/approvals").OkJson()).EnumerateArray());
        Assert.Equal(ruleNameEn, request.GetProperty("ruleNameEn").GetString());
        Assert.Contains((await manager.GetAsync("/api/approvals/inbox").OkJson()).EnumerateArray(), i => i.GetProperty("documentId").GetGuid() == id);
        Assert.Equal("Approved", (await manager.PostJson($"/api/documents/{type}/{id}/approve", new { comment = "ok" }).OkJson()).GetProperty("status").GetString());
        await sa.PostAsync(type, id, submitter);
    }

    private static bool IsSeeded(JsonElement rule) => rule.TryGetProperty("seedKey", out var key) && key.ValueKind == JsonValueKind.String;

    private static async Task<Dictionary<string, JsonElement>> SeededRulesAsync(HttpClient owner) =>
        (await owner.GetAsync("/api/approval-rules").OkJson()).EnumerateArray().Where(IsSeeded).ToDictionary(r => r.GetProperty("seedKey").GetString()!);

    private static async Task<Dictionary<string, Guid>> RoleIdsAsync(HttpClient owner) =>
        (await owner.GetAsync("/api/roles").OkJson()).EnumerateArray().Where(r => r.TryGetProperty("key", out var k) && k.ValueKind == JsonValueKind.String)
        .ToDictionary(r => r.GetProperty("key").GetString()!, Sa.Id);

    private static async Task<JsonElement> CurrentStepAsync(HttpClient owner, string type, Guid id)
    {
        var request = (await owner.GetAsync($"/api/documents/{type}/{id}/approvals").OkJson())[0];
        return request.GetProperty("steps")[request.GetProperty("currentStep").GetInt32() - 1];
    }

    /// <summary>Moves the tenant's pending steps back by <paramref name="age"/>, then runs the escalation job once.</summary>
    private async Task<int> EscalateAsync(Sa sa, TimeSpan age)
    {
        await using var scope = await Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(sa.Tr.Bp.Tenant.TenantId);
        var core = scope.ServiceProvider.GetRequiredService<CoreDbContext>();
        var since = DateTimeOffset.UtcNow - age;
        await core.ApprovalSteps.Where(s => s.Status == StepStatus.Pending && s.EscalatedAt == null).ExecuteUpdateAsync(s => s.SetProperty(x => x.ActivatedAt, since));
        return await scope.ServiceProvider.GetRequiredService<ApprovalEngine>().EscalateAsync(CancellationToken.None);
    }

    private async Task UpgradeAsync(Guid tenantId, int times)
    {
        for (var run = 0; run < times; run++)
        {
            await using var scope = Factory.Services.CreateAsyncScope();
            await scope.ServiceProvider.GetRequiredService<TenantProvisioner>().UpgradeAsync(tenantId, CancellationToken.None);
        }
    }
}
