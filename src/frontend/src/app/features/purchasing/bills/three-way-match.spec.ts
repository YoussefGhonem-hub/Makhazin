import type { BillDto, OrderDto, PuPartnerItem, ReceiptDto } from '../../../core/api/api-purchasing.types';
import { billPayment, matchRows, sourcesOf } from './three-way-match';

const progress = (received: number) => ({ lineId: 'ol1', rootLineId: 'ol1', lineNo: 1, ordered: 10, received, rejected: 0, returned: 0, billed: 0, closed: 0, remaining: 10 - received, isLate: false });
const order = { id: 'o1', lines: [{ id: 'ol1', rootLineId: 'ol1', quantity: 10, unitPrice: 40, progress: progress(10) }, { id: 'ol2', rootLineId: 'ol2', quantity: 2, unitPrice: 100, progress: progress(0) }] } as unknown as OrderDto;
const receipt = { id: 'r1', lines: [{ id: 'rl1', orderLineId: 'ol1', quantity: 10 }] } as unknown as ReceiptDto;

const bill = {
  orderId: 'o1',
  lines: [
    { id: 'bl1', lineNo: 1, kind: 'Receipt', itemId: 'i1', description: null, receiptId: 'r1', receiptLineId: 'rl1', orderId: 'o1', orderLineId: 'ol1', quantity: 10, unitPrice: 46 },
    { id: 'bl2', lineNo: 2, kind: 'Order', itemId: null, description: 'Installation', receiptId: null, receiptLineId: null, orderId: 'o1', orderLineId: 'ol2', quantity: 2, unitPrice: 100 },
    { id: 'bl3', lineNo: 3, kind: 'Expense', itemId: null, description: 'Courier', receiptId: null, receiptLineId: null, orderId: null, orderLineId: null, quantity: 1, unitPrice: 50 },
  ],
  exceptions: [{ billLineId: 'bl1', kind: 'Price', expected: 40, actual: 46, differencePercent: 15, differenceBase: 60, tolerancePercent: 5, toleranceAmount: 0 }],
} as unknown as BillDto;

describe('three-way match', () => {
  it('puts each bill line beside its order line and receipt line', () => {
    const rows = matchRows(bill, new Map([['o1', order]]), new Map([['r1', receipt]]));
    expect(rows.map((r) => [r.lineNo, r.ordered, r.received, r.billed, r.orderPrice, r.billPrice, r.state])).toEqual([
      [1, 10, 10, 10, 40, 46, 'exception'],
      [2, 2, 0, 2, 100, 100, 'matched'],
      [3, null, null, 1, null, 50, 'na'],
    ]);
    expect(rows[0].exceptions[0].kind).toBe('Price');
  });

  it('works with what the user could read: no order or receipt, no prices', () => {
    const lines = bill.lines.map((l) => {
      const copy: Record<string, unknown> = { ...l };
      delete copy['unitPrice'];
      return copy;
    });
    const blind = { ...bill, lines } as unknown as BillDto;
    const rows = matchRows(blind, new Map(), new Map());
    expect(rows[0]).toMatchObject({ ordered: null, received: null, orderPrice: null, billPrice: undefined });
  });

  it('lists the orders and receipts to read', () => {
    expect(sourcesOf(bill)).toEqual({ orderIds: ['o1'], receiptIds: ['r1'] });
  });
});

describe('bill payment', () => {
  const item = (amount: number, remaining: number, extra: Partial<PuPartnerItem> = {}) =>
    ({ kind: 'Invoice', amount, remaining, dueDate: '2026-12-20', reversalOfEntryId: null, onHold: false, ...extra }) as PuPartnerItem;

  it('reads what was paid and what remains from the vendor credit item', () => {
    expect(billPayment([item(-1140, -1140)])).toEqual({ payable: 1140, paid: 0, remaining: 1140, dueDate: '2026-12-20', onHold: false, state: 'unpaid' });
    expect(billPayment([item(-1140, -340.5)])).toMatchObject({ paid: 799.5, remaining: 340.5, state: 'partly' });
    expect(billPayment([item(-1140, 0)])).toMatchObject({ paid: 1140, remaining: 0, state: 'paid' });
    expect(billPayment([item(-500, -500, { onHold: true })])?.onHold).toBe(true);
  });

  it('is nothing for a draft (no open item yet)', () => {
    expect(billPayment([])).toBeNull();
  });
});
