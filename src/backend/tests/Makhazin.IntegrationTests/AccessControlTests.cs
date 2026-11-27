using System.Text.Json;
using ClosedXML.Excel;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Identity;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.Modules.Platform.Application;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// The added scope of P1–P3 (SPEC §4.1, decision D18): the 12 core roles and the matrix, several roles with explicit denies, the
/// Account Owner, package and external roles, role limits enforced by approvals and the treasury, segregation of duties, the access
/// review and its audit trail, temporary delegation, field-level hiding of purchase price and margin, idle sign-out, trusted
/// devices, the platform team roles, and tenant isolation of the new tables.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class AccessControlTests(ApiHostFixture host)
{
    private const string Password = "Member12345";
    private const string Requests = "/api/documents/samples.request";
    private ApiFactory Factory => host.Factory;

    // ------------------------------------------------------------------------------------------------------------------------------
    // P2: the 12 core roles and the SPEC §4.1 matrix.
    // ------------------------------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task All_twelve_core_roles_are_seeded_with_the_default_grants_of_the_spec_matrix()
    {
        var tenant = await Factory.SignupAsync();
        var roles = (await tenant.Owner.GetAsync("/api/roles").OkJson()).EnumerateArray().Where(r => r.GetProperty("isSystem").GetBoolean())
            .ToDictionary(r => r.GetProperty("key").GetString()!);
        var resolver = Factory.Services.GetRequiredService<DefaultGrantResolver>();
        var catalog = Factory.Services.GetRequiredService<PermissionCatalog>();
        foreach (var key in SystemRoles.All)
        {
            var role = roles[key];
            var granted = Strings(role.GetProperty("permissions"));
            if (SystemRoles.GrantsAll(key))
            {
                Assert.True(role.GetProperty("grantsAll").GetBoolean(), key);
                Assert.Empty(granted);
                continue;
            }

            Assert.False(role.GetProperty("grantsAll").GetBoolean(), key);
            Assert.Equal(resolver.For(key).Order(), granted.Order());
            Assert.Empty(Strings(role.GetProperty("denies")));
            // Nobody but the Account Owner holds an owner-only permission.
            Assert.DoesNotContain(granted, catalog.IsOwnerOnly);
        }

        Assert.True(roles[SystemRoles.AccountOwner].GetProperty("isAccountOwner").GetBoolean());
        Assert.All(new[] { SystemRoles.AccountOwner, SystemRoles.GeneralManager, SystemRoles.BranchManager, SystemRoles.FinanceManager, SystemRoles.SalesManager },
            k => Assert.True(roles[k].GetProperty("requiresTwoFactor").GetBoolean(), k));

        string[] Of(string key) => Strings(roles[key].GetProperty("permissions"));

        // مراجع: reads every document, report and the audit log; never creates, edits, posts or approves.
        var auditor = Of(SystemRoles.Auditor);
        Assert.All(auditor, k => Assert.True(catalog.IsReadOnly(k), k));
        Assert.Contains("core.audit.view", auditor);
        Assert.Contains("identity.accessReview.view", auditor);
        Assert.Contains("gl.journals.view", auditor);
        Assert.Contains("inv.reports.export", auditor);
        Assert.Contains(Permissions.Sensitive.ViewCost, auditor);

        // The storekeeper, the sales rep and the cashier never see cost, purchase price or margin.
        foreach (var key in new[] { SystemRoles.Storekeeper, SystemRoles.SalesRep, SystemRoles.Cashier })
        {
            Assert.DoesNotContain(Permissions.Sensitive.ViewCost, Of(key));
            Assert.DoesNotContain(Permissions.Sensitive.ViewPurchasePrice, Of(key));
            Assert.DoesNotContain(Permissions.Sensitive.ViewMargin, Of(key));
        }

        // مسؤول مشتريات: "مايعملش دفع للموردين"; sees the vendors' dues.
        Assert.DoesNotContain("tr.payments.post", Of(SystemRoles.PurchasingOfficer));
        Assert.DoesNotContain("tr.payments.create", Of(SystemRoles.PurchasingOfficer));
        Assert.Contains("tr.payments.view", Of(SystemRoles.PurchasingOfficer));
        Assert.Contains("bp.ledger.view", Of(SystemRoles.PurchasingOfficer));
        // كاشير: no accounting or treasury screens.
        Assert.DoesNotContain(Of(SystemRoles.Cashier), k => k.StartsWith("tr.", StringComparison.Ordinal) || k.StartsWith("gl.", StringComparison.Ordinal));
        // محاسب: no period closing and no chart changes without a grant; executes journals and vouchers.
        Assert.DoesNotContain("gl.periods.edit", Of(SystemRoles.Accountant));
        Assert.DoesNotContain("gl.accounts.edit", Of(SystemRoles.Accountant));
        Assert.Contains("gl.journals.post", Of(SystemRoles.Accountant));
        Assert.Contains("tr.payments.post", Of(SystemRoles.Accountant));
        // أمين خزينة: the vouchers of their own box, its balance, not every box.
        Assert.Contains("tr.payments.post", Of(SystemRoles.Treasurer));
        Assert.Contains("tr.receipts.post", Of(SystemRoles.Treasurer));
        Assert.Contains("sensitive.viewTreasuryBalances", Of(SystemRoles.Treasurer));
        Assert.DoesNotContain("sensitive.allTreasuryAccounts", Of(SystemRoles.Treasurer));
        Assert.DoesNotContain("gl.journals.create", Of(SystemRoles.Treasurer));
        // مدير مالي: closes periods, posts into a closed period, approves payments; no user management.
        Assert.Contains("gl.periods.edit", Of(SystemRoles.FinanceManager));
        Assert.Contains(Permissions.Sensitive.PostClosedPeriod, Of(SystemRoles.FinanceManager));
        Assert.Contains("tr.payments.approve", Of(SystemRoles.FinanceManager));
        Assert.DoesNotContain("identity.users.create", Of(SystemRoles.FinanceManager));
        // مدير فرع: approves the branch's documents, sees its cash.
        Assert.Contains("samples.requests.approve", Of(SystemRoles.BranchManager));
        Assert.Contains("inv.transfers.approve", Of(SystemRoles.BranchManager));
        Assert.Contains("tr.payments.view", Of(SystemRoles.BranchManager));
        Assert.DoesNotContain("tr.payments.post", Of(SystemRoles.BranchManager));
        // مدير مبيعات: full on sales, sees the receivables.
        Assert.Contains("samples.requests.cancel", Of(SystemRoles.SalesManager));
        Assert.Contains("bp.ledger.view", Of(SystemRoles.SalesManager));
        Assert.DoesNotContain("tr.payments.view", Of(SystemRoles.SalesManager));

        // The General Manager holds everything except the account owner's own permissions; the owner holds those too.
        var (_, manager, _) = await InviteAsync(tenant, [Id(roles[SystemRoles.GeneralManager])]);
        var managerPermissions = Strings((await manager.GetAsync("/api/me").OkJson()).GetProperty("permissions"));
        Assert.Contains("identity.users.create", managerPermissions);
        Assert.DoesNotContain("platform.subscription.view", managerPermissions);
        Assert.DoesNotContain("platform.supportAccess.create", managerPermissions);
        Assert.DoesNotContain("identity.owners.edit", managerPermissions);
        var ownerPermissions = Strings((await tenant.Owner.GetAsync("/api/me").OkJson()).GetProperty("permissions"));
        Assert.Equal(catalog.AllKeys.Order(), ownerPermissions.Order());
    }

    [Fact]
    public async Task A_user_with_two_roles_gets_the_union_and_an_explicit_deny_removes_a_permission()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var company = (await owner.GetAsync("/api/companies").OkJson())[0].GetProperty("id").GetGuid();
        var a = await RoleAsync(tenant, "A", ["org.branches.view"]);
        var b = await RoleAsync(tenant, "B", ["org.companies.view", "org.branches.create"]);
        var (userId, user, _) = await InviteAsync(tenant, [a]);
        Assert.Equal(["org.branches.view"], await PermissionsAsync(user));

        // The roles endpoint replaces the user's roles: both now.
        var set = await owner.PutJson($"/api/users/{userId}/roles", new { roleIds = new[] { a, b } }).OkJson();
        Assert.Equal(2, set.GetProperty("roleIds").GetArrayLength());
        Assert.Empty(set.GetProperty("warnings").EnumerateArray());
        Assert.Equal(["org.branches.create", "org.branches.view", "org.companies.view"], await PermissionsAsync(user));
        await user.PostJson("/api/branches", new { companyId = company, code = "U1", nameAr = "فرع", nameEn = "Union" }).OkJson();

        // A third role that denies creating branches wins over B's allow, at once.
        var c = await RoleAsync(tenant, "C", ["org.companies.view"], denies: ["org.branches.create"]);
        Assert.Equal(["org.branches.create"], Strings((await owner.GetAsync($"/api/roles/{c}").OkJson()).GetProperty("denies")));
        var added = await owner.PostJson($"/api/users/{userId}/roles/{c}").OkJson();
        Assert.Equal(3, added.GetProperty("roleIds").GetArrayLength());
        Assert.Equal(["org.branches.view", "org.companies.view"], await PermissionsAsync(user));
        await user.PostJson("/api/branches", new { companyId = company, code = "U2", nameAr = "فرع", nameEn = "Denied" }).ExpectError(403, "PERMISSION_DENIED");
        Assert.Equal(3, (await owner.GetAsync($"/api/users/{userId}").OkJson()).GetProperty("roleIds").GetArrayLength());

        // Removing the denying role gives the permission back.
        await owner.DeleteAsync($"/api/users/{userId}/roles/{c}").OkJson();
        await user.PostJson("/api/branches", new { companyId = company, code = "U3", nameAr = "فرع", nameEn = "Allowed" }).OkJson();

        // A custom role can never hold an owner-only permission; a predefined role can be copied as a starting point.
        await owner.PostJson("/api/roles", new { nameAr = "فوترة", nameEn = "Billing", requiresTwoFactor = false, permissions = new[] { "platform.subscription.view" } })
            .ExpectError(400, IdentityErrorCodes.OwnerOnlyPermission);
        var roles = await RolesAsync(tenant);
        var accountant = await owner.GetAsync($"/api/roles/{roles[SystemRoles.Accountant]}").OkJson();
        var copy = await owner.PostJson($"/api/roles/{roles[SystemRoles.Accountant]}/copy", new { nameAr = "محاسب فرع", nameEn = "Branch accountant" }).OkJson();
        Assert.False(copy.GetProperty("isSystem").GetBoolean());
        Assert.True(copy.GetProperty("key").ValueKind == JsonValueKind.Null);
        Assert.Equal(Strings(accountant.GetProperty("permissions")), Strings(copy.GetProperty("permissions")));
        // A copy of the General Manager lists today's permissions explicitly, without the owner's.
        var gmCopy = await owner.PostJson($"/api/roles/{roles[SystemRoles.GeneralManager]}/copy", new { nameAr = "نائب المدير", nameEn = "Deputy" }).OkJson();
        Assert.False(gmCopy.GetProperty("grantsAll").GetBoolean());
        Assert.Contains("identity.users.create", Strings(gmCopy.GetProperty("permissions")));
        Assert.DoesNotContain("platform.subscription.view", Strings(gmCopy.GetProperty("permissions")));
    }

    [Fact]
    public async Task Giving_a_user_two_conflicting_roles_warns_and_the_seeded_purchasing_rule_is_live()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var rule = await owner.PostJson("/api/access/conflict-rules", new
        {
            permissionA = "tr.receipts.post", permissionB = "tr.payments.post", nameAr = "التحصيل والدفع", nameEn = "Collect and pay",
        }).OkJson();
        var collect = await RoleAsync(tenant, "Collector", ["tr.receipts.view", "tr.receipts.post"]);
        var pay = await RoleAsync(tenant, "Payer", ["tr.payments.view", "tr.payments.post"]);
        var (userId, _, _) = await InviteAsync(tenant, [collect]);

        // A warning, not a block: the roles are set.
        var result = await owner.PutJson($"/api/users/{userId}/roles", new { roleIds = new[] { collect, pay } }).OkJson();
        Assert.Equal(2, result.GetProperty("roleIds").GetArrayLength());
        Assert.Equal(Id(rule), Assert.Single(result.GetProperty("warnings").EnumerateArray()).GetProperty("ruleId").GetGuid());
        var single = await owner.PostJson($"/api/users/{userId}/roles/{collect}").OkJson();
        Assert.Single(single.GetProperty("warnings").EnumerateArray());

        // A role holding both, and an invitation with both roles, warn too.
        var both = await owner.PostJson("/api/roles", new
        {
            nameAr = "الكل", nameEn = "Both", requiresTwoFactor = false, permissions = new[] { "tr.receipts.post", "tr.payments.post" },
        }).OkJson();
        Assert.Single(both.GetProperty("warnings").EnumerateArray());
        var invitation = await owner.PostJson("/api/users/invitations", new { email = $"w-{Guid.NewGuid():N}@example.com", roleIds = new[] { collect, pay }, allBranches = true })
            .OkJson();
        Assert.Single(invitation.GetProperty("warnings").EnumerateArray());

        // The access review lists the conflict under the user.
        var review = await owner.GetAsync("/api/access/review").OkJson();
        var row = review.GetProperty("users").EnumerateArray().Single(u => u.GetProperty("userId").GetGuid() == userId);
        Assert.Equal("Collect and pay", Assert.Single(row.GetProperty("conflicts").EnumerateArray()).GetProperty("nameEn").GetString());

        // The seeded pair (creating a purchase order × paying the vendor) names P11's permission: live now that P11 registers it.
        var rules = (await owner.GetAsync("/api/access/conflict-rules").OkJson()).EnumerateArray().ToList();
        var seeded = rules.Single(r => r.GetProperty("key").GetString() == "purchase-order-vs-vendor-payment");
        Assert.Equal("pu.orders.create", seeded.GetProperty("permissionA").GetString());
        Assert.Equal("tr.payments.post", seeded.GetProperty("permissionB").GetString());
        Assert.False(seeded.GetProperty("isDormant").GetBoolean());
        Assert.Empty(Strings(seeded.GetProperty("unknownPermissions")));
        await owner.DeleteAsync($"/api/access/conflict-rules/{Id(seeded)}").ExpectError(409, "SYSTEM_RULE");
        await owner.PostJson("/api/access/conflict-rules", new { permissionA = "pu.orders.create", permissionB = "tr.payments.view", nameAr = "س", nameEn = "X" }).OkJson();
        await owner.PostJson("/api/access/conflict-rules", new { permissionA = "pu.nope.create", permissionB = "tr.payments.post", nameAr = "س", nameEn = "X" })
            .ExpectError(400, IdentityErrorCodes.UnknownPermission);

        // A rule switched off stops warning.
        await owner.PutJson($"/api/access/conflict-rules/{Id(rule)}", new
        {
            permissionA = "tr.receipts.post", permissionB = "tr.payments.post", nameAr = "التحصيل والدفع", nameEn = "Collect and pay", isActive = false,
        }).OkJson();
        Assert.Empty((await owner.PutJson($"/api/users/{userId}/roles", new { roleIds = new[] { collect, pay } }).OkJson()).GetProperty("warnings").EnumerateArray());
    }

    [Fact]
    public async Task The_access_review_lists_who_has_what_and_every_role_change_is_in_the_audit_log()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var company = (await owner.GetAsync("/api/companies").OkJson())[0].GetProperty("id").GetGuid();
        var alexandria = Id(await owner.PostJson("/api/branches", new { companyId = company, code = "ALX", nameAr = "الإسكندرية", nameEn = "Alexandria" }).OkJson());
        var reviewer = await RoleAsync(tenant, "Reviewer", ["org.branches.view", Permissions.Sensitive.ViewCost], denies: ["org.companies.view"],
            limits: [new { kind = "approval", amount = 5_000m }]);
        var (userId, _, email) = await InviteAsync(tenant, [reviewer], allBranches: false, branchIds: [alexandria]);

        var review = await owner.GetAsync("/api/access/review").OkJson();
        var users = review.GetProperty("users").EnumerateArray().ToList();
        Assert.Equal(2, users.Count);
        var ownerRow = users.Single(u => u.GetProperty("userId").GetGuid() == tenant.OwnerId);
        Assert.True(ownerRow.GetProperty("isOwner").GetBoolean());
        Assert.Equal(SystemRoles.AccountOwner, Assert.Single(ownerRow.GetProperty("roles").EnumerateArray()).GetProperty("key").GetString());
        Assert.Equal(Factory.Services.GetRequiredService<PermissionCatalog>().AllKeys.Count(), ownerRow.GetProperty("permissionCount").GetInt32());
        Assert.True(ownerRow.GetProperty("scope").GetProperty("allBranches").GetBoolean());
        var row = users.Single(u => u.GetProperty("userId").GetGuid() == userId);
        Assert.Equal(email, row.GetProperty("email").GetString());
        Assert.Equal("Reviewer", Assert.Single(row.GetProperty("roles").EnumerateArray()).GetProperty("nameEn").GetString());
        Assert.False(row.GetProperty("scope").GetProperty("allBranches").GetBoolean());
        Assert.Equal(["ALX"], Strings(row.GetProperty("scopeBranches")));
        Assert.Equal(["org.branches.view", Permissions.Sensitive.ViewCost], Strings(row.GetProperty("permissions")).Order().ToArray());
        Assert.Equal(["org.companies.view"], Strings(row.GetProperty("denied")));
        Assert.Equal([Permissions.Sensitive.ViewCost], Strings(row.GetProperty("sensitivePermissions")));
        Assert.Equal(5_000m, row.GetProperty("limits").GetProperty("approvalLimit").GetDecimal());
        Assert.Equal(JsonValueKind.Null, row.GetProperty("limits").GetProperty("cashPayoutLimit").ValueKind);
        Assert.Contains(review.GetProperty("rules").EnumerateArray(), r => r.GetProperty("key").GetString() == "purchase-order-vs-vendor-payment");

        // Excel and PDF, like other reports.
        var xlsx = await owner.GetAsync("/api/access/review/export?format=xlsx&lang=ar");
        await xlsx.EnsureOk();
        using (var workbook = new XLWorkbook(await xlsx.Content.ReadAsStreamAsync()))
        {
            var sheet = workbook.Worksheets.First();
            Assert.Equal("المستخدم", sheet.Cell(1, 1).GetString());
            Assert.Equal(3, sheet.RowsUsed().Count());
        }

        var pdf = await owner.GetAsync("/api/access/review/export?format=pdf&lang=en");
        Assert.StartsWith("%PDF", System.Text.Encoding.ASCII.GetString((await pdf.Content.ReadAsByteArrayAsync())[..4]));

        // The auditor reads the review and the audit log, and changes nothing.
        var roles = await RolesAsync(tenant);
        var (_, auditor, _) = await InviteAsync(tenant, [roles[SystemRoles.Auditor]]);
        await auditor.GetAsync("/api/access/review").OkJson();
        await auditor.GetAsync("/api/audit").OkJson();
        await auditor.PutJson($"/api/users/{userId}/roles", new { roleIds = Array.Empty<Guid>() }).ExpectError(403, "PERMISSION_DENIED");

        // Every change of roles, grants, limits and scope is in the audit log, readable.
        await owner.PutJson($"/api/users/{userId}/roles", new { roleIds = new[] { reviewer, roles[SystemRoles.Storekeeper] } }).OkJson();
        await owner.PutJson($"/api/roles/{reviewer}", new
        {
            nameAr = "Reviewer", nameEn = "Reviewer", requiresTwoFactor = false, permissions = new[] { "org.branches.view" }, denies = new[] { "org.companies.view" },
        }).OkJson();
        await owner.PutJson($"/api/roles/{reviewer}/limits", new { limits = new[] { new { kind = "approval", amount = (decimal?)7_500m } } }).OkJson();
        await owner.PutJson($"/api/users/{userId}/scope", new { allBranches = true, branchIds = Array.Empty<Guid>(), ownCustomersOnly = false }).OkJsonOrEmpty();

        var changed = Assert.Single(await AuditAsync(owner, "UserRolesChanged", userId.ToString()));
        Assert.Contains("[Reviewer] => [Reviewer, Storekeeper]", changed.GetProperty("summary").GetString());
        Assert.Contains("Reviewer", (await AuditAsync(owner, "RoleChanged", reviewer.ToString()))[0].GetProperty("summary").GetString());
        Assert.Contains("approval=7500", (await AuditAsync(owner, "RoleLimitsChanged", reviewer.ToString()))[0].GetProperty("summary").GetString());
        Assert.Contains("all branches", (await AuditAsync(owner, "UserScopeChanged", userId.ToString()))[0].GetProperty("summary").GetString());
        var rows = (await owner.GetAsync("/api/audit?entityType=RoleAssignment").OkJson()).GetProperty("items").EnumerateArray().ToList();
        Assert.Contains(rows, r => r.GetProperty("action").GetString() == "Created" && r.GetProperty("entityId").GetString()!.StartsWith(userId.ToString()));
        var grants = (await owner.GetAsync("/api/audit?entityType=RolePermission").OkJson()).GetProperty("items").EnumerateArray().ToList();
        Assert.Contains(grants, r => r.GetProperty("action").GetString() == "Deleted" && r.GetProperty("entityId").GetString()!.EndsWith(Permissions.Sensitive.ViewCost));
    }

    [Fact]
    public async Task Existing_tenants_get_an_account_owner_and_the_new_roles_at_start_up_without_losing_customised_grants()
    {
        var tenant = await Factory.SignupAsync();
        string[] added = [SystemRoles.AccountOwner, SystemRoles.BranchManager, SystemRoles.FinanceManager, SystemRoles.Treasurer, SystemRoles.SalesManager, SystemRoles.Auditor];
        Guid customRole;

        // The tenant as P2 left it: six roles, the owner holding the General Manager role, no default-grant history; the tenant also
        // customised its accountant role and added a role of its own. The owner flag is lost too, so the first user is found by date.
        await using (var scope = await Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(tenant.TenantId))
        {
            var access = scope.ServiceProvider.GetRequiredService<AccessDbContext>();
            var manager = await access.Roles.FirstAsync(r => r.Key == SystemRoles.GeneralManager);
            await access.RoleAssignments.Where(a => a.UserId == tenant.OwnerId).ExecuteDeleteAsync();
            access.RoleAssignments.Add(new RoleAssignment { UserId = tenant.OwnerId, RoleId = manager.Id });
            await access.SaveChangesAsync();
            await access.Roles.Where(r => added.Contains(r.Key)).ExecuteDeleteAsync();
            await access.KnownRoleGrants.ExecuteDeleteAsync();
            await access.Users.Where(u => u.UserId == tenant.OwnerId).ExecuteUpdateAsync(s => s.SetProperty(u => u.IsOwner, false));

            var accountant = await access.Roles.Include(r => r.Permissions).FirstAsync(r => r.Key == SystemRoles.Accountant);
            accountant.Permissions.RemoveAll(p => p.PermissionKey is "gl.journals.post" or "bp.ledger.create");
            accountant.Permissions.Add(new RolePermission { RoleId = accountant.Id, PermissionKey = "org.branches.view" });
            // A deny of a permission that is (now) one of the role's defaults: the upgrade must keep the deny, not grant it again.
            if (accountant.Permissions.FirstOrDefault(p => p.PermissionKey == "org.companies.view") is { } companies)
            {
                companies.IsDenied = true;
            }
            else
            {
                accountant.Permissions.Add(new RolePermission { RoleId = accountant.Id, PermissionKey = "org.companies.view", IsDenied = true });
            }

            var custom = new Role { NameAr = "مخصص", NameEn = "Custom" };
            custom.Permissions.Add(new RolePermission { RoleId = custom.Id, PermissionKey = "org.branches.view" });
            access.Roles.Add(custom);
            customRole = custom.Id;
            await access.SaveChangesAsync();
        }

        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var identity = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
            await identity.Memberships.Where(m => m.TenantId == tenant.TenantId).ExecuteUpdateAsync(s => s.SetProperty(m => m.IsOwner, false));
        }

        // Start-up upgrade (twice: it is idempotent).
        for (var run = 0; run < 2; run++)
        {
            await using var scope = Factory.Services.CreateAsyncScope();
            await scope.ServiceProvider.GetRequiredService<TenantProvisioner>().UpgradeAsync(tenant.TenantId, CancellationToken.None);
        }

        var owner = tenant.Owner;
        var roles = (await owner.GetAsync("/api/roles").OkJson()).EnumerateArray().ToList();
        Assert.Equal(SystemRoles.All.Order(), roles.Where(r => r.GetProperty("isSystem").GetBoolean() && SystemRoles.All.Contains(r.GetProperty("key").GetString()))
            .Select(r => r.GetProperty("key").GetString()!).Order());
        var byKey = roles.Where(r => r.GetProperty("key").ValueKind == JsonValueKind.String).ToDictionary(r => r.GetProperty("key").GetString()!);

        // The first user is the Account Owner, keeps the General Manager role, and holds the owner's permissions again.
        var me = await owner.GetAsync("/api/me").OkJson();
        Assert.True(me.GetProperty("tenant").GetProperty("isOwner").GetBoolean());
        Assert.Equal([SystemRoles.AccountOwner, SystemRoles.GeneralManager],
            me.GetProperty("roles").EnumerateArray().Select(r => r.GetProperty("key").GetString()!).Order().ToArray());
        await owner.GetAsync("/api/subscription").OkJson();
        Assert.Equal(1, byKey[SystemRoles.AccountOwner].GetProperty("memberCount").GetInt32());
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            Assert.True(await scope.ServiceProvider.GetRequiredService<ITenantMemberships>().IsOwnerAsync(tenant.TenantId, tenant.OwnerId));
        }

        // The customised accountant and the custom role are untouched; the new roles arrive with their defaults.
        var accountantGrants = Strings(byKey[SystemRoles.Accountant].GetProperty("permissions"));
        Assert.DoesNotContain("gl.journals.post", accountantGrants);
        Assert.DoesNotContain("bp.ledger.create", accountantGrants);
        Assert.Contains("org.branches.view", accountantGrants);
        Assert.Equal(["org.companies.view"], Strings(byKey[SystemRoles.Accountant].GetProperty("denies")));
        Assert.Equal(["org.branches.view"], Strings(roles.Single(r => Id(r) == customRole).GetProperty("permissions")));
        var resolver = Factory.Services.GetRequiredService<DefaultGrantResolver>();
        Assert.Equal(resolver.For(SystemRoles.Treasurer).Order(), Strings(byKey[SystemRoles.Treasurer].GetProperty("permissions")).Order());
        Assert.Equal(resolver.For(SystemRoles.Auditor).Order(), Strings(byKey[SystemRoles.Auditor].GetProperty("permissions")).Order());

        // "Reset to defaults" gives a predefined role the matrix again.
        var reset = await owner.PostJson($"/api/roles/{Id(byKey[SystemRoles.Accountant])}/reset-defaults").OkJson();
        Assert.Equal(resolver.For(SystemRoles.Accountant).Order(), Strings(reset.GetProperty("permissions")).Order());
        Assert.Empty(Strings(reset.GetProperty("denies")));
    }

    [Fact]
    public async Task The_last_account_owner_cannot_be_removed_demoted_or_disabled_and_only_owners_manage_owners()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var roles = await RolesAsync(tenant);
        var (managerId, manager, _) = await InviteAsync(tenant, [roles[SystemRoles.GeneralManager]]);

        // The General Manager: everything but the subscription and support access; cannot touch the owners.
        await manager.GetAsync("/api/subscription").ExpectError(403, "PERMISSION_DENIED");
        await manager.PostJson("/api/subscription/support-access", new { hours = 2 }).ExpectError(403, "PERMISSION_DENIED");
        await manager.PutJson($"/api/users/{managerId}/roles", new { roleIds = new[] { roles[SystemRoles.GeneralManager], roles[SystemRoles.AccountOwner] } })
            .ExpectError(409, IdentityErrorCodes.OwnerProtected);
        await manager.PostJson($"/api/users/{tenant.OwnerId}/disable").ExpectError(409, IdentityErrorCodes.OwnerProtected);
        await manager.PutJson($"/api/users/{tenant.OwnerId}/roles", new { roleIds = new[] { roles[SystemRoles.AccountOwner], roles[SystemRoles.Cashier] } })
            .ExpectError(409, IdentityErrorCodes.OwnerProtected);

        // The only owner keeps the role and cannot disable themselves.
        await owner.DeleteAsync($"/api/users/{tenant.OwnerId}/roles/{roles[SystemRoles.AccountOwner]}").ExpectError(409, IdentityErrorCodes.LastAccountOwner);
        await owner.PutJson($"/api/users/{tenant.OwnerId}/roles", new { roleIds = new[] { roles[SystemRoles.GeneralManager] } })
            .ExpectError(409, IdentityErrorCodes.LastAccountOwner);
        await owner.PostJson($"/api/users/{tenant.OwnerId}/disable").ExpectError(409, IdentityErrorCodes.OwnerProtected);
        // Keeping the role, the only owner may change their other roles.
        await owner.PutJson($"/api/users/{tenant.OwnerId}/roles", new { roleIds = new[] { roles[SystemRoles.AccountOwner], roles[SystemRoles.GeneralManager] } }).OkJson();

        // A second account owner: then the first may step down (keeping the General Manager role).
        await owner.PostJson($"/api/users/{managerId}/roles/{roles[SystemRoles.AccountOwner]}").OkJson();
        Assert.True((await owner.GetAsync($"/api/users/{managerId}").OkJson()).GetProperty("isOwner").GetBoolean());
        await manager.GetAsync("/api/subscription").OkJson();
        await owner.PutJson($"/api/users/{tenant.OwnerId}/roles", new { roleIds = new[] { roles[SystemRoles.AccountOwner], roles[SystemRoles.GeneralManager] } }).OkJson();
        await owner.DeleteAsync($"/api/users/{tenant.OwnerId}/roles/{roles[SystemRoles.AccountOwner]}").OkJson();
        Assert.False((await owner.GetAsync("/api/me").OkJson()).GetProperty("tenant").GetProperty("isOwner").GetBoolean());
        await owner.GetAsync("/api/subscription").ExpectError(403, "PERMISSION_DENIED");

        // Now the second owner is the last one.
        await manager.DeleteAsync($"/api/users/{managerId}/roles/{roles[SystemRoles.AccountOwner]}").ExpectError(409, IdentityErrorCodes.LastAccountOwner);
        await owner.PostJson($"/api/users/{managerId}/disable").ExpectError(409, IdentityErrorCodes.OwnerProtected);
        await using var scope = await Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(tenant.TenantId);
        Assert.Equal(managerId, await scope.ServiceProvider.GetRequiredService<ITenantUserDirectory>().OwnerIdAsync());
    }

    [Fact]
    public async Task Package_roles_follow_their_module_and_external_roles_take_no_seat()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var roles = await RolesAsync(tenant);
        var (_, clerk, _) = await InviteAsync(tenant, [roles[TestRoles.Package]]);
        Assert.Equal(["samples.requests.create", "samples.requests.view"], await PermissionsAsync(clerk));

        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var platform = scope.ServiceProvider.GetRequiredService<Makhazin.Modules.Platform.Infrastructure.PlatformDbContext>();
            var standard = await platform.Plans.FirstAsync(p => p.Key == "standard");
            await platform.Subscriptions.Where(s => s.TenantId == tenant.TenantId).ExecuteUpdateAsync(s => s.SetProperty(x => x.PlanId, standard.Id));
            scope.ServiceProvider.GetRequiredService<Makhazin.Modules.Platform.Contracts.IFeatureCache>().Invalidate(tenant.TenantId);
        }

        // Samples off: the package role disappears, adds nothing, and cannot be given.
        Assert.DoesNotContain((await owner.GetAsync("/api/roles").OkJson()).EnumerateArray(), r => r.GetProperty("key").GetString() == TestRoles.Package);
        Assert.Empty(await PermissionsAsync(clerk));
        await owner.PostJson("/api/users/invitations", new { email = $"p-{Guid.NewGuid():N}@example.com", roleIds = new[] { roles[TestRoles.Package] }, allBranches = true })
            .ExpectError(400, IdentityErrorCodes.RoleModuleDisabled);

        // External roles do not count as plan users: with the limit reached, a portal user still joins.
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var platform = scope.ServiceProvider.GetRequiredService<Makhazin.Modules.Platform.Infrastructure.PlatformDbContext>();
            await platform.Subscriptions.Where(s => s.TenantId == tenant.TenantId).ExecuteUpdateAsync(s => s.SetProperty(x => x.UserLimitOverride, 2));
        }

        await owner.PostJson("/api/users/invitations", new { email = $"m-{Guid.NewGuid():N}@example.com", roleIds = Array.Empty<Guid>(), allBranches = true })
            .ExpectError(409, IdentityErrorCodes.UserLimitReached);
        var (portalId, portal, _) = await InviteAsync(tenant, [roles[TestRoles.External]]);
        var member = await owner.GetAsync($"/api/users/{portalId}").OkJson();
        Assert.Equal("External", member.GetProperty("kind").GetString());
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            Assert.Equal(2, await scope.ServiceProvider.GetRequiredService<ITenantMemberships>().CountBillableAsync(tenant.TenantId));
        }

        // Giving the portal user an internal role makes them a member again, and needs a seat.
        await owner.PutJson($"/api/users/{portalId}/roles", new { roleIds = new[] { roles[SystemRoles.Cashier] } }).ExpectError(409, IdentityErrorCodes.UserLimitReached);
        Assert.Equal(["samples.requests.view"], await PermissionsAsync(portal));
    }

    // ------------------------------------------------------------------------------------------------------------------------------
    // P3: approval limits, the creator rule and temporary delegation.
    // ------------------------------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task Approval_limits_cap_what_an_approver_approves_and_send_larger_amounts_to_a_higher_approver()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var approvers = await RoleAsync(tenant, "Approvers", ["samples.requests.view", "samples.requests.approve"]);
        var small = await RoleAsync(tenant, "Up to 1000", [], limits: [new { kind = "approval", amount = 1_000m }]);
        var large = await RoleAsync(tenant, "Up to 10000", [], limits: [new { kind = "approval", amount = 10_000m }]);
        var (firstId, first, _) = await InviteAsync(tenant, [approvers, small]);
        var (_, second, _) = await InviteAsync(tenant, [approvers, large]);
        Assert.Equal(1_000m, (await first.GetAsync("/api/me").OkJson()).GetProperty("limits").GetProperty("approvalLimit").GetDecimal());
        await RuleAsync(owner, new { order = 1, approverRoleId = approvers });

        // Within the first approver's limit.
        var within = await SubmitAsync(tenant, 500m);
        Assert.Equal("Approved", (await first.PostJson($"{Requests}/{within}/approve", new { comment = "ok" }).OkJson()).GetProperty("status").GetString());

        // Above the first approver's limit, within the second's: the first may not approve (they may still see it), the second does.
        var middle = await SubmitAsync(tenant, 5_000m);
        var item = (await first.GetAsync("/api/approvals/inbox").OkJson()).EnumerateArray().Single(i => i.GetProperty("documentId").GetGuid() == middle);
        Assert.False(item.GetProperty("canApprove").GetBoolean());
        var refused = await first.PostJson($"{Requests}/{middle}/approve", new { comment = "too much" });
        Assert.Equal(1_000m, (await refused.Json()).GetProperty("details").GetProperty("limit").GetDecimal());
        await Task.FromResult(refused).ExpectError(403, "APPROVAL_LIMIT_EXCEEDED");
        Assert.Equal("Approved", (await second.PostJson($"{Requests}/{middle}/approve", new { comment = "fine" }).OkJson()).GetProperty("status").GetString());

        // Above every approver's limit: the step goes to a higher approver (the account owner) as soon as it is submitted.
        var above = await SubmitAsync(tenant, 50_000m);
        var request = (await owner.GetAsync($"{Requests}/{above}/approvals").OkJson())[0];
        var step = request.GetProperty("steps")[0];
        Assert.Equal(tenant.OwnerId, step.GetProperty("assignedUserId").GetGuid());
        Assert.Equal("approval-limit", step.GetProperty("escalationReason").GetString());
        Assert.Equal(50_000m, request.GetProperty("amountBase").GetDecimal());
        await second.PostJson($"{Requests}/{above}/approve", new { comment = "x" }).ExpectError(403, "NOT_AN_APPROVER");
        Assert.DoesNotContain((await second.GetAsync("/api/approvals/inbox").OkJson()).EnumerateArray(), i => i.GetProperty("documentId").GetGuid() == above);
        Assert.Equal("Approved", (await owner.PostJson($"{Requests}/{above}/approve", new { comment = "owner" }).OkJson()).GetProperty("status").GetString());

        // Rejecting stays open to an approver below the amount.
        var rejected = await SubmitAsync(tenant, 5_000m);
        Assert.Equal("Draft", (await first.PostJson($"{Requests}/{rejected}/reject", new { reason = "No" }).OkJson()).GetProperty("status").GetString());
        Assert.NotEqual(Guid.Empty, firstId);
    }

    [Fact]
    public async Task The_creator_of_a_document_cannot_approve_it_above_the_set_amount()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        await owner.PutJson("/api/approval-settings", new { creatorApprovalLimit = 1_000m }).OkJson();
        Assert.Equal(1_000m, (await owner.GetAsync("/api/approval-settings").OkJson()).GetProperty("creatorApprovalLimit").GetDecimal());
        await RuleAsync(owner, new { order = 1, approverUserId = tenant.OwnerId });

        var small = await SubmitAsync(tenant, 800m);
        await owner.PostJson($"{Requests}/{small}/approve", new { comment = "mine, small" }).OkJson();

        var large = await SubmitAsync(tenant, 5_000m);
        var request = (await owner.GetAsync($"{Requests}/{large}/approvals").OkJson())[0];
        Assert.True(request.GetProperty("canDecide").GetBoolean());
        Assert.False(request.GetProperty("canApprove").GetBoolean());
        await owner.PostJson($"{Requests}/{large}/approve", new { comment = "mine, large" }).ExpectError(403, "CREATOR_CANNOT_APPROVE");

        // Another approver decides it.
        var roles = await RolesAsync(tenant);
        var (managerId, manager, _) = await InviteAsync(tenant, [roles[SystemRoles.GeneralManager]]);
        await owner.PostJson($"/api/approvals/{Id(request)}/reassign", new { userId = managerId }).OkJsonOrEmpty();
        Assert.Equal("Approved", (await manager.PostJson($"{Requests}/{large}/approve", new { comment = "checked" }).OkJson()).GetProperty("status").GetString());

        // Switched off, the creator approves again.
        await owner.PutJson("/api/approval-settings", new { creatorApprovalLimit = (decimal?)null }).OkJson();
        var again = await SubmitAsync(tenant, 5_000m);
        await owner.PostJson($"{Requests}/{again}/approve", new { comment = "rule off" }).OkJson();
        Assert.Contains((await owner.GetAsync("/api/audit?action=ApprovalSettingsChanged").OkJson()).GetProperty("items").EnumerateArray(),
            e => e.GetProperty("summary").GetString()!.Contains("1000 => off"));
    }

    [Fact]
    public async Task A_delegate_approves_on_behalf_of_the_approver_while_the_delegation_lasts_and_email_links_keep_working()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var approverRole = await RoleAsync(tenant, "Approver", ["samples.requests.view", "samples.requests.approve"]);
        // The delegate cannot approve requests by themselves; their own approval limit still applies when they stand in.
        var delegateRole = await RoleAsync(tenant, "Delegate", ["samples.requests.view"], limits: [new { kind = "approval", amount = 1_000m }]);
        var (approverId, approver, _) = await InviteAsync(tenant, [approverRole]);
        var (delegateId, stand, delegateEmail) = await InviteAsync(tenant, [delegateRole]);
        await RuleAsync(owner, new { order = 1, approverUserId = approverId });

        // A request waiting before the delegation starts.
        var waiting = await SubmitAsync(tenant, 500m);
        await stand.PostJson($"{Requests}/{waiting}/approve", new { comment = "early" }).ExpectError(403, "PERMISSION_DENIED");

        // The approver hands their approvals over for two days: the delegate is told about the waiting request, by email with a link.
        var delegation = await approver.PostJson("/api/approvals/delegations", new
        {
            toUserId = delegateId, endsAt = DateTimeOffset.UtcNow.AddDays(2), reason = "Annual leave",
        }).OkJson();
        Assert.True(delegation.GetProperty("isActive").GetBoolean());
        Assert.Equal(approverId, delegation.GetProperty("fromUserId").GetGuid());
        var inbox = (await stand.GetAsync("/api/approvals/inbox").OkJson()).EnumerateArray().Single(i => i.GetProperty("documentId").GetGuid() == waiting);
        Assert.Equal(approverId, inbox.GetProperty("onBehalfOfUserId").GetGuid());
        var token = TestApi.LinkToken(Factory.Emails.Last(delegateEmail), "/approve/");
        using (var anonymous = Factory.CreateClient())
        {
            var decided = await anonymous.PostJson($"/api/approvals/email/{Uri.EscapeDataString(token)}", new { approve = true, comment = "while you are away" }).OkJson();
            Assert.Equal("Approved", decided.GetProperty("status").GetString());
        }

        var step = (await owner.GetAsync($"{Requests}/{waiting}/approvals").OkJson())[0].GetProperty("steps")[0];
        Assert.Equal(delegateId, step.GetProperty("decidedBy").GetGuid());
        Assert.Equal(approverId, step.GetProperty("onBehalfOfUserId").GetGuid());
        Assert.Equal("email", step.GetProperty("channel").GetString());
        var timeline = await owner.GetAsync($"/api/timeline/samples.request/{waiting}").OkJson();
        Assert.Contains(timeline.EnumerateArray(), e => e.GetProperty("kind").GetString() == "Approval"
                                                         && e.GetProperty("data").GetString()!.Contains(approverId.ToString()));

        // A new request during the delegation, above the delegate's own limit: the delegate may not approve it, the approver still may.
        var large = await SubmitAsync(tenant, 5_000m);
        await stand.PostJson($"{Requests}/{large}/approve", new { comment = "big" }).ExpectError(403, "APPROVAL_LIMIT_EXCEEDED");
        await approver.PostJson($"{Requests}/{large}/approve", new { comment = "back" }).OkJson();

        // The delegation ends by itself.
        await using (var scope = await Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(tenant.TenantId))
        {
            await scope.ServiceProvider.GetRequiredService<CoreDbContext>().ApprovalDelegations.Where(d => d.Id == Id(delegation))
                .ExecuteUpdateAsync(s => s.SetProperty(d => d.EndsAt, DateTimeOffset.UtcNow.AddMinutes(-1)));
        }

        var after = await SubmitAsync(tenant, 500m);
        Assert.DoesNotContain((await stand.GetAsync("/api/approvals/inbox").OkJson()).EnumerateArray(), i => i.GetProperty("documentId").GetGuid() == after);
        await stand.PostJson($"{Requests}/{after}/approve", new { comment = "expired" }).ExpectError(403, "PERMISSION_DENIED");
        Assert.False(Assert.Single((await approver.GetAsync("/api/approvals/delegations").OkJson()).EnumerateArray()).GetProperty("isActive").GetBoolean());
        Assert.Contains((await owner.GetAsync("/api/audit?action=ApprovalsDelegated").OkJson()).GetProperty("items").EnumerateArray(),
            e => e.GetProperty("entityId").GetString() == Id(delegation).ToString());

        // Delegating someone else's approvals needs the approval rules; nobody delegates to themselves.
        await stand.PostJson("/api/approvals/delegations", new { fromUserId = approverId, toUserId = delegateId, endsAt = DateTimeOffset.UtcNow.AddDays(1) })
            .ExpectError(403, "PERMISSION_DENIED");
        await approver.PostJson("/api/approvals/delegations", new { toUserId = approverId, endsAt = DateTimeOffset.UtcNow.AddDays(1) })
            .ExpectError(400, "VALIDATION_FAILED");
    }

    // ------------------------------------------------------------------------------------------------------------------------------
    // P7 enforcement: the role's cash payout limit.
    // ------------------------------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_cash_payout_is_capped_by_the_lower_of_the_role_limit_and_the_box_limit()
    {
        var tr = await Tr.SetupAsync(Factory);
        await tr.FundBoxAsync(5_000m, "2026-11-01");
        var tenant = tr.Bp.Tenant;
        var roles = await RolesAsync(tenant);
        var treasurerRole = roles[SystemRoles.Treasurer];
        await tenant.Owner.PutJson($"/api/roles/{treasurerRole}/limits", new { limits = new[] { new { kind = "cashPayout", amount = (decimal?)300m } } }).OkJson();
        var (treasurerId, treasurer, _) = await InviteAsync(tenant, [treasurerRole]);
        await tenant.Owner.PutJson($"/api/treasury/accounts/{tr.CashBox}/users", new
        {
            users = new[] { new { userId = treasurerId, isCustodian = true, canReceive = true, canPay = true, paymentLimit = 500m } },
        }).OkJson();

        async Task<HttpResponseMessage> PayAsync(decimal amount)
        {
            var id = (await treasurer.PostJson("/api/treasury/payments", new
            {
                documentDate = "2026-11-03", treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Account", amount, accountId = tr.Bp.Account("520209") } },
            }).OkJson()).GetProperty("id").GetGuid();
            return await treasurer.PostJson($"/api/documents/tr.payment/{id}/post");
        }

        // The role's limit (300) is lower than the box's (500).
        var byRole = await PayAsync(400m);
        Assert.Equal("role", (await byRole.Json()).GetProperty("details").GetProperty("source").GetString());
        await Task.FromResult(byRole).ExpectError(403, "TR_PAYMENT_LIMIT");
        await (await PayAsync(250m)).EnsureOk();

        // Without a role limit the box's own limit binds.
        await tenant.Owner.PutJson($"/api/roles/{treasurerRole}/limits", new { limits = Array.Empty<object>() }).OkJson();
        await (await PayAsync(450m)).EnsureOk();
        var byBox = await PayAsync(600m);
        Assert.Equal("account", (await byBox.Json()).GetProperty("details").GetProperty("source").GetString());
        await Task.FromResult(byBox).ExpectError(403, "TR_PAYMENT_LIMIT");
        Assert.Equal(JsonValueKind.Null, (await treasurer.GetAsync("/api/me").OkJson()).GetProperty("limits").GetProperty("cashPayoutLimit").ValueKind);
    }

    // ------------------------------------------------------------------------------------------------------------------------------
    // Field-level hiding: purchase price and margin, in screens, lists and exports.
    // ------------------------------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task Purchase_price_and_margin_are_hidden_in_responses_lists_and_exports_without_their_permission()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var branch = (await owner.GetAsync("/api/branches").OkJson())[0].GetProperty("id").GetGuid();
        var created = await owner.PostJson("/api/samples/requests", new
        {
            documentDate = "2026-11-22", branchId = branch, partnerName = "Margin check",
            lines = new[] { new { description = "Item", quantity = 2, unitPrice = 100m, discountPercent = 0, unitCost = 60m } },
        }).OkJson();
        var id = Id(created);
        Assert.Equal(80m, created.GetProperty("lines")[0].GetProperty("margin").GetDecimal());
        Assert.Equal(80m, created.GetProperty("totalMargin").GetDecimal());

        var viewerRole = await RoleAsync(tenant, "Viewer", ["samples.requests.view", "samples.requests.export"]);
        var (_, viewer, _) = await InviteAsync(tenant, [viewerRole]);
        var seen = await viewer.GetAsync($"/api/samples/requests/{id}").OkJson();
        Assert.False(seen.TryGetProperty("totalMargin", out _));
        Assert.False(seen.GetProperty("lines")[0].TryGetProperty("margin", out _));
        Assert.False(seen.GetProperty("lines")[0].TryGetProperty("unitCost", out _));
        var listed = await viewer.PostJson("/api/lists/samples.requests/query", new { }).OkJson();
        Assert.False(listed.GetProperty("items")[0].TryGetProperty("totalMargin", out _));
        Assert.True((await owner.PostJson("/api/lists/samples.requests/query", new { }).OkJson()).GetProperty("items")[0].TryGetProperty("totalMargin", out _));

        Assert.DoesNotContain("هامش الربح", await HeadersAsync(viewer, "/api/lists/samples.requests/export?format=xlsx&lang=ar", post: true));
        Assert.Contains("هامش الربح", await HeadersAsync(owner, "/api/lists/samples.requests/export?format=xlsx&lang=ar", post: true));
        // A computed report through the table exporter: sensitive columns leave the file.
        var viewerLines = await HeadersAsync(viewer, $"/api/samples/requests/{id}/lines/export?format=xlsx&lang=ar");
        Assert.DoesNotContain("التكلفة", viewerLines);
        Assert.DoesNotContain("هامش الربح", viewerLines);
        Assert.Contains("السعر", viewerLines);
        var ownerLines = await HeadersAsync(owner, $"/api/samples/requests/{id}/lines/export?format=xlsx&lang=ar");
        Assert.Contains("التكلفة", ownerLines);
        Assert.Contains("هامش الربح", ownerLines);

        // "View margin" shows the margin and still not the cost.
        await owner.PutJson($"/api/roles/{viewerRole}", new
        {
            nameAr = "Viewer", nameEn = "Viewer", requiresTwoFactor = false, permissions = new[] { "samples.requests.view", "samples.requests.export", Permissions.Sensitive.ViewMargin },
        }).OkJson();
        var withMargin = await viewer.GetAsync($"/api/samples/requests/{id}").OkJson();
        Assert.Equal(80m, withMargin.GetProperty("totalMargin").GetDecimal());
        Assert.False(withMargin.GetProperty("lines")[0].TryGetProperty("unitCost", out _));
        var marginLines = await HeadersAsync(viewer, $"/api/samples/requests/{id}/lines/export?format=xlsx&lang=ar");
        Assert.Contains("هامش الربح", marginLines);
        Assert.DoesNotContain("التكلفة", marginLines);

        // The vendor's last purchase price (P9) follows "view purchase price", not "view cost".
        var inv = await Inv.SetupAsync(Factory);
        var item = await inv.ItemAsync("PP-1", "صنف السعر");
        var vendor = await inv.Bp.PartnerAsync("مورد السعر", "Vendor");
        await inv.Owner.PutJson($"/api/inventory/items/{item}/vendors", new { vendors = new[] { new { partnerId = vendor, lastPurchasePrice = 7.25m, lastPurchaseCurrency = "EGP" } } })
            .OkJson();
        async Task<Guid> InvRoleAsync(string name, string[] permissions) =>
            Id(await inv.Owner.PostJson("/api/roles", new { nameAr = name, nameEn = name, requiresTwoFactor = false, permissions }).OkJson());
        using var costOnly = await inv.InviteAsync(await InvRoleAsync("Cost only", ["inv.items.view", "inv.items.edit", Permissions.Sensitive.ViewCost]), new { allBranches = true });
        using var buyer = await inv.InviteAsync(await InvRoleAsync("Buyer", ["inv.items.view", Permissions.Sensitive.ViewPurchasePrice]), new { allBranches = true });
        Assert.False((await costOnly.GetAsync($"/api/inventory/items/{item}/vendors").OkJson())[0].TryGetProperty("lastPurchasePrice", out _));
        Assert.Equal(7.25m, (await buyer.GetAsync($"/api/inventory/items/{item}/vendors").OkJson())[0].GetProperty("lastPurchasePrice").GetDecimal());
        // Nor can someone who cannot see it overwrite it.
        await costOnly.PutJson($"/api/inventory/items/{item}/vendors", new { vendors = new[] { new { partnerId = vendor, lastPurchasePrice = 1m } } }).OkJson();
        Assert.Equal(7.25m, (await buyer.GetAsync($"/api/inventory/items/{item}/vendors").OkJson())[0].GetProperty("lastPurchasePrice").GetDecimal());
    }

    // ------------------------------------------------------------------------------------------------------------------------------
    // Sessions: idle sign-out and trusted devices.
    // ------------------------------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task An_idle_session_cannot_be_refreshed_after_the_tenants_idle_period()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        await owner.PutJson("/api/access/settings", new { idleTimeoutMinutes = 2 }).ExpectError(400, "VALIDATION_FAILED");
        Assert.Equal(15, (await owner.PutJson("/api/access/settings", new { idleTimeoutMinutes = 15 }).OkJson()).GetProperty("idleTimeoutMinutes").GetInt32());
        Assert.Equal(15, (await owner.GetAsync("/api/me").OkJson()).GetProperty("security").GetProperty("idleTimeoutMinutes").GetInt32());

        using var anonymous = Factory.CreateClient();
        var login = await anonymous.PostJson("/api/auth/login", new { login = tenant.OwnerEmail, password = tenant.OwnerPassword }).OkJson();
        var tokens = login.GetProperty("tokens");
        var active = await anonymous.PostJson("/api/auth/refresh", new { refreshToken = tokens.GetProperty("refreshToken").GetString() }).OkJson();
        using var session = Factory.ClientWithToken(active.GetProperty("accessToken").GetString()!);
        await session.GetAsync("/api/me").OkJson();

        // Twenty idle minutes later the session is over: the refresh is refused and the session ends.
        await AgeSessionAsync(active.GetProperty("refreshToken").GetString()!, TimeSpan.FromMinutes(20));
        await anonymous.PostJson("/api/auth/refresh", new { refreshToken = active.GetProperty("refreshToken").GetString() }).ExpectError(401, IdentityErrorCodes.SessionIdle);
        await session.GetAsync("/api/me").ExpectError(401, "UNAUTHORIZED");

        // Ten idle minutes are within the period; switched off, nothing is idle.
        var fresh = (await anonymous.PostJson("/api/auth/login", new { login = tenant.OwnerEmail, password = tenant.OwnerPassword }).OkJson()).GetProperty("tokens");
        await AgeSessionAsync(fresh.GetProperty("refreshToken").GetString()!, TimeSpan.FromMinutes(10));
        var renewed = await anonymous.PostJson("/api/auth/refresh", new { refreshToken = fresh.GetProperty("refreshToken").GetString() }).OkJson();
        await owner.PutJson("/api/access/settings", new { idleTimeoutMinutes = (int?)null }).OkJson();
        await AgeSessionAsync(renewed.GetProperty("refreshToken").GetString()!, TimeSpan.FromHours(5));
        await anonymous.PostJson("/api/auth/refresh", new { refreshToken = renewed.GetProperty("refreshToken").GetString() }).OkJson();
    }

    [Fact]
    public async Task A_cashier_held_to_trusted_devices_signs_in_and_refreshes_only_on_a_registered_device_of_their_branch()
    {
        var tenant = await Factory.SignupAsync();
        var owner = tenant.Owner;
        var company = (await owner.GetAsync("/api/companies").OkJson())[0].GetProperty("id").GetGuid();
        var main = (await owner.GetAsync("/api/branches").OkJson())[0].GetProperty("id").GetGuid();
        var other = Id(await owner.PostJson("/api/branches", new { companyId = company, code = "GIZ", nameAr = "الجيزة", nameEn = "Giza" }).OkJson());
        var roles = await RolesAsync(tenant);
        var cashier = await owner.GetAsync($"/api/roles/{roles[SystemRoles.Cashier]}").OkJson();
        await owner.PutJson($"/api/roles/{roles[SystemRoles.Cashier]}", new
        {
            nameAr = cashier.GetProperty("nameAr").GetString(), nameEn = cashier.GetProperty("nameEn").GetString(), requiresTwoFactor = false,
            permissions = Strings(cashier.GetProperty("permissions")), requiresTrustedDevice = true,
        }).OkJson();
        var (cashierId, _, email) = await InviteWithoutLoginAsync(tenant, [roles[SystemRoles.Cashier]], allBranches: false, branchIds: [main]);

        using var anonymous = Factory.CreateClient();
        Task<HttpResponseMessage> Login(string? deviceKey) => anonymous.PostJson("/api/auth/login", new { login = email, password = Password, tenant = tenant.Slug, deviceKey });
        await Login(null).ExpectError(403, IdentityErrorCodes.DeviceNotTrusted);
        await Login("not-a-device").ExpectError(403, IdentityErrorCodes.DeviceNotTrusted);

        // A manager registers the till; the device keeps its key.
        var till = await owner.PostJson("/api/devices", new { branchId = main, name = "Till 1" }).OkJson();
        var key = till.GetProperty("deviceKey").GetString()!;
        var tillId = Id(till.GetProperty("device"));
        var signedIn = (await Login(key).OkJson()).GetProperty("tokens");
        using var pos = Factory.ClientWithToken(signedIn.GetProperty("accessToken").GetString()!);
        Assert.Equal(tillId, (await pos.GetAsync("/api/me").OkJson()).GetProperty("security").GetProperty("trustedDeviceId").GetGuid());
        await using (var scope = await Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(tenant.TenantId, cashierId))
        {
            Assert.True(await scope.ServiceProvider.GetRequiredService<ITrustedDevices>().IsRestrictedAsync(cashierId));
        }

        // The refresh comes from the same device, or not at all.
        var refresh = signedIn.GetProperty("refreshToken").GetString();
        await anonymous.PostJson("/api/auth/refresh", new { refreshToken = refresh }).ExpectError(403, IdentityErrorCodes.DeviceNotTrusted);
        var rotated = await anonymous.PostJson("/api/auth/refresh", new { refreshToken = refresh, deviceKey = key }).OkJson();

        // A device of a branch outside the cashier's scope does not count.
        var giza = (await owner.PostJson("/api/devices", new { branchId = other, name = "Giza till" }).OkJson()).GetProperty("deviceKey").GetString();
        await Login(giza).ExpectError(403, IdentityErrorCodes.DeviceNotTrusted);

        // The user's own setting overrides the role.
        await owner.PutJson($"/api/users/{cashierId}/device-restriction", new { required = false }).OkJson();
        await Login(null).OkJson();
        await owner.PutJson($"/api/users/{cashierId}/device-restriction", new { required = (bool?)null }).OkJson();
        await Login(null).ExpectError(403, IdentityErrorCodes.DeviceNotTrusted);

        // Revoking the till ends its sessions and refuses its key.
        await owner.PostJson($"/api/devices/{tillId}/revoke").OkJsonOrEmpty();
        await pos.GetAsync("/api/me").ExpectError(401, "UNAUTHORIZED");
        await anonymous.PostJson("/api/auth/refresh", new { refreshToken = rotated.GetProperty("refreshToken").GetString(), deviceKey = key }).ExpectError(401, "SESSION_REVOKED");
        await Login(key).ExpectError(403, IdentityErrorCodes.DeviceNotTrusted);
        Assert.False((await owner.GetAsync("/api/devices").OkJson()).EnumerateArray().Single(d => Id(d) == tillId).GetProperty("isActive").GetBoolean());

        // The account owner is never held to a device.
        await owner.PutJson($"/api/users/{tenant.OwnerId}/device-restriction", new { required = true }).OkJson();
        await anonymous.PostJson("/api/auth/login", new { login = tenant.OwnerEmail, password = tenant.OwnerPassword }).OkJson();
    }

    // ------------------------------------------------------------------------------------------------------------------------------
    // P1: the platform team roles.
    // ------------------------------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task Each_platform_role_reaches_only_its_part_of_the_console_and_support_is_read_only_by_default()
    {
        var tenant = await Factory.SignupAsync();
        using var admin = await StaffAsync(Factory, PlatformRoles.Admin);
        using var support = await StaffAsync(Factory, PlatformRoles.Support);
        using var billing = await StaffAsync(Factory, PlatformRoles.Billing);
        using var partners = await StaffAsync(Factory, PlatformRoles.Partners);
        Assert.Equal([PlatformRoles.Support], Strings((await support.GetAsync("/api/me").OkJson()).GetProperty("user").GetProperty("platformRoles")));
        var subscription = new { planKey = "development", status = "Active", addOnModules = Array.Empty<string>() };

        // Support: finds the tenant, nothing of plans, subscriptions or suspension.
        await support.GetAsync($"/api/platform/tenants?q={tenant.Slug}").OkJson();
        await support.PutJson($"/api/platform/tenants/{tenant.TenantId}/subscription", subscription).ExpectError(403, "FORBIDDEN");
        await support.GetAsync("/api/platform/plans").ExpectError(403, "FORBIDDEN");
        await support.PostJson($"/api/platform/tenants/{tenant.TenantId}/suspend", new { reason = "x" }).ExpectError(403, "FORBIDDEN");

        // Finance and billing: subscriptions, but no way into tenant data.
        await billing.GetAsync($"/api/platform/tenants/{tenant.TenantId}").OkJson();
        await billing.PutJson($"/api/platform/tenants/{tenant.TenantId}/subscription", subscription).OkJsonOrEmpty();
        await billing.GetAsync("/api/platform/plans").OkJson();
        await billing.PostJson("/api/platform/plans", new { key = "x" }).ExpectError(403, "FORBIDDEN");
        await billing.PostJson($"/api/platform/tenants/{tenant.TenantId}/support-session").ExpectError(403, "FORBIDDEN");
        await billing.GetAsync("/api/platform/staff").ExpectError(403, "FORBIDDEN");

        // Partner manager: counts and subscription status only.
        await partners.GetAsync("/api/platform/tenants").ExpectError(403, "FORBIDDEN");
        await partners.GetAsync($"/api/platform/tenants/{tenant.TenantId}").ExpectError(403, "FORBIDDEN");
        var overview = await partners.GetAsync("/api/platform/partner-overview").OkJson();
        Assert.True(overview.GetProperty("total").GetInt32() >= 1);
        Assert.DoesNotContain(tenant.Slug, overview.GetRawText());
        Assert.All(overview.GetProperty("rows").EnumerateArray(), r => Assert.Equal(["planKey", "status", "tenants"], r.EnumerateObject().Select(p => p.Name).ToArray()));

        // Support enters only with the owner's consent; read-only unless the owner allowed changes.
        await support.PostJson($"/api/platform/tenants/{tenant.TenantId}/support-session").ExpectError(403, "NO_SUPPORT_ACCESS");
        var grant = await tenant.Owner.PostJson("/api/subscription/support-access", new { hours = 2, reason = "Setup help" }).OkJson();
        Assert.False(grant.GetProperty("allowChanges").GetBoolean());
        var readOnly = await support.PostJson($"/api/platform/tenants/{tenant.TenantId}/support-session").OkJson();
        using (var session = Factory.ClientWithToken(readOnly.GetProperty("accessToken").GetString()!))
        {
            var me = await session.GetAsync("/api/me").OkJson();
            Assert.True(me.GetProperty("isSupport").GetBoolean());
            Assert.False(me.GetProperty("security").GetProperty("supportCanWrite").GetBoolean());
            var catalog = Factory.Services.GetRequiredService<PermissionCatalog>();
            Assert.All(Strings(me.GetProperty("permissions")), k => Assert.True(catalog.IsReadOnly(k), k));
            await session.GetAsync("/api/companies").OkJson();
            var company = (await session.GetAsync("/api/companies").OkJson())[0].GetProperty("id").GetGuid();
            await session.PostJson("/api/branches", new { companyId = company, code = "S1", nameAr = "دعم", nameEn = "Support" }).ExpectError(403, "PERMISSION_DENIED");
            await session.GetAsync("/api/subscription").ExpectError(403, "PERMISSION_DENIED");
        }

        await tenant.Owner.DeleteAsync($"/api/subscription/support-access/{Id(grant)}").OkJsonOrEmpty();
        await tenant.Owner.PostJson("/api/subscription/support-access", new { hours = 1, reason = "Fix the setup", allowChanges = true }).OkJson();
        var write = await support.PostJson($"/api/platform/tenants/{tenant.TenantId}/support-session").OkJson();
        using (var session = Factory.ClientWithToken(write.GetProperty("accessToken").GetString()!))
        {
            var company = (await session.GetAsync("/api/companies").OkJson())[0].GetProperty("id").GetGuid();
            await session.PostJson("/api/branches", new { companyId = company, code = "S2", nameAr = "دعم", nameEn = "Support fix" }).OkJson();
            await session.GetAsync("/api/subscription").ExpectError(403, "PERMISSION_DENIED");
        }

        // The admin manages the staff accounts; a staff account with no role left loses the console.
        var created = await admin.PostJson("/api/platform/staff", new { email = $"staff-{Guid.NewGuid():N}@makhazin.test", displayName = "New Staff", roles = new[] { "billing" } })
            .OkJson();
        Assert.False(string.IsNullOrEmpty(created.GetProperty("temporaryPassword").GetString()));
        var staffId = created.GetProperty("staff").GetProperty("id").GetGuid();
        Assert.Equal(["partners", "support"], Strings((await admin.PutJson($"/api/platform/staff/{staffId}/roles", new { roles = new[] { "support", "partners" } }).OkJson())
            .GetProperty("roles")).Order().ToArray());
        await admin.PutJson($"/api/platform/staff/{staffId}/roles", new { roles = new[] { "owner" } }).ExpectError(400, "VALIDATION_FAILED");
        Assert.Contains((await admin.GetAsync("/api/platform/staff").OkJson()).EnumerateArray(), s => Id(s) == staffId);
        await tenant.Owner.GetAsync("/api/platform/partner-overview").ExpectError(403, "FORBIDDEN");
    }

    [Fact]
    public async Task Every_platform_account_must_set_up_two_factor_sign_in()
    {
        await using var strict = new ApiFactory(new Dictionary<string, string?> { ["Identity:EnforceTwoFactorForAdmins"] = "true" });
        using var anonymous = strict.CreateClient();
        foreach (var role in PlatformRoles.All)
        {
            var email = $"{role}-{Guid.NewGuid():N}@makhazin.test";
            string password;
            await using (var scope = strict.Services.CreateAsyncScope())
            {
                (_, password) = await scope.ServiceProvider.GetRequiredService<PlatformAdminSeeder>().SeedAsync(email, "Staff " + role, false, [role]);
            }

            var first = await anonymous.PostJson("/api/auth/login", new { login = email, password }).OkJson();
            Assert.True(first.GetProperty("status").GetString() == "TwoFactorSetupRequired", role);
        }
    }

    // ------------------------------------------------------------------------------------------------------------------------------
    // Tenant isolation of the new tables.
    // ------------------------------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task The_new_tables_are_isolated_per_tenant()
    {
        var a = await Factory.SignupAsync();
        var b = await Factory.SignupAsync();
        var rule = Id(await a.Owner.PostJson("/api/access/conflict-rules", new { permissionA = "tr.receipts.post", permissionB = "tr.payments.post", nameAr = "أ", nameEn = "A" })
            .OkJson());
        var branchA = (await a.Owner.GetAsync("/api/branches").OkJson())[0].GetProperty("id").GetGuid();
        var device = Id((await a.Owner.PostJson("/api/devices", new { branchId = branchA, name = "A till" }).OkJson()).GetProperty("device"));
        var role = await RoleAsync(a, "Limited", ["org.branches.view"], limits: [new { kind = "discount", amount = 5m }]);
        var (memberId, _, _) = await InviteAsync(a, [role]);
        var delegation = Id(await a.Owner.PostJson("/api/approvals/delegations", new { toUserId = memberId, endsAt = DateTimeOffset.UtcNow.AddDays(1) }).OkJson());
        await a.Owner.PutJson("/api/access/settings", new { idleTimeoutMinutes = 30 }).OkJson();

        Assert.DoesNotContain((await b.Owner.GetAsync("/api/access/conflict-rules").OkJson()).EnumerateArray(), r => Id(r) == rule);
        await b.Owner.PutJson($"/api/access/conflict-rules/{rule}", new { permissionA = "tr.receipts.post", permissionB = "tr.payments.post", nameAr = "ب", nameEn = "B" })
            .ExpectError(404, "NOT_FOUND");
        Assert.Empty((await b.Owner.GetAsync("/api/devices").OkJson()).EnumerateArray());
        await b.Owner.PostJson($"/api/devices/{device}/revoke").ExpectError(404, "NOT_FOUND");
        await b.Owner.PutJson($"/api/roles/{role}/limits", new { limits = Array.Empty<object>() }).ExpectError(404, "NOT_FOUND");
        await b.Owner.PostJson($"/api/roles/{role}/copy", new { nameAr = "نسخة", nameEn = "Copy" }).ExpectError(404, "NOT_FOUND");
        Assert.Empty((await b.Owner.GetAsync("/api/approvals/delegations?all=true").OkJson()).EnumerateArray());
        await b.Owner.PostJson($"/api/approvals/delegations/{delegation}/revoke").ExpectError(404, "NOT_FOUND");
        await b.Owner.PutJson($"/api/users/{memberId}/roles", new { roleIds = Array.Empty<Guid>() }).ExpectError(404, "NOT_FOUND");
        Assert.Equal([b.OwnerId], (await b.Owner.GetAsync("/api/access/review").OkJson()).GetProperty("users").EnumerateArray().Select(u => u.GetProperty("userId").GetGuid()).ToArray());
        Assert.Equal(JsonValueKind.Null, (await b.Owner.GetAsync("/api/access/settings").OkJson()).GetProperty("idleTimeoutMinutes").ValueKind);
        Assert.Single((await a.Owner.GetAsync("/api/approvals/delegations?all=true").OkJson()).EnumerateArray());
    }

    // ------------------------------------------------------------------------------------------------------------------------------
    // Helpers.
    // ------------------------------------------------------------------------------------------------------------------------------

    private static Guid Id(JsonElement e) => e.GetProperty("id").GetGuid();

    private static string[] Strings(JsonElement array) => array.EnumerateArray().Select(e => e.GetString()!).ToArray();

    private static async Task<string[]> PermissionsAsync(HttpClient client) =>
        Strings((await client.GetAsync("/api/me").OkJson()).GetProperty("permissions")).Order().ToArray();

    private static async Task<Dictionary<string, Guid>> RolesAsync(TestTenant tenant) =>
        (await tenant.Owner.GetAsync("/api/roles").OkJson()).EnumerateArray().Where(r => r.GetProperty("key").ValueKind == JsonValueKind.String)
        .ToDictionary(r => r.GetProperty("key").GetString()!, Id);

    private static async Task<Guid> RoleAsync(TestTenant tenant, string name, string[] permissions, string[]? denies = null, object[]? limits = null) =>
        Id(await tenant.Owner.PostJson("/api/roles", new { nameAr = name, nameEn = name, requiresTwoFactor = false, permissions, denies, limits }).OkJson());

    private async Task<(Guid UserId, string Email)> AcceptAsync(TestTenant tenant, Guid[] roleIds, bool allBranches, Guid[]? branchIds)
    {
        var email = $"ac-{Guid.NewGuid():N}@example.com";
        await tenant.Owner.PostJson("/api/users/invitations", new { email, roleIds, allBranches, branchIds, ownCustomersOnly = false }).OkJson();
        using var anonymous = Factory.CreateClient();
        await anonymous.PostJson($"/api/invitations/{TestApi.LinkToken(Factory.Emails.Last(email), "/invite/")}/accept", new { password = Password, displayName = "Member" })
            .OkJsonOrEmpty();
        var members = await tenant.Owner.GetAsync("/api/users").OkJson();
        return (members.EnumerateArray().Single(m => m.GetProperty("email").GetString() == email).GetProperty("userId").GetGuid(), email);
    }

    private async Task<(Guid UserId, HttpClient Client, string Email)> InviteAsync(TestTenant tenant, Guid[] roleIds, bool allBranches = true, Guid[]? branchIds = null)
    {
        var (userId, email) = await AcceptAsync(tenant, roleIds, allBranches, branchIds);
        return (userId, await Factory.LoginAsync(email, Password, tenant.Slug), email);
    }

    private async Task<(Guid UserId, HttpClient? Client, string Email)> InviteWithoutLoginAsync(TestTenant tenant, Guid[] roleIds, bool allBranches, Guid[]? branchIds)
    {
        var (userId, email) = await AcceptAsync(tenant, roleIds, allBranches, branchIds);
        return (userId, null, email);
    }

    private static async Task<HttpClient> StaffAsync(ApiFactory factory, params string[] roles)
    {
        var email = $"staff-{Guid.NewGuid():N}@makhazin.test";
        await using var scope = factory.Services.CreateAsyncScope();
        var (_, password) = await scope.ServiceProvider.GetRequiredService<PlatformAdminSeeder>().SeedAsync(email, "Staff", false, roles);
        return await factory.LoginAsync(email, password);
    }

    private static Task RuleAsync(HttpClient owner, object step) => owner.PostJson("/api/approval-rules", new
    {
        documentTypeKey = "samples.request", nameAr = "كل الطلبات", nameEn = "Every request", priority = 1, isActive = true, allowSelfApproval = true,
        conditions = new[] { new { fact = "amount", @operator = "GreaterThan", value = 0m } }, steps = new[] { step },
    }).OkJson();

    /// <summary>Creates a sample request of <paramref name="amount"/> as the owner and submits it.</summary>
    private static async Task<Guid> SubmitAsync(TestTenant tenant, decimal amount)
    {
        var branch = (await tenant.Owner.GetAsync("/api/branches").OkJson())[0].GetProperty("id").GetGuid();
        var id = Id(await tenant.Owner.PostJson("/api/samples/requests", new
        {
            documentDate = "2026-11-22", branchId = branch, partnerName = "Customer",
            lines = new[] { new { description = "Item", quantity = 1, unitPrice = amount, discountPercent = 0, unitCost = amount / 2 } },
        }).OkJson());
        Assert.Equal("PendingApproval", (await tenant.Owner.PostJson($"{Requests}/{id}/submit").OkJson()).GetProperty("status").GetString());
        return id;
    }

    private static async Task<IReadOnlyList<JsonElement>> AuditAsync(HttpClient client, string action, string entityId) =>
        (await client.GetAsync($"/api/audit?action={action}&entityId={entityId}").OkJson()).GetProperty("items").EnumerateArray().ToList();

    private static async Task<IReadOnlyList<string>> HeadersAsync(HttpClient client, string url, bool post = false)
    {
        var response = post ? await client.PostJson(url, new { }) : await client.GetAsync(url);
        await response.EnsureOk();
        using var workbook = new XLWorkbook(await response.Content.ReadAsStreamAsync());
        return workbook.Worksheets.First().Row(1).CellsUsed().Select(c => c.GetString()).ToList();
    }

    /// <summary>Moves the session of a refresh token <paramref name="idle"/> into the past (its last activity).</summary>
    private async Task AgeSessionAsync(string refreshToken, TimeSpan idle)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
        var hash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(refreshToken)));
        var sessionId = await db.RefreshTokens.Where(t => t.TokenHash == hash).Select(t => t.SessionId).FirstAsync();
        await db.Sessions.Where(s => s.Id == sessionId).ExecuteUpdateAsync(s => s.SetProperty(x => x.LastSeenAt, DateTimeOffset.UtcNow - idle));
        scope.ServiceProvider.GetRequiredService<Makhazin.Modules.Identity.Application.SessionGuard>().Forget(sessionId);
    }
}
