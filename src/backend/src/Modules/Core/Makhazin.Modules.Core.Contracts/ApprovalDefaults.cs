using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Core.Contracts;

/// <summary>
/// An approval rule the system seeds once in every tenant, so an approval path a module requires works out of the box (P12: the credit
/// limit, a discount above the role's limit, a price below the minimum). The Core module seeds it after the predefined roles exist, at
/// sign-up and at the next start-up of an existing tenant. From then on it is an ordinary rule the tenant owns: it may edit, deactivate or
/// delete it, and a seed marker keeps it from ever being created again (ADR 0014 §17).
/// </summary>
/// <param name="Key">The stable seed key, unique among the defaults, for example <c>sa.order:creditExceeded</c>. Never change it: a new key seeds a new rule.</param>
/// <param name="Fact">The rule applies when this approval fact of the document is greater than zero (a 0/1 exception fact).</param>
/// <param name="Priority">Lower wins: the engine applies the first matching active rule, and tenant rules default to 100.</param>
/// <param name="ApproverRoleKey">The predefined role whose active holders decide the single step.</param>
/// <param name="EscalateAfterHours">Hands the step on when nobody decided it in time.</param>
/// <param name="EscalateToRoleKey">The role the overdue step goes to (its first active holder who may approve the amount), else the account owner.</param>
/// <param name="AllowSelfApproval">Whether the submitter may approve their own document (false: a second person decides).</param>
public sealed record DefaultApprovalRule(
    string Key,
    string DocumentTypeKey,
    string NameAr,
    string NameEn,
    string Fact,
    int Priority,
    string ApproverRoleKey,
    int? EscalateAfterHours = null,
    string? EscalateToRoleKey = null,
    bool AllowSelfApproval = false);

public static class DefaultApprovalRuleRegistration
{
    /// <summary>Registers approval rules every tenant receives once (see <see cref="DefaultApprovalRule"/>).</summary>
    public static IServiceCollection AddDefaultApprovalRules(this IServiceCollection services, params DefaultApprovalRule[] rules)
    {
        foreach (var rule in rules)
        {
            services.AddSingleton(rule);
        }

        return services;
    }
}
