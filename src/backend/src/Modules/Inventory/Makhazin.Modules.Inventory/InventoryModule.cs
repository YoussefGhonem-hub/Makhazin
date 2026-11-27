using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Application;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using P = Makhazin.Modules.Accounting.Contracts.PostingPurposes;

namespace Makhazin.Modules.Inventory;

/// <summary>
/// P9: items, units, barcodes and variants, warehouses and locations, the stock ledger with value entries, weighted-average and FIFO
/// costing per company, late costs and negative stock, and the manual inventory documents (ADR 0010). The screens and endpoints follow the
/// <c>inventory</c> module key; the stock ledger and catalogue contracts always work, like the posting engine, because P11–P13 post
/// stock inside their own documents whatever the plan.
/// </summary>
public sealed class InventoryModule : IModule
{
    public const string Items = "inv.items";
    public const string Categories = "inv.categories";
    public const string Units = "inv.units";
    public const string Warehouses = "inv.warehouses";
    public const string Opening = "inv.opening";
    public const string Scrap = "inv.scrap";
    public const string InternalIssue = "inv.internalIssue";
    public const string Stock = "inv.stock";
    public const string Setup = "inv.setup";
    public const string Reports = "inv.reports";

    // P10 (ADR 0011).
    public const string Flows = "inv.flows";
    public const string Transfers = "inv.transfers";
    public const string TransferRequests = "inv.transferRequests";
    public const string Counts = "inv.counts";
    public const string Replenishment = "inv.replenishment";
    public const string Labels = "inv.labels";
    public const string PickListPrintable = "inv.pickList";

    public ModuleInfo Info { get; } = new(ModuleKeys.Inventory, "المخازن", "Inventory", IsSystem: false);

    /// <summary>The permission resource of a document type.</summary>
    public static string ResourceOf(string typeKey) => typeKey switch
    {
        InventoryDocumentTypes.Opening => Opening,
        InventoryDocumentTypes.Scrap => Scrap,
        InventoryDocumentTypes.InternalIssue => InternalIssue,
        InventoryDocumentTypes.Transfer => Transfers,
        InventoryDocumentTypes.TransferRequest => TransferRequests,
        InventoryDocumentTypes.Count => Counts,
        _ => throw SharedKernel.ApiException.NotFound(CoreErrorCodes.UnknownDocumentType),
    };

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<InventoryDbContext>(InventoryDbContext.SchemaName, order: 90);

        // The inventory contract for P10–P13.
        services.AddScoped<InventoryAccess>();
        services.AddScoped<CostingService>();
        services.AddScoped<StockLedgerService>();
        services.AddScoped<IStockLedger>(sp => sp.GetRequiredService<StockLedgerService>());
        services.AddScoped<IStockQueries, StockQueries>();
        services.AddScoped<ItemCatalog>();
        services.AddScoped<IItemCatalog>(sp => sp.GetRequiredService<ItemCatalog>());
        services.AddScoped<IItemVendors, ItemVendors>();
        services.AddScoped<IWarehouseDirectory, WarehouseDirectory>();
        services.AddScoped<IInventoryCatalogSnapshot, CatalogSnapshotService>();
        services.AddScoped<ISaveChangesGuard, StockGuard>();
        services.AddPostingGroupSource<ItemGroupSource>();
        services.AddTaxReferenceChecker<InventoryTaxReferences>();

        services.AddScoped<ItemService>();
        services.AddScoped<WarehouseService>();
        services.AddScoped<InventorySetupService>();
        services.AddScoped<InventoryDocumentService>();
        services.AddScoped<InventoryDocumentPosting>();
        services.AddScoped<InventoryReports>();
        services.AddScoped<StockIntegrity>();
        services.AddScoped<ExpiryAlerts>();
        services.AddScoped<ExpiryAlertJob>();
        services.AddScoped<ITenantSeeder, InventorySeeder>();
        services.AddSingleton<IStartupTask, InventoryJobsTask>();

        const string m = ModuleKeys.Inventory;
        services.AddDocumentType<OpeningStore>(new DocumentTypeDefinition(InventoryDocumentTypes.Opening, m, "رصيد أول المدة", "Opening stock", Opening, "OS",
            "/inventory/openings/{id}"));
        services.AddDocumentType<ScrapStore>(new DocumentTypeDefinition(InventoryDocumentTypes.Scrap, m, "إهلاك وتالف", "Scrap and damage", Scrap, "SCR",
            "/inventory/scraps/{id}"));
        services.AddDocumentType<InternalIssueStore>(new DocumentTypeDefinition(InventoryDocumentTypes.InternalIssue, m, "صرف داخلي وعينات", "Internal issue and samples",
            InternalIssue, "IIS", "/inventory/internal-issues/{id}"));

        services.AddListSource<ItemsList>();
        services.AddListSource<WarehousesList>();
        services.AddListSource<StockList>();
        services.AddListSource<MovementsList>();
        services.AddListSource<BatchesList>();
        services.AddListSource<SerialsList>();
        services.AddListSource<OpeningsList>();
        services.AddListSource<ScrapsList>();
        services.AddListSource<InternalIssuesList>();
        services.AddSearchProvider<ItemSearch>();
        services.AddSearchProvider<BatchSearch>();
        services.AddSearchProvider<SerialSearch>();
        services.AddSearchProvider<OpeningSearch>();
        services.AddSearchProvider<ScrapSearch>();
        services.AddSearchProvider<InternalIssueSearch>();
        services.AddImportDefinition<ItemsImport>();
        services.AddImportDefinition<OpeningStockImport>();
        services.AddPrintModel<OpeningPrint>();
        services.AddPrintModel<ScrapPrint>();
        services.AddPrintModel<InternalIssuePrint>();
        services.AddRecyclable<OpeningRecyclable>();
        services.AddRecyclable<ScrapRecyclable>();
        services.AddRecyclable<InternalIssueRecyclable>();
        services.AddRecyclable<ItemRecyclable>();
        services.AddRecyclable<WarehouseRecyclable>();
        services.AddRecyclable<UnitRecyclable>();
        services.AddRecyclable<CategoryRecyclable>();
        services.AddRecyclable<GroupRecyclable>();
        services.AddRecyclable<BrandRecyclable>();
        services.AddCustomizableEntity(new CustomizableEntity(Item.EntityType, m, "الأصناف", "Items",
            Permissions.Key(Items, PermissionAction.View), Permissions.Key(Items, PermissionAction.Edit)));
        services.AddCustomizableEntity(new CustomizableEntity(Warehouse.EntityType, m, "المخازن", "Warehouses",
            Permissions.Key(Warehouses, PermissionAction.View), Permissions.Key(Warehouses, PermissionAction.Edit)));
        foreach (var type in InventoryDocumentRules.Types)
        {
            services.AddCustomizableEntity(new CustomizableEntity(type, m, DocumentName(type).Ar, DocumentName(type).En,
                Permissions.Key(ResourceOf(type), PermissionAction.View), Permissions.Key(ResourceOf(type), PermissionAction.Edit)));
        }

        services.AddTimelineEntity(Item.EntityType, Permissions.Key(Items, PermissionAction.View), Permissions.Key(Items, PermissionAction.Edit));
        services.AddTimelineEntity(Warehouse.EntityType, Permissions.Key(Warehouses, PermissionAction.View), Permissions.Key(Warehouses, PermissionAction.Edit));
        services.AddAlerts(new AlertDefinition(ExpiryAlertJob.Alert, m, "تشغيلة قربت تنتهي", "A batch is close to expiry", [NotificationChannel.InApp, NotificationChannel.Email]));

        services.AddPostingPurposes(
            new PostingPurposeDefinition(P.InternalConsumption, m, "المخزون", "Inventory", "صرف داخلي وعينات", "Internal use and samples", ByItemGroup: true));

        RegisterOperations(services);

        const string group = "المخازن";
        const string groupEn = "Inventory";
        services.AddPermissions(
            new PermissionResource(Items, m, group, groupEn, "الأصناف والوحدات والباركود والموردون المعتمدون", "Items, their units, barcodes and approved vendors", Permissions.Crud),
            new PermissionResource(Categories, m, group, groupEn, "التصنيفات والمجموعات والماركات", "Categories, groups and brands", Permissions.Crud),
            new PermissionResource(Units, m, group, groupEn, "وحدات القياس", "Units of measure", Permissions.Crud),
            new PermissionResource(Warehouses, m, group, groupEn, "المخازن والمواقع", "Warehouses and locations", Permissions.Crud),
            new PermissionResource(Opening, m, group, groupEn, "أرصدة أول المدة", "Opening stock", Permissions.AllDocumentActions),
            new PermissionResource(Scrap, m, group, groupEn, "الإهلاك والتالف", "Scrap and damage", Permissions.AllDocumentActions),
            new PermissionResource(InternalIssue, m, group, groupEn, "الصرف الداخلي والعينات", "Internal issue and samples", Permissions.AllDocumentActions),
            new PermissionResource(Stock, m, group, groupEn, "الأرصدة والحركات والتشغيلات والأرقام المسلسلة", "Stock, movements, batches and serials",
                [PermissionAction.View, PermissionAction.Export]),
            new PermissionResource(Setup, m, group, groupEn, "إعدادات المخازن وصيغ باركود الموازين", "Inventory settings and scale-barcode formats",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(Reports, m, group, groupEn, "تقارير المخازن", "Inventory reports", [PermissionAction.View, PermissionAction.Print, PermissionAction.Export]));

        string K(string resource, PermissionAction action) => Permissions.Key(resource, action);
        PermissionAction[] execute = [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Post, PermissionAction.Print];

        // SPEC §4.1: the storekeeper executes receipts, issues and counts in their warehouses, without seeing costs ("من غير تكلفة").
        services.AddDefaultRoleGrants(SystemRoles.Storekeeper,
        [
            K(Items, PermissionAction.View), K(Items, PermissionAction.Create), K(Items, PermissionAction.Edit), K(Items, PermissionAction.Export),
            K(Categories, PermissionAction.View), K(Units, PermissionAction.View), K(Warehouses, PermissionAction.View),
            .. new[] { Opening, Scrap, InternalIssue }.SelectMany(r => execute.Select(a => K(r, a))),
            K(Stock, PermissionAction.View), K(Stock, PermissionAction.Export),
            K(Reports, PermissionAction.View), K(Reports, PermissionAction.Print), K(Reports, PermissionAction.Export),
        ]);
        // The accountant reads inventory and its valuation (with costs: sensitive.viewCost is theirs by default) and keeps the setup.
        services.AddDefaultRoleGrants(SystemRoles.Accountant,
        [
            .. new[] { Items, Categories, Units, Warehouses }.SelectMany(r => new[] { K(r, PermissionAction.View), K(r, PermissionAction.Export) }),
            .. new[] { Opening, Scrap, InternalIssue }.SelectMany(r => new[] { K(r, PermissionAction.View), K(r, PermissionAction.Print), K(r, PermissionAction.Export) }),
            K(Stock, PermissionAction.View), K(Stock, PermissionAction.Export), K(Setup, PermissionAction.View),
            K(Reports, PermissionAction.View), K(Reports, PermissionAction.Print), K(Reports, PermissionAction.Export),
        ]);
        // Purchasing sees items (and keeps their approved vendors) and stock; sales reps see items and what is available.
        services.AddDefaultRoleGrants(SystemRoles.PurchasingOfficer,
            K(Items, PermissionAction.View), K(Items, PermissionAction.Edit), K(Categories, PermissionAction.View), K(Units, PermissionAction.View),
            K(Warehouses, PermissionAction.View), K(Stock, PermissionAction.View));
        services.AddDefaultRoleGrants(SystemRoles.SalesRep, K(Items, PermissionAction.View), K(Warehouses, PermissionAction.View), K(Stock, PermissionAction.View));

        // SPEC §4.1 matrix, "المخازن": items and stock are what a sales rep sees ("عرض (المتاح)"); the settings (costing) are also a
        // financial setting; the reports are inventory reports (costs stay hidden without sensitive.viewCost) and financial ones (valuation).
        string[] availability = [AccessFacets.Availability];
        services.AddResourceAreas(
            ResourceArea.In(Items, AccessArea.Inventory, availability),
            ResourceArea.In(Categories, AccessArea.Inventory, availability),
            ResourceArea.In(Units, AccessArea.Inventory, availability),
            ResourceArea.In(Warehouses, AccessArea.Inventory, availability),
            ResourceArea.In(Opening, AccessArea.Inventory),
            ResourceArea.In(Scrap, AccessArea.Inventory),
            ResourceArea.In(InternalIssue, AccessArea.Inventory),
            ResourceArea.In(Stock, AccessArea.Inventory, availability),
            ResourceArea.In(Setup, AccessArea.Inventory),
            ResourceArea.In(Setup, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Reports, AccessArea.Reports, AccessFacets.Inventory, AccessFacets.Financial));
        // The costing settings are not the storekeeper's or the branch's to change.
        services.AddDefaultGrantExclusions(SystemRoles.Storekeeper, K(Setup, PermissionAction.Create), K(Setup, PermissionAction.Edit));
        services.AddDefaultGrantExclusions(SystemRoles.BranchManager, K(Setup, PermissionAction.Create), K(Setup, PermissionAction.Edit));
    }

    private static (string Ar, string En) DocumentName(string type) => type switch
    {
        InventoryDocumentTypes.Opening => ("أرصدة أول المدة", "Opening stock"),
        InventoryDocumentTypes.Scrap => ("الإهلاك والتالف", "Scrap and damage"),
        _ => ("الصرف الداخلي والعينات", "Internal issues and samples"),
    };

    /// <summary>
    /// P10 (ADR 0011): warehouse flows, transfers and transfer requests, counts, reservations and expected receipts, issue rules, replenishment,
    /// scanning, in-store barcodes and labels, and their reports. Kept apart from the P9 registration; the same schema and context.
    /// </summary>
    private static void RegisterOperations(IServiceCollection services)
    {
        const string m = ModuleKeys.Inventory;

        // The contracts for P11–P13.
        services.AddScoped<IssueRulesService>();
        services.AddScoped<IIssueRules>(sp => sp.GetRequiredService<IssueRulesService>());
        services.AddScoped<StockCommitmentService>();
        services.AddScoped<IStockCommitments>(sp => sp.GetRequiredService<StockCommitmentService>());
        services.AddScoped<WarehouseFlowService>();
        services.AddScoped<IWarehouseFlows>(sp => sp.GetRequiredService<WarehouseFlowService>());
        services.AddScoped<ScanResolver>();
        services.AddScoped<IScanResolver>(sp => sp.GetRequiredService<ScanResolver>());

        services.AddScoped<BarcodeService>();
        services.AddScoped<TransferService>();
        services.AddScoped<TransferPosting>();
        services.AddScoped<CountService>();
        services.AddScoped<CountPosting>();
        services.AddScoped<ReplenishmentService>();
        services.AddScoped<ReplenishmentJob>();
        services.AddScoped<LabelService>();
        services.AddScoped<OperationsReports>();

        services.AddDocumentType<TransferStore>(new DocumentTypeDefinition(InventoryDocumentTypes.Transfer, m, "تحويل مخزني", "Stock transfer", Transfers, "TRF",
            "/inventory/transfers/{id}"));
        services.AddDocumentType<TransferRequestStore>(new DocumentTypeDefinition(InventoryDocumentTypes.TransferRequest, m, "طلب تحويل", "Transfer request", TransferRequests, "TRQ",
            "/inventory/transfer-requests/{id}"));
        services.AddDocumentType<CountStore>(new DocumentTypeDefinition(InventoryDocumentTypes.Count, m, "جلسة جرد", "Stock count", Counts, "CNT", "/inventory/counts/{id}"));

        services.AddListSource<TransfersList>();
        services.AddListSource<TransferRequestsList>();
        services.AddListSource<CountsList>();
        services.AddListSource<FlowsList>();
        services.AddListSource<ReorderRulesList>();
        services.AddListSource<SuggestionsList>();
        services.AddListSource<AvailabilityList>();
        services.AddListSource<CommitmentsList>();
        services.AddListSource<CostAdjustmentsList>();
        services.AddListSource<UnitsList>();
        services.AddListSource<CategoriesList>();
        services.AddListSource<GroupsList>();
        services.AddListSource<BrandsList>();
        services.AddSearchProvider<TransferSearch>();
        services.AddSearchProvider<TransferRequestSearch>();
        services.AddSearchProvider<CountSearch>();
        services.AddSearchProvider<FlowSearch>();
        services.AddImportDefinition<ReorderRulesImport>();
        services.AddImportDefinition<CountLinesImport>();
        services.AddPrintModel<TransferPrint>();
        services.AddPrintModel<TransferRequestPrint>();
        services.AddPrintModel<CountPrint>();
        services.AddPrintable(new PrintableDefinition(PickListPrintable, m, "قائمة التجهيز", "Pick list", Permissions.Key(Flows, PermissionAction.Print)));
        services.AddRecyclable<TransferRecyclable>();
        services.AddRecyclable<TransferRequestRecyclable>();
        services.AddRecyclable<CountRecyclable>();
        services.AddRecyclable<LabelTemplateRecyclable>();
        foreach (var (type, resource, ar, en) in new[]
                 {
                     (InventoryDocumentTypes.Transfer, Transfers, "التحويلات المخزنية", "Stock transfers"),
                     (InventoryDocumentTypes.TransferRequest, TransferRequests, "طلبات التحويل", "Transfer requests"),
                     (InventoryDocumentTypes.Count, Counts, "جلسات الجرد", "Stock counts"),
                     (InventorySourceTypes.WarehouseReceipt, Flows, "أذون الاستلام بالمخزن", "Warehouse receipts"),
                     (InventorySourceTypes.WarehouseShipment, Flows, "أذون التسليم بالمخزن", "Warehouse deliveries"),
                 })
        {
            services.AddCustomizableEntity(new CustomizableEntity(type, m, ar, en, Permissions.Key(resource, PermissionAction.View), Permissions.Key(resource, PermissionAction.Edit)));
        }

        services.AddTimelineEntity(InventorySourceTypes.WarehouseReceipt, Permissions.Key(Flows, PermissionAction.View), Permissions.Key(Flows, PermissionAction.Edit));
        services.AddTimelineEntity(InventorySourceTypes.WarehouseShipment, Permissions.Key(Flows, PermissionAction.View), Permissions.Key(Flows, PermissionAction.Edit));
        services.AddAlerts(new AlertDefinition(ReplenishmentService.Alert, m, "صنف تحت حد إعادة الطلب", "An item is below its reorder point",
            [NotificationChannel.InApp, NotificationChannel.Email]));
        services.AddSensitivePermissions(new SensitivePermission(IssueRulesService.OverridePermission, m, "تجاوز قاعدة الصرف (FEFO)", "Override the issue rule (FEFO)"));

        const string group = "المخازن";
        const string groupEn = "Inventory";
        services.AddPermissions(
            new PermissionResource(Flows, m, group, groupEn, "الاستلام والتسليم بالخطوات", "Warehouse receipts and deliveries (steps)",
                [PermissionAction.View, PermissionAction.Edit, PermissionAction.Cancel, PermissionAction.Print, PermissionAction.Export]),
            new PermissionResource(Transfers, m, group, groupEn, "التحويلات المخزنية", "Stock transfers", Permissions.AllDocumentActions),
            new PermissionResource(TransferRequests, m, group, groupEn, "طلبات التحويل", "Transfer requests", Permissions.AllDocumentActions),
            new PermissionResource(Counts, m, group, groupEn, "الجرد", "Stock counts", Permissions.AllDocumentActions),
            new PermissionResource(Replenishment, m, group, groupEn, "حدود وإعادة الطلب", "Reorder rules and replenishment",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Export]),
            new PermissionResource(Labels, m, group, groupEn, "الملصقات والباركود", "Labels and barcodes",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Print]));

        string K(string resource, PermissionAction action) => Permissions.Key(resource, action);

        // The storekeeper runs the flows, ships and receives transfers, asks for transfers and counts, but neither approves nor posts a count's
        // adjustment (nor sees a blind count's book quantity) and sees no cost.
        services.AddDefaultRoleGrants(SystemRoles.Storekeeper,
        [
            .. new[] { PermissionAction.View, PermissionAction.Edit, PermissionAction.Print, PermissionAction.Export }.Select(a => K(Flows, a)),
            .. new[] { PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Post, PermissionAction.Print, PermissionAction.Export }.Select(a => K(Transfers, a)),
            .. new[] { PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Print }.Select(a => K(TransferRequests, a)),
            .. new[] { PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Print }.Select(a => K(Counts, a)),
            K(Replenishment, PermissionAction.View), K(Labels, PermissionAction.View), K(Labels, PermissionAction.Print),
        ]);
        // The accountant reviews: approves and posts counts, sees transfers, requests, flows and replenishment.
        services.AddDefaultRoleGrants(SystemRoles.Accountant,
        [
            .. new[] { Flows, Transfers, TransferRequests }.SelectMany(r => new[] { K(r, PermissionAction.View), K(r, PermissionAction.Print), K(r, PermissionAction.Export) }),
            .. new[] { PermissionAction.View, PermissionAction.Approve, PermissionAction.Post, PermissionAction.Cancel, PermissionAction.Print, PermissionAction.Export }.Select(a => K(Counts, a)),
            K(Replenishment, PermissionAction.View), K(Replenishment, PermissionAction.Export),
        ]);
        // Purchasing keeps the min / max and turns suggestions into requests.
        services.AddDefaultRoleGrants(SystemRoles.PurchasingOfficer,
        [
            .. new[] { PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Export }.Select(a => K(Replenishment, a)),
            K(TransferRequests, PermissionAction.View), K(TransferRequests, PermissionAction.Create), K(TransferRequests, PermissionAction.Edit), K(Flows, PermissionAction.View),
        ]);
        services.AddDefaultRoleGrants(SystemRoles.SalesRep, K(Flows, PermissionAction.View));
        services.AddDefaultRoleGrants(SystemRoles.Cashier, K(Labels, PermissionAction.View), K(Labels, PermissionAction.Print));

        // SPEC §4.1 matrix: warehouse operations are "المخازن" (the storekeeper executes, the branch manager approves); replenishment is
        // also purchasing's. P11 and P12 tag their own receipts ("الاستلام") and deliveries ("التسليم") for the storekeeper.
        services.AddResourceAreas(
            ResourceArea.In(Flows, AccessArea.Inventory),
            ResourceArea.In(Transfers, AccessArea.Inventory),
            ResourceArea.In(TransferRequests, AccessArea.Inventory),
            ResourceArea.In(Counts, AccessArea.Inventory),
            ResourceArea.In(Replenishment, AccessArea.Inventory),
            ResourceArea.In(Replenishment, AccessArea.Purchasing),
            ResourceArea.In(Labels, AccessArea.Inventory));
        // The storekeeper counts but neither posts a count's adjustment nor exports a blind count (its book quantities).
        services.AddDefaultGrantExclusions(SystemRoles.Storekeeper, K(Counts, PermissionAction.Post), K(Counts, PermissionAction.Export));
        // The branch manager may pick another batch than FEFO when approving branch documents.
        services.AddDefaultRoleGrants(SystemRoles.BranchManager, IssueRulesService.OverridePermission);
    }

    /// <summary>Daily: the batch-expiry alert and the replenishment run (with the below-reorder alert) in every tenant (when the host runs Hangfire).</summary>
    private sealed class InventoryJobsTask(IConfiguration configuration) : IStartupTask
    {
        public int Order => 250;

        public Task RunAsync(IServiceProvider services, CancellationToken ct)
        {
            if (configuration.GetValue("Jobs:Enabled", true) && services.GetService<IRecurringJobManager>() is { } jobs)
            {
                jobs.AddOrUpdate<ExpiryAlertJob>("inv:batch-expiry", j => j.RunAsync(CancellationToken.None), Cron.Daily(5, 30));
                jobs.AddOrUpdate<ReplenishmentJob>("inv:replenishment", j => j.RunAsync(CancellationToken.None), Cron.Daily(6, 0));
            }

            return Task.CompletedTask;
        }
    }
}
