import { describe, expect, it } from 'vitest';
import {
  EMPTY_CART,
  addLine,
  applyTypedPrice,
  cashOutNeedsOverride,
  cleanQuantity,
  discountNeedsOverride,
  manualDiscountOf,
  overrideCovers,
  parseEntry,
  priceCart,
  pricedIndexes,
  quantityDecimals,
  returnNeedsOverride,
  saleOverrideNeeded,
  voidLine,
  type CartLine,
  type CartState,
  type OverrideGrant,
} from './cart';
import { CASHIER, ITEMS, T, pricingContext } from './sale-testing';

const line = (o: Partial<CartLine> = {}): CartLine => ({
  key: 'k1',
  itemId: T.a,
  unitId: null,
  quantity: 1,
  priceOverride: null,
  discountPercent: null,
  barcode: null,
  scaleWeight: null,
  fromLabel: false,
  ...o,
});

const grant = (o: Partial<OverrideGrant> = {}): OverrideGrant => ({
  supervisorId: 'sup-1',
  supervisorName: 'Mona',
  pin: '2468',
  action: 'discount',
  amount: 20,
  verified: true,
  ...o,
});

describe('the till cart', () => {
  it('merges a plain line of the same item and unit, and keeps labels and discounted lines apart', () => {
    let lines = addLine([], { itemId: T.a, quantity: 1, barcode: '6221234567890' }, 'a').lines;
    lines = addLine(lines, { itemId: T.a, quantity: 2 }, 'b').lines;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ key: 'a', quantity: 3, barcode: '6221234567890' });

    const label = addLine(lines, { itemId: T.w, quantity: 0.5, barcode: '2000123005004', scaleWeight: 0.5, fromLabel: true }, 'c');
    const again = addLine(label.lines, { itemId: T.w, quantity: 0.25, fromLabel: true }, 'd');
    expect(again.lines.map((l) => l.key)).toEqual(['a', 'c', 'd']);
    expect(again.lines[1]).toMatchObject({ scaleWeight: 0.5, barcode: '2000123005004', fromLabel: true });

    const discounted = [line({ key: 'x', discountPercent: 5 })];
    expect(addLine(discounted, { itemId: T.a, quantity: 1 }, 'y').lines).toHaveLength(2);
  });

  it('sends a lower typed price as the discount it stands for, a higher one as the unit price', () => {
    expect(applyTypedPrice(line({ discountPercent: 3 }), 114, 102.6)).toMatchObject({ priceOverride: null, discountPercent: 10 });
    expect(applyTypedPrice(line(), 114, 120)).toMatchObject({ priceOverride: 120, discountPercent: null });
    expect(applyTypedPrice(line({ priceOverride: 120 }), 114, 114)).toMatchObject({ priceOverride: null, discountPercent: null });
    expect(applyTypedPrice(line(), 114, 0)).toMatchObject({ priceOverride: null, discountPercent: 100 });
    expect(applyTypedPrice(line(), null, 30)).toMatchObject({ priceOverride: 30, discountPercent: null });
  });

  it('prices the cart with the pipeline and reports a line it cannot price', () => {
    const cart: CartState = { ...EMPTY_CART, lines: [line({ quantity: 2 }), line({ key: 'k2', itemId: T.b, discountPercent: 10 })] };
    const result = priceCart(pricingContext(), cart);
    expect(result.error).toBeNull();
    expect(result.priced?.total).toBe(279.3);
    expect(result.priced?.lines.map((l) => l.discountPercent)).toEqual([null, 10]);
    expect(pricedIndexes(result.priced!)).toEqual([0, 1]);

    const unknown = priceCart(pricingContext(), { ...EMPTY_CART, lines: [line({ itemId: 'nope' })] });
    expect(unknown.priced).toBeNull();
    expect(unknown.error?.code).toBe('unknownItem');
    expect(priceCart(pricingContext(), EMPTY_CART)).toEqual({ priced: null, error: null });
  });

  it('checks the largest manual discount with the receipt discount against the cashier limit', () => {
    const cart: CartState = { ...EMPTY_CART, lines: [line({ discountPercent: 5 }), line({ key: 'k2', discountPercent: 8 })], documentDiscountPercent: 5 };
    // 1 − 0.92 × 0.95 = 12.6 %
    expect(manualDiscountOf(cart)).toBe(12.6);
    expect(discountNeedsOverride(CASHIER, 12.6)).toBe(true);
    expect(discountNeedsOverride(CASHIER, 10)).toBe(false);
    expect(discountNeedsOverride({ ...CASHIER, canDiscountAboveLimit: true }, 50)).toBe(false);
    expect(discountNeedsOverride({ ...CASHIER, maxDiscountPercent: null }, 50)).toBe(false);

    expect(saleOverrideNeeded(cart, CASHIER)).toEqual({ action: 'discount', amount: 12.6 });
    expect(saleOverrideNeeded({ ...cart, override: grant({ amount: 15 }) }, CASHIER)).toBeNull();
    expect(saleOverrideNeeded({ ...cart, override: grant({ amount: 12 }) }, CASHIER)).toEqual({ action: 'discount', amount: 12.6 });
  });

  it('needs a supervisor for a cash out above the payout limit and for a return without the permission', () => {
    expect(cashOutNeedsOverride(CASHIER, 100)).toBe(false);
    expect(cashOutNeedsOverride(CASHIER, 100.01)).toBe(true);
    expect(cashOutNeedsOverride({ cashPayoutLimit: null }, 1e6)).toBe(false);
    expect(returnNeedsOverride(CASHIER)).toBe(true);
    expect(returnNeedsOverride({ canReturn: true })).toBe(false);
    expect(overrideCovers(grant({ action: 'return', amount: null }), 'return')).toBe(true);
    expect(overrideCovers(grant({ action: 'cashOut', amount: 150 }), 'cashOut', 200)).toBe(false);
    expect(overrideCovers(grant({ action: 'cashOut', amount: 150 }), 'discount', 5)).toBe(false);
  });

  it('counts a removed line as voided with what it was worth', () => {
    const cart: CartState = { ...EMPTY_CART, lines: [line(), line({ key: 'k2' })] };
    const after = voidLine(voidLine(cart, 'k2', 114), 'k1', 57.5);
    expect(after).toMatchObject({ lines: [], voidedLines: 2, voidedAmount: 171.5 });
    expect(voidLine(cart, 'missing', 10)).toBe(cart);
  });

  it('reads a typed entry with a quantity and cleans typed quantities to the unit', () => {
    expect(parseEntry('3*6221234567890')).toEqual({ quantity: 3, code: '6221234567890' });
    expect(parseEntry(' 2x RICE ')).toEqual({ quantity: 2, code: 'RICE' });
    expect(parseEntry('0.5×CHEESE')).toEqual({ quantity: 0.5, code: 'CHEESE' });
    expect(parseEntry('RICE')).toEqual({ quantity: 1, code: 'RICE' });
    expect(parseEntry('  ')).toBeNull();
    expect(quantityDecimals(ITEMS[2], null)).toBe(3);
    expect(quantityDecimals(ITEMS[0], null)).toBe(0);
    expect(cleanQuantity(1.23456, 3)).toBe(1.235);
    expect(cleanQuantity(0.0001, 3)).toBeNull();
    expect(cleanQuantity(-2, 0)).toBeNull();
  });
});
