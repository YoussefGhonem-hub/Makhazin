import { describe, expect, it } from 'vitest';
import { syncOrder } from '../engine/pos-rules';
import { priceSale } from '../engine/sale-pricing';
import { cashMovementItem, customerItem, returnItem, saleItem, shiftCloseItem, shiftOpenItem, type ItemStamp } from './sync-items';
import { T, pricingContext } from './sale-testing';

const stamp = (clientId: string, sequence: number, offline = true): ItemStamp => ({ clientId, createdAt: '2026-11-20T08:03:00.000+02:00', sequence, offline });

describe('the sync items the till builds (PosFixtures Till)', () => {
  it('opens a shift with its number, float and cashier', () => {
    expect(shiftOpenItem(stamp('shift-1', 1), { number: 'T01-02-S0008', openingFloat: 500, cashierId: 'user-1', notes: '  ' })).toEqual({
      kind: 'ShiftOpen',
      clientId: 'shift-1',
      createdAt: '2026-11-20T08:03:00.000+02:00',
      sequence: 1,
      offline: true,
      shiftOpen: { number: 'T01-02-S0008', openingFloat: 500, cashierId: 'user-1', notes: null },
    });
  });

  it('builds a sale from the priced lines: the payable as the total, the tenders handed over, the override and voided counts', () => {
    const priced = priceSale(pricingContext(), [
      { itemId: T.a, quantity: 10 },
      { itemId: T.w, quantity: 0.5, barcode: '2000123005004', scaleWeight: 0.5 },
    ]);
    const item = saleItem(stamp('sale-1', 3, false), {
      shiftId: 'shift-1',
      number: 'T01-02-000124',
      date: '2026-11-20',
      priced,
      tenders: [{ methodKey: 'cash', amount: 1200, reference: null }],
      override: { supervisorId: 'sup-1', supervisorName: 'Mona', pin: '2468', action: 'discount', amount: 20, verified: true },
      voidedLines: 1,
      voidedAmount: 114,
    });
    expect(item.kind).toBe('Sale');
    expect(item.offline).toBe(false);
    expect(item.sale).toEqual({
      shiftId: 'shift-1',
      number: 'T01-02-000124',
      date: '2026-11-20',
      lines: [
        { itemId: T.a, quantity: 10, unitPrice: 114, unitId: T.pcs, ruleDiscountPercent: 0, ruleDiscountAmount: 0, discountRuleIds: null, discountPercent: null, isFree: false, barcode: null, scaleWeight: null, description: null },
        { itemId: T.w, quantity: 0.5, unitPrice: 80, unitId: T.kg, ruleDiscountPercent: 0, ruleDiscountAmount: 0, discountRuleIds: null, discountPercent: null, isFree: false, barcode: '2000123005004', scaleWeight: 0.5, description: null },
      ],
      tenders: [{ methodKey: 'cash', amount: 1200, reference: null }],
      total: 1180,
      pricesIncludeTax: true,
      documentDiscountPercent: null,
      customerId: null,
      customerMobile: null,
      buyerName: null,
      buyerTaxNumber: null,
      override: { supervisorId: 'sup-1', pin: '2468' },
      voidedLines: 1,
      voidedAmount: 114,
      notes: null,
      eReceipt: null,
    });
  });

  it('names a known customer, or the walk-in buyer of a large receipt', () => {
    const priced = priceSale(pricingContext(), [{ itemId: T.b, quantity: 1 }]);
    const base = { shiftId: 's', number: 'T01-02-000001', date: '2026-11-20', priced, tenders: [{ methodKey: 'card', amount: 57, reference: ' 4242 ' }] };
    const known = saleItem(stamp('a', 1), {
      ...base,
      customer: { id: 'cust-1', nameAr: 'أحمد', nameEn: 'Ahmed', mobile: '01012345678', taxNumber: '200300400', partnerGroupId: null, pending: false },
      buyer: { name: 'ignored', nationalId: 'ignored' },
    }).sale!;
    expect(known).toMatchObject({ customerId: 'cust-1', customerMobile: '01012345678', buyerName: null, buyerTaxNumber: '200300400' });
    expect(known.tenders).toEqual([{ methodKey: 'card', amount: 57, reference: '4242' }]);
    const walkIn = saleItem(stamp('b', 2), { ...base, buyer: { name: 'منى', nationalId: '29001011234567' }, documentDiscountPercent: 0 }).sale!;
    expect(walkIn).toMatchObject({ customerId: null, buyerName: 'منى', buyerTaxNumber: '29001011234567', documentDiscountPercent: null });
  });

  it('builds a return by line numbers, a cash movement, a close with every id, and a customer', () => {
    expect(
      returnItem(stamp('ret-1', 5), {
        shiftId: 'shift-1', number: 'T01-02-000125', date: '2026-11-20', originalReceiptId: 'sale-1', lines: [{ lineNo: 1, quantity: 5 }],
        refunds: [{ methodKey: 'cash', amount: 570 }], total: 570, reason: 'Changed mind',
      }).return,
    ).toEqual({
      shiftId: 'shift-1', number: 'T01-02-000125', date: '2026-11-20', originalReceiptId: 'sale-1', lines: [{ lineNo: 1, quantity: 5 }],
      refunds: [{ methodKey: 'cash', amount: 570, reference: null }], total: 570, reason: 'Changed mind', override: null, eReceipt: null,
    });
    expect(
      cashMovementItem(stamp('cm-1', 6), { shiftId: 'shift-1', number: 'T01-02-C0004', direction: 'Out', reasonId: 'r-1', amount: 30, date: '2026-11-20' }).cashMovement,
    ).toEqual({ shiftId: 'shift-1', number: 'T01-02-C0004', direction: 'Out', reasonId: 'r-1', amount: 30, date: '2026-11-20', notes: null, override: null });
    expect(
      shiftCloseItem(stamp('close-1', 7), { shiftId: 'shift-1', counts: [{ methodKey: 'cash', counted: 672 }], receiptIds: ['sale-1', 'ret-1'], cashMovementIds: ['cm-1'] }).shiftClose,
    ).toEqual({ shiftId: 'shift-1', counts: [{ methodKey: 'cash', counted: 672 }], receiptIds: ['sale-1', 'ret-1'], cashMovementIds: ['cm-1'], voidedReceipts: 0, voidedAmount: 0, notes: null });
    expect(customerItem(stamp('cust-9', 2), ' أحمد علي ', '01012345678').customer).toEqual({ name: 'أحمد علي', mobile: '01012345678' });
  });

  it('come out in the server order: customers, then the shift open, its sales, returns, cash and close', () => {
    const priced = priceSale(pricingContext(), [{ itemId: T.a, quantity: 1 }]);
    const items = [
      shiftCloseItem(stamp('close', 6), { shiftId: 'shift-1', counts: [{ methodKey: 'cash', counted: 1 }], receiptIds: [], cashMovementIds: [] }),
      cashMovementItem(stamp('cm', 5), { shiftId: 'shift-1', number: 'T01-02-C0001', direction: 'In', reasonId: 'r', amount: 5, date: '2026-11-20' }),
      returnItem(stamp('ret', 4), { shiftId: 'shift-1', number: 'T01-02-000002', date: '2026-11-20', originalReceiptId: 'sale', lines: [{ lineNo: 1, quantity: 1 }], refunds: [], total: 0 }),
      saleItem(stamp('sale', 3), { shiftId: 'shift-1', number: 'T01-02-000001', date: '2026-11-20', priced, tenders: [] }),
      shiftOpenItem(stamp('shift-1', 2), { number: 'T01-02-S0001', openingFloat: 0, cashierId: null }),
      customerItem(stamp('cust', 1), 'X', null),
    ];
    expect(syncOrder(items).map((i) => items[i].clientId)).toEqual(['cust', 'shift-1', 'sale', 'ret', 'cm', 'close']);
  });
});
