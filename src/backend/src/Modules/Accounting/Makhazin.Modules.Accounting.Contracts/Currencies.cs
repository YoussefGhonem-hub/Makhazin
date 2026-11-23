using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Accounting.Contracts;

// ------------------------------------------------------------------------------------------------
// Currencies and exchange rates (SPEC §8.5). A rate is the number of base-currency units for one unit
// of the foreign currency, per company (each company has its own base currency).
// ------------------------------------------------------------------------------------------------

public interface IExchangeRates
{
    /// <summary>The company's base currency. Fails with <c>GL_COMPANY_NOT_FOUND</c>.</summary>
    Task<string> BaseCurrencyAsync(Guid companyId, CancellationToken ct = default);

    /// <summary>The latest rate on or before <paramref name="date"/>; 1 for the base currency; null when none was entered.</summary>
    Task<decimal?> FindRateAsync(Guid companyId, string currencyCode, DateOnly date, CancellationToken ct = default);

    /// <summary>Like <see cref="FindRateAsync"/>, but fails with <c>GL_RATE_MISSING</c> when there is no rate.</summary>
    Task<decimal> GetRateAsync(Guid companyId, string currencyCode, DateOnly date, CancellationToken ct = default);

    /// <summary>The currency's minor-unit decimals (2 for EGP and SAR, 3 for KWD).</summary>
    Task<int> DecimalsAsync(string currencyCode, CancellationToken ct = default);

    /// <summary>
    /// The line that books a realized difference (<see cref="FxMath.Realized"/>) on settlement (P6): a base-only
    /// credit to the realized-gain account, or debit to the realized-loss account, from the posting setup.
    /// Null when the difference is zero.
    /// </summary>
    Task<JournalLineRequest?> RealizedDifferenceLineAsync(Guid companyId, Guid branchId, decimal difference, CancellationToken ct = default);
}

/// <summary>Whether a foreign-currency item is something the company is owed (receivable) or owes (payable).</summary>
public enum FxExposure
{
    Asset,
    Liability,
}

/// <summary>
/// A realized difference. <see cref="Difference"/> is positive for a gain and negative for a loss.
/// <see cref="OriginalBase"/> is what the item was booked at; <see cref="SettledBase"/> what the settlement is worth.
/// </summary>
public sealed record RealizedFx(decimal OriginalBase, decimal SettledBase, decimal Difference)
{
    public bool IsGain => Difference > 0;
}

/// <summary>FX arithmetic shared by every module, so all of them round the same way.</summary>
public static class FxMath
{
    /// <summary>The base amount of <paramref name="amount"/> at <paramref name="rate"/>, rounded half away from zero.</summary>
    public static decimal ToBase(decimal amount, decimal rate, int decimals = 2) =>
        Math.Round(amount * rate, decimals, MidpointRounding.AwayFromZero);

    /// <summary>
    /// The realized difference when <paramref name="settledAmount"/> (in the item's currency) of an item booked at
    /// <paramref name="originalRate"/> is settled at <paramref name="settlementRate"/>. A receivable gains when the
    /// rate rises; a payable loses.
    /// </summary>
    public static RealizedFx Realized(decimal settledAmount, decimal originalRate, decimal settlementRate, FxExposure exposure, int decimals = 2)
    {
        var original = ToBase(settledAmount, originalRate, decimals);
        var settled = ToBase(settledAmount, settlementRate, decimals);
        var difference = exposure == FxExposure.Asset ? settled - original : original - settled;
        return new RealizedFx(original, settled, difference);
    }
}

/// <summary>
/// An open foreign-currency item a module (P6 receivables and payables, P7 cheques) wants revalued at period
/// end. Amounts are debit-positive: a receivable is positive, a payable negative.
/// </summary>
/// <param name="AccountId">The control account that carries the item.</param>
/// <param name="Amount">The open amount in <paramref name="CurrencyCode"/>.</param>
/// <param name="CarryingBase">What the ledger carries for it in base currency (the amount at its original rate).</param>
public sealed record FxOpenItem(Guid AccountId, Guid BranchId, string CurrencyCode, decimal Amount, decimal CarryingBase,
    string? Reference = null, Guid? PartnerId = null);

/// <summary>
/// Contributes open items to the period-end revaluation. The general ledger revalues them with an entry that
/// is reversed on the next day, so the realized difference at settlement is still measured from the original
/// rate. Accounts a source reports on are left out of the ledger's own account-level revaluation.
/// </summary>
public interface IFxRevaluationSource
{
    string Key { get; }

    Task<IReadOnlyList<FxOpenItem>> OpenItemsAsync(Guid companyId, DateOnly asOf, CancellationToken ct);
}

public static class FxRegistration
{
    public static IServiceCollection AddFxRevaluationSource<TSource>(this IServiceCollection services) where TSource : class, IFxRevaluationSource
    {
        services.AddScoped<IFxRevaluationSource, TSource>();
        return services;
    }
}
