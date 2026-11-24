using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Application;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using T = Makhazin.Modules.Sales.Contracts.SalesDocumentTypes;

namespace Makhazin.Modules.Sales;

/// <summary>
/// P12 (ADR 0014): quotations (share-link acceptance, revisions), sales orders (credit control, reservations), deliveries through the warehouse
/// flows, invoices (from deliveries or orders, direct ones with payments, POS sales for P13) with taxes, e-invoice states and the outbox event,
/// collections through P7, returns (through inspection) and credit notes, price lists, item prices, discount rules, minimum prices, customer
/// sales profiles, reps with commissions and targets, and the sales reports. The screens follow the <c>sales</c> module key.
/// </summary>
public sealed class SalesModule : IModule
{
    public const string Key = ModuleKeys.Sales;

    public const string Quotations = "sa.quotations";
    public const string Orders = "sa.orders";
    public const string Deliveries = "sa.deliveries";
    public const string Invoices = "sa.invoices";
    public const string Returns = "sa.returns";
    public const string CreditNotes = "sa.creditNotes";
    public const string Collections = "sa.collections";
    public const string PriceLists = "sa.priceLists";
    public const string Discounts = "sa.discounts";
    public const string Reps = "sa.reps";
    public const string Setup = "sa.setup";
    public const string Reports = "sa.reports";

    public ModuleInfo Info { get; } = new(Key, "المبيعات", "Sales", IsSystem: false);

    public static string ResourceOf(string typeKey) => typeKey switch
    {
        T.Quotation => Quotations,
        T.Order => Orders,
        T.Delivery => Deliveries,
        T.Invoice or T.PosSale => Invoices,
        T.Return => Returns,
        T.CreditNote => CreditNotes,
        _ => throw SharedKernel.ApiException.NotFound(CoreErrorCodes.UnknownDocumentType),
    };

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<SalesDbContext>(SalesDbContext.SchemaName, order: 110);

        services.AddScoped<SalesAccess>();
        services.AddScoped<SalesLookups>();
        services.AddScoped<SalesSettingsService>();
        services.AddScoped<CustomerProfileService>();
        services.AddScoped<SalesTaxes>();
        services.AddScoped<SalesProgress>();
        services.AddScoped<PricingService>();
        services.AddScoped<SalesDocumentPricer>();
        services.AddScoped<CreditService>();
        services.AddScoped<SalesReps>();
        services.AddScoped<PricingAdmin>();
        services.AddScoped<QuotationService>();
        services.AddScoped<OrderService>();
        services.AddScoped<OrderPosting>();
        services.AddScoped<DeliveryService>();
        services.AddScoped<DeliveryPosting>();
        services.AddScoped<InvoiceService>();
        services.AddScoped<InvoicePosting>();
        services.AddScoped<SalesEInvoicing>();
        services.AddScoped<ReturnService>();
        services.AddScoped<ReturnPosting>();
        services.AddScoped<CreditNoteService>();
        services.AddScoped<CreditNotePosting>();
        services.AddScoped<CollectionService>();
        services.AddScoped<SalesReports>();
        services.AddScoped<SalesAlerts>();
        services.AddScoped<SalesAlertsJob>();
        services.AddScoped<SalesPrintSupport>();
        services.AddScoped<PosPostingContext>();
        services.AddScoped<PosSummaryPosting>();
        services.AddSingleton<IStartupTask, SalesJobsTask>();

        // The contracts (P13, P20, P21, P44–P46), P10's hooks (label prices, flow listener), P6's "own customers" scope and P4's share-link answers.
        services.AddScoped<ISalesPricing>(sp => sp.GetRequiredService<PricingService>());
        services.AddScoped<IPosSales, PosSalesContract>();
        services.AddScoped<ISalesEInvoices, SalesEInvoicesContract>();
        services.AddScoped<ISalesInvoices, SalesInvoicesContract>();
        services.AddScoped<ILabelPriceSource, LabelPriceSource>();
        services.AddScoped<IWarehouseFlowListener, SalesFlowListener>();
        services.AddScoped<IPartnerOwnershipScope, SalesOwnershipScope>();
        services.AddShareLinkResponseHandler<QuotationShareHandler>();
        services.AddTaxReferenceChecker<SalesTaxReferences>();

        const string m = Key;
        services.AddDocumentType<QuotationStore>(new DocumentTypeDefinition(T.Quotation, m, "عرض سعر", "Quotation", Quotations, "QT", "/sales/quotations/{id}"));
        services.AddDocumentType<OrderStore>(new DocumentTypeDefinition(T.Order, m, "أمر بيع", "Sales order", Orders, "SO", "/sales/orders/{id}"));
        // A delivery has no approval: a multi-step one is posted by its warehouse flow when the goods ship.
        services.AddDocumentType<DeliveryStore>(new DocumentTypeDefinition(T.Delivery, m, "إذن تسليم", "Delivery note", Deliveries, "DLV", "/sales/deliveries/{id}",
            SupportsApproval: false));
        services.AddDocumentType<InvoiceStore>(new DocumentTypeDefinition(T.Invoice, m, "فاتورة بيع", "Sales invoice", Invoices, "INV", "/sales/invoices/{id}"));
        // A POS sale is posted by the POS contract (P13) on its own authority: no approval, numbered per device.
        services.AddDocumentType<PosSaleStore>(new DocumentTypeDefinition(T.PosSale, m, "فاتورة نقطة بيع", "POS sale", Invoices, "POS", "/sales/invoices/{id}",
            SupportsApproval: false));
        // A return has no approval (its credit note has): one through inspection is posted by its flow.
        services.AddDocumentType<ReturnStore>(new DocumentTypeDefinition(T.Return, m, "مرتجع مبيعات", "Sales return", Returns, "SR", "/sales/returns/{id}",
            SupportsApproval: false));
        services.AddDocumentType<CreditNoteStore>(new DocumentTypeDefinition(T.CreditNote, m, "إشعار دائن", "Credit note", CreditNotes, "CN", "/sales/credit-notes/{id}"));
        // The approval path of the exceptions works out of the box: one seeded rule per type and fact (ADR 0014 §17).
        services.AddDefaultApprovalRules(SalesApprovalDefaults.Rules);

        services.AddListSource<QuotationsList>();
        services.AddListSource<OrdersList>();
        services.AddListSource<DeliveriesList>();
        services.AddListSource<InvoicesList>();
        services.AddListSource<ReturnsList>();
        services.AddListSource<CreditNotesList>();
        services.AddListSource<PriceListsList>();
        services.AddListSource<DiscountRulesList>();
        services.AddListSource<RepsList>();
        services.AddSearchProvider<SalesSearch>();
        services.AddImportDefinition<PriceListLinesImport>();
        services.AddImportDefinition<DiscountRulesImport>();
        services.AddImportDefinition<TargetsImport>();
        services.AddPrintModel<QuotationPrint>();
        services.AddPrintModel<OrderPrint>();
        services.AddPrintModel<DeliveryPrint>();
        services.AddPrintModel<InvoicePrint>();
        services.AddPrintModel<PosSalePrint>();
        services.AddPrintModel<ReturnPrint>();
        services.AddPrintModel<CreditNotePrint>();
        services.AddRecyclable<QuotationRecyclable>();
        services.AddRecyclable<OrderRecyclable>();
        services.AddRecyclable<DeliveryRecyclable>();
        services.AddRecyclable<InvoiceRecyclable>();
        services.AddRecyclable<ReturnRecyclable>();
        services.AddRecyclable<CreditNoteRecyclable>();
        services.AddRecyclable<PriceListRecyclable>();
        services.AddRecyclable<DiscountRuleRecyclable>();
        services.AddRecyclable<RepRecyclable>();
        foreach (var (type, resource, ar, en) in new[]
                 {
                     (T.Quotation, Quotations, "عروض الأسعار", "Quotations"), (T.Order, Orders, "أوامر البيع", "Sales orders"), (T.Delivery, Deliveries, "أذون التسليم", "Delivery notes"),
                     (T.Invoice, Invoices, "فواتير البيع", "Sales invoices"), (T.Return, Returns, "مرتجعات المبيعات", "Sales returns"),
                     (T.CreditNote, CreditNotes, "الإشعارات الدائنة", "Credit notes"), (PriceList.EntityType, PriceLists, "قوائم الأسعار", "Price lists"),
                     (DiscountRule.EntityType, Discounts, "قواعد الخصم", "Discount rules"), (SalesRep.EntityType, Reps, "المندوبون", "Sales reps"),
                 })
        {
            services.AddCustomizableEntity(new CustomizableEntity(type, m, ar, en, Permissions.Key(resource, PermissionAction.View), Permissions.Key(resource, PermissionAction.Edit)));
        }

        services.AddTimelineEntity(PriceList.EntityType, Permissions.Key(PriceLists, PermissionAction.View), Permissions.Key(PriceLists, PermissionAction.Edit));
        services.AddTimelineEntity(SalesRep.EntityType, Permissions.Key(Reps, PermissionAction.View), Permissions.Key(Reps, PermissionAction.Edit));

        services.AddAlerts(
            new AlertDefinition(SalesAlertsJob.QuotationExpiringAlert, m, "عرض سعر قرب ينتهي", "A quotation is about to expire", [NotificationChannel.InApp, NotificationChannel.Email]),
            new AlertDefinition(SalesAlertsJob.LateDeliveryAlert, m, "أمر بيع لم يُسلَّم في موعده", "A sales order was not delivered on time",
                [NotificationChannel.InApp, NotificationChannel.Email]),
            new AlertDefinition(SalesAlertsJob.OverdueInvoiceAlert, m, "فاتورة عميل متأخرة (للمندوب)", "A customer invoice is overdue (to its rep)",
                [NotificationChannel.InApp, NotificationChannel.Email]),
            new AlertDefinition(SalesAlertsJob.QuotationAnsweredAlert, m, "رد العميل على عرض السعر", "A customer answered a quotation", [NotificationChannel.InApp]));

        RegisterAccess(services);
    }

    /// <summary>The permissions, their place in the SPEC §4.1 matrix (ADR 0012) and what the matrix does not say.</summary>
    private static void RegisterAccess(IServiceCollection services)
    {
        const string m = Key;
        const string group = "المبيعات";
        const string groupEn = "Sales";
        services.AddPermissions(
            new PermissionResource(Quotations, m, group, groupEn, "عروض الأسعار", "Quotations", Permissions.AllDocumentActions),
            new PermissionResource(Orders, m, group, groupEn, "أوامر البيع", "Sales orders", Permissions.AllDocumentActions),
            new PermissionResource(Deliveries, m, group, groupEn, "أذون التسليم", "Deliveries", Permissions.AllDocumentActions),
            new PermissionResource(Invoices, m, group, groupEn, "فواتير البيع", "Sales invoices", Permissions.AllDocumentActions),
            new PermissionResource(Returns, m, group, groupEn, "مرتجعات المبيعات", "Sales returns", Permissions.AllDocumentActions),
            new PermissionResource(CreditNotes, m, group, groupEn, "الإشعارات الدائنة", "Credit notes", Permissions.AllDocumentActions),
            new PermissionResource(Collections, m, group, groupEn, "التحصيل من العملاء", "Collections from customers",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Print, PermissionAction.Export]),
            new PermissionResource(PriceLists, m, group, groupEn, "قوائم الأسعار وأسعار الأصناف", "Price lists and item prices", Permissions.Crud),
            new PermissionResource(Discounts, m, group, groupEn, "قواعد الخصم", "Discount rules", Permissions.Crud),
            new PermissionResource(Reps, m, group, groupEn, "المندوبون والعمولات والتارجت", "Sales reps, commissions and targets", Permissions.Crud),
            new PermissionResource(Setup, m, group, groupEn, "إعدادات المبيعات وحدود ائتمان العملاء", "Sales settings and customer credit",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(Reports, m, group, groupEn, "تقارير المبيعات", "Sales reports", [PermissionAction.View, PermissionAction.Print, PermissionAction.Export]));
        services.AddSensitivePermissions(
            new SensitivePermission(SalesPermissions.SellBelowMinimum, m, "البيع تحت أقل سعر", "Sell below the minimum price"));

        string K(string resource, PermissionAction action) => Permissions.Key(resource, action);
        string[] invoices = [AccessFacets.Invoices];

        // SPEC §4.1 matrix, "المبيعات": the sales manager has it all, the branch manager approves, the sales rep executes, the accountant executes
        // the invoices ("تنفيذ (الفواتير)": invoices, credit notes, returns), the storekeeper the deliveries ("تنفيذ (التسليم)": deliveries and the
        // returned goods), the treasurer the collection ("تنفيذ (التحصيل)"), the finance manager and the auditor read.
        services.AddResourceAreas(
            ResourceArea.In(Quotations, AccessArea.Sales),
            ResourceArea.In(Orders, AccessArea.Sales),
            ResourceArea.In(Deliveries, AccessArea.Sales, AccessFacets.Delivery),
            ResourceArea.In(Invoices, AccessArea.Sales, invoices),
            ResourceArea.In(Invoices, AccessArea.AccountingAndTreasury, AccessFacets.Receivables),
            ResourceArea.In(Returns, AccessArea.Sales, AccessFacets.Invoices, AccessFacets.Delivery),
            ResourceArea.In(CreditNotes, AccessArea.Sales, invoices),
            ResourceArea.In(Collections, AccessArea.Sales, AccessFacets.Collection),
            ResourceArea.In(Collections, AccessArea.AccountingAndTreasury, AccessFacets.Vouchers, AccessFacets.Collection),
            ResourceArea.In(PriceLists, AccessArea.Sales),
            ResourceArea.In(Discounts, AccessArea.Sales),
            ResourceArea.In(Reps, AccessArea.Sales),
            ResourceArea.In(Setup, AccessArea.Sales),
            ResourceArea.In(Setup, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Reports, AccessArea.Reports, AccessFacets.Sales, AccessFacets.Financial));

        // "مندوب مبيعات: عروض أسعار، أوامر بيع، وتحصيل": the rep quotes, orders, invoices and collects for their own customers (the data scope); price
        // lists, discount rules, reps and the settings are the sales manager's ("قوائم الأسعار والخصومات ... تارجت المندوبين وعمولاتهم"); goods go out
        // and come back with the storekeeper, and credit notes are booked by the accountant.
        services.AddDefaultGrantExclusions(SystemRoles.SalesRep,
            K(PriceLists, PermissionAction.Create), K(PriceLists, PermissionAction.Edit), K(Discounts, PermissionAction.Create), K(Discounts, PermissionAction.Edit),
            K(Reps, PermissionAction.Create), K(Reps, PermissionAction.Edit), K(Setup, PermissionAction.Create), K(Setup, PermissionAction.Edit),
            K(Deliveries, PermissionAction.Create), K(Deliveries, PermissionAction.Edit), K(Deliveries, PermissionAction.Post), K(Returns, PermissionAction.Post),
            K(CreditNotes, PermissionAction.Post));
        // The accountant invoices orders and deliveries: they read them and the price lists.
        services.AddDefaultRoleGrants(SystemRoles.Accountant, K(Orders, PermissionAction.View), K(Deliveries, PermissionAction.View), K(PriceLists, PermissionAction.View),
            K(Collections, PermissionAction.View));
        // The treasurer collects invoices (P7 receipt vouchers): they pick them here.
        services.AddDefaultRoleGrants(SystemRoles.Treasurer, K(Invoices, PermissionAction.View), K(Invoices, PermissionAction.Print));
        // Selling below the minimum price is the sales manager's and the branch manager's call (SPEC §7 "صلاحية أو اعتماد").
        services.AddDefaultRoleGrants(SystemRoles.SalesManager, SalesPermissions.SellBelowMinimum);
        services.AddDefaultRoleGrants(SystemRoles.BranchManager, SalesPermissions.SellBelowMinimum);
        services.AddDefaultGrantExclusions(SystemRoles.BranchManager, K(Setup, PermissionAction.Create), K(Setup, PermissionAction.Edit));
        services.AddDefaultGrantExclusions(SystemRoles.Accountant, K(Setup, PermissionAction.Create), K(Setup, PermissionAction.Edit));
    }

    /// <summary>Daily: the quotation-expiring, late-delivery and overdue-invoice alerts in every tenant (when the host runs Hangfire).</summary>
    private sealed class SalesJobsTask(IConfiguration configuration) : IStartupTask
    {
        public int Order => 270;

        public Task RunAsync(IServiceProvider services, CancellationToken ct)
        {
            if (configuration.GetValue("Jobs:Enabled", true) && services.GetService<IRecurringJobManager>() is { } jobs)
            {
                jobs.AddOrUpdate<SalesAlertsJob>("sa:alerts", j => j.RunAsync(CancellationToken.None), Cron.Daily(6, 45));
            }

            return Task.CompletedTask;
        }
    }
}
