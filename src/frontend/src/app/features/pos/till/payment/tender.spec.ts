import { describe, expect, it } from 'vitest';
import { METHODS } from '../sale/sale-testing';
import { activeMethods, balanceLeft, dueForMethod, kindOf, quickCashAmounts, remainingDue, setTender, settleDrafts, tenderItems, type TenderDraft } from './tender';

const cash = (amount: number, key = 'c'): TenderDraft => ({ key, methodKey: 'cash', kind: 'Cash', amount, reference: null });
const card = (amount: number, reference: string | null = null, key = 'k'): TenderDraft => ({ key, methodKey: 'card', kind: 'Card', amount, reference });

describe('split tender at the till', () => {
  it('gives the change out of the cash, and the card pays what it says', () => {
    const result = settleDrafts(114, [card(50), cash(100)], true);
    expect(result.isValid).toBe(true);
    expect(result.change).toBe(36);
    expect(result.lines).toEqual([
      { methodKey: 'card', kind: 'Card', tendered: 50, applied: 50 },
      { methodKey: 'cash', kind: 'Cash', tendered: 100, applied: 64 },
    ]);
    expect(balanceLeft(result)).toBe(0);
  });

  it('refuses a card above the due and a walk-in that does not pay in full; a customer may leave a balance', () => {
    expect(settleDrafts(114, [card(120)], true).reason).toBe('nonCashAboveDue');
    expect(settleDrafts(114, [cash(100)], true).reason).toBe('short');
    const partial = settleDrafts(114, [cash(100)], false);
    expect(partial.isValid).toBe(true);
    expect(balanceLeft(partial)).toBe(14);
    // An empty line is not a tender.
    expect(settleDrafts(114, [cash(0), card(114)], true).isValid).toBe(true);
  });

  it('suggests the exact amount and the next round notes', () => {
    expect(quickCashAmounts(114)).toEqual([114, 115, 120, 150]);
    expect(quickCashAmounts(200)).toEqual([200, 500, 1000]);
    expect(quickCashAmounts(37.25, 3)).toEqual([37.25, 40, 50]);
    expect(quickCashAmounts(0)).toEqual([]);
  });

  it('keeps one line per method and tells what each still covers', () => {
    let drafts = setTender([], METHODS[0], 100, 'a');
    drafts = setTender(drafts, METHODS[1], 14, 'b');
    drafts = setTender(drafts, METHODS[0], 200, 'c');
    expect(drafts.map((d) => [d.key, d.methodKey, d.amount])).toEqual([['a', 'cash', 200], ['b', 'card', 14]]);
    expect(remainingDue(114, [cash(100)])).toBe(14);
    expect(remainingDue(114, [cash(200)])).toBe(0);
    expect(dueForMethod(114, [cash(100), card(5)], 'card')).toBe(14);
    expect(tenderItems([cash(0), card(14, ' 4242 ')])).toEqual([{ methodKey: 'card', amount: 14, reference: '4242' }]);
    expect(kindOf(METHODS, 'card')).toBe('Card');
    expect(kindOf(METHODS, 'voucher')).toBe('Other');
  });

  it("lists the terminal's active methods in their order", () => {
    const methods = [{ ...METHODS[1], sortOrder: 0 }, METHODS[0], { ...METHODS[0], key: 'old', isActive: false }];
    expect(activeMethods(methods).map((m) => m.key)).toEqual(['card', 'cash']);
    expect(activeMethods(null)).toEqual([]);
  });
});
