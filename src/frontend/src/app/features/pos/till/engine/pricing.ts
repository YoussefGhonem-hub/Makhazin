/**
 * Prices and discounts offline: a port of the server's pure pricing (Sales.Contracts/Pricing.cs: `PriceResolver`, `DiscountResolver`,
 * `PricingRules.Resolve`) and of `SalesLineMath` (Sales.Contracts/Sales.cs), so the till prices a line as the back office does
 * (ADR 0014 §3–§4, ADR 0015 §0). Dates are `yyyy-MM-dd` strings (C# `DateOnly`), compared as text.
 */
import type {
  CustomerPricingInfo,
  DiscountRuleInfo,
  ItemPriceInfo,
  PriceListInfo,
  PricingSnapshot,
} from '../../../../core/api/api-pos.types';
import { div, mul, round, sub, sum } from './decimal';

/** `PriceListLineInfo`: one price of a list. */
export type PriceListLineInfo = PriceListInfo['lines'][number];

/** `DiscountKind`. */
export type DiscountKind = DiscountRuleInfo['kind'];

/** `PriceSource`: where a line's price came from. */
export type PriceSource = 'Manual' | 'PriceList' | 'DefaultPriceList' | 'ItemPrice' | 'ItemPriceConverted' | 'Copied' | 'Free' | 'None';

/** `PriceQuery`: an item in a unit (with its factor to the base unit), a quantity in that unit, a date and the document currency. */
export interface PriceQuery {
  itemId: string;
  unitId: string;
  baseUnitId: string;
  unitFactor: number;
  quantity: number;
  date: string;
  currencyCode: string;
  baseCurrency: string;
  /** Base units per document-currency unit (1 for the base currency). */
  exchangeRate: number;
  /** The document's price list (by default the customer's); null for none. */
  priceListId?: string | null;
  companyId?: string | null;
}

/** `PriceResult`: the unit price per unit of the query (null when nothing resolves), its source and its minimum price. */
export interface PriceResult {
  unitPrice: number | null;
  source: PriceSource;
  priceListId: string | null;
  priceListLineId: string | null;
  minimumPrice: number | null;
  pricesIncludeTax: boolean;
  currencyCode: string;
}

/** `DiscountQuery`: quantities in the base unit; the factor turns an amount per base unit into one per line unit. */
export interface DiscountQuery {
  itemId: string;
  itemGroupId?: string | null;
  customerId?: string | null;
  partnerGroupId?: string | null;
  baseQuantity: number;
  unitFactor: number;
  date: string;
  currencyCode: string;
  companyId?: string | null;
}

/** `DiscountResult`: percentages compounded (4 decimals), amounts per line unit (6 decimals) and a deal's free goods (base units). */
export interface DiscountResult {
  percent: number;
  amountPerUnit: number;
  ruleIds: string[];
  freeBaseQuantity: number;
  freeItemId: string | null;
  freeRuleId: string | null;
}

/** `SalesPriceQuery`: a line to price against a snapshot. */
export interface SalesPriceQuery {
  itemId: string;
  itemGroupId?: string | null;
  unitId: string;
  baseUnitId: string;
  unitFactor: number;
  quantity: number;
  date: string;
  currencyCode: string;
  exchangeRate: number;
  customerId?: string | null;
  priceListId?: string | null;
}

/** `SalesPriceResult`: the price, the rule discounts and the unit price after them (`NetUnitPrice`, null without a price). */
export interface SalesPriceResult {
  price: PriceResult;
  discount: DiscountResult;
  netUnitPrice: number | null;
}

/** `DiscountResult.None`. */
export function noDiscount(): DiscountResult {
  return { percent: 0, amountPerUnit: 0, ruleIds: [], freeBaseQuantity: 0, freeItemId: null, freeRuleId: null };
}

const MIN_DATE = '0001-01-01';

// `ThenBy(l => l.Code)` without a comparer is the server's culture comparison (ICU root collation); `Ordinal` where the C# says so.
const cultureCompare = new Intl.Collator('en').compare;

function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `PriceResolver.Round`: unit prices keep 6 decimals. */
function round6(value: number): number {
  return round(value, 6);
}

/** `PriceResolver.ValidOn`: open-ended dates are null. */
export function validOn(from: string | null | undefined, to: string | null | undefined, date: string): boolean {
  return (from == null || from <= date) && (to == null || to >= date);
}

/** `PriceResolver.Candidates`: the lists to look in, in order: the document's, then the currency's defaults (the company's first). */
export function priceCandidates(lists: readonly PriceListInfo[], q: PriceQuery): { list: PriceListInfo; source: PriceSource }[] {
  const usable = (l: PriceListInfo): boolean =>
    l.isActive &&
    l.currencyCode === q.currencyCode &&
    validOn(l.validFrom, l.validTo, q.date) &&
    (l.companyId == null || q.companyId == null || l.companyId === q.companyId);
  const result: { list: PriceListInfo; source: PriceSource }[] = [];
  const own = q.priceListId == null ? undefined : lists.find((l) => l.id === q.priceListId);
  if (own && usable(own)) result.push({ list: own, source: 'PriceList' });
  const defaults = lists
    .filter((l) => l.isDefault && l.id !== (q.priceListId ?? null) && usable(l))
    .sort((a, b) => (a.companyId == null ? 1 : 0) - (b.companyId == null ? 1 : 0) || cultureCompare(a.code, b.code));
  for (const list of defaults) result.push({ list, source: 'DefaultPriceList' });
  return result;
}

/** The line with the highest minimum quantity reached, the latest start on a tie (the first of equals). */
function best(lines: PriceListLineInfo[]): PriceListLineInfo | undefined {
  return [...lines].sort((a, b) => b.minQuantity - a.minQuantity || -ordinal(a.validFrom ?? MIN_DATE, b.validFrom ?? MIN_DATE))[0];
}

/** `PriceResolver.Line`: the item's line in the unit, else a base-unit line times the unit's factor. */
function listLine(list: PriceListInfo, q: PriceQuery): { price: number; minimum: number | null; lineId: string } | null {
  const lines = list.lines.filter((l) => l.itemId === q.itemId && validOn(l.validFrom, l.validTo, q.date));
  const own = best(lines.filter((l) => (l.unitId ?? q.baseUnitId) === q.unitId && l.minQuantity <= q.quantity));
  if (own) return { price: own.unitPrice, minimum: own.minimumPrice ?? null, lineId: own.id };
  if (q.unitId === q.baseUnitId) return null;

  const baseQuantity = mul(q.quantity, q.unitFactor);
  const b = best(lines.filter((l) => (l.unitId ?? q.baseUnitId) === q.baseUnitId && l.minQuantity <= baseQuantity));
  if (!b) return null;
  return {
    price: round6(mul(b.unitPrice, q.unitFactor)),
    minimum: b.minimumPrice == null ? null : round6(mul(b.minimumPrice, q.unitFactor)),
    lineId: b.id,
  };
}

/** `PriceResolver.ItemPrice`: the item's own price in a currency, in the unit or the base unit times the factor. */
function itemPrice(
  prices: readonly ItemPriceInfo[],
  q: PriceQuery,
  currency: string,
): { price: number; minimum: number | null; pricesIncludeTax: boolean } | null {
  const mine = prices.filter((p) => p.itemId === q.itemId && p.currencyCode === currency);
  const own = mine.find((p) => (p.unitId ?? q.baseUnitId) === q.unitId);
  if (own) return { price: own.price, minimum: own.minimumPrice, pricesIncludeTax: own.pricesIncludeTax };
  const b = mine.find((p) => (p.unitId ?? q.baseUnitId) === q.baseUnitId);
  return b
    ? {
        price: round6(mul(b.price, q.unitFactor)),
        minimum: b.minimumPrice == null ? null : round6(mul(b.minimumPrice, q.unitFactor)),
        pricesIncludeTax: b.pricesIncludeTax,
      }
    : null;
}

/** `PriceResolver.Converted`: a base-currency price at the document's rate. */
function converted(basePrice: number | null | undefined, q: PriceQuery): number | null {
  if (basePrice != null && q.currencyCode !== q.baseCurrency) return q.exchangeRate > 0 ? round6(div(basePrice, q.exchangeRate)) : null;
  return basePrice ?? null;
}

/**
 * `PriceResolver.Resolve` (ADR 0014 §3): the document's price list, the default list of the currency (the company's first), the
 * item's sales price in the currency, its base-currency price at the document's rate. The minimum price is the winning line's, else
 * the item price's.
 */
export function resolveListPrice(lists: readonly PriceListInfo[], itemPrices: readonly ItemPriceInfo[], q: PriceQuery): PriceResult {
  const inCurrency = itemPrice(itemPrices, q, q.currencyCode);
  const itemMinimum = inCurrency?.minimum ?? converted(itemPrice(itemPrices, q, q.baseCurrency)?.minimum, q);
  for (const { list, source } of priceCandidates(lists, q)) {
    const found = listLine(list, q);
    if (found) {
      return {
        unitPrice: found.price,
        source,
        priceListId: list.id,
        priceListLineId: found.lineId,
        minimumPrice: found.minimum ?? itemMinimum,
        pricesIncludeTax: list.pricesIncludeTax,
        currencyCode: list.currencyCode,
      };
    }
  }

  if (inCurrency) {
    return {
      unitPrice: inCurrency.price,
      source: 'ItemPrice',
      priceListId: null,
      priceListLineId: null,
      minimumPrice: inCurrency.minimum,
      pricesIncludeTax: inCurrency.pricesIncludeTax,
      currencyCode: q.currencyCode,
    };
  }

  const basePrice = q.currencyCode !== q.baseCurrency && q.exchangeRate > 0 ? itemPrice(itemPrices, q, q.baseCurrency) : null;
  if (basePrice) {
    return {
      unitPrice: converted(basePrice.price, q),
      source: 'ItemPriceConverted',
      priceListId: null,
      priceListLineId: null,
      minimumPrice: converted(basePrice.minimum, q),
      pricesIncludeTax: basePrice.pricesIncludeTax,
      currencyCode: q.currencyCode,
    };
  }

  return { unitPrice: null, source: 'None', priceListId: null, priceListLineId: null, minimumPrice: null, pricesIncludeTax: false, currencyCode: q.currencyCode };
}

/** `DiscountRuleInfo.Specificity`: item 2 / item group 1 / any 0, plus customer 2 / customer group 1 / anyone 0. */
export function ruleSpecificity(r: DiscountRuleInfo): number {
  return (r.itemId != null ? 2 : r.itemGroupId != null ? 1 : 0) + (r.customerId != null ? 2 : r.partnerGroupId != null ? 1 : 0);
}

/** `DiscountResolver.Benefit`: a deal's free share in percent, else the rule's value. */
function benefit(r: DiscountRuleInfo): number {
  return r.kind === 'FreeGoods' ? (r.buyQuantity === 0 ? 0 : mul(div(r.freeQuantity, r.buyQuantity), 100)) : r.value;
}

/**
 * `DiscountResolver.Matching`: the rules that apply (active, the company, valid on the date, the product and customer sides, the
 * minimum quantity, an amount rule in the currency, a deal's buy quantity), by priority, then the narrowest, then the benefit, then
 * the code.
 */
export function matchingRules(rules: readonly DiscountRuleInfo[], q: DiscountQuery): DiscountRuleInfo[] {
  return rules
    .filter((r) => r.isActive && (r.companyId == null || q.companyId == null || r.companyId === q.companyId) && validOn(r.validFrom, r.validTo, q.date))
    .filter((r) => (r.itemId == null || r.itemId === q.itemId) && (r.itemGroupId == null || r.itemGroupId === q.itemGroupId))
    .filter((r) => (r.customerId == null || r.customerId === q.customerId) && (r.partnerGroupId == null || r.partnerGroupId === q.partnerGroupId))
    .filter((r) => q.baseQuantity >= r.minQuantity)
    .filter((r) => {
      switch (r.kind) {
        case 'Amount':
          return r.currencyCode === q.currencyCode && r.value > 0;
        case 'FreeGoods':
          return r.buyQuantity > 0 && r.freeQuantity > 0 && q.baseQuantity >= r.buyQuantity;
        default:
          return r.value > 0;
      }
    })
    .sort(
      (a, b) =>
        a.priority - b.priority || ruleSpecificity(b) - ruleSpecificity(a) || benefit(b) - benefit(a) || ordinal(a.code, b.code),
    );
}

/**
 * `DiscountResolver.Resolve` (ADR 0014 §4): the first matching rule alone, or with every other stackable rule when it is stackable:
 * percentages compound, amounts add up after them, the first quantity deal gives floor(quantity / buy) × free.
 */
export function resolveDiscount(rules: readonly DiscountRuleInfo[], q: DiscountQuery): DiscountResult {
  const candidates = matchingRules(rules, q);
  if (candidates.length === 0) return noDiscount();
  const selected = candidates[0].stackable ? candidates.filter((r) => r.stackable) : [candidates[0]];
  const percent = compound(selected.filter((r) => r.kind === 'Percent').map((r) => Math.min(r.value, 100)));
  const amount = round(mul(sum(selected.filter((r) => r.kind === 'Amount').map((r) => r.value)), q.unitFactor), 6);
  const deal = selected.find((r) => r.kind === 'FreeGoods');
  const free = deal ? mul(Math.floor(div(q.baseQuantity, deal.buyQuantity)), deal.freeQuantity) : 0;
  return {
    percent,
    amountPerUnit: amount,
    ruleIds: selected.map((r) => r.id),
    freeBaseQuantity: free,
    freeItemId: deal?.freeItemId ?? null,
    freeRuleId: deal?.id ?? null,
  };
}

/**
 * `PricingRules.Resolve`: the price (the query's list, else the customer's, then the defaults…) and the rule discounts of a line,
 * from the offline snapshot. The customer's group comes from the snapshot's customer entry.
 */
export function resolvePrice(snapshot: PricingSnapshot, q: SalesPriceQuery): SalesPriceResult {
  const customer: CustomerPricingInfo | undefined = q.customerId == null ? undefined : snapshot.customers.find((c) => c.customerId === q.customerId);
  const price = resolveListPrice(snapshot.priceLists, snapshot.itemPrices, {
    itemId: q.itemId,
    unitId: q.unitId,
    baseUnitId: q.baseUnitId,
    unitFactor: q.unitFactor,
    quantity: q.quantity,
    date: q.date,
    currencyCode: q.currencyCode,
    baseCurrency: snapshot.baseCurrency,
    exchangeRate: q.exchangeRate,
    priceListId: q.priceListId ?? customer?.priceListId ?? null,
    companyId: snapshot.companyId,
  });
  const discount = resolveDiscount(snapshot.discountRules, {
    itemId: q.itemId,
    itemGroupId: q.itemGroupId ?? null,
    customerId: q.customerId ?? null,
    partnerGroupId: customer?.partnerGroupId ?? null,
    baseQuantity: mul(q.quantity, q.unitFactor),
    unitFactor: q.unitFactor,
    date: q.date,
    currencyCode: q.currencyCode,
    companyId: snapshot.companyId,
  });
  return { price, discount, netUnitPrice: price.unitPrice == null ? null : afterRules(price.unitPrice, discount.percent, discount.amountPerUnit) };
}

// ------------------------------------------------------------------------------------------------
// SalesLineMath: line arithmetic in the document's price basis (tax included or not)
// ------------------------------------------------------------------------------------------------

/** `1 − p / 100`, exactly. */
function keep(percent: number): number {
  return sub(1, div(percent, 100));
}

/** The unit price after the rules before rounding: max(0, price × (1 − rule%) − amount). */
function rulesApplied(unitPrice: number, rulePercent: number, ruleAmountPerUnit: number): number {
  return Math.max(0, sub(mul(unitPrice, keep(rulePercent)), ruleAmountPerUnit));
}

/** `SalesLineMath.AfterRules`: the unit price after the rule discounts, never below zero, 6 decimals. */
export function afterRules(unitPrice: number, rulePercent: number, ruleAmountPerUnit: number): number {
  return round(rulesApplied(unitPrice, rulePercent, ruleAmountPerUnit), 6);
}

/** `SalesLineMath.NetUnitPrice`: the unit price after the rules and the manual line discount (before the document's), 6 decimals. */
export function netUnitPrice(unitPrice: number, rulePercent: number, ruleAmountPerUnit: number, manualPercent: number): number {
  return round(mul(rulesApplied(unitPrice, rulePercent, ruleAmountPerUnit), keep(manualPercent)), 6);
}

/** `SalesLineMath.LineDiscount`: the line's discount amount (rules and the manual percent) at 5 decimals, as the tax engine takes it. */
export function lineDiscount(quantity: number, unitPrice: number, rulePercent: number, ruleAmountPerUnit: number, manualPercent: number): number {
  const gross = mul(quantity, unitPrice);
  const net = mul(mul(quantity, rulesApplied(unitPrice, rulePercent, ruleAmountPerUnit)), keep(manualPercent));
  return round(Math.min(gross, sub(gross, net)), 5);
}

/** `SalesLineMath.ManualPercent`: a line's manual discount with the document's, 1 − (1 − line)(1 − document), in percent (4 decimals). */
export function manualPercent(linePercent: number | null | undefined, documentPercent: number | null | undefined): number {
  return round(mul(100, sub(1, mul(keep(linePercent ?? 0), keep(documentPercent ?? 0)))), 4);
}

/** `SalesLineMath.EffectiveUnitPrice`: what a customer really pays per unit (rules, line and document discounts), 6 decimals. */
export function effectiveUnitPrice(
  unitPrice: number,
  rulePercent: number,
  ruleAmountPerUnit: number,
  manual: number | null | undefined,
  documentPercent: number | null | undefined,
): number {
  return round(mul(netUnitPrice(unitPrice, rulePercent, ruleAmountPerUnit, manual ?? 0), keep(documentPercent ?? 0)), 6);
}

/** `SalesLineMath.Compound`: 1 − Π(1 − p), in percent (4 decimals). */
export function compound(percents: Iterable<number>): number {
  let factor = 1;
  for (const p of percents) factor = mul(factor, keep(p));
  return round(mul(100, sub(1, factor)), 4);
}
