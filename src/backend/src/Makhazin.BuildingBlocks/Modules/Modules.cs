using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.BuildingBlocks.Modules;

/// <summary>
/// A business or system module. The host lists them explicitly in Program.cs. A module registers its
/// services, DbContexts, permissions, document types and so on in <see cref="Register"/>.
/// </summary>
public interface IModule
{
    ModuleInfo Info { get; }

    void Register(IServiceCollection services, IConfiguration configuration);
}

/// <summary>
/// What a plan can switch on or off. System modules (platform, identity, organization, core, workspace)
/// are always on; business modules follow the tenant's subscription (SPEC §3 feature flags).
/// </summary>
public sealed record ModuleInfo(string Key, string NameAr, string NameEn, bool IsSystem);

public static class ModuleKeys
{
    public const string Platform = "platform";
    public const string Identity = "identity";
    public const string Organization = "organization";
    public const string Core = "core";
    public const string Workspace = "workspace";

    /// <summary>The demo module (P0 "hello module"): only in plans that list it, such as the development plan.</summary>
    public const string Samples = "samples";

    /// <summary>
    /// The general ledger screens and endpoints (P5). The posting engine itself always runs, whatever the
    /// plan, because every posted document creates its journal entry (rule R5).
    /// </summary>
    public const string Accounting = "accounting";

    /// <summary>
    /// Customers, vendors and their receivables and payables subledger (P6). Like the ledger, the subledger
    /// contract always works; only the partner screens and endpoints follow the plan.
    /// </summary>
    public const string Partners = "partners";

    /// <summary>
    /// Cash boxes, banks, vouchers, transfers, expenses, custody, cheques and bank reconciliation (P7). The treasury
    /// posting contract (P11, P12, P13 collect and pay through it) always works; only the treasury screens and
    /// endpoints follow the plan.
    /// </summary>
    public const string Treasury = "treasury";

    /// <summary>
    /// Tax codes and rates, tax categories, the tax register, the VAT return and e-invoice readiness (P8). Like the ledger,
    /// the tax engine and the tax register contract always work (every taxed document calls them); only the tax screens and
    /// endpoints follow the plan.
    /// </summary>
    public const string Tax = "tax";

    /// <summary>
    /// Items, units, warehouses and locations, the stock ledger and costing, and the manual inventory documents (P9). Like the ledger,
    /// the stock ledger contract (P10–P13 post every stock movement through it) and the item catalogue always work; only the inventory
    /// screens and endpoints follow the plan.
    /// </summary>
    public const string Inventory = "inventory";

    /// <summary>
    /// Purchase requests, RFQs, orders, receipts, bills, returns, debit notes, landed costs, vendor price lists and the purchasing reports (P11).
    /// Its contracts (IPurchaseRequests, IPurchaseOrders, IRfqResponses, ILandedCosts) and the replenishment target follow the plan: other
    /// modules' calls are refused while it is off (the replenishment suggestions then stay recorded).
    /// </summary>
    public const string Purchasing = "purchasing";

    /// <summary>
    /// Quotations, sales orders, deliveries, invoices (direct ones included), returns, credit notes, collections, price lists, discount rules,
    /// minimum prices, credit control, sales reps with their commissions and targets, and the sales reports (P12). Its contracts (pricing and the
    /// offline snapshot, POS sales, e-invoice documents, the label prices) answer whatever the plan; its screens follow the plan.
    /// </summary>
    public const string Sales = "sales";

    /// <summary>
    /// The point of sale (P13): terminals and their registered devices with their own number series, shifts (float, cash in and out, the count,
    /// variance, X and Z reports), the offline bootstrap and delta, the idempotent sync of offline shifts, sales, returns and cash movements, the
    /// 80 mm receipts and the post-sync negative-stock report. The retail package (SPEC §12: "الأساس + نقاط البيع"); its sales post through the
    /// sales contract (<c>IPosSales</c>), which answers whatever the plan.
    /// </summary>
    public const string Pos = "pos";
}

/// <summary>Whether a business module is on for the current tenant. Implemented by the Platform module.</summary>
public interface IFeatureChecker
{
    ValueTask<bool> IsEnabledAsync(string moduleKey, CancellationToken ct = default);

    ValueTask<IReadOnlySet<string>> EnabledModulesAsync(CancellationToken ct = default);
}

/// <summary>A module that maps endpoints other than controllers (a SignalR hub, for example).</summary>
public interface IEndpointModule
{
    void MapEndpoints(Microsoft.AspNetCore.Routing.IEndpointRouteBuilder endpoints);
}

/// <summary>
/// Work the host runs once at start-up, after the catalog migrations and before serving requests
/// (for example seeding the default plans). Runs in its own scope, in <see cref="Order"/>.
/// </summary>
public interface IStartupTask
{
    int Order { get; }

    Task RunAsync(IServiceProvider services, CancellationToken ct);
}

public static class ModuleRegistration
{
    public static IServiceCollection AddModules(this IServiceCollection services, IConfiguration configuration, params IModule[] modules)
    {
        foreach (var module in modules)
        {
            services.AddSingleton(module.Info);
            module.Register(services, configuration);
        }

        return services;
    }
}
