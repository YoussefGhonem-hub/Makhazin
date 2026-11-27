import type { CatalogItem, SnapshotCashier } from '../../../../core/api/api-pos.types';
import { add, round } from '../engine/decimal';
import { manualPercent } from '../engine/pricing';
import { impliedDiscountPercent, priceSale, TillPricingError, type TillLineInput, type TillPricedSale, type TillPricingContext } from '../engine/sale-pricing';

/**
 * The till's cart as pure data (the receipt being rung up) and its rules: lines added or merged, a typed price turned into a line
 * discount when it is lower than the list price (so the server checks it as a discount, ADR 0015 §6) or sent as the unit price when it is
 * higher (`priceChanged`), the cashier's discount limit and the supervisor override that lifts it, voided lines.
 */
export interface CartLine {
  /** The line's own key in the cart (not sent). */
  key: string;
  itemId: string;
  unitId: string | null;
  quantity: number;
  /** A price typed above the list price, sent as the unit price; null: the resolved price. */
  priceOverride: number | null;
  /** The manual line discount % (a lower typed price arrives here). */
  discountPercent: number | null;
  /** The scanned code (a scale label is kept on the receipt line). */
  barcode: string | null;
  /** The weight a scale label carried. */
  scaleWeight: number | null;
  /** The quantity came from a scale label (it is not merged with other lines). */
  fromLabel: boolean;
}

export interface CartCustomer {
  /** The customer's id, or the client id of a `Customer` sync item made offline. */
  id: string;
  nameAr: string;
  nameEn: string;
  mobile: string | null;
  taxNumber: string | null;
  partnerGroupId: string | null;
  /** Created offline: its `Customer` item is queued, the sale names its client id. */
  pending: boolean;
}

/** A walk-in buyer's identity, asked from the ETA threshold up (D11, §14.1 "Buyer"). */
export interface CartBuyer {
  name: string;
  nationalId: string;
}

export type OverrideAction = 'discount' | 'return' | 'cashOut';

/** A supervisor's approval (ADR 0015 §6): the item carries `{supervisorId, pin}`; online it was checked first. */
export interface OverrideGrant {
  supervisorId: string;
  supervisorName: string;
  pin: string;
  action: OverrideAction;
  /** The discount % or the amount approved; null for a return. */
  amount: number | null;
  /** Checked online with `verifySupervisor`; false: offline, checked at the sync (`overrideUnverified` when wrong). */
  verified: boolean;
}

export interface CartState {
  lines: CartLine[];
  documentDiscountPercent: number | null;
  customer: CartCustomer | null;
  buyer: CartBuyer | null;
  override: OverrideGrant | null;
  voidedLines: number;
  voidedAmount: number;
}

export const EMPTY_CART: CartState = {
  lines: [],
  documentDiscountPercent: null,
  customer: null,
  buyer: null,
  override: null,
  voidedLines: 0,
  voidedAmount: 0,
};

let lineCounter = 0;

/** A new line key (unique in the page's life). */
export function newLineKey(): string {
  lineCounter += 1;
  return `l${Date.now().toString(36)}${lineCounter.toString(36)}`;
}

export interface NewLine {
  itemId: string;
  unitId?: string | null;
  quantity: number;
  barcode?: string | null;
  scaleWeight?: number | null;
  fromLabel?: boolean;
}

/**
 * Adds a line, or adds its quantity to the last line of the same item and unit when both are plain (no label, no typed price, no
 * discount): scanning a can twice gives 2 × can. Returns the new lines and the key of the line that changed.
 */
export function addLine(lines: readonly CartLine[], line: NewLine, key: string = newLineKey()): { lines: CartLine[]; key: string } {
  const fromLabel = line.fromLabel ?? false;
  const unitId = line.unitId ?? null;
  if (!fromLabel) {
    const last = lines.length > 0 ? lines[lines.length - 1] : null;
    if (last && isPlain(last) && last.itemId === line.itemId && last.unitId === unitId) {
      const merged = { ...last, quantity: add(last.quantity, line.quantity), barcode: last.barcode ?? line.barcode ?? null };
      return { lines: [...lines.slice(0, -1), merged], key: last.key };
    }
  }
  const added: CartLine = {
    key,
    itemId: line.itemId,
    unitId,
    quantity: line.quantity,
    priceOverride: null,
    discountPercent: null,
    barcode: line.barcode ?? null,
    scaleWeight: line.scaleWeight ?? null,
    fromLabel,
  };
  return { lines: [...lines, added], key };
}

function isPlain(line: CartLine): boolean {
  return !line.fromLabel && line.priceOverride === null && (line.discountPercent ?? 0) === 0;
}

/** Replaces one line (by key). */
export function updateLine(lines: readonly CartLine[], key: string, change: Partial<Omit<CartLine, 'key'>>): CartLine[] {
  return lines.map((l) => (l.key === key ? { ...l, ...change } : l));
}

/**
 * A price the cashier typed for a line against its list price (ADR 0015 §6, P12 `TrustPrices`): lower is sent as the line discount %
 * it stands for (checked against the cashier's limit like any discount); higher is sent as the unit price (the server flags
 * `priceChanged`); equal clears both. A typed price replaces the line's own discount.
 */
export function applyTypedPrice(line: CartLine, listPrice: number | null, typed: number): CartLine {
  if (listPrice == null || listPrice <= 0) {
    return { ...line, priceOverride: typed, discountPercent: null };
  }
  if (typed < listPrice) {
    return { ...line, priceOverride: null, discountPercent: impliedDiscountPercent(listPrice, typed) };
  }
  return { ...line, priceOverride: typed > listPrice ? typed : null, discountPercent: null };
}

/** The lines as the pricing pipeline takes them. */
export function lineInputs(lines: readonly CartLine[]): TillLineInput[] {
  return lines.map((l) => ({
    itemId: l.itemId,
    unitId: l.unitId,
    quantity: l.quantity,
    priceOverride: l.priceOverride,
    discountPercent: l.discountPercent,
    barcode: l.barcode,
    scaleWeight: l.scaleWeight,
  }));
}

export type CartPricing = { priced: TillPricedSale; error: null } | { priced: null; error: TillPricingError | null };

/** Prices the cart (null for an empty one); a line that cannot be priced is the error, with its index. */
export function priceCart(ctx: TillPricingContext, cart: CartState): CartPricing {
  if (cart.lines.length === 0) return { priced: null, error: null };
  try {
    return { priced: priceSale(ctx, lineInputs(cart.lines), cart.documentDiscountPercent), error: null };
  } catch (error) {
    if (error instanceof TillPricingError) return { priced: null, error };
    throw error;
  }
}

/**
 * The index in the priced lines (a deal's free line comes after its line) of each cart line, in order: the receipt's line numbers are
 * the priced lines' positions + 1.
 */
export function pricedIndexes(priced: TillPricedSale): number[] {
  return priced.lines.flatMap((l, i) => (l.isFree ? [] : [i]));
}

/**
 * The manual discount the server checks against the cashier's limit (Pos SalesSync): the largest manual discount of a line (not a free
 * one) combined with the receipt's, `SalesLineMath.ManualPercent`. Rule discounts are policy and do not count.
 */
export function manualDiscountOf(cart: Pick<CartState, 'lines' | 'documentDiscountPercent'>): number {
  let max = 0;
  for (const line of cart.lines) {
    const percent = manualPercent(line.discountPercent, cart.documentDiscountPercent);
    if (percent > max) max = percent;
  }
  if (cart.lines.length === 0 && (cart.documentDiscountPercent ?? 0) > 0) max = manualPercent(null, cart.documentDiscountPercent);
  return max;
}

/** Does a manual discount need a supervisor? Above the cashier's `maxDiscountPercent` (none: no limit), unless they may go above it. */
export function discountNeedsOverride(cashier: Pick<SnapshotCashier, 'maxDiscountPercent' | 'canDiscountAboveLimit'> | null, percent: number): boolean {
  if (!cashier || percent <= 0 || cashier.canDiscountAboveLimit) return false;
  return cashier.maxDiscountPercent != null && percent > cashier.maxDiscountPercent;
}

/** Does a cash out need a supervisor? Above the cashier's `cashPayoutLimit` (none: no limit). */
export function cashOutNeedsOverride(cashier: Pick<SnapshotCashier, 'cashPayoutLimit'> | null, amount: number): boolean {
  return !!cashier && cashier.cashPayoutLimit != null && amount > cashier.cashPayoutLimit;
}

/** Does a return need a supervisor? When the cashier may not return (`pos.returns.create`). */
export function returnNeedsOverride(cashier: Pick<SnapshotCashier, 'canReturn'> | null): boolean {
  return !cashier?.canReturn;
}

/** Is this grant enough for the act? The same action, and (for a discount or a cash out) at least the amount. */
export function overrideCovers(grant: OverrideGrant | null, action: OverrideAction, amount: number | null = null): boolean {
  if (!grant || grant.action !== action) return false;
  if (action === 'return' || amount === null) return true;
  return grant.amount !== null && amount <= grant.amount;
}

/** The override the sale still needs, or null: its manual discount above the limit, not covered by the cart's grant. */
export function saleOverrideNeeded(cart: CartState, cashier: SnapshotCashier | null): { action: OverrideAction; amount: number } | null {
  const percent = manualDiscountOf(cart);
  if (!discountNeedsOverride(cashier, percent)) return null;
  return overrideCovers(cart.override, 'discount', percent) ? null : { action: 'discount', amount: percent };
}

/** Removes a line and counts it as voided (`voidedLines`, `voidedAmount` = what it was worth). */
export function voidLine(cart: CartState, key: string, amount: number): CartState {
  if (!cart.lines.some((l) => l.key === key)) return cart;
  return {
    ...cart,
    lines: cart.lines.filter((l) => l.key !== key),
    voidedLines: cart.voidedLines + 1,
    voidedAmount: round(add(cart.voidedAmount, Math.max(0, amount)), 4),
  };
}

/** The quantity decimals of a line's unit (a weighed item takes 3). */
export function quantityDecimals(item: CatalogItem | null, unitId: string | null): number {
  if (!item) return 0;
  const unit = item.units.find((u) => u.unitId === (unitId ?? item.salesUnitId ?? item.baseUnitId)) ?? item.units.find((u) => u.isBase);
  if (unit) return unit.isWeight ? Math.max(3, unit.decimals) : unit.decimals;
  return item.isWeighed ? 3 : 0;
}

/** A quantity typed at the till: a positive number, rounded to the unit's decimals; null when it is not one. */
export function cleanQuantity(value: number | null | undefined, decimals: number): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const q = round(value, Math.max(0, decimals));
  return q > 0 ? q : null;
}

/**
 * A code typed in the barcode box: `3*CODE` (or `3xCODE`) rings up 3 of it; else the whole text is the code with quantity 1.
 */
export function parseEntry(text: string): { quantity: number; code: string } | null {
  const value = text.trim();
  if (!value) return null;
  const match = /^(\d+(?:[.,]\d+)?)\s*[*xX×]\s*(\S.*)$/.exec(value);
  if (match) {
    const quantity = Number(match[1].replace(',', '.'));
    if (quantity > 0) return { quantity, code: match[2].trim() };
  }
  return { quantity: 1, code: value };
}
