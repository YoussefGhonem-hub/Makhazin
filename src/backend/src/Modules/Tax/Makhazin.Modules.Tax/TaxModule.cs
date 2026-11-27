using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Tax.Application;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.Modules.Tax.Infrastructure;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Tax;

/// <summary>
/// P8: tax codes with effective-dated rates, tax categories, partner tax profiles, the calculation engine with each authority's
/// rounding, the tax register, the VAT return, e-invoice readiness and the ZATCA Phase 1 QR (ADR 0009). The screens and endpoints
/// follow the <c>tax</c> module key; the engine and the register contract always work, because every taxed document needs them.
/// </summary>
public sealed class TaxModule : IModule
{
    public const string Codes = "tax.codes";
    public const string Categories = "tax.categories";
    public const string Setup = "tax.setup";
    public const string Ledger = "tax.register";
    public const string Reports = "tax.reports";

    public ModuleInfo Info { get; } = new(ModuleKeys.Tax, "الضرائب", "Taxes", IsSystem: false);

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<TaxDbContext>(TaxDbContext.SchemaName, order: 80);

        // The tax contract for P7, P9, P11, P12 and P13.
        services.AddScoped<TaxCompanySetup>();
        services.AddScoped<ITaxEngine, TaxEngine>();
        services.AddScoped<ITaxLedger, TaxLedgerService>();
        services.AddScoped<ITaxCodes, TaxCodesContract>();
        services.AddScoped<ITaxCategories, TaxCategoriesContract>();
        services.AddScoped<IUnitCodeMappings, UnitCodeMappingsContract>();
        services.AddScoped<IEInvoiceReadiness, EInvoiceReadinessService>();
        services.AddSingleton<ITaxAuthorityAdapter, ManualTaxAuthorityAdapter>();
        services.AddScoped<ITaxAuthorityAdapters, TaxAuthorityAdapters>();
        services.AddSingleton<ITaxQrRenderer, QrCoderRenderer>();
        services.AddScoped<ITaxInvoicePrint, TaxInvoicePrintBuilder>();
        services.AddScoped<ISaveChangesGuard, TaxGuard>();

        // D11 (ADR 0015 §14): the e-receipt settings the tills issue under, and the ERP-channel credentials P44 will use.
        services.AddScoped<EtaReceiptSettingsService>();
        services.AddScoped<IEtaReceiptSettings>(sp => sp.GetRequiredService<EtaReceiptSettingsService>());

        services.AddScoped<TaxUsage>();
        services.AddScoped<TaxCodeService>();
        services.AddScoped<TaxSetupService>();
        services.AddScoped<TaxReports>();
        services.AddScoped<ITenantSeeder, TaxSeeder>();

        const string m = ModuleKeys.Tax;
        services.AddListSource<TaxCodesList>();
        services.AddListSource<TaxCategoriesList>();
        services.AddListSource<TaxEntriesList>();
        services.AddSearchProvider<TaxCodeSearch>();
        services.AddSearchProvider<TaxCategorySearch>();
        services.AddImportDefinition<TaxCodesImport>();
        services.AddRecyclable<TaxCodeRecyclable>();
        services.AddRecyclable<TaxCategoryRecyclable>();
        services.AddPrintable(new PrintableDefinition(ITaxInvoicePrint.PrintableKey, m, "فاتورة ضريبية", "Tax invoice", Permissions.Key(Setup, PermissionAction.Print)));
        services.AddCustomizableEntity(new CustomizableEntity(TaxCode.EntityType, m, "أكواد الضرائب", "Tax codes",
            Permissions.Key(Codes, PermissionAction.View), Permissions.Key(Codes, PermissionAction.Edit)));
        services.AddCustomizableEntity(new CustomizableEntity(TaxCategory.EntityType, m, "فئات الضرائب", "Tax categories",
            Permissions.Key(Categories, PermissionAction.View), Permissions.Key(Categories, PermissionAction.Edit)));
        services.AddTimelineEntity(TaxCode.EntityType, Permissions.Key(Codes, PermissionAction.View), Permissions.Key(Codes, PermissionAction.Edit));

        const string group = "الضرائب";
        const string groupEn = "Taxes";
        services.AddPermissions(
            new PermissionResource(Codes, m, group, groupEn, "أكواد الضرائب ونسبها", "Tax codes and rates", Permissions.Crud),
            new PermissionResource(Categories, m, group, groupEn, "فئات الضرائب", "Tax categories", Permissions.Crud),
            new PermissionResource(Setup, m, group, groupEn, "إعدادات الضرائب وملفات الشركاء الضريبية والوحدات", "Tax settings, partner tax profiles and unit codes",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Print]),
            new PermissionResource(Ledger, m, group, groupEn, "السجل الضريبي", "Tax register", [PermissionAction.View, PermissionAction.Export]),
            new PermissionResource(Reports, m, group, groupEn, "الإقرارات والتقارير الضريبية", "Tax returns and reports",
                [PermissionAction.View, PermissionAction.Print, PermissionAction.Export]));
        services.AddSensitivePermissions(new SensitivePermission(TaxPermissions.OverrideLineTax, m, "تغيير ضريبة السطر عن ضريبة الصنف أو العميل",
            "Change a line's taxes from the item's or the partner's"));

        // SPEC §4.1 matrix: taxes are accounting ("الحسابات والخزينة") and a financial setting; the returns are financial reports.
        services.AddResourceAreas(
            ResourceArea.In(Codes, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Codes, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Categories, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Categories, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Setup, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Setup, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Ledger, AccessArea.AccountingAndTreasury),
            ResourceArea.In(Reports, AccessArea.Reports, AccessFacets.Financial));
        services.AddDefaultRoleGrants(SystemRoles.FinanceManager, TaxPermissions.OverrideLineTax);

        string K(string resource, PermissionAction action) => Permissions.Key(resource, action);

        // SPEC §4.1: the accountant owns the tax setup, the register and the VAT return.
        services.AddDefaultRoleGrants(SystemRoles.Accountant,
        [
            .. new[] { Codes, Categories }.SelectMany(r => Permissions.Crud.Select(a => K(r, a))),
            K(Setup, PermissionAction.View), K(Setup, PermissionAction.Create), K(Setup, PermissionAction.Edit), K(Setup, PermissionAction.Print),
            K(Ledger, PermissionAction.View), K(Ledger, PermissionAction.Export),
            K(Reports, PermissionAction.View), K(Reports, PermissionAction.Print), K(Reports, PermissionAction.Export),
            TaxPermissions.OverrideLineTax,
        ]);
        // Purchasing and sales see the codes and categories they put on documents.
        services.AddDefaultRoleGrants(SystemRoles.PurchasingOfficer, K(Codes, PermissionAction.View), K(Categories, PermissionAction.View));
        services.AddDefaultRoleGrants(SystemRoles.SalesRep, K(Codes, PermissionAction.View), K(Categories, PermissionAction.View));
        services.AddDefaultRoleGrants(SystemRoles.SalesManager, K(Codes, PermissionAction.View), K(Categories, PermissionAction.View));
        // The treasurer puts a tax code on expense lines; the storekeeper sets an item's tax category on the item form.
        services.AddDefaultRoleGrants(SystemRoles.Treasurer, K(Codes, PermissionAction.View));
        services.AddDefaultRoleGrants(SystemRoles.Storekeeper, K(Categories, PermissionAction.View));
    }
}
