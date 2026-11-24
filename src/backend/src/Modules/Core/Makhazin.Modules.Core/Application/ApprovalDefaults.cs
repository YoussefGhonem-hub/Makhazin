using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Identity.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Core.Application;

/// <summary>
/// Seeds the registered <see cref="DefaultApprovalRule"/>s (P12: credit limit, discount above the role's limit, price below the minimum), at
/// sign-up and at every start-up of an existing tenant, once per rule:
/// <list type="bullet">
/// <item>a rule is created only when its seed marker (<c>approval-rule:{key}</c>) is missing, and the marker is written with it, so a seeded
/// rule the tenant edited, deactivated or deleted is never touched or created again;</item>
/// <item>it runs after the Identity seeder (order 20), which creates the predefined roles the steps name; a rule whose role is missing waits
/// for a later start-up (no marker is written);</item>
/// <item>seeded rules are ordinary rules: no <c>SYSTEM_RULE</c>-style protection, unlike the seeded segregation-of-duties rules, because SPEC
/// §4.3 leaves the approval routing to the tenant (ADR 0014 §17).</item>
/// </list>
/// </summary>
internal sealed class DefaultApprovalRulesSeeder(IEnumerable<DefaultApprovalRule> defaults, DocumentRegistry registry, TimeProvider time) : ITenantSeeder
{
    public const string MarkerPrefix = "approval-rule:";

    public int Order => 40;

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var rules = defaults.ToList();
        if (rules.Count == 0)
        {
            return;
        }

        var db = services.GetRequiredService<CoreDbContext>();
        var users = services.GetRequiredService<ITenantUserDirectory>();
        var applied = (await db.SeedMarkers.Where(m => m.Key.StartsWith(MarkerPrefix)).Select(m => m.Key).ToListAsync(ct)).ToHashSet(StringComparer.Ordinal);
        var roles = new Dictionary<string, Guid?>(StringComparer.Ordinal);
        async Task<Guid?> RoleAsync(string key) => roles.TryGetValue(key, out var id) ? id : roles[key] = await users.RoleIdAsync(key, ct);

        var now = time.GetUtcNow();
        foreach (var rule in rules)
        {
            var marker = MarkerPrefix + rule.Key;
            if (applied.Contains(marker) || !registry.IsDocument(rule.DocumentTypeKey) || !registry.Get(rule.DocumentTypeKey).SupportsApproval)
            {
                continue;
            }

            if (await RoleAsync(rule.ApproverRoleKey) is not { } approver)
            {
                continue;
            }

            var entity = new ApprovalRule
            {
                DocumentTypeKey = rule.DocumentTypeKey,
                NameAr = rule.NameAr,
                NameEn = rule.NameEn,
                Priority = rule.Priority,
                IsActive = true,
                AllowSelfApproval = rule.AllowSelfApproval,
                SeedKey = rule.Key,
                Conditions = [new ApprovalCondition { Fact = rule.Fact, Operator = ConditionOperator.GreaterThan, Value = 0m }],
            };
            entity.Steps.Add(new ApprovalRuleStep
            {
                RuleId = entity.Id,
                Order = 1,
                ApproverRoleId = approver,
                EscalateAfterHours = rule.EscalateAfterHours,
                EscalateToRoleId = rule.EscalateToRoleKey is { } escalation ? await RoleAsync(escalation) : null,
            });
            db.ApprovalRules.Add(entity);
            db.SeedMarkers.Add(new SeedMarker { Key = marker, AppliedAt = now });
            applied.Add(marker);
        }

        await db.SaveChangesAsync(ct);
    }
}
