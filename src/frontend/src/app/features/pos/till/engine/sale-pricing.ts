/**
 * The till's pricing pipeline: what the integration tests' `Till` driver does (IntegrationTests/PosFixtures.cs, `PriceResult` and
 * `Return`) plus what it leaves out — a typed price, the document discount and free goods — mapped to tax lines the way the server
 * posts a POS sale (Sales/Application/Pricing.cs `SalesDocumentPricer`: `LinePercent`, `LineAmount`, the free line of a deal; and
 * `SalesTaxes` / the tax engine: the item's category, else the company's default), so the till's payable is the server's.
 *
 * Changes to the interface the till was specified with:
 * - `TillPricingContext.country` (optional) is added: it fills `result.country` as the server's engine does.
 * - `TillPricedSale.result` is a {@link CalculatedDocument}: the API's `TaxDocumentResult` with every field set (assignable to it).
 * - `TillPricingError.code` has more cases than `noPrice | unknownItem | unknownUnit`: `noLines`, `unknownTaxCategory`, `invalidLine`
 *   and `invalidDiscount` (what the server would refuse as `POS_MALFORMED` or tax the till could not reproduce).
 * - `priceReturn` returns a {@link CalculatedDocument} too.
 *
 * Choices the C# leaves to the till: a typed price keeps the rule discounts (the back office applies the rules to any price); the sale's
 * `pricesIncludeTax` is the price basis of the first line priced from a list or an item price (true when none is), as a document takes
 * its list's basis; the customer's group comes from the snapshot's customer entry, else from `partnerGroupId`.
 */
import type {
  CatalogItem,
  CustomerPricingInfo,
  ItemUnitInfo,
  PricingSnapshot,
  SaleLineItem,
  SnapshotTaxes,
  TaxCalculationTax,
  TaxRoundingRules,
} from '../../../../core/api/api-pos.types';
import { div, mul, round, sub } from './decimal';
import { lineDiscount, resolveListPrice, resolvePrice } from './pricing';
import { calculateTaxes, type CalculatedDocument, type TaxCalculationLine, type TaxResolutionStep } from './tax-calculator';

/** What the till prices a sale with: its snapshot, the company's base currency and the sale's date and customer. */
export interface TillPricingContext {
  pricing: PricingSnapshot;
  taxes: SnapshotTaxes;
  item(id: string): CatalogItem | undefined;
  /** The company's base currency. */
  currency: string;
  /** yyyy-MM-dd, the sale date. */
  date: string;
  customerId?: string | null;
  partnerGroupId?: string | null;
  /** The company's country (`result.country`). */
  country?: string | null;
}

/** A line the cashier rang up. */
export interface TillLineInput {
  itemId: string;
  unitId?: string | null;
  quantity: number;
  /** A price the cashier typed (up), replacing the resolved one; null = resolved price. */
  priceOverride?: number | null;
  /** Manual line discount % (a lower typed price arrives here as a %, see {@link impliedDiscountPercent}). */
  discountPercent?: number | null;
  barcode?: string | null;
  scaleWeight?: number | null;
  description?: string | null;
}

/** A priced sale: the sync item's lines, the list prices, and the server's calculation. */
export interface TillPricedSale {
  /** What the sync item carries, in order (a deal's free lines as `isFree` lines after their line). */
  lines: SaleLineItem[];
  /** The resolved list price per line (null when none). */
  listPrices: (number | null)[];
  /** The same calculation the server will run; `result.payable` is the receipt total. */
  result: CalculatedDocument;
  /** `result.payable`. */
  total: number;
  pricesIncludeTax: boolean;
}

/** A line of a return: the quantity returned, and the sale line's posting net, quantity and taxes. */
export interface TillReturnLine {
  quantity: number;
  postingNet: number;
  soldQuantity: number;
  taxes: readonly TaxCalculationTax[];
}

/** Why a sale cannot be priced at the till. */
export type TillPricingErrorCode =
  | 'noLines'
  | 'unknownItem'
  | 'unknownUnit'
  | 'noPrice'
  | 'unknownTaxCategory'
  | 'invalidLine'
  | 'invalidDiscount';

/** A sale the till cannot price, with the line (its index in the input, null for the receipt) and the item. */
export class TillPricingError extends Error {
  readonly code: TillPricingErrorCode;
  readonly lineIndex: number | null;
  readonly itemId: string | null;

  constructor(code: TillPricingErrorCode, lineIndex: number | null = null, itemId: string | null = null) {
    super(lineIndex === null ? code : `lines[${lineIndex}]: ${code}`);
    this.name = 'TillPricingError';
    this.code = code;
    this.lineIndex = lineIndex;
    this.itemId = itemId;
  }
}

/**
 * The line's unit as the server's `SalesLookups.Unit` picks it: the given unit (which the item must use), else the item's sales unit,
 * else its base unit.
 */
function lineUnit(item: CatalogItem, unitId: string | null | undefined): Pick<ItemUnitInfo, 'unitId' | 'factor'> | null {
  const base = item.units.find((u) => u.isBase) ?? { unitId: item.baseUnitId, factor: 1 };
  const find = (id: string | null | undefined): Pick<ItemUnitInfo, 'unitId' | 'factor'> | null =>
    id == null ? base : (item.units.find((u) => u.unitId === id) ?? (id === item.baseUnitId ? base : null));
  return find(unitId ?? item.salesUnitId) ?? (unitId == null ? base : null);
}

/** The taxes of an item's category, else the company's default category (PosFixtures; the tax engine's step 1). */
function categoryTaxes(
  taxes: SnapshotTaxes,
  categoryId: string | null | undefined,
  index: number,
  itemId: string,
): { taxes: TaxCalculationTax[]; resolution: TaxResolutionStep[] } {
  const id = categoryId ?? taxes.defaultCategoryId;
  if (id == null) return { taxes: [], resolution: [] };
  const category = taxes.categories.find((c) => c.id === id);
  if (!category) throw new TillPricingError('unknownTaxCategory', index, itemId);
  const codes = new Set(category.codes.map((c) => c.taxCodeId));
  const rates = taxes.rates.filter((t) => t.code.id != null && codes.has(t.code.id));
  const withRates = new Set(rates.map((t) => t.code.id));
  return {
    taxes: rates,
    resolution: [
      {
        source: categoryId == null ? 'CompanyDefault' : 'ItemCategory',
        codes: category.codes.filter((c) => withRates.has(c.taxCodeId)).map((c) => c.code),
        applied: true,
        categoryId: id,
      },
    ],
  };
}

/** The snapshot's customer entry, completed with the partner's group when the snapshot has none (the server's online resolution). */
function customerPricing(ctx: TillPricingContext): { snapshot: PricingSnapshot; customer: CustomerPricingInfo | null } {
  const id = ctx.customerId ?? null;
  if (id === null) return { snapshot: ctx.pricing, customer: null };
  const found = ctx.pricing.customers.find((c) => c.customerId === id) ?? null;
  const group = found?.partnerGroupId ?? ctx.partnerGroupId ?? null;
  if (found && found.partnerGroupId === group) return { snapshot: ctx.pricing, customer: found };
  const customer: CustomerPricingInfo = found
    ? { ...found, partnerGroupId: group }
    : { customerId: id, priceListId: null, partnerGroupId: group, salesRepId: null };
  return { snapshot: { ...ctx.pricing, customers: [customer, ...ctx.pricing.customers.filter((c) => c.customerId !== id)] }, customer };
}

/**
 * Prices a sale offline exactly as the server will post it: each line's list price and rule discounts from the snapshot
 * (`PricingRules.Resolve`), a deal's free line, the manual discount, and the tax engine's payable on tax-inclusive (shelf) prices with
 * the document discount. Throws {@link TillPricingError}.
 */
export function priceSale(ctx: TillPricingContext, lines: readonly TillLineInput[], documentDiscountPercent?: number | null): TillPricedSale {
  if (lines.length === 0) throw new TillPricingError('noLines');
  if (documentDiscountPercent != null && (documentDiscountPercent < 0 || documentDiscountPercent > 100)) throw new TillPricingError('invalidDiscount');
  const documentDiscount = documentDiscountPercent != null && documentDiscountPercent > 0 ? documentDiscountPercent : null;
  const { snapshot, customer } = customerPricing(ctx);

  const saleLines: SaleLineItem[] = [];
  const listPrices: (number | null)[] = [];
  const calc: TaxCalculationLine[] = [];
  const resolutions: TaxResolutionStep[][] = [];
  let pricesIncludeTax: boolean | null = null;

  for (const [index, input] of lines.entries()) {
    const item = ctx.item(input.itemId);
    if (!item) throw new TillPricingError('unknownItem', index, input.itemId);
    if (!(input.quantity > 0) || (input.priceOverride != null && input.priceOverride < 0)) throw new TillPricingError('invalidLine', index, item.id);
    if (input.discountPercent != null && (input.discountPercent < 0 || input.discountPercent > 100)) {
      throw new TillPricingError('invalidDiscount', index, item.id);
    }
    const unit = lineUnit(item, input.unitId);
    if (!unit) throw new TillPricingError('unknownUnit', index, item.id);

    const r = resolvePrice(snapshot, {
      itemId: item.id,
      itemGroupId: item.groupId ?? null,
      unitId: unit.unitId,
      baseUnitId: item.baseUnitId,
      unitFactor: unit.factor,
      quantity: input.quantity,
      date: ctx.date,
      currencyCode: ctx.currency,
      exchangeRate: 1,
      customerId: ctx.customerId ?? null,
    });
    const price = input.priceOverride ?? r.price.unitPrice;
    if (price == null) throw new TillPricingError('noPrice', index, item.id);
    if (pricesIncludeTax === null && r.price.unitPrice != null) pricesIncludeTax = r.price.pricesIncludeTax;

    const manual = input.discountPercent != null && input.discountPercent > 0 ? input.discountPercent : null;
    const { percent, amountPerUnit, ruleIds } = r.discount;
    saleLines.push({
      itemId: item.id,
      quantity: input.quantity,
      unitPrice: price,
      unitId: unit.unitId,
      ruleDiscountPercent: percent,
      ruleDiscountAmount: amountPerUnit,
      discountRuleIds: ruleIds.length > 0 ? ruleIds : null,
      discountPercent: manual,
      isFree: false,
      barcode: input.barcode ?? null,
      scaleWeight: input.scaleWeight ?? null,
      description: input.description ?? null,
    });
    listPrices.push(r.price.unitPrice);

    // The server's LinePercent / LineAmount: the manual percent alone, or the amount of the rules and the manual percent.
    const rules = percent !== 0 || amountPerUnit !== 0;
    const amount = rules ? lineDiscount(input.quantity, price, percent, amountPerUnit, manual ?? 0) : 0;
    const taxes = categoryTaxes(ctx.taxes, item.taxCategoryId, index, item.id);
    calc.push({
      key: String(calc.length),
      quantity: input.quantity,
      unitPrice: price,
      discountPercent: rules ? null : manual,
      discountAmount: rules && amount > 0 ? amount : null,
      taxes: taxes.taxes,
    });
    resolutions.push(taxes.resolution);

    // A quantity deal's free line, after its line: the free item in its base unit at its list price, 100% off.
    const deal = r.discount;
    if (deal.freeBaseQuantity > 0) {
      const freeItem = deal.freeItemId == null ? item : ctx.item(deal.freeItemId);
      if (!freeItem) throw new TillPricingError('unknownItem', index, deal.freeItemId);
      const freePrice = resolveListPrice(snapshot.priceLists, snapshot.itemPrices, {
        itemId: freeItem.id,
        unitId: freeItem.baseUnitId,
        baseUnitId: freeItem.baseUnitId,
        unitFactor: 1,
        quantity: deal.freeBaseQuantity,
        date: ctx.date,
        currencyCode: ctx.currency,
        baseCurrency: snapshot.baseCurrency,
        exchangeRate: 1,
        priceListId: customer?.priceListId ?? null,
        companyId: snapshot.companyId,
      });
      const freeTaxes = categoryTaxes(ctx.taxes, freeItem.taxCategoryId, index, freeItem.id);
      saleLines.push({
        itemId: freeItem.id,
        quantity: deal.freeBaseQuantity,
        unitPrice: freePrice.unitPrice ?? 0,
        unitId: freeItem.baseUnitId,
        ruleDiscountPercent: 100,
        ruleDiscountAmount: 0,
        discountRuleIds: deal.freeRuleId == null ? null : [deal.freeRuleId],
        discountPercent: null,
        isFree: true,
        description: input.description ?? null,
      });
      listPrices.push(freePrice.unitPrice);
      calc.push({
        key: String(calc.length),
        quantity: deal.freeBaseQuantity,
        unitPrice: freePrice.unitPrice ?? 0,
        discountPercent: 100,
        discountAmount: null,
        taxes: freeTaxes.taxes,
      });
      resolutions.push(freeTaxes.resolution);
    }
  }

  const inclusive = pricesIncludeTax ?? true;
  const calculated = calculateTaxes({
    rules: ctx.taxes.rules,
    direction: 'Output',
    pricesIncludeTax: inclusive,
    lines: calc,
    documentDiscount: documentDiscount === null ? null : { percent: documentDiscount },
  });
  const result: CalculatedDocument = {
    ...calculated,
    country: ctx.country ?? null,
    currencyCode: ctx.currency,
    lines: calculated.lines.map((l, i) => ({ ...l, resolution: resolutions[i] })),
  };
  return { lines: saleLines, listPrices, result, total: result.payable, pricesIncludeTax: inclusive };
}

/**
 * The manual discount % a lower typed price stands for against the list price, for the cashier's limit check and the line's
 * `discountPercent`: 100 × (1 − typed / list), with the 4 decimals the server keeps a percentage in (decimal(9,4), as
 * `SalesLineMath.ManualPercent` rounds). 0 for a price at or above the list price, 100 for a free one.
 */
export function impliedDiscountPercent(listPrice: number, typedPrice: number): number {
  if (!(listPrice > 0) || typedPrice >= listPrice) return 0;
  if (typedPrice <= 0) return 100;
  return round(sub(100, div(mul(typedPrice, 100), listPrice)), 4);
}

/**
 * A return's calculation (PosFixtures `Return`; P12's credit note of a return): prices before tax, each line at the sale line's posting
 * net per unit (6 decimals), with the sale line's taxes (their rates; fixed amounts dropped).
 */
export function priceReturn(rules: TaxRoundingRules, lines: readonly TillReturnLine[]): CalculatedDocument {
  return calculateTaxes({
    rules,
    direction: 'Output',
    pricesIncludeTax: false,
    lines: lines.map((l) => ({
      quantity: l.quantity,
      unitPrice: l.soldQuantity === 0 ? 0 : round(div(l.postingNet, l.soldQuantity), 6),
      taxes: l.taxes.map((t) => ({ code: t.code, rate: t.rate })),
    })),
  });
}
