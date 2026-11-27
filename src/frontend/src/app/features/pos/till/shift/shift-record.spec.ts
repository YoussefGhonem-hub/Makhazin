import { describe, expect, it } from 'vitest';
import { priceSale } from '../engine/sale-pricing';
import { settleDrafts } from '../payment/tender';
import { saleRecord, type TillReceiptRecord } from '../receipt/receipt-record';
import { LOOKUPS, METHODS, T, TAXES, pricingContext } from '../sale/sale-testing';
import { localSource, returnCalculation, returnRecord } from '../returns/return-rules';
import { countTotal, denominationKey, denominationsFor } from './denominations';
import { expectedOf, localTotals, openedShift, reconcileShift, resumedShift } from './shift-record';

function sale(id: string, quantity: number, tenders: { cash?: number; card?: number }, shiftId = 'shift-1'): TillReceiptRecord {
  const priced = priceSale(pricingContext(), [{ itemId: T.a, quantity }]);
  const drafts = [
    ...(tenders.card ? [{ key: 'k', methodKey: 'card', kind: 'Card' as const, amount: tenders.card, reference: null }] : []),
    ...(tenders.cash ? [{ key: 'c', methodKey: 'cash', kind: 'Cash' as const, amount: tenders.cash, reference: null }] : []),
  ];
  const settled = settleDrafts(priced.total, drafts, true);
  return saleRecord({
    id, number: `T01-02-${id}`, sequence: 1, shift: { id: shiftId, number: 'T01-02-S0001' }, date: '2026-11-20', createdAt: '2026-11-20T08:00:00Z', offline: false,
    cashier: { id: 'user-1', name: 'Sara' }, currency: 'EGP', priced, lookups: LOOKUPS, settled, tenders: drafts.map((d) => ({ methodKey: d.methodKey, amount: d.amount })),
    methods: METHODS, documentDiscountPercent: null, customer: null, buyer: null, override: null, voidedLines: 0, voidedAmount: 0, eReceipt: null, previousUuid: '',
  });
}

describe('the cash count by denomination', () => {
  it('sums notes and coins to the counted cash', () => {
    const egp = denominationsFor('EGP');
    expect(egp.map((d) => d.value)).toEqual([200, 100, 50, 20, 10, 5, 1, 0.5, 0.25]);
    expect(countTotal({ '200': 3, '50': 1, '5': 2, '0.25': 3, '0.5': 1 }, egp)).toBe(661.25);
    expect(countTotal({ '100': -2, '20': 1.7, '10': Number.NaN }, egp)).toBe(20);
    expect(denominationsFor('SAR').some((d) => d.value === 500)).toBe(true);
    expect(denominationsFor('KWD').length).toBeGreaterThan(0);
    expect(denominationKey({ value: 0.25, kind: 'coin' })).toBe('0.25');
  });
});

describe("the shift's local figures (ShiftSummary)", () => {
  it('expects the float, the cash sales less the change and refunds, cash in and out; the variance is counted − expected', () => {
    const shift = { ...openedShift({ id: 'shift-1', number: 'T01-02-S0001', openedAt: '2026-11-20T06:00:00Z', openingFloat: 500, cashierId: 'user-1', cashierName: 'Sara' }) };
    const s1 = sale('000001', 2, { cash: 300 }); // 228, change 72
    const s2 = sale('000002', 1, { card: 14, cash: 100 }); // 114: card 14, cash 100
    const other = sale('000003', 1, { cash: 114 }, 'shift-0');
    const source = localSource(s1);
    const calc = returnCalculation(TAXES.rules, source, [{ lineNo: 1, quantity: 1 }]);
    const ret = returnRecord({
      id: 'ret-1', number: 'T01-02-000004', sequence: 4, shift: { id: 'shift-1', number: 'T01-02-S0001' }, date: '2026-11-20', createdAt: '2026-11-20T09:00:00Z',
      offline: false, cashier: { id: 'user-1', name: 'Sara' }, currency: 'EGP', source, lines: [{ lineNo: 1, quantity: 1 }], calc,
      refunds: [{ methodKey: 'cash', amount: calc.payable }], methods: METHODS, reason: 'x', override: null, eReceipt: null, previousUuid: '', factor: () => 1,
    });
    shift.receiptIds = ['000001', '000002', 'ret-1'];
    shift.movements = [
      { id: 'm1', number: 'T01-02-C0001', direction: 'In', reasonId: 'r', amount: 50, at: '', offline: false },
      { id: 'm2', number: 'T01-02-C0002', direction: 'Out', reasonId: 'r', amount: 30, at: '', offline: false },
    ];
    const totals = localTotals(shift, [s1, s2, ret, other], METHODS, [{ methodKey: 'cash', counted: 730 }]);
    expect(totals.sales).toBe(2);
    expect(totals.returns).toBe(1);
    expect(totals.salesTotal).toBe(342);
    expect(totals.returnsTotal).toBe(114);
    // 500 + 228 + 100 − 114 + 50 − 30
    expect(expectedOf(totals, 'cash')).toBe(734);
    expect(totals.cashVariance).toBe(-4);
    expect(expectedOf(totals, 'card')).toBe(14);
    expect(totals.methods.find((m) => m.methodKey === 'card')?.variance).toBeNull();
    expect(totals.taxes).toEqual([{ code: 'VAT14', rate: 14, salesBase: 300, salesTax: 42, returnsBase: 100, returnsTax: 14, netTax: 28 }]);
    expect(totals.topItems).toEqual([{ itemId: T.a, quantity: 2, netAmount: 200 }]);
  });

  it("keeps the till's own open shift, and resumes the server's after a reinstall", () => {
    const server = { id: 'shift-9', number: 'T01-02-S0009', cashierId: 'user-1', openedAt: '2026-11-20T06:00:00Z', openingFloat: 300, status: 'Open' as const, glMode: 'PerReceipt' as const };
    const local = openedShift({ id: 'shift-1', number: 'T01-02-S0001', openedAt: '', openingFloat: 0, cashierId: 'u', cashierName: 'n' });
    expect(reconcileShift(local, server)).toBe('keep');
    expect(reconcileShift(null, server)).toBe('resume');
    expect(reconcileShift({ ...local, status: 'closed' }, server)).toBe('resume');
    expect(reconcileShift({ ...local, status: 'closed' }, null)).toBe('keep');
    expect(reconcileShift(null, null)).toBe('none');
    expect(resumedShift(server, 'Sara')).toMatchObject({ id: 'shift-9', number: 'T01-02-S0009', openingFloat: 300, status: 'open', resumed: true, receiptIds: [] });
  });
});
