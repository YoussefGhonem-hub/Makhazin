/**
 * The till's tax calculator: a port of the server's `TaxCalculator.Calculate` (Tax.Contracts/TaxCalculator.cs, ADR 0009 §3), "the
 * same code the server runs" (ADR 0015 §0). Egyptian companies have their e-receipt totals compared with the server's posting at 5
 * decimals, so every step rounds where the C# rounds (half away from zero, `decimal.ts`) and every sum and product is cleaned of
 * binary noise. The result has the shape of the API's `TaxDocumentResult` (camelCase of the C# record), every field filled.
 */
import type { components } from '../../../../core/api/schema';
import type { TaxCalculationTax, TaxCodeSnapshot, TaxRoundingRules } from '../../../../core/api/api-pos.types';
import type {
  TaxCodeTotal,
  TaxDirection,
  TaxDocumentResult,
  TaxKind,
  TaxLineResult,
  TaxLineTaxResult,
} from '../../../../core/api/api-tax.types';
import { add, div, mul, round, sub, sum } from './decimal';

type S = components['schemas'];

/** `TaxRoundingMethod`: whose rounding rules a document follows. */
export type TaxRoundingMethod = S['TaxRoundingMethod'];
/** `TaxCategoryTotal`: a VAT category subtotal. */
export type TaxCategoryTotal = S['TaxCategoryTotal'];
/** `AuthorityTaxTotal`: an ETA tax type's total. */
export type AuthorityTaxTotal = S['AuthorityTaxTotal'];
/** `TaxResolutionStep`: where a line's taxes came from. */
export type TaxResolutionStep = S['TaxResolutionStep'];
/** `TaxDirection` without the null of the generated schema. */
export type TaxDocumentDirection = Exclude<TaxDirection, null | undefined>;

/** `TaxDiscount`: a discount as a percentage (0–100) or an amount; a positive percentage wins. */
export interface TaxDiscount {
  percent?: number | null;
  amount?: number | null;
}

/** `TaxCalculationLine` (defaults as in C#: quantity 1, no discounts, no taxes). */
export interface TaxCalculationLine {
  /** The caller's line id, returned on the result. */
  key?: string | null;
  quantity?: number;
  /** Per unit, excluding tax unless the document's prices include tax. */
  unitPrice: number;
  discountPercent?: number | null;
  /** The line discount amount (tax-inclusive when the prices are). */
  discountAmount?: number | null;
  /** ETA `itemsDiscount`: a discount after tax. */
  itemsDiscount?: number;
  /** ETA `valueDifference`: enters the base of the compound taxes but not the total. */
  valueDifference?: number;
  taxes?: readonly TaxCalculationTax[];
}

/** `TaxCalculationInput`. */
export interface TaxCalculationInput {
  rules: TaxRoundingRules;
  /** Output (sales) by default. */
  direction?: TaxDocumentDirection;
  /** Unit prices and discount amounts include the taxes (POS shelf prices). */
  pricesIncludeTax?: boolean;
  lines: readonly TaxCalculationLine[];
  /** A discount on the whole document before tax, spread over the lines by their net amount. */
  documentDiscount?: TaxDiscount | null;
  /** ETA `extraDiscountAmount`: a discount after tax on the whole document. */
  extraDiscount?: number;
}

/** `TaxLineTaxResult` with every field set. */
export interface CalculatedLineTax extends TaxLineTaxResult {
  isWithholding: boolean;
}

/** `TaxLineResult` with every field set. */
export interface CalculatedLine extends TaxLineResult {
  index: number;
  key: string | null;
  quantity: number;
  unitPrice: number;
  salesTotal: number;
  discount: number;
  net: number;
  valueDifference: number;
  itemsDiscount: number;
  taxes: CalculatedLineTax[];
  taxTotal: number;
  withholdingTotal: number;
  total: number;
  payable: number;
  postingNet: number;
  resolution: TaxResolutionStep[];
}

/** `TaxCodeTotal` with every field set. */
export interface CalculatedCodeTotal extends TaxCodeTotal {
  isWithholding: boolean;
  recoverable: boolean;
}

/** `TaxDocumentResult` with every field set (assignable to the API type). */
export interface CalculatedDocument extends TaxDocumentResult {
  direction: TaxDocumentDirection;
  pricesIncludeTax: boolean;
  country: string | null;
  currencyCode: string | null;
  lines: CalculatedLine[];
  salesTotal: number;
  discountTotal: number;
  netAmount: number;
  itemsDiscountTotal: number;
  extraDiscount: number;
  taxes: CalculatedCodeTotal[];
  categories: TaxCategoryTotal[];
  authorityTotals: AuthorityTaxTotal[];
  authorityTotal: number;
  netTotal: number;
  taxTotal: number;
  withholdingTotal: number;
  roundingAdjustment: number;
  total: number;
  payable: number;
}

/** `TaxCalculator.MaxLines`. */
export const MAX_TAX_LINES = 1000;

/** `TaxErrorCodes.InvalidLine`. */
export const TAX_INVALID_LINE = 'TAX_INVALID_LINE';
/** `TaxErrorCodes.InvalidDiscount`. */
export const TAX_INVALID_DISCOUNT = 'TAX_INVALID_DISCOUNT';
/** `TaxErrorCodes.CodeNotAllowed`. */
export const TAX_CODE_NOT_ALLOWED = 'TAX_CODE_NOT_ALLOWED';

/** The server's `ApiException.Validation(field, code)` of the calculator: the field and the error code. */
export class TaxCalculationError extends Error {
  readonly field: string;
  readonly code: string;

  constructor(field: string, code: string) {
    super(`${field}: ${code}`);
    this.name = 'TaxCalculationError';
    this.field = field;
    this.code = code;
  }
}

/** `TaxRoundingRules.For`: Egypt (ETA), Saudi Arabia (ZATCA), otherwise per line. */
export function taxRoundingRulesFor(country: string, currencyDecimals = 2): TaxRoundingRules {
  switch (country.toUpperCase()) {
    case 'EG':
      return { method: 'EgyptEta', currencyDecimals, lineDecimals: 5, taxDecimals: currencyDecimals, priceDecimals: 5 };
    case 'SA':
      return { method: 'SaudiZatca', currencyDecimals, lineDecimals: currencyDecimals, taxDecimals: currencyDecimals, priceDecimals: 6 };
    default:
      return { method: 'PerLine', currencyDecimals, lineDecimals: currencyDecimals, taxDecimals: currencyDecimals, priceDecimals: 6 };
  }
}

/** `TaxRoundingRules.PriceDecimals`: a unit price worked out from a tax-inclusive price (ETA 5, otherwise 6). */
export function priceDecimalsOf(rules: TaxRoundingRules): number {
  return rules.method === 'EgyptEta' ? 5 : 6;
}

/** `TaxKinds.IsVatLike`: VAT and its zero-rate treatments. */
export function isVatLike(kind: TaxKind): boolean {
  return kind === 'Vat' || kind === 'ZeroRated' || kind === 'Exempt' || kind === 'OutOfScope';
}

/** `TaxKinds.IsZeroRate`: codes whose amount is always zero. */
export function isZeroRate(kind: TaxKind): boolean {
  return kind === 'ZeroRated' || kind === 'Exempt' || kind === 'OutOfScope';
}

/** `TaxKinds.DefaultCategory`: the UNCL5305 category of a kind. */
export function defaultCategory(kind: TaxKind): string {
  switch (kind) {
    case 'ZeroRated':
      return 'Z';
    case 'Exempt':
      return 'E';
    case 'OutOfScope':
      return 'O';
    default:
      return 'S';
  }
}

/** `TaxCodeSnapshot.EffectiveCategory`. */
export function effectiveCategory(code: TaxCodeSnapshot): string {
  return code.category ?? defaultCategory(code.kind);
}

/** `TaxCodeSnapshot.IsWithholding`. */
export function isWithholdingCode(code: TaxCodeSnapshot): boolean {
  return code.kind === 'Withholding';
}

/** `TaxCodeSnapshot.PurposeFor`: the posting purpose on sales (output) or purchases (input). */
export function purposeFor(code: TaxCodeSnapshot, direction: TaxDocumentDirection): string | null {
  return (direction === 'Output' ? code.outputPurpose : code.inputPurpose) ?? null;
}

function rateKind(code: TaxCodeSnapshot): string {
  return code.rateKind ?? 'Percent';
}

function codeKey(code: TaxCodeSnapshot): string {
  return code.id ?? code.code;
}

function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Groups in the order of the first appearance of each key (LINQ `GroupBy`). */
function groupBy<T>(items: readonly T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return [...groups.values()];
}

function unit(decimals: number): number {
  return Number(`1e-${decimals}`);
}

/**
 * `TaxCalculator.InclusiveFactor`: the non-withholding taxes of one unit of net amount (factor) and the fixed amounts of a line, so
 * a tax-inclusive gross G is net × (1 + factor) + fixed.
 */
export function inclusiveFactor(taxes: readonly TaxCalculationTax[], quantity: number): { factor: number; fixed: number } {
  const counted = taxes.filter((t) => !isWithholdingCode(t.code) && !isZeroRate(t.code.kind));
  const simulate = (net: number): number => {
    let included = 0;
    let total = 0;
    for (const t of counted) {
      const fixedAmount = t.amount ?? (rateKind(t.code) === 'AmountPerUnit' ? mul(t.rate, quantity) : null);
      const amount = fixedAmount ?? div(mul(t.code.compoundBase ? add(net, included) : net, t.rate), 100);
      if (t.code.includedInLaterBases) included = add(included, amount);
      total = add(total, amount);
    }
    return total;
  };
  const fixed = simulate(0);
  return { factor: sub(simulate(1), fixed), fixed };
}

/** `TaxCalculator.Allocate`: splits an amount by weights, rounded; the largest weight (the last of equals) takes the remainder. */
export function allocate(amount: number, weights: readonly number[], decimals: number): number[] {
  const total = sum(weights);
  if (weights.length === 0) return [];
  const shares = weights.map((w) => (total === 0 ? 0 : round(div(mul(amount, w), total), decimals)));
  const residual = sub(amount, sum(shares));
  if (residual !== 0) {
    let largest = 0;
    for (let k = 1; k < weights.length; k++) {
      if (Math.abs(weights[k]) >= Math.abs(weights[largest])) largest = k;
    }
    shares[largest] = add(shares[largest], residual);
  }
  return shares;
}

interface Line {
  key: string | null;
  quantity: number;
  unitPrice: number;
  discountPercent: number | null;
  discountAmount: number | null;
  itemsDiscount: number;
  valueDifference: number;
  taxes: readonly TaxCalculationTax[];
}

interface Work {
  line: Line;
  taxes: TaxCalculationTax[];
  factor: number;
  fixedTaxes: number;
  unitPrice: number;
  salesTotal: number;
  discount: number;
  grossLine: number;
  grossDiscount: number;
  weight: number;
}

function normalize(line: TaxCalculationLine): Line {
  return {
    key: line.key ?? null,
    quantity: line.quantity ?? 1,
    unitPrice: line.unitPrice,
    discountPercent: line.discountPercent ?? null,
    discountAmount: line.discountAmount ?? null,
    itemsDiscount: line.itemsDiscount ?? 0,
    valueDifference: line.valueDifference ?? 0,
    taxes: line.taxes ?? [],
  };
}

/** `TaxCalculator.Check`: what a line may not carry. */
function check(line: Line, i: number): void {
  if (line.quantity < 0 || line.unitPrice < 0 || line.itemsDiscount < 0 || (line.discountAmount !== null && line.discountAmount < 0)) {
    throw new TaxCalculationError(`lines[${i}]`, TAX_INVALID_LINE);
  }
  if (line.discountPercent !== null && (line.discountPercent < 0 || line.discountPercent > 100)) {
    throw new TaxCalculationError(`lines[${i}].discountPercent`, TAX_INVALID_DISCOUNT);
  }
  if (line.taxes.filter((t) => isVatLike(t.code.kind)).length > 1) {
    // One VAT treatment per line: a line is standard rated, zero rated, exempt or out of scope.
    throw new TaxCalculationError(`lines[${i}].taxes`, TAX_CODE_NOT_ALLOWED);
  }
  for (const t of line.taxes) {
    if (t.rate < 0 || (t.amount !== null && t.amount !== undefined && t.amount < 0)) {
      throw new TaxCalculationError(`lines[${i}].taxes`, TAX_INVALID_LINE);
    }
  }
}

/** Step 1: the unit price excluding tax, the sales total and the line's own discount. */
function prepare(line: Line, i: number, rules: TaxRoundingRules, inclusive: boolean): Work {
  check(line, i);
  const taxes = [...line.taxes].sort(
    (a, b) => (a.code.calculationOrder ?? 100) - (b.code.calculationOrder ?? 100) || ordinal(a.code.code, b.code.code),
  );
  const w: Work = { line, taxes, factor: 0, fixedTaxes: 0, unitPrice: line.unitPrice, salesTotal: 0, discount: 0, grossLine: 0, grossDiscount: 0, weight: 0 };
  if (inclusive) {
    const { factor, fixed } = inclusiveFactor(taxes, line.quantity);
    w.factor = factor;
    w.fixedTaxes = fixed;
    const fixedPerUnit = line.quantity === 0 ? 0 : div(fixed, line.quantity);
    w.unitPrice = round(div(sub(line.unitPrice, fixedPerUnit), add(1, factor)), priceDecimalsOf(rules));
    w.grossLine = mul(line.quantity, line.unitPrice);
  }

  w.salesTotal = round(mul(line.quantity, w.unitPrice), rules.lineDecimals);
  if (line.discountPercent !== null && line.discountPercent > 0) {
    w.discount = round(div(mul(w.salesTotal, line.discountPercent), 100), rules.lineDecimals);
    w.grossDiscount = div(mul(w.grossLine, line.discountPercent), 100);
  } else if (line.discountAmount !== null && line.discountAmount > 0) {
    w.discount = round(inclusive ? div(line.discountAmount, add(1, w.factor)) : line.discountAmount, rules.lineDecimals);
    w.grossDiscount = line.discountAmount;
  }

  if (w.discount > w.salesTotal) throw new TaxCalculationError(`lines[${i}].discountAmount`, TAX_INVALID_DISCOUNT);
  w.weight = sub(w.salesTotal, w.discount);
  return w;
}

/** Step 2 (`TaxCalculator.Spread`): the document discount, spread by net amount (the largest line takes the remainder). */
function spread(work: Work[], discount: TaxDiscount, inclusive: boolean, decimals: number): void {
  const weights = sum(work.map((w) => w.weight));
  let amount: number;
  if (discount.percent != null && discount.percent > 0) {
    const pct = discount.percent;
    if (pct > 100) throw new TaxCalculationError('documentDiscount.percent', TAX_INVALID_DISCOUNT);
    amount = round(div(mul(weights, pct), 100), decimals);
    for (const w of work) w.grossDiscount = add(w.grossDiscount, div(mul(sub(w.grossLine, w.grossDiscount), pct), 100));
  } else if (discount.amount != null && discount.amount > 0) {
    const given = discount.amount;
    if (inclusive) {
      // A tax-inclusive document discount is spread in gross terms, then each share is taken out of its line's taxes.
      const grossWeights = work.map((w) => sub(w.grossLine, w.grossDiscount));
      if (given > sum(grossWeights)) throw new TaxCalculationError('documentDiscount.amount', TAX_INVALID_DISCOUNT);
      const grossShares = allocate(given, grossWeights, decimals);
      work.forEach((w, k) => {
        w.grossDiscount = add(w.grossDiscount, grossShares[k]);
        w.discount = add(w.discount, round(div(grossShares[k], add(1, w.factor)), decimals));
      });
      return;
    }
    amount = round(given, decimals);
  } else {
    return;
  }

  if (amount > weights) throw new TaxCalculationError('documentDiscount.amount', TAX_INVALID_DISCOUNT);
  const shares = allocate(amount, work.map((w) => w.weight), decimals);
  work.forEach((w, k) => (w.discount = add(w.discount, shares[k])));
}

/** Step 3: the taxes of one line, in calculation order. */
function lineTaxes(w: Work, i: number, rules: TaxRoundingRules, inclusive: boolean): CalculatedLine {
  const line = w.line;
  const eta = rules.method === 'EgyptEta';
  const zatca = rules.method === 'SaudiZatca';
  const taxDec = rules.taxDecimals;
  const cur = rules.currencyDecimals;
  const net = sub(w.salesTotal, w.discount);
  if (net < 0) throw new TaxCalculationError(`lines[${i}].discountAmount`, TAX_INVALID_DISCOUNT);

  let included = 0;
  const taxes: CalculatedLineTax[] = [];
  for (const t of w.taxes) {
    const code = t.code;
    const zero = isZeroRate(code.kind);
    const withholding = isWithholdingCode(code);
    const rate = zero ? 0 : t.rate;
    const base = withholding
      ? sub(net, eta ? line.itemsDiscount : 0)
      : code.compoundBase
        ? sum([net, line.valueDifference, included])
        : net;
    const amount = zero
      ? 0
      : t.amount != null
        ? round(t.amount, taxDec)
        : rateKind(code) === 'AmountPerUnit'
          ? round(mul(rate, line.quantity), taxDec)
          : round(div(mul(base, rate), 100), taxDec);
    if (!withholding && code.includedInLaterBases) included = add(included, amount);
    taxes.push({ code, rate, base, amount, isWithholding: withholding });
  }

  // ZATCA, tax-inclusive price: the line VAT is what makes the line come back to its shelf price (KSA-12); the document VAT is
  // still computed per category.
  if (zatca && inclusive) {
    const gross = round(sub(w.grossLine, w.grossDiscount), cur);
    const computed = sub(add(net, sum(taxes.filter((x) => !x.isWithholding).map((x) => x.amount))), line.itemsDiscount);
    const adjustable = taxes.filter((x) => !x.isWithholding && rateKind(x.code) === 'Percent' && x.rate > 0).at(-1);
    const diff = sub(gross, computed);
    if (adjustable && diff !== 0 && Math.abs(diff) <= unit(cur) && w.taxes.every((x) => x.amount == null)) {
      const at = taxes.indexOf(adjustable);
      taxes[at] = { ...adjustable, amount: add(adjustable.amount, diff) };
    }
  }

  const taxTotal = sum(taxes.filter((x) => !x.isWithholding).map((x) => x.amount));
  const withholdingTotal = sum(taxes.filter((x) => x.isWithholding).map((x) => x.amount));
  const total = sub(add(net, taxTotal), line.itemsDiscount);
  return {
    index: i,
    key: line.key,
    quantity: line.quantity,
    unitPrice: w.unitPrice,
    salesTotal: w.salesTotal,
    discount: w.discount,
    net,
    valueDifference: line.valueDifference,
    itemsDiscount: line.itemsDiscount,
    taxes,
    taxTotal,
    withholdingTotal,
    total,
    payable: sub(total, withholdingTotal),
    postingNet: round(net, cur),
    resolution: [],
  };
}

/** Step 4: the document totals per code; under ZATCA the VAT of each category on its taxable amount (BR-CO-17). */
function codeTotals(lines: CalculatedLine[], work: Work[], rules: TaxRoundingRules, direction: TaxDocumentDirection): CalculatedCodeTotal[] {
  const cur = rules.currencyDecimals;
  const totals: CalculatedCodeTotal[] = groupBy(
    lines.flatMap((l) => l.taxes),
    (t) => JSON.stringify([codeKey(t.code), t.rate]),
  ).map((g) => {
    const first = g[0];
    const lineAmount = sum(g.map((x) => x.amount));
    const postingPurpose = purposeFor(first.code, direction);
    return {
      code: first.code,
      rate: first.rate,
      base: round(sum(g.map((x) => x.base)), cur),
      lineAmount,
      amount: lineAmount,
      postingPurpose,
      isWithholding: isWithholdingCode(first.code),
      recoverable: postingPurpose !== null,
    };
  });

  if (rules.method === 'SaudiZatca') {
    const given = new Set(work.flatMap((w) => w.taxes).filter((t) => t.amount != null).map((t) => codeKey(t.code)));
    const indexes = totals
      .map((c, k) => k)
      .filter((k) => !totals[k].isWithholding && rateKind(totals[k].code) === 'Percent' && !given.has(codeKey(totals[k].code)));
    for (const members of groupBy(indexes, (k) => JSON.stringify([effectiveCategory(totals[k].code), totals[k].rate]))) {
      // ZATCA line nets have the currency's decimals, so the code bases are exact.
      const bases = members.map((k) => totals[k].base);
      const amount = round(div(mul(sum(bases), totals[members[0]].rate), 100), rules.taxDecimals);
      const shares = allocate(amount, bases, rules.taxDecimals);
      members.forEach((k, m) => (totals[k] = { ...totals[k], amount: shares[m] }));
    }
  }
  return totals;
}

function categoryTotals(totals: CalculatedCodeTotal[], cur: number): TaxCategoryTotal[] {
  return groupBy(
    totals.filter((c) => isVatLike(c.code.kind)),
    (c) => JSON.stringify([effectiveCategory(c.code), c.rate, c.code.exemptionReasonCode ?? null]),
  ).map((g) => ({
    category: effectiveCategory(g[0].code),
    rate: g[0].rate,
    exemptionReasonCode: g[0].code.exemptionReasonCode ?? null,
    taxableAmount: round(sum(g.map((c) => c.base)), cur),
    taxAmount: sum(g.map((c) => c.amount)),
  }));
}

function authorityTotals(lines: CalculatedLine[]): AuthorityTaxTotal[] {
  return groupBy(
    lines.flatMap((l) => l.taxes).filter((t) => t.code.authorityTaxType != null),
    (t) => t.code.authorityTaxType ?? '',
  )
    .map((g) => ({ taxType: g[0].code.authorityTaxType ?? '', amount: sum(g.map((x) => x.amount)) }))
    .sort((a, b) => a.taxType.length - b.taxType.length || ordinal(a.taxType, b.taxType));
}

/**
 * `TaxCalculator.Calculate` (ADR 0009 §3). Line values follow the authority's precision; the posting figures (`netTotal` to
 * `payable`) have the currency's decimals and satisfy `total = netTotal + taxTotal − itemsDiscountTotal − extraDiscount +
 * roundingAdjustment` and `payable = total − withholdingTotal`. Throws {@link TaxCalculationError} where the server refuses.
 */
export function calculateTaxes(input: TaxCalculationInput): CalculatedDocument {
  const rules = input.rules;
  const direction = input.direction ?? 'Output';
  if (input.lines.length === 0 || input.lines.length > MAX_TAX_LINES) {
    throw new TaxCalculationError('lines', input.lines.length === 0 ? 'REQUIRED' : 'TOO_MANY');
  }

  const cur = rules.currencyDecimals;
  const eta = rules.method === 'EgyptEta';
  const zatca = rules.method === 'SaudiZatca';
  const inclusive = input.pricesIncludeTax === true;

  const work = input.lines.map((line, i) => prepare(normalize(line), i, rules, inclusive));
  if (input.documentDiscount) spread(work, input.documentDiscount, inclusive, rules.lineDecimals);
  const lines = work.map((w, i) => lineTaxes(w, i, rules, inclusive));
  const taxes = codeTotals(lines, work, rules, direction);
  const categories = categoryTotals(taxes, cur);
  const authority = authorityTotals(lines);

  const salesTotal = sum(lines.map((l) => l.salesTotal));
  const discountTotal = sum(lines.map((l) => l.discount));
  const netAmount = sum(lines.map((l) => l.net));
  const itemsDiscount = sum(lines.map((l) => l.itemsDiscount));
  const extra = input.extraDiscount ?? 0;
  const docTax = sum(taxes.filter((c) => !c.isWithholding).map((c) => c.amount));
  const docWht = sum(taxes.filter((c) => c.isWithholding).map((c) => c.amount));

  // 5. Posting figures in the currency's decimals: the largest line (the last of equals) takes the posting remainder.
  const netTotal = round(netAmount, cur);
  const residual = sub(netTotal, sum(lines.map((l) => l.postingNet)));
  if (residual !== 0) {
    let largest = 0;
    lines.forEach((l, k) => {
      if (Math.abs(l.net) >= Math.abs(lines[largest].net)) largest = k;
    });
    lines[largest].postingNet = add(lines[largest].postingNet, residual);
  }

  const taxTotal = round(docTax, cur);
  const withholdingTotal = round(docWht, cur);
  const posted = sum([netTotal, taxTotal, -round(itemsDiscount, cur), -round(extra, cur)]);
  const linesTotal = sum(lines.map((l) => l.total));
  const total = eta || (zatca && inclusive) ? round(sub(linesTotal, extra), cur) : posted;
  if (extra > linesTotal) throw new TaxCalculationError('extraDiscount', TAX_INVALID_DISCOUNT);

  const authorityTotal = eta ? sub(sum(lines.map((l) => l.payable)), extra) : sum([netAmount, docTax, -itemsDiscount, -extra]);

  return {
    rules: { ...rules, priceDecimals: priceDecimalsOf(rules) },
    direction,
    pricesIncludeTax: inclusive,
    country: null,
    currencyCode: null,
    lines,
    salesTotal,
    discountTotal,
    netAmount,
    itemsDiscountTotal: itemsDiscount,
    extraDiscount: extra,
    taxes,
    categories,
    authorityTotals: authority,
    authorityTotal,
    netTotal,
    taxTotal,
    withholdingTotal,
    roundingAdjustment: sub(total, posted),
    total,
    payable: sub(total, withholdingTotal),
  };
}
