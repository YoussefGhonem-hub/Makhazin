using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Accounting.Contracts;

// ------------------------------------------------------------------------------------------------
// Posting setup (SPEC §8.2, the Business Central posting-group logic): the account for a purpose comes
// from the item group × the partner group, falling back to the company default.
// ------------------------------------------------------------------------------------------------

/// <summary>
/// The purposes the general ledger declares. They are plain strings, so later phases add their own with
/// <see cref="PostingSetupRegistration.AddPostingPurposes"/>. A chart template marks the account that fills
/// each purpose (its system role), so applying a template sets the company defaults.
/// </summary>
public static class PostingPurposes
{
    // Cash and banks (P7)
    public const string Cash = "cash";
    public const string Bank = "bank";
    public const string NotesReceivable = "notesReceivable";
    public const string ChequesUnderCollection = "chequesUnderCollection";
    public const string NotesPayable = "notesPayable";
    public const string EmployeeCustody = "employeeCustody";
    public const string BankCharges = "bankCharges";
    public const string CashDifferences = "cashDifferences";

    /// <summary>Money moving between two cash boxes or banks (P7 transfers with an in-transit step). Declared by the Treasury module.</summary>
    public const string CashInTransit = "cashInTransit";

    /// <summary>Interest the bank pays, booked from a bank statement line (P7 reconciliation). Declared by the Treasury module.</summary>
    public const string BankInterestIncome = "bankInterestIncome";

    /// <summary>
    /// Card payments taken at a till and not yet settled by the card acquirer (P13): the GL account of the card-clearing bank account a POS
    /// terminal maps its card tender to; the acquirer's settlement is a P7 transfer to the real bank. Declared by the POS module.
    /// </summary>
    public const string CardClearing = "cardClearing";

    // Partners (P6)
    public const string Receivable = "receivable";
    public const string Payable = "payable";
    public const string CustomerAdvances = "customerAdvances";
    public const string VendorAdvances = "vendorAdvances";

    // Sales and purchasing (P11, P12, P13)
    public const string Sales = "sales";
    public const string SalesReturns = "salesReturns";
    public const string SalesDiscounts = "salesDiscounts";
    public const string PurchaseDiscounts = "purchaseDiscounts";

    /// <summary>Services, consumables and free-text lines a vendor bill expenses when the line names no account (P11). Declared by the Purchasing module.</summary>
    public const string PurchaseExpense = "purchaseExpense";

    /// <summary>A bill price that cannot go to the stock any more (a return after billing at a cost other than the bill's price, P11). Declared by the Purchasing module.</summary>
    public const string PurchasePriceVariance = "purchasePriceVariance";

    // Inventory (P9, P10, P11)
    public const string Inventory = "inventory";
    public const string CostOfGoodsSold = "cogs";
    public const string GoodsReceivedNotInvoiced = "grni";
    public const string InventoryDifferences = "inventoryDifferences";
    public const string Scrap = "scrap";

    /// <summary>Stock the company uses itself or gives away as samples (P9 internal issue, with a cost center). Declared by the Inventory module.</summary>
    public const string InternalConsumption = "internalConsumption";

    // Taxes (P8)
    public const string InputVat = "inputVat";
    public const string OutputVat = "outputVat";
    public const string WithholdingTaxPayable = "withholdingTaxPayable";
    public const string WithholdingTaxReceivable = "withholdingTaxReceivable";
    public const string TableTax = "tableTax";

    // General ledger (P5)
    public const string FxRealizedGain = "fxRealizedGain";
    public const string FxRealizedLoss = "fxRealizedLoss";
    public const string FxUnrealizedGain = "fxUnrealizedGain";
    public const string FxUnrealizedLoss = "fxUnrealizedLoss";
    public const string RetainedEarnings = "retainedEarnings";
    public const string OpeningBalances = "openingBalances";
    public const string Rounding = "rounding";
}

/// <summary>
/// A purpose a module can resolve. <see cref="ByItemGroup"/> and <see cref="ByPartnerGroup"/> say which
/// rule columns make sense for it (the setup screen shows only those).
/// </summary>
public sealed record PostingPurposeDefinition(
    string Key,
    string ModuleKey,
    string GroupAr,
    string GroupEn,
    string NameAr,
    string NameEn,
    bool ByItemGroup = false,
    bool ByPartnerGroup = false);

/// <summary>Resolves posting accounts. Results are cached for the scope, so a 100-line invoice reads the rules once.</summary>
public interface IPostingSetup
{
    /// <summary>
    /// The account for <paramref name="purpose"/>: the rule for item group + partner group, then item group
    /// only, then partner group only, then the company default. Fails with <c>GL_POSTING_SETUP_MISSING</c>.
    /// </summary>
    Task<Guid> ResolveAsync(Guid companyId, string purpose, Guid? itemGroupId = null, Guid? partnerGroupId = null, CancellationToken ct = default);

    /// <summary>Like <see cref="ResolveAsync"/>, but null when no rule matches.</summary>
    Task<Guid?> TryResolveAsync(Guid companyId, string purpose, Guid? itemGroupId = null, Guid? partnerGroupId = null, CancellationToken ct = default);
}

/// <summary>The two kinds of group a posting-setup rule can be keyed by.</summary>
public enum PostingGroupKind
{
    /// <summary>Item groups (P9).</summary>
    Item,

    /// <summary>Customer and vendor groups (P6).</summary>
    Partner,
}

/// <summary>A group the posting setup can be keyed by, with its names for the setup screen.</summary>
public sealed record PostingGroupInfo(Guid Id, string Code, string NameAr, string NameEn, bool IsActive);

/// <summary>
/// Lists the item groups (P9) or partner groups (P6) for the posting setup. The module that owns the groups
/// implements it, so the general ledger shows their names and checks rule keys without reading their tables (rule R10).
/// </summary>
public interface IPostingGroupSource
{
    PostingGroupKind Kind { get; }

    Task<IReadOnlyList<PostingGroupInfo>> ListAsync(CancellationToken ct = default);
}

public static class PostingSetupRegistration
{
    /// <summary>Adds posting purposes (for example a later module's <c>depreciationExpense</c>).</summary>
    public static IServiceCollection AddPostingPurposes(this IServiceCollection services, params PostingPurposeDefinition[] purposes)
    {
        foreach (var purpose in purposes)
        {
            services.AddSingleton(purpose);
        }

        return services;
    }

    /// <summary>Adds the source of the item or partner groups the posting setup lists and checks.</summary>
    public static IServiceCollection AddPostingGroupSource<TSource>(this IServiceCollection services) where TSource : class, IPostingGroupSource
    {
        services.AddScoped<IPostingGroupSource, TSource>();
        return services;
    }
}
