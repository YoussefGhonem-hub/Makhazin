using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Identity.Application;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;

namespace Makhazin.UnitTests;

/// <summary>
/// SPEC §4.1 (P2 added scope): the 12 × 7 matrix as data, the default grants it derives, multi-role union with explicit deny,
/// owner-only permissions, package roles, read-only support, role limits and segregation-of-duties rules.
/// </summary>
public sealed class AccessRulesTests
{
    // ----------------------------------------------------------------------------------------------------------------------------
    // The matrix, cell by cell, as SPEC §4.1 writes it (columns: Inventory, Purchasing, Sales, POS, Accounts & Treasury, Reports, Settings).
    // ----------------------------------------------------------------------------------------------------------------------------

    public static TheoryData<string, string[]> SpecMatrix() => new()
    {
        { SystemRoles.AccountOwner, ["Full", "Full", "Full", "Full", "Full", "Full", "Full"] },
        { SystemRoles.GeneralManager, ["Full", "Full", "Full", "Full", "Full", "Full", "Full"] },
        { SystemRoles.BranchManager, ["Approve", "Approve", "Approve", "Full", "View", "View", "None"] },
        { SystemRoles.FinanceManager, ["View", "Approve", "View", "View", "Full", "Full", "Full (financial)"] },
        { SystemRoles.Accountant, ["View", "Execute (invoices)", "Execute (invoices)", "View", "Execute", "View (financial)", "None"] },
        { SystemRoles.Treasurer, ["None", "None", "Execute (collection)", "View", "Execute (vouchers)", "View (treasury)", "None"] },
        { SystemRoles.SalesManager, ["View", "None", "Full", "View", "View (receivables)", "View (sales)", "None"] },
        { SystemRoles.SalesRep, ["View (availability)", "None", "Execute", "None", "Execute (collection)", "View (sales)", "None"] },
        { SystemRoles.Cashier, ["None", "None", "None", "Execute", "None", "View (pos)", "None"] },
        { SystemRoles.PurchasingOfficer, ["View", "Execute", "None", "None", "View (payables)", "View (purchasing)", "None"] },
        { SystemRoles.Storekeeper, ["Execute", "Execute (receiving)", "Execute (delivery)", "None", "None", "View (inventory)", "None"] },
        { SystemRoles.Auditor, ["View", "View", "View", "View", "View", "Full", "None"] },
    };

    [Theory]
    [MemberData(nameof(SpecMatrix))]
    public void The_matrix_encodes_the_spec_table(string role, string[] cells)
    {
        Assert.Equal(cells, AccessMatrix.Areas.Select(a => AccessMatrix.Cell(role, a).ToString()).ToArray());
    }

    [Fact]
    public void There_are_twelve_core_roles_and_each_has_a_matrix_row()
    {
        Assert.Equal(12, SystemRoles.All.Distinct().Count());
        Assert.All(SystemRoles.All, r => Assert.True(AccessMatrix.Covers(r)));
        Assert.False(AccessMatrix.Covers("installment-collector"));
    }

    [Fact]
    public void Levels_map_to_the_actions_the_spec_describes()
    {
        Assert.Equal(Permissions.ReadActions, AccessMatrix.Actions(AccessLevel.View));
        var execute = AccessMatrix.Actions(AccessLevel.Execute);
        Assert.Contains(PermissionAction.Post, execute);
        Assert.DoesNotContain(PermissionAction.Approve, execute);
        Assert.DoesNotContain(PermissionAction.Cancel, execute);
        Assert.Contains(PermissionAction.Approve, AccessMatrix.Actions(AccessLevel.Approve));
        Assert.DoesNotContain(PermissionAction.Cancel, AccessMatrix.Actions(AccessLevel.Approve));
        Assert.Equal(Permissions.AllDocumentActions, AccessMatrix.Actions(AccessLevel.Full));
        Assert.Empty(AccessMatrix.Actions(AccessLevel.None));
    }

    // ----------------------------------------------------------------------------------------------------------------------------
    // The default grants derived from the matrix.
    // ----------------------------------------------------------------------------------------------------------------------------

    private static PermissionCatalog Catalog() => new(
    [
        new PermissionResource("pu.orders", "purchasing", "", "", "", "", Permissions.AllDocumentActions),
        new PermissionResource("pu.receipts", "purchasing", "", "", "", "", Permissions.AllDocumentActions),
        new PermissionResource("tr.payments", "treasury", "", "", "", "", Permissions.AllDocumentActions),
        new PermissionResource("tr.receipts", "treasury", "", "", "", "", Permissions.AllDocumentActions),
        new PermissionResource("gl.periods", "accounting", "", "", "", "", [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
        new PermissionResource("platform.subscription", "platform", "", "", "", "", [PermissionAction.View], OwnerOnly: true),
        new PermissionResource("identity.users", "identity", "", "", "", "", Permissions.Crud),
    ],
    [
        new SensitivePermission(Permissions.Sensitive.ViewCost, "identity", "", "", ReadOnly: true),
        new SensitivePermission(Permissions.Sensitive.EditPrice, "identity", "", ""),
    ]);

    private static DefaultGrantResolver Resolver(PermissionCatalog catalog) => new(
        catalog,
        [
            ResourceArea.In("pu.orders", AccessArea.Purchasing),
            ResourceArea.In("pu.receipts", AccessArea.Purchasing, AccessFacets.Receiving),
            ResourceArea.In("tr.payments", AccessArea.AccountingAndTreasury, AccessFacets.Vouchers, AccessFacets.Payables),
            ResourceArea.In("tr.receipts", AccessArea.AccountingAndTreasury, AccessFacets.Vouchers, AccessFacets.Collection),
            ResourceArea.In("gl.periods", AccessArea.AccountingAndTreasury),
            ResourceArea.In("platform.subscription", AccessArea.Settings),
            ResourceArea.In("identity.users", AccessArea.Settings),
        ],
        [new DefaultRoleGrant(SystemRoles.Accountant, Permissions.Sensitive.ViewCost), new DefaultRoleGrant("package-role", "pu.orders.view")],
        [new DefaultGrantExclusion(SystemRoles.Accountant, "gl.periods.edit")],
        [new RoleDefinition("package-role", "دور", "Package role", ModuleKey: "purchasing")]);

    [Fact]
    public void A_qualified_cell_reaches_only_the_resources_of_its_facet()
    {
        var resolver = Resolver(Catalog());
        // Storekeeper on purchasing: "تنفيذ (الاستلام)": the receipt yes, the order no.
        var keeper = resolver.For(SystemRoles.Storekeeper);
        Assert.Contains("pu.receipts.post", keeper);
        Assert.DoesNotContain("pu.orders.view", keeper);
        // Purchasing officer: executes orders (no approve), sees payments to vendors ("عرض (مستحقات الموردين)") but never pays them.
        var buyer = resolver.For(SystemRoles.PurchasingOfficer);
        Assert.Contains("pu.orders.create", buyer);
        Assert.DoesNotContain("pu.orders.approve", buyer);
        Assert.Contains("tr.payments.view", buyer);
        Assert.DoesNotContain("tr.payments.post", buyer);
        // Treasurer: executes the vouchers; a sales rep collects but does not pay.
        Assert.Contains("tr.payments.post", resolver.For(SystemRoles.Treasurer));
        Assert.Contains("tr.receipts.post", resolver.For(SystemRoles.SalesRep));
        Assert.DoesNotContain("tr.payments.view", resolver.For(SystemRoles.SalesRep));
    }

    [Fact]
    public void Extras_add_exclusions_remove_and_owner_only_permissions_are_nobodys_default()
    {
        var resolver = Resolver(Catalog());
        var accountant = resolver.For(SystemRoles.Accountant);
        Assert.Contains(Permissions.Sensitive.ViewCost, accountant);
        Assert.Contains("gl.periods.create", accountant);
        Assert.DoesNotContain("gl.periods.edit", accountant);
        Assert.Contains("identity.users.create", resolver.For(SystemRoles.GeneralManager));
        Assert.DoesNotContain("platform.subscription.view", resolver.For(SystemRoles.GeneralManager));
        Assert.Contains("platform.subscription.view", resolver.For(SystemRoles.AccountOwner));
        // A package role gets only its registered extras.
        Assert.Equal(new[] { "pu.orders.view" }, resolver.For("package-role"));
    }

    [Fact]
    public void The_auditor_only_reads()
    {
        var auditor = Resolver(Catalog()).For(SystemRoles.Auditor);
        Assert.NotEmpty(auditor);
        Assert.All(auditor, k => Assert.True(k.EndsWith(".view") || k.EndsWith(".print") || k.EndsWith(".export"), k));
    }

    // ----------------------------------------------------------------------------------------------------------------------------
    // Effective permissions: several roles add up and an explicit deny wins.
    // ----------------------------------------------------------------------------------------------------------------------------

    private static RoleAccess Role(string? key, string[] allows, string[]? denies = null, bool grantsAll = false, string? module = null,
        Dictionary<string, decimal?>? limits = null) =>
        new(Guid.NewGuid(), key, key ?? "custom", key ?? "custom", grantsAll, module, false, false,
            allows.ToHashSet(), (denies ?? []).ToHashSet(), limits ?? new Dictionary<string, decimal?>());

    private static UserAccess User(params RoleAccess[] roles) => new(Guid.NewGuid(), false, true, null, roles);

    private static readonly IReadOnlySet<string> AllModules = new HashSet<string> { "purchasing", "treasury", "accounting", "identity", "platform" };

    [Fact]
    public void Two_roles_give_the_union_and_an_explicit_deny_removes_a_permission()
    {
        var catalog = Catalog();
        var a = Role(null, ["pu.orders.view", "pu.orders.create"]);
        var b = Role(null, ["tr.payments.view", "tr.payments.post"]);
        Assert.Equal(new[] { "pu.orders.create", "pu.orders.view", "tr.payments.post", "tr.payments.view" }, AccessRules.Effective(catalog, User(a, b), AllModules).Order());

        // A deny on either role wins over the other role's allow.
        var denying = Role(null, ["tr.receipts.view"], ["tr.payments.post"]);
        var effective = AccessRules.Effective(catalog, User(a, b, denying), AllModules);
        Assert.DoesNotContain("tr.payments.post", effective);
        Assert.Contains("tr.payments.view", effective);
        Assert.Equal(new[] { "tr.payments.post" }, AccessRules.Denied(User(a, b, denying), AllModules));

        // Unknown keys never count.
        Assert.DoesNotContain("nope.view", AccessRules.Effective(catalog, User(Role(null, ["nope.view"])), AllModules));
    }

    [Fact]
    public void The_general_manager_has_everything_but_the_owners_permissions_and_still_obeys_a_deny()
    {
        var catalog = Catalog();
        var manager = AccessRules.Effective(catalog, User(Role(SystemRoles.GeneralManager, [], grantsAll: true)), AllModules);
        Assert.Contains("identity.users.edit", manager);
        Assert.DoesNotContain("platform.subscription.view", manager);
        var denied = AccessRules.Effective(catalog, User(Role(SystemRoles.GeneralManager, [], ["tr.payments.post"], grantsAll: true)), AllModules);
        Assert.DoesNotContain("tr.payments.post", denied);
        // A custom role can never smuggle an owner-only permission in.
        Assert.DoesNotContain("platform.subscription.view", AccessRules.Effective(catalog, User(Role(null, ["platform.subscription.view"])), AllModules));
    }

    [Fact]
    public void The_account_owner_holds_everything_whatever_their_other_roles_deny()
    {
        var catalog = Catalog();
        var owner = User(Role(SystemRoles.AccountOwner, [], grantsAll: true), Role(null, [], ["tr.payments.post"]));
        var effective = AccessRules.Effective(catalog, owner, AllModules);
        Assert.Equal(catalog.AllKeys.Order(), effective.Order());
        Assert.Empty(AccessRules.Denied(owner, AllModules));
        Assert.Equal(UserLimits.Unlimited, AccessRules.Limits(owner, AllModules));
        Assert.False(AccessRules.RequiresTrustedDevice(owner with { RequiresTrustedDevice = true }, AllModules));
    }

    [Fact]
    public void A_package_role_counts_only_while_its_module_is_on()
    {
        var catalog = Catalog();
        var user = User(Role("collector", ["tr.receipts.view"], module: "installments"));
        Assert.Empty(AccessRules.Effective(catalog, user, AllModules));
        Assert.Contains("tr.receipts.view", AccessRules.Effective(catalog, user, new HashSet<string>(AllModules) { "installments" }));
    }

    [Fact]
    public void Support_reads_only_unless_the_owner_allowed_changes_and_never_holds_the_owners_permissions()
    {
        var catalog = Catalog();
        var readOnly = AccessRules.Support(catalog, canWrite: false);
        Assert.Contains("pu.orders.view", readOnly);
        Assert.Contains(Permissions.Sensitive.ViewCost, readOnly);
        Assert.DoesNotContain("pu.orders.create", readOnly);
        Assert.DoesNotContain(Permissions.Sensitive.EditPrice, readOnly);
        Assert.DoesNotContain("platform.subscription.view", readOnly);
        var write = AccessRules.Support(catalog, canWrite: true);
        Assert.Contains("pu.orders.post", write);
        Assert.DoesNotContain("platform.subscription.view", write);
    }

    // ----------------------------------------------------------------------------------------------------------------------------
    // Role limits: the most permissive of the roles that set one.
    // ----------------------------------------------------------------------------------------------------------------------------

    [Fact]
    public void Limits_take_the_most_permissive_role_and_bind_only_when_a_role_sets_them()
    {
        var rep = Role(SystemRoles.SalesRep, [], limits: new() { [RoleLimitKinds.Discount] = 5m });
        var keeper = Role(SystemRoles.Storekeeper, []);
        var supervisor = Role(null, [], limits: new() { [RoleLimitKinds.Discount] = 12.5m, [RoleLimitKinds.Approval] = 50_000m });
        var finance = Role(SystemRoles.FinanceManager, [], limits: new() { [RoleLimitKinds.Approval] = null });

        // A role that sets nothing does not widen a limit another role sets.
        Assert.Equal(new UserLimits(5m, null, null), AccessRules.Limits(User(rep, keeper), AllModules));
        Assert.Equal(new UserLimits(12.5m, 50_000m, null), AccessRules.Limits(User(rep, supervisor), AllModules));
        // An explicitly unlimited role wins.
        Assert.Equal(new UserLimits(12.5m, null, null), AccessRules.Limits(User(supervisor, finance), AllModules));
        // "Everything" roles are unlimited.
        Assert.Equal(UserLimits.Unlimited, AccessRules.Limits(User(rep, Role(SystemRoles.GeneralManager, [], grantsAll: true)), AllModules));

        var limits = new UserLimits(5m, 50_000m, 1_000m);
        Assert.True(limits.AllowsDiscount(5m));
        Assert.False(limits.AllowsDiscount(5.01m));
        Assert.True(limits.AllowsApproval(50_000m));
        Assert.False(limits.AllowsApproval(50_000.01m));
        Assert.False(limits.AllowsCashPayout(1_000.5m));
        Assert.True(UserLimits.Unlimited.AllowsCashPayout(decimal.MaxValue));
    }

    // ----------------------------------------------------------------------------------------------------------------------------
    // Segregation of duties.
    // ----------------------------------------------------------------------------------------------------------------------------

    [Fact]
    public void A_conflict_rule_warns_when_both_permissions_are_held_and_stays_dormant_until_its_keys_exist()
    {
        var withOrders = Catalog();
        var withoutOrders = new PermissionCatalog(withOrders.Resources.Where(r => r.Key != "pu.orders"), withOrders.Sensitive);
        var rule = new RoleConflictRule { PermissionA = "pu.orders.create", PermissionB = "tr.payments.post", NameAr = "تعارض", NameEn = "Conflict" };
        var both = new HashSet<string> { "pu.orders.create", "tr.payments.post" };

        Assert.Equal(rule.Id, Assert.Single(AccessRules.Conflicts([rule], both, withOrders)).RuleId);
        Assert.Empty(AccessRules.Conflicts([rule], new HashSet<string> { "pu.orders.create" }, withOrders));
        Assert.Empty(AccessRules.Conflicts([rule], both, withoutOrders)); // P11 not installed: dormant
        rule.IsActive = false;
        Assert.Empty(AccessRules.Conflicts([rule], both, withOrders));
    }

    // ----------------------------------------------------------------------------------------------------------------------------
    // Temporary delegation (P3).
    // ----------------------------------------------------------------------------------------------------------------------------

    [Fact]
    public void A_delegation_is_active_only_in_its_period_until_revoked_and_for_its_document_type()
    {
        var start = new DateTimeOffset(2026, 12, 1, 8, 0, 0, TimeSpan.Zero);
        var delegation = new ApprovalDelegation { StartsAt = start, EndsAt = start.AddDays(7), DocumentTypeKey = "tr.payment" };
        Assert.False(delegation.IsActiveAt(start.AddMinutes(-1)));
        Assert.True(delegation.IsActiveAt(start));
        Assert.True(delegation.IsActiveAt(start.AddDays(7).AddTicks(-1)));
        Assert.False(delegation.IsActiveAt(start.AddDays(7))); // ends by itself
        Assert.True(delegation.Covers("tr.payment"));
        Assert.False(delegation.Covers("samples.request"));
        Assert.True(new ApprovalDelegation().Covers("anything"));
        delegation.RevokedAt = start.AddDays(1);
        Assert.False(delegation.IsActiveAt(start.AddDays(2)));
    }
}
