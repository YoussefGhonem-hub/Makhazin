namespace Makhazin.Modules.Sales.Contracts;

// ------------------------------------------------------------------------------------------------
// Prices and discounts (SPEC §7 "الأسعار والخصومات"). The resolution is pure: the server runs it on the rows it loads, P13 runs it offline on
// the snapshot (ISalesPricing.SnapshotAsync) — the same code, so a till and the back office price a line alike.
// ------------------------------------------------------------------------------------------------

/// <summary>What a price list is for (SPEC §7 "جملة، قطاعي، موزعين").</summary>
public enum PriceListKind
{
    Retail,
    Wholesale,
    Distributor,
    Other,
}

/// <summary>Where a line's price came from.</summary>
public enum PriceSource
{
    /// <summary>Typed on the line (no list price, or changed with <c>sensitive.editPrice</c>).</summary>
    Manual,

    /// <summary>The document's price list (by default the customer's).</summary>
    PriceList,

    /// <summary>The default price list of the document's currency.</summary>
    DefaultPriceList,

    /// <summary>The item's own sales price in the document's currency.</summary>
    ItemPrice,

    /// <summary>The item's sales price in the base currency, converted at the document's rate.</summary>
    ItemPriceConverted,

    /// <summary>Copied from the document it was made from (quotation → order → invoice).</summary>
    Copied,

    /// <summary>A free line of a quantity deal (buy X, get Y).</summary>
    Free,

    /// <summary>No price could be resolved.</summary>
    None,
}

/// <summary>One price of a list: an item in a unit (null: the base unit) from a minimum quantity (a quantity break), with its minimum selling price.</summary>
public sealed record PriceListLineInfo(Guid Id, Guid ItemId, Guid? UnitId, decimal MinQuantity, decimal UnitPrice, decimal? MinimumPrice = null, DateOnly? ValidFrom = null,
    DateOnly? ValidTo = null);

/// <summary>A price list in one currency, valid between two dates; <see cref="IsDefault"/> makes it the fallback list of its currency (and company).</summary>
public sealed record PriceListInfo(Guid Id, string Code, string NameAr, string NameEn, PriceListKind Kind, string CurrencyCode, bool PricesIncludeTax, bool IsDefault,
    Guid? CompanyId, DateOnly? ValidFrom, DateOnly? ValidTo, bool IsActive, IReadOnlyList<PriceListLineInfo> Lines);

/// <summary>An item's own sales price (the last fallback) in a currency and unit (null: base unit), with its minimum price.</summary>
public sealed record ItemPriceInfo(Guid Id, Guid ItemId, string CurrencyCode, Guid? UnitId, decimal Price, decimal? MinimumPrice, bool PricesIncludeTax);

/// <summary>A customer's pricing data: its price list, its group (for group discounts) and its rep.</summary>
public sealed record CustomerPricingInfo(Guid CustomerId, Guid? PriceListId, Guid? PartnerGroupId, Guid? SalesRepId);

/// <summary>A line to price: an item in a unit (with its factor to the base unit), a quantity in that unit, a date and the document currency.</summary>
/// <param name="ExchangeRate">Base units per document-currency unit (1 for the base currency): converts a base-currency item price.</param>
/// <param name="PriceListId">The document's price list (by default the customer's); null for none.</param>
public sealed record PriceQuery(Guid ItemId, Guid UnitId, Guid BaseUnitId, decimal UnitFactor, decimal Quantity, DateOnly Date, string CurrencyCode, string BaseCurrency,
    decimal ExchangeRate, Guid? PriceListId, Guid? CompanyId);

/// <param name="UnitPrice">Per unit of the query; null when nothing resolves.</param>
/// <param name="MinimumPrice">The minimum selling price per unit of the query (the price line's, else the item's), or null.</param>
public sealed record PriceResult(decimal? UnitPrice, PriceSource Source, Guid? PriceListId, Guid? PriceListLineId, decimal? MinimumPrice, bool PricesIncludeTax,
    string CurrencyCode)
{
    public static PriceResult None(string currency) => new(null, PriceSource.None, null, null, null, false, currency);
}

/// <summary>
/// Price resolution (ADR 0014 §3): (1) the document's price list — the customer's by default —, (2) the default list of the currency (the
/// company's before one for every company), (3) the item's sales price in the currency, (4) its base-currency price at the document's rate. A
/// list qualifies when active, in the currency and valid on the date; in it the item's line in the query's unit with the highest minimum
/// quantity reached wins (quantity breaks, the latest start date on a tie), else a base-unit line times the unit's factor (its minimum quantity
/// compared in base units). The minimum price is the winning line's, else the item price's.
/// </summary>
public static class PriceResolver
{
    public static PriceResult Resolve(IReadOnlyList<PriceListInfo> lists, IReadOnlyList<ItemPriceInfo> itemPrices, PriceQuery q)
    {
        var itemMinimum = ItemPrice(itemPrices, q, q.CurrencyCode)?.Minimum ?? Converted(ItemPrice(itemPrices, q, q.BaseCurrency)?.Minimum, q);
        foreach (var (list, source) in Candidates(lists, q))
        {
            if (Line(list, q) is { } found)
            {
                return new PriceResult(found.Price, source, list.Id, found.LineId, found.Minimum ?? itemMinimum, list.PricesIncludeTax, list.CurrencyCode);
            }
        }

        if (ItemPrice(itemPrices, q, q.CurrencyCode) is { } own)
        {
            return new PriceResult(own.Price, PriceSource.ItemPrice, null, null, own.Minimum, own.PricesIncludeTax, q.CurrencyCode);
        }

        if (q.CurrencyCode != q.BaseCurrency && q.ExchangeRate > 0 && ItemPrice(itemPrices, q, q.BaseCurrency) is { } basePrice)
        {
            return new PriceResult(Converted(basePrice.Price, q), PriceSource.ItemPriceConverted, null, null, Converted(basePrice.Minimum, q), basePrice.PricesIncludeTax,
                q.CurrencyCode);
        }

        return PriceResult.None(q.CurrencyCode);
    }

    public static bool ValidOn(DateOnly? from, DateOnly? to, DateOnly date) => (from is null || from <= date) && (to is null || to >= date);

    /// <summary>The lists to look in, in order: the document's, then the currency's defaults (the company's first).</summary>
    public static IEnumerable<(PriceListInfo List, PriceSource Source)> Candidates(IReadOnlyList<PriceListInfo> lists, PriceQuery q)
    {
        bool Usable(PriceListInfo l) => l.IsActive && l.CurrencyCode == q.CurrencyCode && ValidOn(l.ValidFrom, l.ValidTo, q.Date)
                                        && (l.CompanyId is null || q.CompanyId is null || l.CompanyId == q.CompanyId);

        if (q.PriceListId is { } id && lists.FirstOrDefault(l => l.Id == id) is { } own && Usable(own))
        {
            yield return (own, PriceSource.PriceList);
        }

        foreach (var list in lists.Where(l => l.IsDefault && l.Id != q.PriceListId && Usable(l)).OrderBy(l => l.CompanyId is null ? 1 : 0).ThenBy(l => l.Code))
        {
            yield return (list, PriceSource.DefaultPriceList);
        }
    }

    private static (decimal Price, decimal? Minimum, Guid LineId)? Line(PriceListInfo list, PriceQuery q)
    {
        var lines = list.Lines.Where(l => l.ItemId == q.ItemId && ValidOn(l.ValidFrom, l.ValidTo, q.Date)).ToList();
        var own = lines.Where(l => (l.UnitId ?? q.BaseUnitId) == q.UnitId && l.MinQuantity <= q.Quantity)
            .OrderByDescending(l => l.MinQuantity).ThenByDescending(l => l.ValidFrom ?? DateOnly.MinValue).FirstOrDefault();
        if (own is not null)
        {
            return (own.UnitPrice, own.MinimumPrice, own.Id);
        }

        if (q.UnitId == q.BaseUnitId)
        {
            return null;
        }

        var baseQuantity = q.Quantity * q.UnitFactor;
        var b = lines.Where(l => (l.UnitId ?? q.BaseUnitId) == q.BaseUnitId && l.MinQuantity <= baseQuantity)
            .OrderByDescending(l => l.MinQuantity).ThenByDescending(l => l.ValidFrom ?? DateOnly.MinValue).FirstOrDefault();
        return b is null ? null : (Round(b.UnitPrice * q.UnitFactor), b.MinimumPrice is { } m ? Round(m * q.UnitFactor) : null, b.Id);
    }

    private static (decimal Price, decimal? Minimum, bool PricesIncludeTax)? ItemPrice(IReadOnlyList<ItemPriceInfo> prices, PriceQuery q, string currency)
    {
        var mine = prices.Where(p => p.ItemId == q.ItemId && p.CurrencyCode == currency).ToList();
        if (mine.FirstOrDefault(p => (p.UnitId ?? q.BaseUnitId) == q.UnitId) is { } own)
        {
            return (own.Price, own.MinimumPrice, own.PricesIncludeTax);
        }

        return mine.FirstOrDefault(p => (p.UnitId ?? q.BaseUnitId) == q.BaseUnitId) is { } b
            ? (Round(b.Price * q.UnitFactor), b.MinimumPrice is { } m ? Round(m * q.UnitFactor) : null, b.PricesIncludeTax)
            : null;
    }

    private static decimal? Converted(decimal? basePrice, PriceQuery q) =>
        basePrice is { } p && q.CurrencyCode != q.BaseCurrency ? q.ExchangeRate > 0 ? Round(p / q.ExchangeRate) : null : basePrice;

    private static decimal Round(decimal value) => Math.Round(value, 6, MidpointRounding.AwayFromZero);
}

// ------------------------------------------------------------------------------------------------
// Discount rules (SPEC §7 "نسبة أو مبلغ، لصنف أو مجموعة أو عميل، وخصم كميات (اشتري 10 وخد واحدة هدية)")
// ------------------------------------------------------------------------------------------------

public enum DiscountKind
{
    /// <summary>A percentage off the unit price.</summary>
    Percent,

    /// <summary>An amount off per base unit, in the rule's currency.</summary>
    Amount,

    /// <summary>Buy <c>BuyQuantity</c>, get <c>FreeQuantity</c> free (base units), of the same item or <c>FreeItemId</c>: a free line.</summary>
    FreeGoods,
}

/// <summary>
/// A discount rule. The product side is an item, an item group or every item; the customer side a customer, a customer group or everyone.
/// Quantities are in the item's base unit. A lower <see cref="Priority"/> is considered first; <see cref="Stackable"/> rules combine.
/// </summary>
public sealed record DiscountRuleInfo(Guid Id, string Code, string NameAr, string NameEn, DiscountKind Kind, decimal Value, Guid? ItemId, Guid? ItemGroupId,
    Guid? CustomerId, Guid? PartnerGroupId, decimal MinQuantity, decimal BuyQuantity, decimal FreeQuantity, Guid? FreeItemId, string? CurrencyCode, DateOnly? ValidFrom,
    DateOnly? ValidTo, int Priority, bool Stackable, Guid? CompanyId, bool IsActive = true)
{
    /// <summary>How narrow the rule is: item 2 / item group 1 / any 0, plus customer 2 / customer group 1 / anyone 0.</summary>
    public int Specificity => (ItemId is not null ? 2 : ItemGroupId is not null ? 1 : 0) + (CustomerId is not null ? 2 : PartnerGroupId is not null ? 1 : 0);
}

/// <param name="BaseQuantity">The line's quantity in the base unit (minimums and deals are in base units).</param>
/// <param name="UnitFactor">Base units per line unit: an amount rule's discount per base unit times it is the discount per line unit.</param>
public sealed record DiscountQuery(Guid ItemId, Guid? ItemGroupId, Guid? CustomerId, Guid? PartnerGroupId, decimal BaseQuantity, decimal UnitFactor, DateOnly Date,
    string CurrencyCode, Guid? CompanyId);

/// <param name="Percent">The rules' percentages compounded (4 decimals).</param>
/// <param name="AmountPerUnit">The rules' amounts per line unit (6 decimals), taken after the percentage.</param>
/// <param name="FreeBaseQuantity">Free goods of a quantity deal, in base units of <see cref="FreeItemId"/> (the line's item when null).</param>
public sealed record DiscountResult(decimal Percent, decimal AmountPerUnit, IReadOnlyList<Guid> RuleIds, decimal FreeBaseQuantity, Guid? FreeItemId, Guid? FreeRuleId)
{
    public static readonly DiscountResult None = new(0, 0, [], 0, null, null);
}

/// <summary>
/// Discount resolution (ADR 0014 §4). The rules that match (active, the company, valid on the date, the product and customer sides, the minimum
/// quantity reached, an amount rule in the document currency, a deal's buy quantity reached) are ordered by priority, then specificity (the
/// narrowest first), then benefit. If the first is not stackable it applies alone; otherwise it and every other stackable rule apply together:
/// percentages compound, amounts add up after them, and the first quantity deal gives free goods (floor(quantity / buy) × free).
/// </summary>
public static class DiscountResolver
{
    public static IReadOnlyList<DiscountRuleInfo> Matching(IReadOnlyList<DiscountRuleInfo> rules, DiscountQuery q) =>
        rules.Where(r => r.IsActive && (r.CompanyId is null || q.CompanyId is null || r.CompanyId == q.CompanyId) && PriceResolver.ValidOn(r.ValidFrom, r.ValidTo, q.Date))
            .Where(r => (r.ItemId is null || r.ItemId == q.ItemId) && (r.ItemGroupId is null || r.ItemGroupId == q.ItemGroupId))
            .Where(r => (r.CustomerId is null || r.CustomerId == q.CustomerId) && (r.PartnerGroupId is null || r.PartnerGroupId == q.PartnerGroupId))
            .Where(r => q.BaseQuantity >= r.MinQuantity)
            .Where(r => r.Kind switch
            {
                DiscountKind.Amount => r.CurrencyCode == q.CurrencyCode && r.Value > 0,
                DiscountKind.FreeGoods => r.BuyQuantity > 0 && r.FreeQuantity > 0 && q.BaseQuantity >= r.BuyQuantity,
                _ => r.Value > 0,
            })
            .OrderBy(r => r.Priority).ThenByDescending(r => r.Specificity).ThenByDescending(Benefit).ThenBy(r => r.Code, StringComparer.Ordinal)
            .ToList();

    public static DiscountResult Resolve(IReadOnlyList<DiscountRuleInfo> rules, DiscountQuery q)
    {
        var candidates = Matching(rules, q);
        if (candidates.Count == 0)
        {
            return DiscountResult.None;
        }

        var selected = candidates[0].Stackable ? candidates.Where(r => r.Stackable).ToList() : [candidates[0]];
        var percent = SalesLineMath.Compound(selected.Where(r => r.Kind == DiscountKind.Percent).Select(r => Math.Min(r.Value, 100m)));
        var amount = SalesLineMath.Round(selected.Where(r => r.Kind == DiscountKind.Amount).Sum(r => r.Value) * q.UnitFactor, 6);
        var deal = selected.FirstOrDefault(r => r.Kind == DiscountKind.FreeGoods);
        var free = deal is null ? 0 : Math.Floor(q.BaseQuantity / deal.BuyQuantity) * deal.FreeQuantity;
        return new DiscountResult(percent, amount, selected.Select(r => r.Id).ToList(), free, deal?.FreeItemId, deal?.Id);
    }

    private static decimal Benefit(DiscountRuleInfo r) => r.Kind switch
    {
        DiscountKind.FreeGoods => r.BuyQuantity == 0 ? 0 : r.FreeQuantity / r.BuyQuantity * 100m,
        _ => r.Value,
    };
}

// ------------------------------------------------------------------------------------------------
// The offline snapshot (P13) and the composed resolution
// ------------------------------------------------------------------------------------------------

/// <summary>
/// What P13 caches to price offline for one company: the lists (lines included) and item prices not expired on <see cref="Date"/>, the active
/// discount rules not expired, and the customers that have a price list, a group or a rep. Run <see cref="PricingRules.Resolve"/> on it.
/// </summary>
public sealed record PricingSnapshot(DateTimeOffset GeneratedAt, Guid CompanyId, string BaseCurrency, DateOnly Date, IReadOnlyList<PriceListInfo> PriceLists,
    IReadOnlyList<ItemPriceInfo> ItemPrices, IReadOnlyList<DiscountRuleInfo> DiscountRules, IReadOnlyList<CustomerPricingInfo> Customers);

/// <summary>A line to price against a snapshot (or the server's rows): the item and its unit, quantity, date, currency and customer.</summary>
public sealed record SalesPriceQuery(Guid ItemId, Guid? ItemGroupId, Guid UnitId, Guid BaseUnitId, decimal UnitFactor, decimal Quantity, DateOnly Date, string CurrencyCode,
    decimal ExchangeRate, Guid? CustomerId, Guid? PriceListId = null);

public sealed record SalesPriceResult(PriceResult Price, DiscountResult Discount)
{
    /// <summary>The unit price after the rule discounts (null without a price).</summary>
    public decimal? NetUnitPrice => Price.UnitPrice is { } p ? SalesLineMath.AfterRules(p, Discount.Percent, Discount.AmountPerUnit) : null;
}

public static class PricingRules
{
    public static SalesPriceResult Resolve(PricingSnapshot snapshot, SalesPriceQuery q)
    {
        var customer = q.CustomerId is { } id ? snapshot.Customers.FirstOrDefault(c => c.CustomerId == id) : null;
        var price = PriceResolver.Resolve(snapshot.PriceLists, snapshot.ItemPrices, new PriceQuery(q.ItemId, q.UnitId, q.BaseUnitId, q.UnitFactor, q.Quantity, q.Date,
            q.CurrencyCode, snapshot.BaseCurrency, q.ExchangeRate, q.PriceListId ?? customer?.PriceListId, snapshot.CompanyId));
        var discount = DiscountResolver.Resolve(snapshot.DiscountRules, new DiscountQuery(q.ItemId, q.ItemGroupId, q.CustomerId, customer?.PartnerGroupId,
            q.Quantity * q.UnitFactor, q.UnitFactor, q.Date, q.CurrencyCode, snapshot.CompanyId));
        return new SalesPriceResult(price, discount);
    }
}

/// <summary>A price asked online (a document line, the POS while connected, a price check screen).</summary>
public sealed record PriceRequest(Guid CompanyId, Guid ItemId, decimal Quantity, DateOnly Date, Guid? UnitId = null, string? CurrencyCode = null, Guid? CustomerId = null,
    decimal? ExchangeRate = null, Guid? PriceListId = null);

/// <summary>A resolved line price: the list price, its source, the minimum price, the rule discounts and the free goods of a deal.</summary>
public sealed record ResolvedPrice(Guid ItemId, Guid UnitId, decimal Quantity, string CurrencyCode, decimal? ListPrice, PriceSource Source, Guid? PriceListId,
    bool PricesIncludeTax, decimal? MinimumPrice, decimal RuleDiscountPercent, decimal RuleDiscountAmount, decimal? NetUnitPrice, IReadOnlyList<Guid> DiscountRuleIds,
    decimal FreeBaseQuantity, Guid? FreeItemId);

/// <summary>Prices for other modules: online resolution and the offline snapshot. Works whatever the plan (P13 prices with it).</summary>
public interface ISalesPricing
{
    Task<ResolvedPrice> ResolveAsync(PriceRequest request, CancellationToken ct = default);

    /// <summary>The company's pricing data valid on or after <paramref name="date"/> (null: today), for <see cref="PricingRules.Resolve"/> offline.</summary>
    Task<PricingSnapshot> SnapshotAsync(Guid companyId, DateOnly? date = null, CancellationToken ct = default);
}
