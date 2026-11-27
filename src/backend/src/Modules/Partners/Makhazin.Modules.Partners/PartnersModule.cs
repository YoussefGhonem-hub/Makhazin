using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Partners.Application;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Partners.Domain;
using Makhazin.Modules.Partners.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Partners;

/// <summary>
/// P6: customers and vendors, and the receivables and payables subledger (ADR 0007). The screens and endpoints
/// follow the <c>partners</c> module key; the subledger contract (<see cref="IPartnerLedger"/>, <see cref="IPartnerDirectory"/>)
/// always works, like the posting engine, because every posted invoice and payment needs its open item.
/// </summary>
public sealed class PartnersModule : IModule
{
    public const string Partners = "bp.partners";
    public const string Setup = "bp.setup";
    public const string Ledger = "bp.ledger";
    public const string Settlements = "bp.settlements";
    public const string Reports = "bp.reports";

    /// <summary>The partner statement: printed with the P4 templates, without being a document.</summary>
    public const string StatementPrintable = "bp.statement";

    public ModuleInfo Info { get; } = new(ModuleKeys.Partners, "العملاء والموردون", "Customers and vendors", IsSystem: false);

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<PartnersDbContext>(PartnersDbContext.SchemaName, order: 60);

        // The subledger contract for P7, P11, P12 and P13.
        services.AddScoped<LedgerQueries>();
        services.AddScoped<PaymentTermsService>();
        services.AddScoped<PartnerLedgerService>();
        services.AddScoped<IPartnerLedger>(sp => sp.GetRequiredService<PartnerLedgerService>());
        services.AddScoped<IPartnerDirectory, PartnerDirectory>();
        // P13: a walk-in customer made at the till by name and mobile.
        services.AddScoped<IQuickCustomers, QuickCustomers>();
        // P11: payment holds (three-way match) the settlements respect.
        services.AddScoped<PaymentHoldService>();
        services.AddScoped<IPaymentHolds>(sp => sp.GetRequiredService<PaymentHoldService>());
        services.AddScoped<IPartnerOwnershipScope, CreatedByOwnershipScope>();
        services.AddScoped<ISaveChangesGuard, SubledgerGuard>();
        services.AddFxRevaluationSource<PartnerRevaluationSource>();
        services.AddPostingGroupSource<PartnerGroupSource>();

        services.AddScoped<PartnerAccess>();
        services.AddScoped<PartnerMasterService>();
        services.AddScoped<PartnerReports>();
        services.AddScoped<OverdueAlerts>();
        services.AddScoped<OverdueInvoiceJob>();
        services.AddScoped<ITenantSeeder, PartnersSeeder>();
        services.AddSingleton<IStartupTask, PartnersJobsTask>();

        services.AddListSource<PartnersList>();
        services.AddListSource<OpenItemsList>();
        services.AddListSource<SettlementsList>();
        services.AddSearchProvider<PartnerSearch>();
        services.AddImportDefinition<PartnersImport>();
        services.AddImportDefinition<OpeningBalancesImport>();
        services.AddRecyclable<PartnerRecyclable>();
        services.AddCustomizableEntity(new CustomizableEntity(Partner.EntityType, ModuleKeys.Partners, "العملاء والموردون", "Customers and vendors",
            Permissions.Key(Partners, PermissionAction.View), Permissions.Key(Partners, PermissionAction.Edit)));
        services.AddTimelineEntity(Partner.EntityType, Permissions.Key(Partners, PermissionAction.View), Permissions.Key(Partners, PermissionAction.Edit));
        services.AddPrintable(new PrintableDefinition(StatementPrintable, ModuleKeys.Partners, "كشف حساب", "Partner statement",
            Permissions.Key(Reports, PermissionAction.Print)));
        services.AddAlerts(new AlertDefinition(OverdueInvoiceJob.Alert, ModuleKeys.Partners, "فاتورة متأخرة", "Overdue invoice",
            [NotificationChannel.InApp, NotificationChannel.Email]));

        const string group = "العملاء والموردون";
        const string groupEn = "Customers and vendors";
        services.AddPermissions(
            new PermissionResource(Partners, ModuleKeys.Partners, group, groupEn, "العملاء والموردون", "Customers and vendors", Permissions.Crud),
            new PermissionResource(Setup, ModuleKeys.Partners, group, groupEn, "المجموعات وشروط الدفع", "Groups and payment terms",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(Ledger, ModuleKeys.Partners, group, groupEn, "الأستاذ المساعد والأرصدة الافتتاحية", "Subledger and opening balances",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Export]),
            new PermissionResource(Settlements, ModuleKeys.Partners, group, groupEn, "مطابقة الدفعات والفواتير", "Matching payments and invoices",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Cancel, PermissionAction.Export]),
            new PermissionResource(Reports, ModuleKeys.Partners, group, groupEn, "أعمار الديون وكشوف الحساب", "Aging and statements",
                [PermissionAction.View, PermissionAction.Print, PermissionAction.Export]));

        // SPEC §4.1: the accountant keeps customer and vendor accounts, matches payments and sends statements.
        services.AddDefaultRoleGrants(SystemRoles.Accountant,
            Permissions.Key(Partners, PermissionAction.View), Permissions.Key(Partners, PermissionAction.Create), Permissions.Key(Partners, PermissionAction.Edit),
            Permissions.Key(Partners, PermissionAction.Export), Permissions.Key(Setup, PermissionAction.View),
            Permissions.Key(Ledger, PermissionAction.View), Permissions.Key(Ledger, PermissionAction.Export),
            Permissions.Key(Settlements, PermissionAction.View), Permissions.Key(Settlements, PermissionAction.Create), Permissions.Key(Settlements, PermissionAction.Cancel),
            Permissions.Key(Settlements, PermissionAction.Export),
            Permissions.Key(Reports, PermissionAction.View), Permissions.Key(Reports, PermissionAction.Print), Permissions.Key(Reports, PermissionAction.Export));
        // Sales reps add and see customers and send them statements (their own customers once P12 sets the rep); purchasing officers see vendor balances.
        services.AddDefaultRoleGrants(SystemRoles.SalesRep,
            Permissions.Key(Partners, PermissionAction.View), Permissions.Key(Partners, PermissionAction.Create),
            Permissions.Key(Reports, PermissionAction.View), Permissions.Key(Reports, PermissionAction.Print));
        services.AddDefaultRoleGrants(SystemRoles.PurchasingOfficer,
            Permissions.Key(Partners, PermissionAction.View), Permissions.Key(Partners, PermissionAction.Create), Permissions.Key(Reports, PermissionAction.View));

        // SPEC §4.1 matrix: customers belong to sales, vendors to purchasing, both to accounting; the subledger and matching are
        // accounting's, with receivables shown to the sales manager and payables to the purchasing officer; aging and statements are
        // financial, sales and purchasing reports. Groups and payment terms are a financial setting.
        services.AddResourceAreas(
            ResourceArea.In(Partners, AccessArea.Sales),
            ResourceArea.In(Partners, AccessArea.Purchasing),
            ResourceArea.In(Partners, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Setup, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Setup, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Ledger, AccessArea.AccountingAndTreasury, AccessFacets.Receivables, AccessFacets.Payables),
            ResourceArea.In(Settlements, AccessArea.AccountingAndTreasury, AccessFacets.Vouchers),
            ResourceArea.In(Reports, AccessArea.Reports, AccessFacets.Financial, AccessFacets.Sales, AccessFacets.Purchasing),
            ResourceArea.In(Reports, AccessArea.AccountingAndTreasury, AccessFacets.Receivables, AccessFacets.Payables));
        services.AddDefaultGrantExclusions(SystemRoles.Accountant, Permissions.Key(Setup, PermissionAction.Create), Permissions.Key(Setup, PermissionAction.Edit));
        // The treasurer pays and collects for customers and vendors: they see them, and the open items a voucher is allocated to.
        services.AddDefaultRoleGrants(SystemRoles.Treasurer, Permissions.Key(Partners, PermissionAction.View), Permissions.Key(Ledger, PermissionAction.View));
        // The storekeeper sees who goods come from and go to (receipts, deliveries, batch tracking).
        services.AddDefaultRoleGrants(SystemRoles.Storekeeper, Permissions.Key(Partners, PermissionAction.View));
        // The partner form's group and payment-term fields, for the roles that add customers or vendors.
        foreach (var role in new[] { SystemRoles.SalesRep, SystemRoles.SalesManager, SystemRoles.PurchasingOfficer })
        {
            services.AddDefaultRoleGrants(role, Permissions.Key(Setup, PermissionAction.View));
        }
    }

    /// <summary>Daily: the overdue-invoice alert in every tenant (when the host runs Hangfire).</summary>
    private sealed class PartnersJobsTask(IConfiguration configuration) : IStartupTask
    {
        public int Order => 230;

        public Task RunAsync(IServiceProvider services, CancellationToken ct)
        {
            if (configuration.GetValue("Jobs:Enabled", true) && services.GetService<IRecurringJobManager>() is { } jobs)
            {
                jobs.AddOrUpdate<OverdueInvoiceJob>("bp:overdue-invoices", j => j.RunAsync(CancellationToken.None), Cron.Daily(6));
            }

            return Task.CompletedTask;
        }
    }
}
