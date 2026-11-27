import { describe, expect, it } from 'vitest';
import type { SyncItem } from '../../../../core/api/api-pos.types';
import {
  belongsTo,
  cashOutcome,
  cashVariance,
  classifySyncCode,
  devicePrefix,
  expectedCash,
  formatNumber,
  isValidTerminalCode,
  numberGaps,
  orderSyncRefs,
  parseNumber,
  PosErrorCodes,
  settleTender,
  summarizeShift,
  syncOrder,
  type PosNumberKind,
  type ShiftReceiptFacts,
  type SyncItemRef,
} from './pos-rules';

// The parity proof of the port: the cases of the server's PosRulesTests.cs (UnitTests), same inputs, same expected figures.
// (The content hash, the delta cursor and the server's tender adjustment are server-side only; the scale cases are in scale.spec.ts.)

const guid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('expected cash and variance (PosRulesTests)', () => {
  it.each([
    [500, 164, 57, 100, 30, 677],
    [0, 0, 0, 0, 0, 0],
    [200, 1000, 0, 0, 1150, 50],
    [100, 0, 40, 0, 0, 60],
  ])('float %d + sales %d − refunds %d + in %d − out %d = %d', (opening, sales, refunds, cashIn, cashOut, expected) => {
    expect(expectedCash(opening, sales, refunds, cashIn, cashOut)).toBe(expected);
  });

  it.each([
    [672, 677, -5, 'short'],
    [680.5, 677, 3.5, 'over'],
    [677, 677, 0, 'balanced'],
  ] as const)('counted %d − expected %d = %d (%s)', (counted, expected, variance, outcome) => {
    expect(cashVariance(counted, expected)).toBe(variance);
    expect(cashOutcome(variance)).toBe(outcome);
  });

  it('keeps cents exact', () => {
    expect(expectedCash(0.1, 0.2, 0, 0, 0)).toBe(0.3);
    expect(cashVariance(2500000.11, 2500000)).toBe(0.11);
  });
});

describe('split tender and change (PosRulesTests)', () => {
  it('gives change for cash above the total and applies only what is due', () => {
    const r = settleTender(114, [{ methodKey: 'cash', kind: 'Cash', amount: 200 }]);
    expect(r.isValid).toBe(true);
    expect([r.tendered, r.change, r.applied]).toEqual([200, 86, 114]);
    expect(r.lines.map((l) => l.applied)).toEqual([114]);
  });

  it('takes the card in full and the change from the cash', () => {
    const r = settleTender(114, [
      { methodKey: 'card', kind: 'Card', amount: 64 },
      { methodKey: 'cash', kind: 'Cash', amount: 100 },
    ]);
    expect(r.isValid).toBe(true);
    expect(r.change).toBe(50);
    expect(r.lines.map((l) => l.applied)).toEqual([64, 50]);
    expect(r.applied).toBe(114);
  });

  it('takes the change out of the last cash tender first', () => {
    const r = settleTender(30, [
      { methodKey: 'cash', kind: 'Cash', amount: 20 },
      { methodKey: 'wallet', kind: 'Other', amount: 5 },
      { methodKey: 'cash', kind: 'Cash', amount: 20 },
    ]);
    expect(r.isValid).toBe(true);
    expect(r.change).toBe(15);
    expect(r.lines.map((l) => l.applied)).toEqual([20, 5, 5]);
  });

  it.each([
    ['nonCashAboveDue', 'card', 120],
    ['short', 'cash', 100],
    ['nonPositiveTender', 'cash', 0],
  ] as const)('refuses tenders that cannot settle a walk-in sale: %s', (reason, kind, amount) => {
    const r = settleTender(114, [{ methodKey: kind, kind: kind === 'card' ? 'Card' : 'Cash', amount }]);
    expect(r.isValid).toBe(false);
    expect([r.error, r.reason]).toEqual([PosErrorCodes.TenderInvalid, reason]);
  });

  it('lets a customer pay part of a sale', () => {
    const r = settleTender(114, [{ methodKey: 'cash', kind: 'Cash', amount: 50 }], false);
    expect(r.isValid).toBe(true);
    expect([r.change, r.applied]).toEqual([0, 50]);
    expect(settleTender(0, [], true).isValid).toBe(true);
    expect(settleTender(-1, []).reason).toBe('negativeDue');
  });

  it('settles cents exactly', () => {
    const r = settleTender(10.1, [{ methodKey: 'cash', kind: 'Cash', amount: 20.3 }]);
    expect([r.change, r.applied, r.lines[0].applied]).toEqual([10.2, 10.1, 10.1]);
  });
});

describe('the device number series (PosRulesTests)', () => {
  it('numbers receipts, shifts and cash movements with its own prefix', () => {
    const prefix = devicePrefix('t01', 2);
    expect(prefix).toBe('T01-02');
    expect(formatNumber(prefix, 'Receipt', 123)).toBe('T01-02-000123');
    expect(formatNumber(prefix, 'Shift', 7)).toBe('T01-02-S0007');
    expect(formatNumber(prefix, 'CashMovement', 3)).toBe('T01-02-C0003');
    expect(formatNumber(prefix, 'Receipt', 1_234_567)).toBe('T01-02-1234567');

    const cases: [PosNumberKind, number][] = [['Receipt', 1], ['Shift', 42], ['CashMovement', 9999], ['Receipt', 1_234_567]];
    for (const [kind, sequence] of cases) {
      expect(parseNumber(formatNumber(prefix, kind, sequence))).toEqual({ prefix, kind, sequence });
    }
  });

  it.each([
    ['T01-02-000123', true],
    ['T01-01-000123', false],
    ['T01-02-S0001', false],
    ['T01-02-00123', false],
    ['T01-02-000000', false],
    ['T01-02-', false],
    ['POS-2026-00001', false],
    ['', false],
    [null, false],
  ] as const)("only the device's own receipt numbers belong to its series: %s → %s", (number, belongs) => {
    expect(belongsTo(number, 'T01-02', 'Receipt') !== null).toBe(belongs);
  });

  it('never shares a number between two devices, and gaps show the receipts not synced', () => {
    const series = (terminal: string, device: number): string[] =>
      Array.from({ length: 50 }, (_, n) => formatNumber(devicePrefix(terminal, device), 'Receipt', n + 1));
    const all = [...series('T01', 1), ...series('T01', 2), ...series('T02', 1)];
    expect(new Set(all).size).toBe(all.length);
    expect(numberGaps([1, 2, 5, 6, 8])).toEqual([3, 4, 7]);
    expect(numberGaps([])).toEqual([]);
    expect(isValidTerminalCode('T01')).toBe(true);
    expect(isValidTerminalCode('t-1')).toBe(false);
    expect(isValidTerminalCode('TOOLONGCODE1')).toBe(false);
    expect(belongsTo('T01-02-000123', 'T01-02', 'Receipt')).toBe(123);
  });
});

describe('sync order and classification (PosRulesTests)', () => {
  const t0 = Date.UTC(2026, 10, 20, 8, 0, 0);
  const at = (hours: number): string => new Date(t0 + hours * 3_600_000).toISOString();

  it('processes a batch customers first, then shift by shift: open, sales, returns, cash, close', () => {
    const s1 = guid(1);
    const s2 = guid(2);
    const items: SyncItemRef[] = [
      { index: 0, kind: 'ShiftClose', shiftId: s1, createdAt: at(8), sequence: 9 },
      { index: 1, kind: 'Return', shiftId: s1, createdAt: at(2), sequence: 4 },
      { index: 2, kind: 'Sale', shiftId: s2, createdAt: at(9), sequence: 11 },
      { index: 3, kind: 'ShiftOpen', shiftId: s2, createdAt: at(8.5), sequence: 10 },
      { index: 4, kind: 'Sale', shiftId: s1, createdAt: at(1), sequence: 2 },
      { index: 5, kind: 'Customer', shiftId: null, createdAt: at(1), sequence: 1 },
      { index: 6, kind: 'CashMovement', shiftId: s1, createdAt: at(0.5), sequence: 3 },
      { index: 7, kind: 'ShiftOpen', shiftId: s1, createdAt: at(0), sequence: 0 },
      { index: 8, kind: 'Sale', shiftId: s1, createdAt: at(3), sequence: 5 },
    ];
    expect(orderSyncRefs(items)).toEqual([5, 7, 4, 8, 1, 6, 0, 3, 2]);

    // The same items in any order come out the same.
    const shuffled = [...items].sort((a, b) => ((a.index * 7) % 5) - ((b.index * 7) % 5) || a.index - b.index);
    expect(orderSyncRefs(shuffled)).toEqual([5, 7, 4, 8, 1, 6, 0, 3, 2]);
  });

  it('orders shifts without their open in the batch by their earliest item', () => {
    const items: SyncItemRef[] = [
      { index: 0, kind: 'ShiftOpen', shiftId: guid(3), createdAt: at(10), sequence: 20 },
      { index: 1, kind: 'ShiftClose', shiftId: guid(4), createdAt: at(9), sequence: 19 },
      { index: 2, kind: 'Sale', shiftId: guid(4), createdAt: at(8), sequence: 18 },
    ];
    expect(orderSyncRefs(items)).toEqual([2, 1, 0]);
  });

  it("reads the till's queued items with the shift each belongs to, and compares times across offsets", () => {
    const a = guid(5);
    const b = guid(6);
    const sale = { shiftId: a, number: 'T01-01-000001', date: '2026-11-20', lines: [], tenders: [], total: 0, pricesIncludeTax: true, voidedLines: 0, voidedAmount: 0 };
    const open = (number: string) => ({ number, openingFloat: 0 });
    const items: SyncItem[] = [
      { kind: 'Sale', clientId: guid(7), createdAt: '2026-11-20T10:00:01+02:00', sequence: 1, offline: true, sale },
      // Shift a opened 100 ns after shift b (other offsets, 7 fraction digits): b's items go first whatever the sequences.
      { kind: 'ShiftOpen', clientId: a, createdAt: '2026-11-20T10:00:00.0000002+02:00', sequence: 0, offline: true, shiftOpen: open('T01-01-S0001') },
      { kind: 'ShiftOpen', clientId: b, createdAt: '2026-11-20T08:00:00.0000001Z', sequence: 5, offline: true, shiftOpen: open('T01-01-S0002') },
      { kind: 'Customer', clientId: guid(8), createdAt: '2026-11-20T09:00:00Z', sequence: 3, offline: true, customer: { name: 'A', mobile: '01000000000' } },
    ];
    expect(syncOrder(items)).toEqual([3, 2, 1, 0]);
  });

  it.each([
    [PosErrorCodes.DeviceRevoked, true, 'Rejected'],
    [PosErrorCodes.DeviceRevoked, false, 'Rejected'],
    [PosErrorCodes.ClientIdConflict, true, 'Rejected'],
    [PosErrorCodes.Malformed, false, 'Rejected'],
    [PosErrorCodes.ShiftNotFound, true, 'Rejected'],
    ['VALIDATION_FAILED', true, 'Rejected'],
    ['SA_RETURN_EXCEEDS_INVOICED', true, 'Rejected'],
    [PosErrorCodes.DiscountAboveLimit, false, 'Refused'],
    [PosErrorCodes.CashPayoutLimit, false, 'Refused'],
    ['INV_NEGATIVE_STOCK', false, 'Refused'],
    [PosErrorCodes.TerminalShiftOpen, false, 'Refused'],
    ['INV_NEGATIVE_STOCK', true, 'Failed'],
    ['GL_PERIOD_CLOSED', true, 'Failed'],
    ['GL_PERIOD_CLOSED', false, 'Failed'],
    ['SOMETHING_NEW', true, 'Failed'],
  ] as const)('classifies %s (offline %s) as %s', (code, offline, status) => {
    expect(classifySyncCode(code, offline)).toBe(status);
  });
});

describe('shift report aggregation (PosRulesTests)', () => {
  it('adds sales, returns, tenders, taxes, discounts, voids and top items', () => {
    const bread = guid(10);
    const milk = guid(11);
    const sale = (
      net: number,
      tax: number,
      discount: number,
      manual: number,
      payments: [string, number][],
      items: [string, number, number][],
      extra: Partial<ShiftReceiptFacts> = {},
    ): ShiftReceiptFacts => ({
      kind: 'Sale',
      gross: net + discount,
      discount,
      manualDiscount: manual,
      net,
      tax,
      total: net + tax,
      payments: payments.map(([methodKey, amount]) => ({ methodKey, amount })),
      taxes: [{ code: 'VAT14', rate: 14, baseAmount: net, taxAmount: tax }],
      items: items.map(([itemId, baseQuantity, netAmount]) => ({ itemId, baseQuantity, netAmount })),
      ...extra,
    });

    const receipts: ShiftReceiptFacts[] = [
      sale(100, 14, 0, 0, [['cash', 114]], [[bread, 10, 100]]),
      sale(200, 28, 10, 10, [['card', 228]], [[milk, 4, 200]], { overridden: true, flags: ['discountAboveLimit', 'overridden'] }),
      sale(100, 14, 0, 0, [['cash', 50], ['card', 64]], [[bread, 10, 100]], { voidedLines: 2, voidedAmount: 22.8, flags: ['negativeStock'] }),
      {
        kind: 'Return', gross: 50, discount: 0, manualDiscount: 0, net: 50, tax: 7, total: 57, payments: [{ methodKey: 'cash', amount: 57 }],
        taxes: [{ code: 'VAT14', rate: 14, baseAmount: 50, taxAmount: 7 }], items: [{ itemId: bread, baseQuantity: 5, netAmount: 50 }],
      },
    ];
    const t = summarizeShift(
      500,
      [{ methodKey: 'cash', kind: 'Cash', nameAr: 'نقدي', nameEn: 'Cash' }, { methodKey: 'card', kind: 'Card', nameAr: 'بطاقة', nameEn: 'Card' }],
      receipts,
      [{ direction: 'In', amount: 100 }, { direction: 'Out', amount: 30 }],
      [{ methodKey: 'cash', counted: 672 }],
      1,
      11.4,
    );

    expect([t.sales, t.returns]).toEqual([3, 1]);
    expect([t.grossSales, t.discounts, t.manualDiscounts, t.netSales, t.salesTax, t.salesTotal]).toEqual([410, 10, 10, 400, 56, 456]);
    expect([t.returnsNet, t.returnsTax, t.returnsTotal, t.netTotal]).toEqual([50, 7, 57, 399]);
    expect([t.cashIn, t.cashOut]).toEqual([100, 30]);
    const cash = t.methods.find((m) => m.methodKey === 'cash');
    expect([cash?.float, cash?.sales, cash?.refunds, cash?.expected, cash?.counted, cash?.variance]).toEqual([500, 164, 57, 677, 672, -5]);
    const card = t.methods.find((m) => m.methodKey === 'card');
    expect([card?.sales, card?.expected, card?.variance]).toEqual([292, 292, null]);
    expect(t.cashVariance).toBe(-5);
    expect(t.taxes).toEqual([{ code: 'VAT14', rate: 14, salesBase: 400, salesTax: 56, returnsBase: 50, returnsTax: 7, netTax: 49 }]);
    expect(t.topItems.map((i) => [i.itemId, i.quantity, i.netAmount])).toEqual([[milk, 4, 200], [bread, 15, 150]]);
    expect([t.overrides, t.voidedLines, t.voidedLinesAmount, t.voidedReceipts, t.voidedReceiptsAmount]).toEqual([1, 2, 22.8, 1, 11.4]);
    expect(t.flags['negativeStock']).toBe(1);
    expect(t.flags['overridden']).toBe(1);
  });

  it('expects the float of an empty shift, and still counts a tender the terminal lost', () => {
    const t = summarizeShift(
      250,
      [{ methodKey: 'cash', kind: 'Cash' }],
      [{ kind: 'Sale', gross: 10, discount: 0, manualDiscount: 0, net: 10, tax: 0, total: 10, payments: [{ methodKey: 'voucher', amount: 10 }], taxes: [], items: [] }],
      [],
      [{ methodKey: 'cash', counted: 250 }],
    );
    expect([t.methods[0].expected, t.methods[0].variance]).toEqual([250, 0]);
    expect(t.methods.find((m) => m.methodKey === 'voucher')?.sales).toBe(10);
    expect(t.methods.find((m) => m.methodKey === 'voucher')?.kind).toBe('Other');
  });
});
