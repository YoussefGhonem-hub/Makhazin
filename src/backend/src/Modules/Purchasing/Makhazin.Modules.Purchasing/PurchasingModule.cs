using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Purchasing.Application;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using P = Makhazin.Modules.Accounting.Contracts.PostingPurposes;
using T = Makhazin.Modules.Purchasing.Contracts.PurchasingDocumentTypes;

namespace Makhazin.Modules.Purchasing;

/// <summary>
/// P11 (ADR 0013): purchase requests, RFQs with their comparison and award, orders (approval, revisions, closing short, expected receipts), goods
/// receipts through the warehouse flows, vendor bills with the three-way match and payment holds, payments through P7, returns and debit notes,
/// basic landed cost, vendor price lists and rating, and the purchasing reports. Everything follows the <c>purchasing</c> module key.
/// </summary>
public sealed class PurchasingModule : IModule
{
    public const string Key = ModuleKeys.Purchasing;

    public const string Requests = "pu.requests";
    public const string Rfqs = "pu.rfqs";

    /// <summary>The resource the seeded segregation-of-duties rule names (<c>pu.orders.create</c> × <c>tr.payments.post</c>, ADR 0012).</summary>
    public const string Orders = "pu.orders";

    public const string Receipts = "pu.receipts";
    public const string Bills = "pu.bills";
    public const string Returns = "pu.returns";
    public const string DebitNotes = "pu.debitNotes";
    public const string LandedCosts = "pu.landedCosts";
    public const string PriceLists = "pu.priceLists";
    public const string Setup = "pu.setup";
    public const string Reports = "pu.reports";

    public ModuleInfo Info { get; } = new(Key, "المشتريات", "Purchasing", IsSystem: false);

    public static string ResourceOf(string typeKey) => typeKey switch
    {
        T.Request => Requests,
        T.Rfq => Rfqs,
        T.Order => Orders,
        T.Receipt => Receipts,
        T.Bill => Bills,
        T.Return => Returns,
        T.DebitNote => DebitNotes,
        T.LandedCost => LandedCosts,
        _ => throw SharedKernel.ApiException.NotFound(CoreErrorCodes.UnknownDocumentType),
    };

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<PurchasingDbContext>(PurchasingDbContext.SchemaName, order: 100);

        services.AddScoped<PurchasingAccess>();
        services.AddScoped<PurchasingLookups>();
        services.AddScoped<PurchaseTaxes>();
        services.AddScoped<PurchasingProgress>();
        services.AddScoped<PurchasingSettingsService>();
        services.AddScoped<RequestService>();
        services.AddScoped<RfqService>();
        services.AddScoped<OrderService>();
        services.AddScoped<OrderPosting>();
        services.AddScoped<ReceiptService>();
        services.AddScoped<ReceiptPosting>();
        services.AddScoped<BillService>();
        services.AddScoped<BillPosting>();
        services.AddScoped<HoldService>();
        services.AddScoped<PaymentService>();
        services.AddScoped<CreatorPaymentPolicyCheck>();
        services.AddScoped<ReturnService>();
        services.AddScoped<ReturnPosting>();
        services.AddScoped<DebitNoteService>();
        services.AddScoped<DebitNotePosting>();
        services.AddScoped<LandedCostService>();
        services.AddScoped<LandedCostPosting>();
        services.AddScoped<VendorPriceService>();
        services.AddScoped<VendorRatingService>();
        services.AddScoped<PurchasingReports>();
        services.AddScoped<PurchasingAlerts>();
        services.AddScoped<PurchasingAlertsJob>();
        services.AddScoped<PurchasingPrintSupport>();
        services.AddSingleton<IStartupTask, PurchasingJobsTask>();

        // The contracts: P10's hooks, P7's vendor payment policy, and what P12, P23 and P24 use.
        services.AddScoped<IReplenishmentTarget, ReplenishmentTarget>();
        services.AddScoped<IWarehouseFlowListener, PurchasingFlowListener>();
        services.AddScoped<IVendorPaymentPolicy>(sp => sp.GetRequiredService<CreatorPaymentPolicyCheck>());
        services.AddScoped<IPurchaseRequests, PurchaseRequestsContract>();
        services.AddScoped<IPurchaseOrders, PurchaseOrdersContract>();
        services.AddScoped<IRfqResponses, RfqResponsesContract>();
        services.AddScoped<ILandedCosts, LandedCostsContract>();
        services.AddTaxReferenceChecker<PurchasingTaxReferences>();

        const string m = Key;
        services.AddDocumentType<RequestStore>(new DocumentTypeDefinition(T.Request, m, "طلب شراء", "Purchase request", Requests, "PR", "/purchasing/requests/{id}"));
        services.AddDocumentType<RfqStore>(new DocumentTypeDefinition(T.Rfq, m, "طلب عرض أسعار", "Request for quotation", Rfqs, "RFQ", "/purchasing/rfqs/{id}"));
        services.AddDocumentType<OrderStore>(new DocumentTypeDefinition(T.Order, m, "أمر شراء", "Purchase order", Orders, "PO", "/purchasing/orders/{id}"));
        // A receipt has no approval: a multi-step one is posted by its warehouse flow when the goods are put away.
        services.AddDocumentType<ReceiptStore>(new DocumentTypeDefinition(T.Receipt, m, "إذن استلام", "Goods receipt", Receipts, "GRN", "/purchasing/receipts/{id}",
            SupportsApproval: false));
        services.AddDocumentType<BillStore>(new DocumentTypeDefinition(T.Bill, m, "فاتورة مورد", "Vendor bill", Bills, "BILL", "/purchasing/bills/{id}"));
        services.AddDocumentType<ReturnStore>(new DocumentTypeDefinition(T.Return, m, "مرتجع مشتريات", "Purchase return", Returns, "PRT", "/purchasing/returns/{id}"));
        services.AddDocumentType<DebitNoteStore>(new DocumentTypeDefinition(T.DebitNote, m, "إشعار خصم مورد", "Vendor debit note", DebitNotes, "DN", "/purchasing/debit-notes/{id}"));
        services.AddDocumentType<LandedCostStore>(new DocumentTypeDefinition(T.LandedCost, m, "تكاليف شحن وجمارك", "Landed cost", LandedCosts, "LC",
            "/purchasing/landed-costs/{id}"));

        services.AddListSource<RequestsList>();
        services.AddListSource<RfqsList>();
        services.AddListSource<OrdersList>();
        services.AddListSource<ReceiptsList>();
        services.AddListSource<BillsList>();
        services.AddListSource<ReturnsList>();
        services.AddListSource<DebitNotesList>();
        services.AddListSource<LandedCostsList>();
        services.AddListSource<VendorPricesList>();
        services.AddSearchProvider<PurchasingOrderSearch>();
        services.AddSearchProvider<PurchasingBillSearch>();
        services.AddSearchProvider<PurchasingReceiptSearch>();
        services.AddImportDefinition<VendorPricesImport>();
        services.AddPrintModel<RequestPrint>();
        services.AddPrintModel<RfqPrint>();
        services.AddPrintModel<OrderPrint>();
        services.AddPrintModel<ReceiptPrint>();
        services.AddPrintModel<BillPrint>();
        services.AddPrintModel<ReturnPrint>();
        services.AddPrintModel<DebitNotePrint>();
        services.AddPrintModel<LandedCostPrint>();
        services.AddPrintable(new PrintableDefinition(RfqService.InvitationPrintable, m, "طلب عرض أسعار لمورد", "RFQ to a vendor", Permissions.Key(Rfqs, PermissionAction.Print)));
        services.AddRecyclable<RequestRecyclable>();
        services.AddRecyclable<RfqRecyclable>();
        services.AddRecyclable<OrderRecyclable>();
        services.AddRecyclable<ReceiptRecyclable>();
        services.AddRecyclable<BillRecyclable>();
        services.AddRecyclable<ReturnRecyclable>();
        services.AddRecyclable<DebitNoteRecyclable>();
        services.AddRecyclable<LandedCostRecyclable>();
        services.AddRecyclable<VendorPriceRecyclable>();
        foreach (var (type, resource, ar, en) in new[]
                 {
                     (T.Request, Requests, "طلبات الشراء", "Purchase requests"), (T.Rfq, Rfqs, "طلبات عروض الأسعار", "Requests for quotation"),
                     (T.Order, Orders, "أوامر الشراء", "Purchase orders"), (T.Receipt, Receipts, "أذون الاستلام", "Goods receipts"), (T.Bill, Bills, "فواتير الموردين", "Vendor bills"),
                     (T.Return, Returns, "مرتجعات المشتريات", "Purchase returns"), (T.DebitNote, DebitNotes, "إشعارات خصم الموردين", "Vendor debit notes"),
                     (T.LandedCost, LandedCosts, "تكاليف الشحن والجمارك", "Landed costs"), (VendorPrice.EntityType, PriceLists, "أسعار الموردين", "Vendor prices"),
                 })
        {
            services.AddCustomizableEntity(new CustomizableEntity(type, m, ar, en, Permissions.Key(resource, PermissionAction.View), Permissions.Key(resource, PermissionAction.Edit)));
        }

        services.AddAlerts(
            new AlertDefinition(PurchasingAlertsJob.LateOrderAlert, m, "أمر شراء متأخر", "A purchase order is late", [NotificationChannel.InApp, NotificationChannel.Email]),
            new AlertDefinition(PurchasingAlertsJob.BillDueAlert, m, "فاتورة مورد مستحقة", "A vendor bill is due", [NotificationChannel.InApp, NotificationChannel.Email]),
            new AlertDefinition(PurchasingAlertsJob.HoldAlert, m, "فاتورة موقوفة عن الدفع", "A bill is on payment hold", [NotificationChannel.InApp, NotificationChannel.Email]));

        services.AddPostingPurposes(
            new PostingPurposeDefinition(P.PurchaseExpense, m, "المشتريات", "Purchasing", "مشتريات خدمات ومستلزمات", "Purchased services and supplies", ByItemGroup: true,
                ByPartnerGroup: true),
            new PostingPurposeDefinition(P.PurchasePriceVariance, m, "المشتريات", "Purchasing", "فروق أسعار المشتريات", "Purchase price variance", ByItemGroup: true));

        RegisterAccess(services);
    }

    /// <summary>The permissions, their place in the SPEC §4.1 matrix (ADR 0012) and what the matrix does not say.</summary>
    private static void RegisterAccess(IServiceCollection services)
    {
        const string m = Key;
        const string group = "المشتريات";
        const string groupEn = "Purchasing";
        services.AddPermissions(
            new PermissionResource(Requests, m, group, groupEn, "طلبات الشراء", "Purchase requests", Permissions.AllDocumentActions),
            new PermissionResource(Rfqs, m, group, groupEn, "طلبات عروض الأسعار والمقارنة", "Requests for quotation and comparison", Permissions.AllDocumentActions),
            new PermissionResource(Orders, m, group, groupEn, "أوامر الشراء", "Purchase orders", Permissions.AllDocumentActions),
            new PermissionResource(Receipts, m, group, groupEn, "أذون الاستلام", "Goods receipts", Permissions.AllDocumentActions),
            new PermissionResource(Bills, m, group, groupEn, "فواتير الموردين والمطابقة والدفع", "Vendor bills, matching and payment", Permissions.AllDocumentActions),
            new PermissionResource(Returns, m, group, groupEn, "مرتجعات المشتريات", "Purchase returns", Permissions.AllDocumentActions),
            new PermissionResource(DebitNotes, m, group, groupEn, "إشعارات خصم الموردين", "Vendor debit notes", Permissions.AllDocumentActions),
            new PermissionResource(LandedCosts, m, group, groupEn, "تكاليف الشحن والجمارك", "Landed costs", Permissions.AllDocumentActions),
            new PermissionResource(PriceLists, m, group, groupEn, "قوائم أسعار الموردين وتقييمهم", "Vendor price lists and rating", Permissions.Crud),
            new PermissionResource(Setup, m, group, groupEn, "إعدادات المشتريات ونسب السماح", "Purchasing settings and tolerances",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(Reports, m, group, groupEn, "تقارير المشتريات", "Purchasing reports", [PermissionAction.View, PermissionAction.Print, PermissionAction.Export]));
        services.AddSensitivePermissions(
            new SensitivePermission(PurchasingPermissions.ReleaseHold, m, "فك إيقاف الدفع عن فاتورة مورد", "Release a bill's payment hold"),
            new SensitivePermission(PurchasingPermissions.ReceiveOverTolerance, m, "استلام فوق نسبة السماح", "Receive above the tolerance"));

        string K(string resource, PermissionAction action) => Permissions.Key(resource, action);
        string[] invoices = [AccessFacets.Invoices];

        // SPEC §4.1 matrix, "المشتريات": the purchasing officer executes, branch and finance managers approve, the accountant executes the bills
        // ("تنفيذ (الفواتير)": bills, debit notes, landed costs, returns), the storekeeper the receipts ("تنفيذ (الاستلام)") and the returns' goods,
        // the auditor reads. Bills are also the vendors' dues ("الحسابات والخزينة": the purchasing officer sees what vendors are owed).
        services.AddResourceAreas(
            ResourceArea.In(Requests, AccessArea.Purchasing),
            ResourceArea.In(Rfqs, AccessArea.Purchasing),
            ResourceArea.In(Orders, AccessArea.Purchasing),
            ResourceArea.In(Receipts, AccessArea.Purchasing, AccessFacets.Receiving),
            ResourceArea.In(Bills, AccessArea.Purchasing, invoices),
            ResourceArea.In(Bills, AccessArea.AccountingAndTreasury, AccessFacets.Payables),
            ResourceArea.In(Returns, AccessArea.Purchasing, AccessFacets.Invoices, AccessFacets.Receiving),
            ResourceArea.In(DebitNotes, AccessArea.Purchasing, invoices),
            ResourceArea.In(LandedCosts, AccessArea.Purchasing, invoices),
            ResourceArea.In(PriceLists, AccessArea.Purchasing),
            ResourceArea.In(Setup, AccessArea.Purchasing),
            ResourceArea.In(Setup, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Reports, AccessArea.Reports, AccessFacets.Purchasing, AccessFacets.Financial));

        // "طلب شراء داخلي من أي قسم": the storekeeper, the sales manager and the accountant raise requests too.
        PermissionAction[] request = [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Print];
        foreach (var role in new[] { SystemRoles.Storekeeper, SystemRoles.SalesManager, SystemRoles.Accountant })
        {
            services.AddDefaultRoleGrants(role, [.. request.Select(a => K(Requests, a))]);
        }

        // The storekeeper receives against orders: they see the orders (not their prices: no "view purchase price") and their returns' receipts.
        services.AddDefaultRoleGrants(SystemRoles.Storekeeper, K(Orders, PermissionAction.View), K(Orders, PermissionAction.Print));
        // The accountant books bills from receipts and orders, and sees the prices on them.
        services.AddDefaultRoleGrants(SystemRoles.Accountant, K(Orders, PermissionAction.View), K(Receipts, PermissionAction.View), K(PriceLists, PermissionAction.View));
        // The treasurer pays the bills (P7 voucher): they pick them in purchasing.
        services.AddDefaultRoleGrants(SystemRoles.Treasurer, K(Bills, PermissionAction.View), K(Bills, PermissionAction.Print));
        // Releasing a hold and receiving above the tolerance are approvals: the finance manager ("اعتماد المدفوعات") and the branch manager.
        services.AddDefaultRoleGrants(SystemRoles.FinanceManager, PurchasingPermissions.ReleaseHold, PurchasingPermissions.ReceiveOverTolerance);
        services.AddDefaultRoleGrants(SystemRoles.BranchManager, PurchasingPermissions.ReleaseHold, PurchasingPermissions.ReceiveOverTolerance);
        // "مسؤول مشتريات: طلبات عروض الأسعار، أوامر الشراء، ومتابعة الموردين" and "المحاسب: فواتير الموردين": the buyer prepares bills, debit notes and
        // landed costs, the accountant posts them (the buyer never books what the company owes).
        services.AddDefaultGrantExclusions(SystemRoles.PurchasingOfficer,
            K(Bills, PermissionAction.Post), K(DebitNotes, PermissionAction.Post), K(LandedCosts, PermissionAction.Post), K(Setup, PermissionAction.Create), K(Setup, PermissionAction.Edit));
        services.AddDefaultGrantExclusions(SystemRoles.BranchManager, K(Setup, PermissionAction.Create), K(Setup, PermissionAction.Edit));
    }

    /// <summary>Daily: the late-order and bill-due alerts in every tenant (when the host runs Hangfire).</summary>
    private sealed class PurchasingJobsTask(IConfiguration configuration) : IStartupTask
    {
        public int Order => 260;

        public Task RunAsync(IServiceProvider services, CancellationToken ct)
        {
            if (configuration.GetValue("Jobs:Enabled", true) && services.GetService<IRecurringJobManager>() is { } jobs)
            {
                jobs.AddOrUpdate<PurchasingAlertsJob>("pu:alerts", j => j.RunAsync(CancellationToken.None), Cron.Daily(6, 30));
            }

            return Task.CompletedTask;
        }
    }
}

/// <summary>Tax codes and categories on purchasing lines stay in use (they cannot be deleted while a line names them).</summary>
internal sealed class PurchasingTaxReferences(PurchasingDbContext db) : ITaxReferenceChecker
{
    public async Task<bool> UsesTaxCodeAsync(Guid taxCodeId, CancellationToken ct = default)
    {
        var code = taxCodeId.ToString();
        return await db.OrderLines.AnyAsync(l => l.WithholdingTaxCodeId == taxCodeId || (l.TaxCodeIds != null && l.TaxCodeIds.Contains(code)), ct)
               || await db.BillLines.AnyAsync(l => l.WithholdingTaxCodeId == taxCodeId || (l.TaxCodeIds != null && l.TaxCodeIds.Contains(code)), ct)
               || await db.DebitNoteLines.AnyAsync(l => l.TaxCodeIds != null && l.TaxCodeIds.Contains(code), ct)
               || await db.LandedCostCharges.AnyAsync(l => l.TaxCodeIds != null && l.TaxCodeIds.Contains(code), ct);
    }

    public async Task<bool> UsesTaxCategoryAsync(Guid taxCategoryId, CancellationToken ct = default) =>
        await db.OrderLines.AnyAsync(l => l.TaxCategoryId == taxCategoryId, ct) || await db.BillLines.AnyAsync(l => l.TaxCategoryId == taxCategoryId, ct)
        || await db.LandedCostCharges.AnyAsync(l => l.TaxCategoryId == taxCategoryId, ct);
}
