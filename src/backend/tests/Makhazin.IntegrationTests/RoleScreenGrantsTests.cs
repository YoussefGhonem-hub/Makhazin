using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// The reference data the Stage 2 screens of each core role pick from. A document form calls the owning module's list for its pickers
/// (currencies and rates, accounts, cost centers, tax codes, partners, groups...), so a role that may fill the form must also read those
/// lists, or the picker stays empty and the form cannot be saved. These are read-only grants of names and codes; amounts, costs and
/// prices stay behind their own permissions.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class RoleScreenGrantsTests(ApiHostFixture host)
{
    public static TheoryData<string, string> Needed => new()
    {
        // Accountant: the company picker of the accounting and tax screens, and the items and units the tax checks list.
        { SystemRoles.Accountant, "org.companies.view" },
        { SystemRoles.Accountant, "inv.items.view" },
        { SystemRoles.Accountant, "inv.units.view" },
        // ...and the e-invoice status screen lists sales invoices and POS e-receipts.
        { SystemRoles.Accountant, "sa.invoices.view" },
        { SystemRoles.Accountant, "pos.sales.view" },

        // Treasurer: vouchers pick expense categories, GL accounts, cost centers, tax codes, currencies and partners, and allocate
        // against the partner's open items.
        { SystemRoles.Treasurer, "tr.setup.view" },
        { SystemRoles.Treasurer, "gl.accounts.view" },
        { SystemRoles.Treasurer, "gl.dimensions.view" },
        { SystemRoles.Treasurer, "gl.currencies.view" },
        { SystemRoles.Treasurer, "tax.codes.view" },
        { SystemRoles.Treasurer, "bp.partners.view" },
        { SystemRoles.Treasurer, "bp.ledger.view" },

        // Storekeeper: the item form's tax category, the internal issue's cost center and expense account, and partner names on
        // receipts, deliveries and tracking.
        { SystemRoles.Storekeeper, "tax.categories.view" },
        { SystemRoles.Storekeeper, "gl.dimensions.view" },
        { SystemRoles.Storekeeper, "gl.accounts.view" },
        { SystemRoles.Storekeeper, "bp.partners.view" },

        // Purchasing officer: the PO and bill currency and rate, expense accounts on lines, cost centers on requests, and the
        // vendor's group and payment terms.
        { SystemRoles.PurchasingOfficer, "gl.currencies.view" },
        { SystemRoles.PurchasingOfficer, "gl.accounts.view" },
        { SystemRoles.PurchasingOfficer, "gl.dimensions.view" },
        { SystemRoles.PurchasingOfficer, "bp.setup.view" },

        // Sales rep: the sales document currency and rate, and the customer's group and payment terms.
        { SystemRoles.SalesRep, "gl.currencies.view" },
        { SystemRoles.SalesRep, "bp.setup.view" },

        // Cashier: the till opens with pos.sales.create, and the cashier opens and closes their shift and records cash in and out.
        { SystemRoles.Cashier, "pos.sales.create" },
        { SystemRoles.Cashier, "pos.shifts.create" },
        { SystemRoles.Cashier, "pos.cashMovements.create" },

        // Branch manager (the POS supervisor): terminals and devices, and the pickers of the POS back office.
        { SystemRoles.BranchManager, "pos.terminals.edit" },
        { SystemRoles.BranchManager, "org.companies.view" },
        { SystemRoles.BranchManager, "org.branches.view" },
        { SystemRoles.BranchManager, "inv.warehouses.view" },
        { SystemRoles.BranchManager, "tr.accounts.view" },
        { SystemRoles.BranchManager, "gl.accounts.view" },

        // Sales manager: discount rules and rep rates are keyed by item group and customer group.
        { SystemRoles.SalesManager, "inv.categories.view" },
        { SystemRoles.SalesManager, "bp.setup.view" },
        { SystemRoles.SalesManager, "gl.currencies.view" },
    };

    [Theory]
    [MemberData(nameof(Needed))]
    public void A_core_role_reads_the_reference_data_its_screens_pick_from(string role, string permission)
    {
        var catalog = host.Factory.Services.GetRequiredService<PermissionCatalog>();
        Assert.True(catalog.Exists(permission), $"{permission} is not a permission");
        Assert.Contains(permission, host.Factory.Services.GetRequiredService<DefaultGrantResolver>().For(role));
    }
}
