using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Accounting.Application;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using P = Makhazin.Modules.Accounting.Contracts.PostingPurposes;

namespace Makhazin.Modules.Accounting;

/// <summary>
/// P5: the general ledger and posting engine (ADR 0006). The screens and endpoints follow the <c>accounting</c>
/// module key; the posting contract (<see cref="IJournalPoster"/>, <see cref="IPostingSetup"/>, <see cref="IExchangeRates"/>)
/// always works, because every posted document creates its journal entry (rule R5).
/// </summary>
public sealed class AccountingModule : IModule
{
    public const string Accounts = "gl.accounts";
    public const string Journals = "gl.journals";
    public const string Periods = "gl.periods";
    public const string Currencies = "gl.currencies";
    public const string PostingSetup = "gl.postingSetup";
    public const string Dimensions = "gl.dimensions";
    public const string Reports = "gl.reports";

    /// <summary>The entity type of accounts for custom fields and the recycle bin.</summary>
    public const string AccountEntity = "gl.account";

    public ModuleInfo Info { get; } = new(ModuleKeys.Accounting, "الحسابات", "Accounting", IsSystem: false);

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<AccountingDbContext>(AccountingDbContext.SchemaName, order: 50);

        // The posting contract for P6–P13.
        services.AddScoped<AccountingCache>();
        services.AddScoped<FiscalCalendarService>();
        services.AddScoped<JournalPoster>();
        services.AddScoped<IJournalPoster>(sp => sp.GetRequiredService<JournalPoster>());
        services.AddScoped<PostingSetupService>();
        services.AddScoped<IPostingSetup>(sp => sp.GetRequiredService<PostingSetupService>());
        services.AddScoped<IExchangeRates, ExchangeRateService>();
        services.AddScoped<IGeneralLedger, GeneralLedgerService>();
        services.AddScoped<IDimensionDirectory, DimensionDirectory>();
        services.AddScoped<ISaveChangesGuard, LedgerGuard>();

        services.AddScoped<ChartService>();
        services.AddScoped<ManualJournalService>();
        services.AddScoped<PeriodService>();
        services.AddScoped<YearEndService>();
        services.AddScoped<FxRevaluationService>();
        services.AddScoped<ReportService>();
        services.AddScoped<RecurringEntryRunner>();
        services.AddScoped<AutoReversalRunner>();
        services.AddScoped<RecurringJournalJob>();
        services.AddScoped<AutoReversalJob>();
        services.AddScoped<ITenantSeeder, AccountingSeeder>();
        services.AddSingleton<IStartupTask, AccountingJobsTask>();

        services.AddDocumentType<ManualJournalStore>(new DocumentTypeDefinition(
            ManualJournal.Type, ModuleKeys.Accounting, "قيد يومية", "Journal entry", Journals, "JV", "/accounting/journals/{id}"));
        services.AddListSource<AccountsList>();
        services.AddListSource<JournalsList>();
        services.AddListSource<RatesList>();
        services.AddSearchProvider<AccountSearch>();
        services.AddImportDefinition<AccountsImport>();
        services.AddImportDefinition<OpeningBalancesImport>();
        services.AddImportDefinition<RatesImport>();
        services.AddPrintModel<JournalVoucherPrint>();
        services.AddRecyclable<JournalRecyclable>();
        services.AddRecyclable<AccountRecyclable>();
        services.AddCustomizableEntity(new CustomizableEntity(ManualJournal.Type, ModuleKeys.Accounting, "قيود اليومية", "Journal entries",
            Permissions.Key(Journals, PermissionAction.View), Permissions.Key(Journals, PermissionAction.Edit)));
        services.AddCustomizableEntity(new CustomizableEntity(AccountEntity, ModuleKeys.Accounting, "الحسابات", "Accounts",
            Permissions.Key(Accounts, PermissionAction.View), Permissions.Key(Accounts, PermissionAction.Edit)));

        services.AddPostingPurposes(Purposes());

        const string group = "الحسابات";
        const string groupEn = "Accounting";
        services.AddPermissions(
            new PermissionResource(Accounts, ModuleKeys.Accounting, group, groupEn, "دليل الحسابات", "Chart of accounts", Permissions.Crud),
            new PermissionResource(Journals, ModuleKeys.Accounting, group, groupEn, "قيود اليومية", "Journal entries", Permissions.AllDocumentActions),
            new PermissionResource(Periods, ModuleKeys.Accounting, group, groupEn, "السنوات والفترات المالية (الإقفال وإعادة الفتح)", "Fiscal years and periods (close, reopen)",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(Currencies, ModuleKeys.Accounting, group, groupEn, "العملات وأسعار الصرف", "Currencies and exchange rates", Permissions.Crud),
            new PermissionResource(PostingSetup, ModuleKeys.Accounting, group, groupEn, "إعدادات الترحيل", "Posting setup", [PermissionAction.View, PermissionAction.Edit]),
            new PermissionResource(Dimensions, ModuleKeys.Accounting, group, groupEn, "الأبعاد ومراكز التكلفة", "Dimensions and cost centers", Permissions.Crud),
            new PermissionResource(Reports, ModuleKeys.Accounting, group, groupEn, "التقارير المالية", "Financial reports",
                [PermissionAction.View, PermissionAction.Print, PermissionAction.Export]));
        services.AddSensitivePermissions(
            new SensitivePermission(Permissions.Sensitive.PostClosedPeriod, ModuleKeys.Accounting, "الترحيل في فترة مقفولة", "Post into a closed period"));

        // SPEC §4.1: the accountant posts journals and runs the reports, but does not close periods or change the chart without a grant.
        services.AddDefaultRoleGrants(SystemRoles.Accountant,
            Permissions.Key(Accounts, PermissionAction.View), Permissions.Key(Accounts, PermissionAction.Export),
            Permissions.Key(Journals, PermissionAction.View), Permissions.Key(Journals, PermissionAction.Create), Permissions.Key(Journals, PermissionAction.Edit),
            Permissions.Key(Journals, PermissionAction.Post), Permissions.Key(Journals, PermissionAction.Print), Permissions.Key(Journals, PermissionAction.Export),
            Permissions.Key(Periods, PermissionAction.View),
            Permissions.Key(Currencies, PermissionAction.View), Permissions.Key(Currencies, PermissionAction.Create), Permissions.Key(Currencies, PermissionAction.Edit),
            Permissions.Key(PostingSetup, PermissionAction.View),
            Permissions.Key(Dimensions, PermissionAction.View), Permissions.Key(Dimensions, PermissionAction.Create), Permissions.Key(Dimensions, PermissionAction.Edit),
            Permissions.Key(Reports, PermissionAction.View), Permissions.Key(Reports, PermissionAction.Print), Permissions.Key(Reports, PermissionAction.Export));

        // SPEC §4.1 matrix: the ledger is "الحسابات والخزينة"; the posting setup and the periods are also financial settings (the finance
        // manager's "إعدادات الحسابات، قفل الفترات، الإقفال"), and the financial reports are the accountant's reports ("المالية").
        services.AddResourceAreas(
            ResourceArea.In(Accounts, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Journals, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Periods, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Periods, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Currencies, AccessArea.AccountingAndTreasury),
            ResourceArea.In(PostingSetup, AccessArea.AccountingAndTreasury),
            ResourceArea.In(PostingSetup, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Dimensions, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Reports, AccessArea.Reports, AccessFacets.Financial));
        // "مايقفلش فترة ومايعدّلش دليل الحسابات إلا بصلاحية": closing periods, the chart and the posting setup stay out of the accountant's defaults.
        services.AddDefaultGrantExclusions(SystemRoles.Accountant,
            Permissions.Key(Accounts, PermissionAction.Create), Permissions.Key(Accounts, PermissionAction.Edit),
            Permissions.Key(Periods, PermissionAction.Create), Permissions.Key(Periods, PermissionAction.Edit),
            Permissions.Key(PostingSetup, PermissionAction.Edit));
        // The finance manager closes periods and posts the corrections of a closed period.
        services.AddDefaultRoleGrants(SystemRoles.FinanceManager, Permissions.Sensitive.PostClosedPeriod);

        // Reference data the other roles' documents pick from (read only): the voucher, internal issue and purchase line accounts and
        // cost centers, and the currency and day's rate of vouchers, purchase and sales documents.
        foreach (var role in new[] { SystemRoles.Treasurer, SystemRoles.Storekeeper, SystemRoles.PurchasingOfficer })
        {
            services.AddDefaultRoleGrants(role, Permissions.Key(Accounts, PermissionAction.View), Permissions.Key(Dimensions, PermissionAction.View));
        }

        foreach (var role in new[] { SystemRoles.Treasurer, SystemRoles.PurchasingOfficer, SystemRoles.SalesRep, SystemRoles.SalesManager })
        {
            services.AddDefaultRoleGrants(role, Permissions.Key(Currencies, PermissionAction.View));
        }
    }

    private static PostingPurposeDefinition[] Purposes()
    {
        const string m = ModuleKeys.Accounting;
        PostingPurposeDefinition D(string key, string groupAr, string groupEn, string ar, string en, bool item = false, bool partner = false) =>
            new(key, m, groupAr, groupEn, ar, en, item, partner);
        return
        [
            D(P.Sales, "المبيعات", "Sales", "المبيعات", "Sales", item: true, partner: true),
            D(P.SalesReturns, "المبيعات", "Sales", "مردودات المبيعات", "Sales returns", item: true, partner: true),
            D(P.SalesDiscounts, "المبيعات", "Sales", "الخصم المسموح به", "Sales discounts", item: true, partner: true),
            D(P.Receivable, "العملاء والموردون", "Partners", "العملاء", "Receivables", partner: true),
            D(P.CustomerAdvances, "العملاء والموردون", "Partners", "دفعات مقدمة من العملاء", "Customer advances", partner: true),
            D(P.Payable, "العملاء والموردون", "Partners", "الموردون", "Payables", partner: true),
            D(P.VendorAdvances, "العملاء والموردون", "Partners", "دفعات مقدمة للموردين", "Vendor advances", partner: true),
            D(P.PurchaseDiscounts, "المشتريات", "Purchasing", "الخصم المكتسب", "Purchase discounts", item: true, partner: true),
            D(P.Inventory, "المخزون", "Inventory", "المخزون", "Inventory", item: true),
            D(P.CostOfGoodsSold, "المخزون", "Inventory", "تكلفة البضاعة المباعة", "Cost of goods sold", item: true, partner: true),
            D(P.GoodsReceivedNotInvoiced, "المخزون", "Inventory", "بضاعة مستلمة لم تُفوتر", "Goods received not invoiced", item: true),
            D(P.InventoryDifferences, "المخزون", "Inventory", "فروق الجرد", "Inventory count differences", item: true),
            D(P.Scrap, "المخزون", "Inventory", "الهالك والتالف", "Scrap and damage", item: true),
            D(P.InputVat, "الضرائب", "Taxes", "ضريبة القيمة المضافة - مدخلات", "Input VAT"),
            D(P.OutputVat, "الضرائب", "Taxes", "ضريبة القيمة المضافة - مخرجات", "Output VAT"),
            D(P.WithholdingTaxPayable, "الضرائب", "Taxes", "ضريبة الخصم المستحقة", "Withholding tax payable"),
            D(P.WithholdingTaxReceivable, "الضرائب", "Taxes", "ضريبة الخصم لدى الغير", "Withholding tax receivable"),
            D(P.TableTax, "الضرائب", "Taxes", "ضريبة الجدول", "Table tax"),
            D(P.Cash, "الخزينة والبنوك", "Treasury", "الخزينة", "Cash"),
            D(P.Bank, "الخزينة والبنوك", "Treasury", "البنك", "Bank"),
            D(P.NotesReceivable, "الخزينة والبنوك", "Treasury", "أوراق القبض", "Notes receivable"),
            D(P.ChequesUnderCollection, "الخزينة والبنوك", "Treasury", "شيكات تحت التحصيل", "Cheques under collection"),
            D(P.NotesPayable, "الخزينة والبنوك", "Treasury", "أوراق الدفع", "Notes payable"),
            D(P.EmployeeCustody, "الخزينة والبنوك", "Treasury", "عهد الموظفين", "Employee custody"),
            D(P.BankCharges, "الخزينة والبنوك", "Treasury", "المصروفات البنكية", "Bank charges"),
            D(P.CashDifferences, "الخزينة والبنوك", "Treasury", "فروق الخزينة", "Cash differences"),
            D(P.FxRealizedGain, "العملات", "Currencies", "أرباح فروق العملة المحققة", "Realized FX gain"),
            D(P.FxRealizedLoss, "العملات", "Currencies", "خسائر فروق العملة المحققة", "Realized FX loss"),
            D(P.FxUnrealizedGain, "العملات", "Currencies", "أرباح فروق العملة غير المحققة", "Unrealized FX gain"),
            D(P.FxUnrealizedLoss, "العملات", "Currencies", "خسائر فروق العملة غير المحققة", "Unrealized FX loss"),
            D(P.RetainedEarnings, "الإقفال", "Closing", "الأرباح المرحلة", "Retained earnings"),
            D(P.OpeningBalances, "الإقفال", "Closing", "الأرصدة الافتتاحية", "Opening balances"),
            D(P.Rounding, "الإقفال", "Closing", "فروق التقريب", "Rounding differences"),
        ];
    }

    /// <summary>Hourly: recurring entries and automatic reversals, in every tenant (when the host runs Hangfire).</summary>
    private sealed class AccountingJobsTask(IConfiguration configuration) : IStartupTask
    {
        public int Order => 220;

        public Task RunAsync(IServiceProvider services, CancellationToken ct)
        {
            if (configuration.GetValue("Jobs:Enabled", true) && services.GetService<IRecurringJobManager>() is { } jobs)
            {
                jobs.AddOrUpdate<RecurringJournalJob>("gl:recurring-entries", j => j.RunAsync(CancellationToken.None), "5 * * * *");
                jobs.AddOrUpdate<AutoReversalJob>("gl:auto-reversals", j => j.RunAsync(CancellationToken.None), "10 * * * *");
            }

            return Task.CompletedTask;
        }
    }
}
