using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Pos.Application;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using P = Makhazin.Modules.Accounting.Contracts.PostingPurposes;

namespace Makhazin.Modules.Pos;

/// <summary>
/// P13 (ADR 0015): the point of sale. Terminals and registered devices with their number series, shifts (float, cash in and out, the count, X
/// and Z reports, the variance), the offline bootstrap and delta, the idempotent sync of offline shifts, sales, returns and cash movements
/// (sales post through P12's IPosSales), the 80 mm receipts, the post-sync negative-stock report and the POS alerts. The screens and the device
/// API follow the <c>pos</c> module key (the retail package, SPEC §12).
/// </summary>
public sealed class PosModule : IModule
{
    public const string Key = ModuleKeys.Pos;

    public const string Terminals = "pos.terminals";
    public const string Shifts = "pos.shifts";
    public const string Sales = "pos.sales";
    public const string Returns = "pos.returns";
    public const string CashMovements = "pos.cashMovements";
    public const string Setup = "pos.setup";
    public const string Reports = "pos.reports";

    public ModuleInfo Info { get; } = new(Key, "نقاط البيع", "Point of sale", IsSystem: false);

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<PosDbContext>(PosDbContext.SchemaName, order: 120);

        services.AddScoped<PosAccess>();
        services.AddScoped<PosSettingsService>();
        services.AddScoped<PinService>();
        services.AddScoped<OverrideVerifier>();
        services.AddScoped<PosSetupService>();
        services.AddScoped<DeviceService>();
        services.AddScoped<SnapshotService>();
        services.AddScoped<SyncService>();
        services.AddScoped<PosItemProcessor>();
        services.AddScoped<SaleProcessor>();
        services.AddScoped<ShiftService>();
        services.AddScoped<PosReports>();
        services.AddScoped<PosAlerts>();
        services.AddScoped<PosAlertsJob>();
        services.AddSingleton<IStartupTask, PosJobsTask>();

        // D11 (ADR 0015 §14): Egyptian e-receipts issued offline — checked and stored with their sale or return, read by P44, alerted on.
        services.AddScoped<EReceiptProcessor>();
        services.AddScoped<EReceiptService>();
        services.AddScoped<IPosEReceipts>(sp => sp.GetRequiredService<EReceiptService>());
        services.AddScoped<EReceiptAlerts>();
        services.AddScoped<EReceiptAlertsJob>();

        const string m = Key;
        // The card-clearing account a terminal's card tender lands on (the template's 120291 in both charts).
        services.AddPostingPurposes(new PostingPurposeDefinition(P.CardClearing, m, "الخزينة والبنوك", "Treasury", "مدفوعات البطاقات تحت التسوية", "Card payments clearing"));

        services.AddListSource<ShiftsList>();
        services.AddListSource<ReceiptsList>();
        services.AddListSource<CashMovementsList>();
        services.AddListSource<TerminalsList>();
        services.AddSearchProvider<PosSearch>();
        services.AddRecyclable<TerminalRecyclable>();
        services.AddRecyclable<CashReasonRecyclable>();
        services.AddPrintable(new PrintableDefinition(PosReports.ReceiptPrintable, m, "إيصال نقطة البيع", "POS receipt", Permissions.Key(Sales, PermissionAction.Print),
            Thermal: true));
        services.AddPrintable(new PrintableDefinition(PosReports.ShiftPrintable, m, "تقرير الوردية (X / Z)", "Shift report (X / Z)",
            Permissions.Key(Shifts, PermissionAction.Print), Thermal: true));
        services.AddAlerts(
            new AlertDefinition(PosAlerts.ShiftOpenTooLong, m, "وردية مفتوحة لمدة طويلة", "A shift has been open too long", [NotificationChannel.InApp, NotificationChannel.Email]),
            new AlertDefinition(PosAlerts.LargeVariance, m, "فرق كبير في جرد الوردية", "A large cash variance at a shift close", [NotificationChannel.InApp, NotificationChannel.Email]),
            new AlertDefinition(PosAlerts.SyncFailed, m, "تعذّر ترحيل عملية من نقطة بيع", "A till's item could not be posted", [NotificationChannel.InApp]),
            new AlertDefinition(EReceiptAlerts.Deadline, m, "إيصالات إلكترونية لم تُرسل وتقترب من مهلة الـ 24 ساعة", "Unsynced e-receipts near their 24-hour deadline",
                [NotificationChannel.InApp, NotificationChannel.Email]),
            new AlertDefinition(EReceiptAlerts.Late, m, "إيصالات إلكترونية وصلت بعد المهلة (تحتاج طلب تقديم متأخر)", "E-receipts arrived late (a late submission request is needed)",
                [NotificationChannel.InApp, NotificationChannel.Email]),
            new AlertDefinition(EReceiptAlerts.CorrectionDue, m, "إيصالات إلكترونية تحتاج تصحيحًا قبل مهلة الـ 96 ساعة", "E-receipts to correct before their 96-hour limit",
                [NotificationChannel.InApp, NotificationChannel.Email]));

        RegisterAccess(services);
    }

    /// <summary>The permissions, their place in the SPEC §4.1 matrix ("نقطة البيع" column, ADR 0012) and what the matrix does not say.</summary>
    private static void RegisterAccess(IServiceCollection services)
    {
        const string m = Key;
        const string group = "نقاط البيع";
        const string groupEn = "Point of sale";
        services.AddPermissions(
            new PermissionResource(Terminals, m, group, groupEn, "نقاط البيع والأجهزة", "Terminals and devices", Permissions.Crud),
            new PermissionResource(Shifts, m, group, groupEn, "الورديات", "Shifts",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Approve, PermissionAction.Print, PermissionAction.Export]),
            new PermissionResource(Sales, m, group, groupEn, "البيع من نقطة البيع", "POS sales", [PermissionAction.View, PermissionAction.Create, PermissionAction.Print, PermissionAction.Export]),
            new PermissionResource(Returns, m, group, groupEn, "مرتجعات نقطة البيع", "POS returns", [PermissionAction.View, PermissionAction.Create, PermissionAction.Print, PermissionAction.Export]),
            new PermissionResource(CashMovements, m, group, groupEn, "إيداع وصرف نقدية الدرج", "Cash in and out",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Print, PermissionAction.Export]),
            new PermissionResource(Setup, m, group, groupEn, "إعدادات نقاط البيع", "POS settings", [PermissionAction.View, PermissionAction.Edit]),
            new PermissionResource(Reports, m, group, groupEn, "تقارير نقاط البيع", "POS reports", [PermissionAction.View, PermissionAction.Print, PermissionAction.Export]));
        services.AddSensitivePermissions(
            new SensitivePermission(PosPermissions.Override, m, "موافقة المشرف في نقطة البيع (خصم، مرتجع، صرف)", "Supervisor approval at the till (discount, return, cash out)"),
            new SensitivePermission(PosPermissions.AllShifts, m, "كل ورديات الفرع (مش ورديته بس)", "Every shift of the branch, not only one's own", ReadOnly: true));

        string K(string resource, PermissionAction action) => Permissions.Key(resource, action);

        // SPEC §4.1 matrix, "نقطة البيع": the owner, the general manager and the branch manager have it all, the cashier executes, the finance
        // manager, accountant, treasurer, sales manager and auditor read; reports: the cashier's own shift ("ورديته"), the finance and treasury side.
        services.AddResourceAreas(
            ResourceArea.In(Terminals, AccessArea.PointOfSale),
            ResourceArea.In(Shifts, AccessArea.PointOfSale),
            ResourceArea.In(Sales, AccessArea.PointOfSale),
            ResourceArea.In(Returns, AccessArea.PointOfSale),
            ResourceArea.In(CashMovements, AccessArea.PointOfSale),
            ResourceArea.In(Setup, AccessArea.PointOfSale),
            ResourceArea.In(Setup, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Reports, AccessArea.Reports, AccessFacets.PointOfSale, AccessFacets.Financial, AccessFacets.Treasury));

        // "كاشير: البيع من نقطة البيع، فتح وإغلاق ورديته — ورديته بس، والمرتجع والخصم بإذن المشرف": the cashier sells and opens and closes their shift;
        // terminals and settings are the manager's, and a return needs the supervisor (the discount above their limit too: IRoleLimits).
        services.AddDefaultGrantExclusions(SystemRoles.Cashier,
            K(Terminals, PermissionAction.Create), K(Terminals, PermissionAction.Edit), K(Setup, PermissionAction.Edit), K(Returns, PermissionAction.Create));
        // The branch manager is the till's supervisor (SPEC §4.1 "مدير فرع: ... فرعه"): approves at the till with a PIN and sees every shift of the branch.
        services.AddDefaultRoleGrants(SystemRoles.BranchManager, PosPermissions.Override, PosPermissions.AllShifts);
        // Whoever reads the POS column reads every shift of their branches, not only their own ("ورديته بس" is the cashier's scope).
        foreach (var role in new[] { SystemRoles.FinanceManager, SystemRoles.Accountant, SystemRoles.Treasurer, SystemRoles.SalesManager, SystemRoles.Auditor })
        {
            services.AddDefaultRoleGrants(role, PosPermissions.AllShifts);
        }
    }

    /// <summary>
    /// Hourly: the "shift left open" alert; every 15 minutes: the e-receipt deadline, late-arrival and correction alerts (D11) — in every tenant,
    /// when the host runs Hangfire.
    /// </summary>
    private sealed class PosJobsTask(IConfiguration configuration) : IStartupTask
    {
        public int Order => 280;

        public Task RunAsync(IServiceProvider services, CancellationToken ct)
        {
            if (configuration.GetValue("Jobs:Enabled", true) && services.GetService<IRecurringJobManager>() is { } jobs)
            {
                jobs.AddOrUpdate<PosAlertsJob>("pos:alerts", j => j.RunAsync(CancellationToken.None), Cron.Hourly(15));
                jobs.AddOrUpdate<EReceiptAlertsJob>("pos:eReceipts", j => j.RunAsync(CancellationToken.None), "*/15 * * * *");
            }

            return Task.CompletedTask;
        }
    }
}
