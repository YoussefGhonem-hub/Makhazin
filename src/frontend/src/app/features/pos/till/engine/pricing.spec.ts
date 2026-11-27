import { describe, expect, it } from 'vitest';
import type { DiscountRuleInfo, ItemPriceInfo, PriceListInfo, PricingSnapshot } from '../../../../core/api/api-pos.types';
import { mul } from './decimal';
import {
  afterRules,
  compound,
  effectiveUnitPrice,
  lineDiscount,
  manualPercent,
  netUnitPrice,
  noDiscount,
  resolveDiscount,
  resolveListPrice,
  resolvePrice,
  type DiscountKind,
  type DiscountQuery,
  type PriceListLineInfo,
  type PriceQuery,
} from './pricing';

// The parity proof of the port: the pricing cases of the server's SalesRulesTests.cs (UnitTests), same inputs, same expected figures.

let ids = 0;
const newId = (): string => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;

const Company = newId();
const Item = newId();
const Pcs = newId();
const Ctn = newId();
const Group = newId();
const Customer = newId();
const CustomerGroup = newId();
const Day = '2026-11-10';

interface ListOptions {
  isDefault?: boolean;
  currency?: string;
  company?: string | null;
  from?: string | null;
  to?: string | null;
  active?: boolean;
  extra?: PriceListLineInfo[];
}

function priceLine(itemId: string, unitId: string | null, minQuantity: number, unitPrice: number, minimumPrice: number | null = null, validFrom: string | null = null): PriceListLineInfo {
  return { id: newId(), itemId, unitId, minQuantity, unitPrice, minimumPrice, validFrom, validTo: null };
}

function List(code: string, price: number, o: ListOptions = {}): PriceListInfo {
  return {
    id: newId(),
    code,
    nameAr: code,
    nameEn: code,
    kind: 'Retail',
    currencyCode: o.currency ?? 'EGP',
    pricesIncludeTax: false,
    isDefault: o.isDefault ?? false,
    companyId: o.company ?? null,
    validFrom: o.from ?? null,
    validTo: o.to ?? null,
    isActive: o.active ?? true,
    lines: [priceLine(Item, null, 0, price, mul(price, 0.8)), ...(o.extra ?? [])],
  };
}

function Query(o: { quantity?: number; unit?: string; factor?: number; priceList?: string; currency?: string; rate?: number; date?: string } = {}): PriceQuery {
  return {
    itemId: Item,
    unitId: o.unit ?? Pcs,
    baseUnitId: Pcs,
    unitFactor: o.factor ?? 1,
    quantity: o.quantity ?? 1,
    date: o.date ?? Day,
    currencyCode: o.currency ?? 'EGP',
    baseCurrency: 'EGP',
    exchangeRate: o.rate ?? 1,
    priceListId: o.priceList ?? null,
    companyId: Company,
  };
}

const itemPrice = (currencyCode: string, price: number, minimumPrice: number | null): ItemPriceInfo => ({
  id: newId(),
  itemId: Item,
  currencyCode,
  unitId: null,
  price,
  minimumPrice,
  pricesIncludeTax: false,
});

interface RuleOptions {
  priority?: number;
  stackable?: boolean;
  item?: string | null;
  group?: string | null;
  customer?: string | null;
  customerGroup?: string | null;
  min?: number;
  buy?: number;
  free?: number;
  currency?: string | null;
  from?: string | null;
  to?: string | null;
  active?: boolean;
}

function Rule(code: string, kind: DiscountKind, value: number, o: RuleOptions = {}): DiscountRuleInfo {
  return {
    id: newId(),
    code,
    nameAr: code,
    nameEn: code,
    kind,
    value,
    itemId: o.item ?? null,
    itemGroupId: o.group ?? null,
    customerId: o.customer ?? null,
    partnerGroupId: o.customerGroup ?? null,
    minQuantity: o.min ?? 0,
    buyQuantity: o.buy ?? 0,
    freeQuantity: o.free ?? 0,
    freeItemId: null,
    currencyCode: o.currency ?? null,
    validFrom: o.from ?? null,
    validTo: o.to ?? null,
    priority: o.priority ?? 100,
    stackable: o.stackable ?? false,
    companyId: null,
    isActive: o.active ?? true,
  };
}

function Discount(o: { baseQuantity?: number; factor?: number; customer?: string | null; customerGroup?: string | null; currency?: string } = {}): DiscountQuery {
  return {
    itemId: Item,
    itemGroupId: Group,
    customerId: o.customer ?? null,
    partnerGroupId: o.customerGroup ?? null,
    baseQuantity: o.baseQuantity ?? 1,
    unitFactor: o.factor ?? 1,
    date: Day,
    currencyCode: o.currency ?? 'EGP',
    companyId: Company,
  };
}

describe('price resolution (SalesRulesTests)', () => {
  it("takes the customer's list, then the default list, then the item's own price, then its base price converted", () => {
    const wholesale = List('WHOLESALE', 90);
    const retail = List('RETAIL', 100, { isDefault: true });
    const own = [itemPrice('EGP', 110, 70), itemPrice('USD', 3, null)];

    const customer = resolveListPrice([wholesale, retail], own, Query({ priceList: wholesale.id }));
    expect([customer.unitPrice, customer.source, customer.priceListId, customer.minimumPrice]).toEqual([90, 'PriceList', wholesale.id, 72]);

    const fallback = resolveListPrice([wholesale, retail], own, Query());
    expect([fallback.unitPrice, fallback.source, fallback.priceListId]).toEqual([100, 'DefaultPriceList', retail.id]);

    const item = resolveListPrice([], own, Query());
    expect([item.unitPrice, item.source, item.minimumPrice]).toEqual([110, 'ItemPrice', 70]);

    // A dollar document without a dollar price: the base-currency price at the document's rate (50 EGP per USD).
    const converted = resolveListPrice([], [own[0]], Query({ currency: 'USD', rate: 50 }));
    expect([converted.unitPrice, converted.source, converted.minimumPrice]).toEqual([2.2, 'ItemPriceConverted', 1.4]);
    expect(resolveListPrice([], [], Query()).source).toBe('None');
  });

  it('skips lists outside their dates, inactive, in another currency or of another company', () => {
    const expired = List('OLD', 80, { isDefault: true, to: '2026-10-31' });
    const future = List('NEXT', 85, { isDefault: true, from: '2026-12-01' });
    const inactive = List('OFF', 70, { isDefault: true, active: false });
    const dollars = List('USD', 2, { isDefault: true, currency: 'USD' });
    const other = List('OTHER', 60, { isDefault: true, company: newId() });
    const current = List('NOW', 95, { isDefault: true });
    const all = [expired, future, inactive, dollars, other, current];
    expect(resolveListPrice(all, [], Query()).unitPrice).toBe(95);
    // In December the coming list is valid too: of two defaults of every company the code orders them (NEXT before NOW).
    expect(resolveListPrice(all, [], Query({ date: '2026-12-05' })).unitPrice).toBe(85);

    // A company's own default list wins over a list of every company.
    const mine = List('MINE', 99, { isDefault: true, company: Company });
    expect(resolveListPrice([current, mine], [], Query()).unitPrice).toBe(99);

    // A line's own dates.
    const dated: PriceListInfo = { ...List('D', 0, { isDefault: true }), lines: [priceLine(Item, null, 0, 50, null, '2026-11-15')] };
    expect(resolveListPrice([dated], [], Query()).unitPrice).toBeNull();
    expect(resolveListPrice([dated], [], Query({ date: '2026-11-20' })).unitPrice).toBe(50);
  });

  it('takes the highest quantity break reached, and a carton without its own price is the base price times its factor', () => {
    const list = List('BREAKS', 10, { isDefault: true, extra: [priceLine(Item, null, 100, 9), priceLine(Item, null, 500, 8)] });
    expect(resolveListPrice([list], [], Query({ quantity: 99 })).unitPrice).toBe(10);
    expect(resolveListPrice([list], [], Query({ quantity: 100 })).unitPrice).toBe(9);
    expect(resolveListPrice([list], [], Query({ quantity: 1000 })).unitPrice).toBe(8);

    // 10 cartons of 12 = 120 base units: the 100 break × 12.
    expect(resolveListPrice([list], [], Query({ quantity: 10, unit: Ctn, factor: 12 })).unitPrice).toBe(108);

    // A carton price of its own wins.
    const own = List('CTN', 10, { isDefault: true, extra: [priceLine(Item, Ctn, 0, 100, 90)] });
    const ownCarton = resolveListPrice([own], [], Query({ quantity: 1, unit: Ctn, factor: 12 }));
    expect([ownCarton.unitPrice, ownCarton.minimumPrice]).toEqual([100, 90]);
  });
});

describe('discount rules (SalesRulesTests)', () => {
  it('matches by item, group, customer and minimum; the narrowest of one priority wins alone unless stackable', () => {
    const all = Rule('ALL', 'Percent', 2);
    const group = Rule('GROUP', 'Percent', 5, { group: Group });
    const customer = Rule('CUSTOMER', 'Percent', 7, { customer: Customer });
    const big = Rule('BIG', 'Percent', 10, { item: Item, min: 50 });
    const other = Rule('OTHER', 'Percent', 30, { item: newId() });
    const expired = Rule('EXPIRED', 'Percent', 40, { to: '2026-01-01' });

    expect(resolveDiscount([all, group, other, expired], Discount()).percent).toBe(5);
    expect(resolveDiscount([all, group, customer], Discount({ customer: Customer })).percent).toBe(7);
    expect(resolveDiscount([all, group, customer, big], Discount({ baseQuantity: 60, customer: Customer })).percent).toBe(10);
    expect(resolveDiscount([customer, other], Discount())).toEqual(noDiscount());

    // A lower priority number is considered first.
    const promo = Rule('PROMO', 'Percent', 3, { priority: 10 });
    expect(resolveDiscount([big, promo], Discount({ baseQuantity: 60 })).percent).toBe(3);
  });

  it('compounds stackable percentages and adds their amounts, while a first exclusive rule applies alone', () => {
    const ten = Rule('TEN', 'Percent', 10, { priority: 1, stackable: true });
    const five = Rule('FIVE', 'Percent', 5, { priority: 2, stackable: true });
    const amount = Rule('AMOUNT', 'Amount', 0.5, { priority: 3, stackable: true, currency: 'EGP' });
    const exclusive = Rule('EXCL', 'Percent', 20, { priority: 5 });
    const result = resolveDiscount([ten, five, amount, exclusive], Discount({ factor: 12 }));
    expect([result.percent, result.amountPerUnit, result.ruleIds.length]).toEqual([14.5, 6, 3]);
    expect(afterRules(100, result.percent, result.amountPerUnit)).toBe(79.5);

    // The exclusive rule first: nothing else.
    const first = Rule('FIRST', 'Percent', 20, { priority: 0 });
    const alone = resolveDiscount([ten, five, first], Discount());
    expect([alone.percent, alone.ruleIds.length]).toEqual([20, 1]);

    // An amount rule of another currency does not apply.
    expect(resolveDiscount([amount], Discount({ currency: 'USD' })).amountPerUnit).toBe(0);
    expect(compound([10, 10, 10])).toBe(27.1);
  });

  it('gives buy-ten-get-one-free goods per whole ten and needs the buy quantity', () => {
    const deal = Rule('B10G1', 'FreeGoods', 0, { item: Item, buy: 10, free: 1 });
    expect(resolveDiscount([deal], Discount({ baseQuantity: 9 })).freeBaseQuantity).toBe(0);
    expect(resolveDiscount([deal], Discount({ baseQuantity: 10 })).freeBaseQuantity).toBe(1);
    expect(resolveDiscount([deal], Discount({ baseQuantity: 25 })).freeBaseQuantity).toBe(2);
    const withPrice = Rule('PCT', 'Percent', 5, { priority: 1, stackable: true });
    const stacked = Rule('B10G1S', 'FreeGoods', 0, { priority: 2, stackable: true, buy: 10, free: 1 });
    const both = resolveDiscount([withPrice, stacked], Discount({ baseQuantity: 20 }));
    expect([both.percent, both.freeBaseQuantity, both.freeRuleId]).toEqual([5, 2, stacked.id]);
  });
});

describe('line arithmetic (SalesLineMath, SalesRulesTests)', () => {
  it('takes the rules, the manual discount and the document discount into the line discount and the effective price', () => {
    expect(netUnitPrice(100, 0, 0, 10)).toBe(90);
    expect(netUnitPrice(100, 5, 0, 10)).toBe(85.5);
    expect(lineDiscount(10, 100, 5, 0, 10)).toBe(145);
    expect(effectiveUnitPrice(100, 5, 0, 10, 10)).toBe(76.95);
    expect(manualPercent(10, 10)).toBe(19);
    expect(manualPercent(10, null)).toBe(10);
    expect(afterRules(1, 0, 5)).toBe(0);
  });

  it('finds a price below the minimum and a discount above a 10% limit', () => {
    // Minimum 80: 100 less 15% is fine, less 25% is below (the document discount counts).
    expect(effectiveUnitPrice(100, 0, 0, 15, null)).toBeGreaterThanOrEqual(80);
    expect(effectiveUnitPrice(100, 0, 0, 15, 10)).toBeLessThan(80);
    expect(manualPercent(10, null)).toBeLessThanOrEqual(10);
    expect(manualPercent(5, 6)).toBeGreaterThan(10);
    expect(manualPercent(5, 6)).toBe(10.7);
  });
});

describe('the offline snapshot (PricingRules.Resolve, SalesRulesTests)', () => {
  it("prices like the server: the customer's list, its group's rules and free goods together", () => {
    const wholesale = List('W', 90);
    const retail = List('R', 100, { isDefault: true });
    const rule = { ...Rule('GRP', 'Percent', 10, { customerGroup: CustomerGroup }), stackable: true };
    const deal = Rule('DEAL', 'FreeGoods', 0, { priority: 200, stackable: true, buy: 12, free: 1 });
    const snapshot: PricingSnapshot = {
      generatedAt: '2026-11-10T08:00:00Z',
      companyId: Company,
      baseCurrency: 'EGP',
      date: Day,
      priceLists: [wholesale, retail],
      itemPrices: [],
      discountRules: [rule, deal],
      customers: [{ customerId: Customer, priceListId: wholesale.id, partnerGroupId: CustomerGroup, salesRepId: null }],
    };
    const priced = resolvePrice(snapshot, {
      itemId: Item, itemGroupId: Group, unitId: Ctn, baseUnitId: Pcs, unitFactor: 12, quantity: 2, date: Day, currencyCode: 'EGP', exchangeRate: 1, customerId: Customer,
    });
    expect([priced.price.unitPrice, priced.discount.percent, priced.discount.freeBaseQuantity, priced.netUnitPrice]).toEqual([1080, 10, 2, 972]);
    const walkIn = resolvePrice(snapshot, {
      itemId: Item, itemGroupId: Group, unitId: Pcs, baseUnitId: Pcs, unitFactor: 1, quantity: 1, date: Day, currencyCode: 'EGP', exchangeRate: 1, customerId: null,
    });
    expect([walkIn.price.unitPrice, walkIn.discount.percent]).toEqual([100, 0]);
  });
});
