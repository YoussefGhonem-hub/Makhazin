using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Application;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using P = Makhazin.Modules.Accounting.Contracts.PostingPurposes;

namespace Makhazin.Modules.Treasury;

/// <summary>
/// P7: cash boxes and banks, receipt and payment vouchers, transfers, simple expenses, employee custody, the cheque lifecycle,
/// bank statements and reconciliation (ADR 0008). The screens and endpoints follow the <c>treasury</c> module key; the posting
/// contract (<see cref="ITreasuryPostings"/>, <see cref="ITreasuryAccounts"/>) always works, like the ledger's, because P12 and P13
/// collect cash inside their own postings whatever the plan.
/// </summary>
public sealed class TreasuryModule : IModule
{
    public const string Accounts = "tr.accounts";
    public const string Receipts = "tr.receipts";
    public const string Payments = "tr.payments";
    public const string Expenses = "tr.expenses";
    public const string Transfers = "tr.transfers";
    public const string Custody = "tr.custody";
    public const string Cheques = "tr.cheques";
    public const string Reconciliation = "tr.reconciliation";
    public const string Setup = "tr.setup";
    public const string Reports = "tr.reports";

    /// <summary>The outgoing cheque, printed with the P4 templates without being a document.</summary>
    public const string ChequePrintable = "tr.cheque";

    public ModuleInfo Info { get; } = new(ModuleKeys.Treasury, "الخزينة والبنوك", "Treasury and banks", IsSystem: false);

    /// <summary>The permission resource of a voucher type.</summary>
    public static string ResourceOf(string typeKey) => typeKey switch
    {
        TreasuryDocumentTypes.Receipt => Receipts,
        TreasuryDocumentTypes.Payment => Payments,
        TreasuryDocumentTypes.Expense => Expenses,
        TreasuryDocumentTypes.Transfer => Transfers,
        TreasuryDocumentTypes.CustodySettlement => Custody,
        _ => throw SharedKernel.ApiException.NotFound(CoreErrorCodes.UnknownDocumentType),
    };

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<TreasuryDbContext>(TreasuryDbContext.SchemaName, order: 70);

        // The treasury contract for P11, P12 and P13.
        services.AddScoped<TreasuryAccess>();
        services.AddScoped<TreasuryPostingService>();
        services.AddScoped<ITreasuryPostings>(sp => sp.GetRequiredService<TreasuryPostingService>());
        services.AddScoped<ITreasuryAccounts, TreasuryAccountsContract>();
        services.AddScoped<ITreasuryVouchers, TreasuryVouchersContract>();
        services.AddScoped<ISaveChangesGuard, TreasuryGuard>();
        services.AddFxRevaluationSource<ChequeRevaluationSource>();
        services.AddTaxReferenceChecker<TreasuryTaxReferences>();

        services.AddScoped<TreasuryAccountService>();
        services.AddScoped<TreasurySetupService>();
        services.AddScoped<VoucherService>();
        services.AddScoped<VoucherPosting>();
        services.AddScoped<CustodyLedger>();
        services.AddScoped<CustodySettlementService>();
        services.AddScoped<TransferService>();
        services.AddScoped<ChequeService>();
        services.AddScoped<ReconciliationService>();
        services.AddScoped<TreasuryReports>();
        services.AddScoped<ChequeDueAlerts>();
        services.AddScoped<ChequeDueJob>();
        services.AddScoped<ITenantSeeder, TreasurySeeder>();
        services.AddSingleton<IStartupTask, TreasuryJobsTask>();

        const string m = ModuleKeys.Treasury;
        services.AddDocumentType<ReceiptStore>(new DocumentTypeDefinition(TreasuryDocumentTypes.Receipt, m, "سند قبض", "Receipt voucher", Receipts, "RV",
            "/treasury/receipts/{id}"));
        services.AddDocumentType<PaymentStore>(new DocumentTypeDefinition(TreasuryDocumentTypes.Payment, m, "سند صرف", "Payment voucher", Payments, "PV",
            "/treasury/payments/{id}"));
        services.AddDocumentType<ExpenseStore>(new DocumentTypeDefinition(TreasuryDocumentTypes.Expense, m, "مصروف", "Expense", Expenses, "EXP",
            "/treasury/expenses/{id}"));
        services.AddDocumentType<TransferStore>(new DocumentTypeDefinition(TreasuryDocumentTypes.Transfer, m, "تحويل نقدية", "Cash transfer", Transfers, "TRF",
            "/treasury/transfers/{id}"));
        services.AddDocumentType<CustodySettlementStore>(new DocumentTypeDefinition(TreasuryDocumentTypes.CustodySettlement, m, "تسوية عهدة", "Custody settlement",
            Custody, "CST", "/treasury/custody-settlements/{id}"));

        services.AddListSource<TreasuryAccountsList>();
        services.AddListSource<ReceiptsList>();
        services.AddListSource<PaymentsList>();
        services.AddListSource<ExpensesList>();
        services.AddListSource<TransfersList>();
        services.AddListSource<CustodySettlementsList>();
        services.AddListSource<IncomingChequesList>();
        services.AddListSource<OutgoingChequesList>();
        services.AddListSource<StatementLinesList>();
        services.AddSearchProvider<ReceiptSearch>();
        services.AddSearchProvider<PaymentSearch>();
        services.AddSearchProvider<ExpenseSearch>();
        services.AddSearchProvider<ChequeSearch>();
        services.AddImportDefinition<BankStatementImport>();
        services.AddImportDefinition<OpeningBalancesImport>();
        services.AddPrintModel<ReceiptPrint>();
        services.AddPrintModel<PaymentPrint>();
        services.AddPrintModel<ExpensePrint>();
        services.AddPrintModel<TransferPrint>();
        services.AddPrintModel<CustodySettlementPrint>();
        services.AddPrintable(new PrintableDefinition(ChequePrintable, m, "شيك", "Cheque", Permissions.Key(Cheques, PermissionAction.Print)));
        services.AddRecyclable<ReceiptRecyclable>();
        services.AddRecyclable<PaymentRecyclable>();
        services.AddRecyclable<ExpenseRecyclable>();
        services.AddRecyclable<TransferRecyclable>();
        services.AddRecyclable<CustodySettlementRecyclable>();
        services.AddRecyclable<TreasuryAccountRecyclable>();
        services.AddRecyclable<CustodianRecyclable>();
        services.AddRecyclable<ExpenseCategoryRecyclable>();
        services.AddCustomizableEntity(new CustomizableEntity(TreasuryAccount.EntityType, m, "الخزائن والحسابات البنكية", "Cash boxes and bank accounts",
            Permissions.Key(Accounts, PermissionAction.View), Permissions.Key(Accounts, PermissionAction.Edit)));
        services.AddCustomizableEntity(new CustomizableEntity(TreasuryDocumentTypes.Receipt, m, "سندات القبض", "Receipt vouchers",
            Permissions.Key(Receipts, PermissionAction.View), Permissions.Key(Receipts, PermissionAction.Edit)));
        services.AddCustomizableEntity(new CustomizableEntity(TreasuryDocumentTypes.Payment, m, "سندات الصرف", "Payment vouchers",
            Permissions.Key(Payments, PermissionAction.View), Permissions.Key(Payments, PermissionAction.Edit)));
        services.AddCustomizableEntity(new CustomizableEntity(TreasuryDocumentTypes.Expense, m, "المصروفات", "Expenses",
            Permissions.Key(Expenses, PermissionAction.View), Permissions.Key(Expenses, PermissionAction.Edit)));
        services.AddTimelineEntity(TreasuryAccount.EntityType, Permissions.Key(Accounts, PermissionAction.View), Permissions.Key(Accounts, PermissionAction.Edit));
        services.AddAlerts(new AlertDefinition(ChequeDueJob.Alert, m, "شيك ميعاده قرب", "A cheque is due soon", [NotificationChannel.InApp, NotificationChannel.Email]));

        services.AddPostingPurposes(
            new PostingPurposeDefinition(P.CashInTransit, m, "الخزينة والبنوك", "Treasury", "نقدية بالطريق", "Cash in transit"),
            new PostingPurposeDefinition(P.BankInterestIncome, m, "الخزينة والبنوك", "Treasury", "فوائد بنكية دائنة", "Bank interest income"));

        const string group = "الخزينة والبنوك";
        const string groupEn = "Treasury and banks";
        services.AddPermissions(
            new PermissionResource(Accounts, m, group, groupEn, "الخزائن والحسابات البنكية ودفاتر الشيكات", "Cash boxes, bank accounts and cheque books", Permissions.Crud),
            new PermissionResource(Receipts, m, group, groupEn, "سندات القبض", "Receipt vouchers", Permissions.AllDocumentActions),
            new PermissionResource(Payments, m, group, groupEn, "سندات الصرف", "Payment vouchers", Permissions.AllDocumentActions),
            new PermissionResource(Expenses, m, group, groupEn, "المصروفات", "Expenses", Permissions.AllDocumentActions),
            new PermissionResource(Transfers, m, group, groupEn, "التحويلات بين الخزائن والبنوك", "Transfers between boxes and banks", Permissions.AllDocumentActions),
            new PermissionResource(Custody, m, group, groupEn, "العهد وتسويتها", "Employee custody and its settlement", Permissions.AllDocumentActions),
            new PermissionResource(Cheques, m, group, groupEn, "الشيكات (إيداع، تحصيل، ارتداد، صرف)", "Cheques (deposit, collection, bounce, clearing)",
                [PermissionAction.View, PermissionAction.Post, PermissionAction.Cancel, PermissionAction.Print, PermissionAction.Export]),
            new PermissionResource(Reconciliation, m, group, groupEn, "كشوف البنوك والتسوية البنكية", "Bank statements and reconciliation",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Post, PermissionAction.Approve, PermissionAction.Export]),
            new PermissionResource(Setup, m, group, groupEn, "بنود المصروفات وإعدادات الخزينة", "Expense categories and treasury settings",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(Reports, m, group, groupEn, "تقارير الخزينة والبنوك", "Treasury reports", [PermissionAction.View, PermissionAction.Print, PermissionAction.Export]));
        services.AddSensitivePermissions(
            new SensitivePermission(TreasuryPermissions.ViewBalances, m, "رؤية أرصدة الخزائن والبنوك", "See cash box and bank balances", ReadOnly: true),
            new SensitivePermission(TreasuryPermissions.AllAccounts, m, "كل الخزائن والبنوك في فروعه", "Every cash box and bank of the user's branches", ReadOnly: true));

        string K(string resource, PermissionAction action) => Permissions.Key(resource, action);
        PermissionAction[] execute = [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Post, PermissionAction.Print];

        // SPEC §4.1 matrix, "الحسابات والخزينة": the treasurer executes the vouchers (receipts, payments, expenses, transfers, custody,
        // cheques); a sales rep collects; the sales manager sees what customers owe and the purchasing officer what vendors are owed.
        string[] receivables = [AccessFacets.Vouchers, AccessFacets.Collection, AccessFacets.Receivables];
        services.AddResourceAreas(
            ResourceArea.In(Accounts, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Receipts, AccessArea.AccountingAndTreasury, receivables),
            ResourceArea.In(Payments, AccessArea.AccountingAndTreasury, AccessFacets.Vouchers, AccessFacets.Payables),
            ResourceArea.In(Expenses, AccessArea.AccountingAndTreasury, AccessFacets.Vouchers),
            ResourceArea.In(Transfers, AccessArea.AccountingAndTreasury, AccessFacets.Vouchers),
            ResourceArea.In(Custody, AccessArea.AccountingAndTreasury, AccessFacets.Vouchers),
            ResourceArea.In(Cheques, AccessArea.AccountingAndTreasury, AccessFacets.Vouchers, AccessFacets.Receivables, AccessFacets.Payables),
            ResourceArea.In(Reconciliation, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Setup, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Setup, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Reports, AccessArea.Reports, AccessFacets.Financial, AccessFacets.Treasury));
        // Cash boxes, bank accounts and the treasury settings are set up by the finance manager: the accountant reads them.
        services.AddDefaultGrantExclusions(SystemRoles.Accountant,
            K(Accounts, PermissionAction.Create), K(Accounts, PermissionAction.Edit), K(Setup, PermissionAction.Create), K(Setup, PermissionAction.Edit));
        services.AddDefaultGrantExclusions(SystemRoles.BranchManager, K(Setup, PermissionAction.Create), K(Setup, PermissionAction.Edit));
        // The treasurer works their own box ("خزينته بس": the box lists them), sees its balance, and picks the box on a voucher.
        services.AddDefaultRoleGrants(SystemRoles.Treasurer, K(Accounts, PermissionAction.View), TreasuryPermissions.ViewBalances);
        // ...and picks the expense category of an expense voucher or a custody settlement (read only; categories stay the finance manager's to edit).
        services.AddDefaultRoleGrants(SystemRoles.Treasurer, K(Setup, PermissionAction.View));
        // Managers and the auditor see every box and bank of their branches, with balances; the finance manager posts into closed periods' corrections elsewhere.
        services.AddDefaultRoleGrants(SystemRoles.BranchManager, TreasuryPermissions.ViewBalances, TreasuryPermissions.AllAccounts);
        services.AddDefaultRoleGrants(SystemRoles.FinanceManager, TreasuryPermissions.ViewBalances, TreasuryPermissions.AllAccounts);
        services.AddDefaultRoleGrants(SystemRoles.Auditor, TreasuryPermissions.ViewBalances, TreasuryPermissions.AllAccounts);

        // SPEC §4.1: the accountant runs the treasury (vouchers, cheques, bank reconciliation) across the boxes of their branches.
        services.AddDefaultRoleGrants(SystemRoles.Accountant,
        [
            K(Accounts, PermissionAction.View), K(Accounts, PermissionAction.Export),
            .. new[] { Receipts, Payments, Expenses, Transfers, Custody }.SelectMany(r => execute.Append(PermissionAction.Export).Select(a => K(r, a))),
            K(Cheques, PermissionAction.View), K(Cheques, PermissionAction.Post), K(Cheques, PermissionAction.Print), K(Cheques, PermissionAction.Export),
            K(Reconciliation, PermissionAction.View), K(Reconciliation, PermissionAction.Create), K(Reconciliation, PermissionAction.Post),
            K(Reconciliation, PermissionAction.Export), K(Setup, PermissionAction.View),
            K(Reports, PermissionAction.View), K(Reports, PermissionAction.Print), K(Reports, PermissionAction.Export),
            TreasuryPermissions.ViewBalances, TreasuryPermissions.AllAccounts,
        ]);
        // The cashier has no treasury screens (SPEC §4.1 matrix: "—"): their cash moves with their POS shift (P13, through the
        // treasury contract); the treasurer holds the vouchers. Tenants created before keep the cashier's old grants.
        // Sales reps collect (SPEC §4.1 "تنفيذ (التحصيل)"), into the boxes that list them.
        services.AddDefaultRoleGrants(SystemRoles.SalesRep, [.. execute.Select(a => K(Receipts, a)), K(Accounts, PermissionAction.View)]);
    }

    /// <summary>Daily: the cheque-due alert in every tenant (when the host runs Hangfire).</summary>
    private sealed class TreasuryJobsTask(IConfiguration configuration) : IStartupTask
    {
        public int Order => 240;

        public Task RunAsync(IServiceProvider services, CancellationToken ct)
        {
            if (configuration.GetValue("Jobs:Enabled", true) && services.GetService<IRecurringJobManager>() is { } jobs)
            {
                jobs.AddOrUpdate<ChequeDueJob>("tr:cheque-due", j => j.RunAsync(CancellationToken.None), Cron.Daily(5));
            }

            return Task.CompletedTask;
        }
    }
}
