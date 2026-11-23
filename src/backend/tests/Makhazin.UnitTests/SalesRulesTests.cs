using Makhazin.Modules.Sales.Application;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.SharedKernel;

namespace Makhazin.UnitTests;

/// <summary>
/// P12's pure rules (ADR 0014): the price resolution order with validity dates, units and quantity breaks, the discount rules (percent and amount,
/// item / group / customer, buy X get Y, priority and stacking), the minimum price and the discount limit, the credit check by amount and days
/// overdue, commission on sales and on collections with targets, the remaining quantities along the chain and the return limits.
/// </summary>
public sealed class SalesRulesTests
{
    private static readonly Guid Company = Guid.NewGuid();
    private static readonly Guid Item = Guid.NewGuid();
    private static readonly Guid Pcs = Guid.NewGuid();
    private static readonly Guid Ctn = Guid.NewGuid();
    private static readonly Guid Group = Guid.NewGuid();
    private static readonly Guid Customer = Guid.NewGuid();
    private static readonly Guid CustomerGroup = Guid.NewGuid();
    private static readonly DateOnly Day = new(2026, 11, 10);

    private static PriceListInfo List(string code, decimal price, bool isDefault = false, string currency = "EGP", Guid? company = null, DateOnly? from = null,
        DateOnly? to = null, bool active = true, params PriceListLineInfo[] extra) =>
        new(Guid.NewGuid(), code, code, code, PriceListKind.Retail, currency, false, isDefault, company, from, to, active,
            [new PriceListLineInfo(Guid.NewGuid(), Item, null, 0, price, price * 0.8m), .. extra]);

    private static PriceQuery Query(decimal quantity = 1, Guid? unit = null, decimal factor = 1, Guid? priceList = null, string currency = "EGP", decimal rate = 1,
        DateOnly? date = null) =>
        new(Item, unit ?? Pcs, Pcs, factor, quantity, date ?? Day, currency, "EGP", rate, priceList, Company);

    // ---------------------------------------------------------------------------------------------
    // Price resolution
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void The_customers_list_comes_first_then_the_default_list_then_the_items_own_price_then_its_base_price_converted()
    {
        var wholesale = List("WHOLESALE", 90);
        var retail = List("RETAIL", 100, isDefault: true);
        ItemPriceInfo[] own = [new(Guid.NewGuid(), Item, "EGP", null, 110, 70, false), new(Guid.NewGuid(), Item, "USD", null, 3, null, false)];

        var customer = PriceResolver.Resolve([wholesale, retail], own, Query(priceList: wholesale.Id));
        Assert.Equal((90m, PriceSource.PriceList, wholesale.Id, 72m), (customer.UnitPrice!.Value, customer.Source, customer.PriceListId, customer.MinimumPrice!.Value));

        var fallback = PriceResolver.Resolve([wholesale, retail], own, Query());
        Assert.Equal((100m, PriceSource.DefaultPriceList, retail.Id), (fallback.UnitPrice!.Value, fallback.Source, fallback.PriceListId));

        var item = PriceResolver.Resolve([], own, Query());
        Assert.Equal((110m, PriceSource.ItemPrice, 70m), (item.UnitPrice!.Value, item.Source, item.MinimumPrice!.Value));

        // A dollar document without a dollar price: the base-currency price at the document's rate (50 EGP per USD).
        var converted = PriceResolver.Resolve([], [own[0]], Query(currency: "USD", rate: 50));
        Assert.Equal((2.2m, PriceSource.ItemPriceConverted, 1.4m), (converted.UnitPrice!.Value, converted.Source, converted.MinimumPrice!.Value));
        Assert.Equal(PriceSource.None, PriceResolver.Resolve([], [], Query()).Source);
    }

    [Fact]
    public void Lists_outside_their_dates_inactive_or_in_another_currency_or_company_are_skipped()
    {
        var expired = List("OLD", 80, isDefault: true, to: new DateOnly(2026, 10, 31));
        var future = List("NEXT", 85, isDefault: true, from: new DateOnly(2026, 12, 1));
        var inactive = List("OFF", 70, isDefault: true, active: false);
        var dollars = List("USD", 2, isDefault: true, currency: "USD");
        var other = List("OTHER", 60, isDefault: true, company: Guid.NewGuid());
        var current = List("NOW", 95, isDefault: true);
        Assert.Equal(95m, PriceResolver.Resolve([expired, future, inactive, dollars, other, current], [], Query()).UnitPrice);
        // In December the coming list is valid too: of two defaults of every company the code orders them (NEXT before NOW).
        Assert.Equal(85m, PriceResolver.Resolve([expired, future, inactive, dollars, other, current], [], Query(date: new DateOnly(2026, 12, 5))).UnitPrice);

        // A company's own default list wins over a list of every company.
        var mine = List("MINE", 99, isDefault: true, company: Company);
        Assert.Equal(99m, PriceResolver.Resolve([current, mine], [], Query()).UnitPrice);

        // A line's own dates.
        var dated = new PriceListInfo(Guid.NewGuid(), "D", "D", "D", PriceListKind.Retail, "EGP", false, true, null, null, null, true,
            [new PriceListLineInfo(Guid.NewGuid(), Item, null, 0, 50, null, new DateOnly(2026, 11, 15))]);
        Assert.Null(PriceResolver.Resolve([dated], [], Query()).UnitPrice);
        Assert.Equal(50m, PriceResolver.Resolve([dated], [], Query(date: new DateOnly(2026, 11, 20))).UnitPrice);
    }

    [Fact]
    public void Quantity_breaks_take_the_highest_minimum_reached_and_a_carton_without_its_own_price_is_the_base_price_times_its_factor()
    {
        var list = List("BREAKS", 10, isDefault: true, extra:
        [
            new PriceListLineInfo(Guid.NewGuid(), Item, null, 100, 9),
            new PriceListLineInfo(Guid.NewGuid(), Item, null, 500, 8),
        ]);
        Assert.Equal(10m, PriceResolver.Resolve([list], [], Query(99)).UnitPrice);
        Assert.Equal(9m, PriceResolver.Resolve([list], [], Query(100)).UnitPrice);
        Assert.Equal(8m, PriceResolver.Resolve([list], [], Query(1000)).UnitPrice);

        // 10 cartons of 12 = 120 base units: the 100 break × 12.
        var carton = PriceResolver.Resolve([list], [], Query(10, Ctn, 12));
        Assert.Equal(108m, carton.UnitPrice);

        // A carton price of its own wins.
        var own = List("CTN", 10, isDefault: true, extra: [new PriceListLineInfo(Guid.NewGuid(), Item, Ctn, 0, 100, 90)]);
        var ownCarton = PriceResolver.Resolve([own], [], Query(1, Ctn, 12));
        Assert.Equal((100m, 90m), (ownCarton.UnitPrice!.Value, ownCarton.MinimumPrice!.Value));
    }

    // ---------------------------------------------------------------------------------------------
    // Discount rules
    // ---------------------------------------------------------------------------------------------

    private static DiscountRuleInfo Rule(string code, DiscountKind kind, decimal value, int priority = 100, bool stackable = false, Guid? item = null, Guid? group = null,
        Guid? customer = null, Guid? customerGroup = null, decimal min = 0, decimal buy = 0, decimal free = 0, string? currency = null, DateOnly? from = null,
        DateOnly? to = null, bool active = true) =>
        new(Guid.NewGuid(), code, code, code, kind, value, item, group, customer, customerGroup, min, buy, free, null, currency, from, to, priority, stackable, null, active);

    private static DiscountQuery Discount(decimal baseQuantity = 1, decimal factor = 1, Guid? customer = null, Guid? customerGroup = null, string currency = "EGP") =>
        new(Item, Group, customer, customerGroup, baseQuantity, factor, Day, currency, Company);

    [Fact]
    public void Rules_match_by_item_group_customer_and_minimum_and_the_narrowest_of_one_priority_wins_alone_unless_stackable()
    {
        var all = Rule("ALL", DiscountKind.Percent, 2);
        var group = Rule("GROUP", DiscountKind.Percent, 5, group: Group);
        var customer = Rule("CUSTOMER", DiscountKind.Percent, 7, customer: Customer);
        var big = Rule("BIG", DiscountKind.Percent, 10, item: Item, min: 50);
        var other = Rule("OTHER", DiscountKind.Percent, 30, item: Guid.NewGuid());
        var expired = Rule("EXPIRED", DiscountKind.Percent, 40, to: new DateOnly(2026, 1, 1));

        Assert.Equal(5m, DiscountResolver.Resolve([all, group, other, expired], Discount()).Percent);
        Assert.Equal(7m, DiscountResolver.Resolve([all, group, customer], Discount(customer: Customer)).Percent);
        Assert.Equal(10m, DiscountResolver.Resolve([all, group, customer, big], Discount(60, customer: Customer)).Percent);
        Assert.Equal(DiscountResult.None, DiscountResolver.Resolve([customer, other], Discount()));

        // A lower priority number is considered first.
        var promo = Rule("PROMO", DiscountKind.Percent, 3, priority: 10);
        Assert.Equal(3m, DiscountResolver.Resolve([big, promo], Discount(60)).Percent);
    }

    [Fact]
    public void Stackable_rules_compound_their_percentages_and_add_their_amounts_while_a_first_exclusive_rule_applies_alone()
    {
        var ten = Rule("TEN", DiscountKind.Percent, 10, priority: 1, stackable: true);
        var five = Rule("FIVE", DiscountKind.Percent, 5, priority: 2, stackable: true);
        var amount = Rule("AMOUNT", DiscountKind.Amount, 0.5m, priority: 3, stackable: true, currency: "EGP");
        var exclusive = Rule("EXCL", DiscountKind.Percent, 20, priority: 5);
        var result = DiscountResolver.Resolve([ten, five, amount, exclusive], Discount(factor: 12));
        Assert.Equal((14.5m, 6m, 3), (result.Percent, result.AmountPerUnit, result.RuleIds.Count));
        Assert.Equal(79.5m, SalesLineMath.AfterRules(100, result.Percent, result.AmountPerUnit));

        // The exclusive rule first: nothing else.
        var first = Rule("FIRST", DiscountKind.Percent, 20, priority: 0);
        Assert.Equal((20m, 1), (DiscountResolver.Resolve([ten, five, first], Discount()).Percent, DiscountResolver.Resolve([ten, five, first], Discount()).RuleIds.Count));

        // An amount rule of another currency does not apply.
        Assert.Equal(0m, DiscountResolver.Resolve([amount], Discount(currency: "USD")).AmountPerUnit);
        Assert.Equal(27.1m, SalesLineMath.Compound([10, 10, 10]));
    }

    [Fact]
    public void Buy_ten_get_one_free_gives_free_goods_per_whole_ten_and_needs_the_buy_quantity()
    {
        var deal = Rule("B10G1", DiscountKind.FreeGoods, 0, item: Item, buy: 10, free: 1);
        Assert.Equal(0m, DiscountResolver.Resolve([deal], Discount(9)).FreeBaseQuantity);
        Assert.Equal(1m, DiscountResolver.Resolve([deal], Discount(10)).FreeBaseQuantity);
        Assert.Equal(2m, DiscountResolver.Resolve([deal], Discount(25)).FreeBaseQuantity);
        var withPrice = Rule("PCT", DiscountKind.Percent, 5, priority: 1, stackable: true);
        var stacked = Rule("B10G1S", DiscountKind.FreeGoods, 0, priority: 2, stackable: true, buy: 10, free: 1);
        var both = DiscountResolver.Resolve([withPrice, stacked], Discount(20));
        Assert.Equal((5m, 2m, stacked.Id), (both.Percent, both.FreeBaseQuantity, both.FreeRuleId!.Value));
    }

    // ---------------------------------------------------------------------------------------------
    // Line arithmetic, minimum price, discount limit
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void The_line_discount_and_the_effective_price_take_the_rules_the_manual_discount_and_the_documents()
    {
        Assert.Equal(90m, SalesLineMath.NetUnitPrice(100, 0, 0, 10));
        Assert.Equal(85.5m, SalesLineMath.NetUnitPrice(100, 5, 0, 10));
        Assert.Equal(145m, SalesLineMath.LineDiscount(10, 100, 5, 0, 10));
        Assert.Equal(76.95m, SalesLineMath.EffectiveUnitPrice(100, 5, 0, 10, 10));
        Assert.Equal(19m, SalesLineMath.ManualPercent(10, 10));
        Assert.Equal(10m, SalesLineMath.ManualPercent(10, null));
        Assert.Equal(0m, SalesLineMath.AfterRules(1, 0, 5));
    }

    [Fact]
    public void A_price_below_the_minimum_and_a_discount_above_the_role_limit_are_exceptions()
    {
        // Minimum 80: 100 less 15% is fine, less 25% is below (the document discount counts).
        Assert.True(SalesLineMath.EffectiveUnitPrice(100, 0, 0, 15, null) >= 80);
        Assert.True(SalesLineMath.EffectiveUnitPrice(100, 0, 0, 15, 10) < 80);
        var rep = new Makhazin.Modules.Identity.Contracts.UserLimits(10, null, null);
        Assert.True(rep.AllowsDiscount(SalesLineMath.ManualPercent(10, null)));
        Assert.False(rep.AllowsDiscount(SalesLineMath.ManualPercent(5, 6)));
        Assert.True(Makhazin.Modules.Identity.Contracts.UserLimits.Unlimited.AllowsDiscount(100));
    }

    // ---------------------------------------------------------------------------------------------
    // Credit check
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void The_credit_limit_counts_the_balance_the_open_orders_and_the_document_and_the_days_limit_the_oldest_overdue()
    {
        var policy = new CreditPolicy(CreditControlMode.Block, 10_000, 30);
        var ok = CreditCheck.Evaluate(policy, new CreditPosition(4_000, 3_000, 3_000, 10));
        Assert.Equal((false, false, 10_000m, 0m), (ok.ExceedsAmount, ok.ExceedsDays, ok.ExposureBase, ok.AvailableBase!.Value));
        var over = CreditCheck.Evaluate(policy, new CreditPosition(4_000, 3_000, 3_000.01m, 10));
        Assert.True(over is { ExceedsAmount: true, ExceedsDays: false, Exceeded: true });
        var late = CreditCheck.Evaluate(policy, new CreditPosition(0, 0, 100, 31));
        Assert.True(late is { ExceedsAmount: false, ExceedsDays: true });
        Assert.False(CreditCheck.Evaluate(policy, new CreditPosition(0, 0, 100, 30)).Exceeded);

        // A credit (a zero document) never exceeds the amount; no policy, no limit; none limits nothing.
        Assert.False(CreditCheck.Evaluate(policy, new CreditPosition(20_000, 0, 0, 0)).ExceedsAmount);
        Assert.False(CreditCheck.Evaluate(new CreditPolicy(CreditControlMode.None, 1, 0), new CreditPosition(5, 5, 5, 99)).Exceeded);
        Assert.False(CreditCheck.Evaluate(new CreditPolicy(CreditControlMode.Approval, null, null), new CreditPosition(1e9m, 0, 1, 999)).Exceeded);
    }

    // ---------------------------------------------------------------------------------------------
    // Commission and targets
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void Commission_is_a_rate_of_sales_or_collections_with_item_group_rates_and_achievement_against_the_target()
    {
        Assert.Equal(250m, CommissionMath.Commission(10_000, 2.5m));
        Assert.Equal(0.33m, CommissionMath.Commission(10, 3.333m));
        var rates = new Dictionary<Guid, decimal> { [Group] = 5m };
        Assert.Equal(5m, CommissionMath.RateFor(2, rates, Group));
        Assert.Equal(2m, CommissionMath.RateFor(2, rates, Guid.NewGuid()));
        Assert.Equal(2m, CommissionMath.RateFor(2, rates, null));
        Assert.Equal(80m, CommissionMath.Achievement(40_000, 50_000));
        Assert.Equal(125m, CommissionMath.Achievement(62_500, 50_000));
        Assert.Equal(0m, CommissionMath.Achievement(1_000, 0));
    }

    // ---------------------------------------------------------------------------------------------
    // Remaining quantities and returns
    // ---------------------------------------------------------------------------------------------

    private static SalesOrderLine OrderLine(int no, decimal quantity, decimal baseQuantity) =>
        new() { Id = Guid.NewGuid(), LineNo = no, Quantity = quantity, BaseQuantity = baseQuantity };

    [Fact]
    public void Copy_from_takes_what_remains_of_each_line_or_the_given_quantities_and_refuses_more()
    {
        var a = OrderLine(1, 10, 10);
        var b = OrderLine(2, 5, 5);
        var remaining = new Dictionary<Guid, decimal> { [a.Id] = 4, [b.Id] = 0 };
        var all = OrderService.Pick([a, b], l => remaining[l.Id], null, new Dictionary<Guid, Makhazin.Modules.Inventory.Contracts.ItemInfo>());
        Assert.Equal((a.Id, 4m, 4m), (Assert.Single(all).Line.Id, all[0].Quantity, all[0].BaseQuantity));

        var some = OrderService.Pick([a, b], l => remaining[l.Id], [new CopyLine(a.Id, 3)], new Dictionary<Guid, Makhazin.Modules.Inventory.Contracts.ItemInfo>());
        Assert.Equal(3m, some[0].BaseQuantity);
        var tooMuch = Assert.Throws<ApiException>(() => OrderService.Pick([a, b], l => remaining[l.Id], [new CopyLine(a.Id, 5)],
            new Dictionary<Guid, Makhazin.Modules.Inventory.Contracts.ItemInfo>()));
        Assert.Equal(SalesErrorCodes.ExceedsRemaining, tooMuch.Code);
        var nothing = Assert.Throws<ApiException>(() => OrderService.Pick([b], l => remaining[l.Id], null, new Dictionary<Guid, Makhazin.Modules.Inventory.Contracts.ItemInfo>()));
        Assert.Equal(SalesErrorCodes.NothingRemaining, nothing.Code);
    }

    [Fact]
    public void A_snapshot_prices_offline_like_the_server_customer_list_rules_and_free_goods_together()
    {
        var wholesale = List("W", 90);
        var retail = List("R", 100, isDefault: true);
        var rule = Rule("GRP", DiscountKind.Percent, 10, customerGroup: CustomerGroup);
        var deal = Rule("DEAL", DiscountKind.FreeGoods, 0, priority: 200, stackable: true, buy: 12, free: 1);
        var snapshot = new PricingSnapshot(DateTimeOffset.UtcNow, Company, "EGP", Day, [wholesale, retail], [], [rule with { Stackable = true }, deal],
            [new CustomerPricingInfo(Customer, wholesale.Id, CustomerGroup, null)]);
        var priced = PricingRules.Resolve(snapshot, new SalesPriceQuery(Item, Group, Ctn, Pcs, 12, 2, Day, "EGP", 1, Customer));
        Assert.Equal((1080m, 10m, 2m, 972m), (priced.Price.UnitPrice!.Value, priced.Discount.Percent, priced.Discount.FreeBaseQuantity, priced.NetUnitPrice!.Value));
        var walkIn = PricingRules.Resolve(snapshot, new SalesPriceQuery(Item, Group, Pcs, Pcs, 1, 1, Day, "EGP", 1, null));
        Assert.Equal((100m, 0m), (walkIn.Price.UnitPrice!.Value, walkIn.Discount.Percent));
    }
}
