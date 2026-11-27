import { describe, expect, it } from 'vitest';
import type { ReturnableReceiptDto } from '../../../../core/api/api-pos.types';
import { priceSale } from '../engine/sale-pricing';
import { settleDrafts } from '../payment/tender';
import { receiptFacts, saleRecord } from '../receipt/receipt-record';
import { ITEMS, LOOKUPS, METHODS, T, TAXES, pricingContext } from '../sale/sale-testing';
import { defaultRefunds, itemTaxRates, localSource, pickedLines, returnCalculation, serverSource, withReturned } from './return-rules';

function sold() {
  const priced = priceSale(pricingContext(), [{ itemId: T.a, quantity: 2 }, { itemId: T.b, quantity: 1, discountPercent: 10 }]);
  const drafts = [
    { key: 'k', methodKey: 'card', kind: 'Card' as const, amount: 100, reference: '4242' },
    { key: 'c', methodKey: 'cash', kind: 'Cash' as const, amount: 200, reference: null },
  ];
  return saleRecord({
    id: 'sale-1', number: 'T01-02-000124', sequence: 124, shift: { id: 'shift-1', number: 'T01-02-S0008' }, date: '2026-11-20', createdAt: '2026-11-20T08:00:00Z',
    offline: true, cashier: { id: 'user-1', name: 'Sara' }, currency: 'EGP', priced, lookups: LOOKUPS, settled: settleDrafts(priced.total, drafts, true),
    tenders: drafts.map((d) => ({ methodKey: d.methodKey, amount: d.amount, reference: d.reference })), methods: METHODS, documentDiscountPercent: null,
    customer: null, buyer: null, override: null, voidedLines: 1, voidedAmount: 57, eReceipt: { json: '{}', uuid: 'b'.repeat(64), qr: 'qr', issuedAt: '2026-11-20T06:00:00Z' },
    previousUuid: '',
  });
}

describe("the till's receipt copy", () => {
  it('keeps each line with its posting net and taxes, the tenders with the change, and the e-receipt', () => {
    const record = sold();
    expect(record.lines.map((l) => [l.lineNo, l.code, l.quantity, l.unitPrice, l.discountPercent, l.postingNet, l.tax, l.total])).toEqual([
      [1, 'RICE', 2, 114, null, 200, 28, 228],
      [2, 'OIL', 1, 57, 10, 45, 6.3, 51.3],
    ]);
    expect(record.totals).toMatchObject({ total: 279.3, tax: 34.3, tendered: 300, paid: 279.3, change: 20.7, balance: 0 });
    expect(record.tenders.map((t) => [t.methodKey, t.tendered, t.applied, t.reference])).toEqual([['card', 100, 100, '4242'], ['cash', 200, 179.3, null]]);
    expect(record.taxes).toEqual([{ code: 'VAT14', nameAr: 'ضريبة القيمة المضافة', nameEn: 'VAT', rate: 14, base: 245, amount: 34.3, authorityTaxType: 'T1' }]);
    expect(record.eReceipt).toEqual({ uuid: 'b'.repeat(64), qr: 'qr', issuedAt: '2026-11-20T06:00:00Z', previousUuid: '' });
    const facts = receiptFacts(record);
    expect(facts.payments).toEqual([{ methodKey: 'card', amount: 100 }, { methodKey: 'cash', amount: 179.3 }]);
    expect(facts.flags).toEqual(['offline']);
    expect(facts.voidedLines).toBe(1);
  });
});

describe('a return linked to its receipt', () => {
  it("credits a line of this till's sale at its posting net per unit with its taxes, within what is left", () => {
    const record = sold();
    const source = localSource(record);
    expect(source.lines.map((l) => [l.lineNo, l.remaining, l.postingNet])).toEqual([[1, 2, 200], [2, 1, 45]]);
    expect(pickedLines(source, { 1: 3 }).error).toBe('exceeds');
    expect(pickedLines(source, { 1: 0 }).error).toBe('nothing');
    const picks = pickedLines(source, { 1: 1, 2: 1 });
    expect(picks).toEqual({ lines: [{ lineNo: 1, quantity: 1 }, { lineNo: 2, quantity: 1 }], error: null });

    const calc = returnCalculation(TAXES.rules, source, picks.lines);
    expect(calc.lines.map((l) => [l.unitPrice, l.net, l.taxTotal, l.payable])).toEqual([[100, 100, 14, 114], [45, 45, 6.3, 51.3]]);
    expect(calc.payable).toBe(165.3);

    const after = localSource(withReturned(record, [{ lineNo: 1, quantity: 1 }]));
    expect(after.lines[0].remaining).toBe(1);
    expect(after.uuid).toBe('b'.repeat(64));
  });

  it('refunds to the cash first, then the sale’s card, the rest in cash', () => {
    const source = localSource(sold());
    expect(defaultRefunds(source, 114, METHODS)).toEqual([{ methodKey: 'cash', amount: 114, reference: null }]);
    expect(defaultRefunds(source, 250, METHODS)).toEqual([
      { methodKey: 'cash', amount: 179.3, reference: null },
      { methodKey: 'card', amount: 70.7, reference: null },
    ]);
    expect(defaultRefunds({ ...source, tenders: [] }, 20, METHODS)).toEqual([{ methodKey: 'cash', amount: 20, reference: null }]);
  });

  it("takes what is left from the server, and the posting net from the till's copy or else the server's line", () => {
    const record = sold();
    const answer = {
      receipt: {
        id: 'srv-1', number: 'T01-02-000124', deviceNumber: null, date: '2026-11-20', customerId: null, eReceipt: null,
        payments: [{ methodKey: 'cash', kind: 'Cash', treasuryAccountId: 'box', tendered: 300, amount: 279.3, reference: null }],
        lines: [
          { lineNo: 1, itemId: T.a, itemCode: 'RICE', itemNameAr: 'أرز', itemNameEn: 'Rice', unitId: T.pcs, net: 200, isFree: false },
          { lineNo: 2, itemId: T.b, itemCode: 'OIL', itemNameAr: 'زيت', itemNameEn: 'Oil', unitId: T.pcs, net: 45, isFree: false },
        ],
      },
      lines: [
        { lineId: 'l1', lineNo: 1, itemId: T.a, quantity: 2, returned: 2, remaining: 0, unitTotal: 114 },
        { lineId: 'l2', lineNo: 2, itemId: T.b, quantity: 1, returned: 0, remaining: 1, unitTotal: 51.3 },
      ],
    } as unknown as ReturnableReceiptDto;
    const rates = (id: string) => itemTaxRates(TAXES, ITEMS.find((i) => i.id === id) ?? null);
    const other = serverSource(answer, rates);
    expect(other).toMatchObject({ receiptId: 'srv-1', local: false, online: true, uuid: null });
    expect(other.lines.map((l) => [l.remaining, l.postingNet, l.taxes.map((t) => t.rate)])).toEqual([[0, 200, [14]], [1, 45, [14]]]);
    const mine = serverSource(answer, rates, record);
    expect(mine.local).toBe(true);
    expect(mine.uuid).toBe('b'.repeat(64));
    expect(mine.issuedAt).toBe('2026-11-20T06:00:00Z');
  });
});
