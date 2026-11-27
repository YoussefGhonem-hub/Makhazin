import type { BillDto, HoldRow, OpenOrderRow, OrderDto, RfqComparisonDto } from '../../core/api/api-purchasing.types';
import { linesFromExceptions } from './debit-notes/debit-note-lines';
import { openOrderLines } from './orders/order-dialogs';
import { orderProgress, orderState } from './orders/order-state';
import { attentionItems } from './purchasing-home';
import { PU_LINKS, PU_TYPES } from './purchasing.access';
import { applyScan, lotsMatch, splitSerials } from './receipts/receipt-lots';
import { openLines } from './requests/request-copy-dialog';
import { replyBody } from './rfqs/rfq-reply-dialog';
import { awardLines, defaultChoices, normaliseWeights, ordersOf, rankedQuotes } from './rfqs/rfq-compare';
import { purchaseTaxRequest, purchaseTotals } from './shared/pu-taxes';
import { validPeriod } from './vendors/vendor-price-dialog';
import { ratingScore, ratingTone } from './vendors/vendor-rating';

const quote = (vendorId: string, rank: number, score: number, expired = false) => ({ quoteId: `${vendorId}-${rank}`, vendorId, rank, score, expired }) as RfqComparisonDto['lines'][number]['quotes'][number];

describe('purchasing: the pay link', () => {
  it("opens the treasury payment voucher for the bill's open item (source type pu.bill)", () => {
    expect(PU_LINKS.payBill('p3', 'b1')).toEqual({ url: '/treasury/payments/new', queryParams: { partner: 'p3', sourceType: 'pu.bill', sourceId: 'b1' } });
    expect(PU_TYPES.bill.key).toBe('pu.bill');
    expect(PU_TYPES.receipt.approval).toBe(false);
  });
});

describe('purchasing: RFQ comparison', () => {
  const comparison = {
    lines: [
      { lineId: 'l1', remaining: 10, quotes: [quote('v2', 2, 0.8), quote('v1', 1, 0.95, true), quote('v3', 3, 0.7)] },
      { lineId: 'l2', remaining: 0, quotes: [quote('v1', 1, 0.9)] },
      { lineId: 'l3', remaining: 5, quotes: [] },
    ],
  } as unknown as RfqComparisonDto;

  it('normalises the weights to shares of their sum', () => {
    expect(normaliseWeights(60, 25, 15)).toEqual({ price: 0.6, lead: 0.25, terms: 0.15 });
    expect(normaliseWeights(2, 1, 1)).toEqual({ price: 0.5, lead: 0.25, terms: 0.25 });
    expect(normaliseWeights(0, 0, 0)).toEqual({ price: 0, lead: 0, terms: 0 });
  });

  it('ranks quotes best first, expired ones last', () => {
    expect(rankedQuotes(comparison.lines[0]).map((q) => q.vendorId)).toEqual(['v2', 'v3', 'v1']);
  });

  it('chooses the best valid vendor of each open line, and awards one order per vendor', () => {
    const choices = defaultChoices(comparison);
    expect(choices).toEqual({ l1: 'v2' });
    const lines = awardLines(comparison, { ...choices, l3: 'v3', l2: 'v1' });
    expect(lines).toEqual([
      { rfqLineId: 'l1', vendorId: 'v2', quantity: null },
      { rfqLineId: 'l3', vendorId: 'v3', quantity: null },
    ]);
    expect(ordersOf(lines)).toBe(2);
  });

  it("sends a vendor's reply with priced lines only, or a decline", () => {
    const value = {
      currencyCode: 'USD',
      paymentDays: 30,
      leadTimeDays: 7,
      validUntil: '2026-12-31',
      notes: '  ',
      declined: false,
      quotes: [
        { rfqLineId: 'l1', unitPrice: 12.5, leadTimeDays: 5, minQuantity: null },
        { rfqLineId: 'l2', unitPrice: null, leadTimeDays: null, minQuantity: null },
      ],
    };
    expect(replyBody(value)).toEqual({
      currencyCode: 'USD',
      paymentDays: 30,
      leadTimeDays: 7,
      validUntil: '2026-12-31',
      notes: null,
      declined: false,
      quotes: [{ rfqLineId: 'l1', unitPrice: 12.5, leadTimeDays: 5, minQuantity: null, validUntil: '2026-12-31' }],
    });
    expect(replyBody({ ...value, declined: true }).quotes).toEqual([]);
  });
});

describe('purchasing: orders', () => {
  const line = (remaining: number, isLate = false) => ({ id: `l${remaining}`, progress: { ordered: 10, received: 10 - remaining, billed: 0, remaining, isLate } });

  it('tells open, late and complete orders apart', () => {
    expect(orderState(null)).toBeNull();
    expect(orderState({ status: 'Draft', isOpen: false, lines: [] } as unknown as OrderDto)).toBeNull();
    expect(orderState({ status: 'Posted', isOpen: true, lines: [line(4)] } as unknown as OrderDto)).toBe('open');
    expect(orderState({ status: 'Posted', isOpen: true, lines: [line(4, true)] } as unknown as OrderDto)).toBe('late');
    expect(orderState({ status: 'Posted', isOpen: false, lines: [line(0)] } as unknown as OrderDto)).toBe('complete');
  });

  it('sums the progress and keeps the open lines for "close the rest"', () => {
    const order = { lines: [line(4), line(0)] } as unknown as OrderDto;
    expect(orderProgress(order)).toEqual({ ordered: 20, received: 16, billed: 0, remaining: 4 });
    expect(openOrderLines(order).map((l) => l.id)).toEqual(['l4']);
  });

  it('copies only the request lines that remain', () => {
    expect(openLines([{ remaining: 0 }, { remaining: 3 }] as never).length).toBe(1);
  });
});

describe('purchasing: receiving', () => {
  it('checks that the batches add up to the quantity', () => {
    expect(lotsMatch(10, [])).toBe(true);
    expect(lotsMatch(10, [{ quantity: 6 }, { quantity: 4 }])).toBe(true);
    expect(lotsMatch(10, [{ quantity: 6 }])).toBe(false);
  });

  it('splits serial numbers typed in one box', () => {
    expect(splitSerials('SN1\nSN2, SN3;; SN2\n')).toEqual(['SN1', 'SN2', 'SN3']);
  });

  it('applies a scan: the quantity, the batch, a serial once', () => {
    expect(applyScan(2, [], { quantity: 1, batchNumber: null, expiryDate: null, serialNumber: null })).toEqual({ quantity: 3, lots: [] });
    const batch = applyScan(0, [], { quantity: 2, batchNumber: 'B1', expiryDate: '2027-06-30', serialNumber: null });
    expect(batch).toEqual({ quantity: 2, lots: [{ quantity: 2, batchNumber: 'B1', expiryDate: '2027-06-30', serialNumbers: null }] });
    expect(applyScan(2, batch!.lots, { quantity: 1, batchNumber: 'B1', expiryDate: null, serialNumber: null })?.lots[0].quantity).toBe(3);
    const serial = applyScan(0, [], { quantity: 1, batchNumber: null, expiryDate: null, serialNumber: 'SN-1' });
    expect(serial?.lots[0]).toEqual({ quantity: 1, batchNumber: null, expiryDate: null, serialNumbers: ['SN-1'] });
    expect(applyScan(1, serial!.lots, { quantity: 1, batchNumber: null, expiryDate: null, serialNumber: 'SN-1' })).toBeNull();
    expect(applyScan(1, serial!.lots, { quantity: 1, batchNumber: null, expiryDate: null, serialNumber: 'SN-2' })?.lots[0].serialNumbers).toEqual(['SN-1', 'SN-2']);
  });
});

describe('purchasing: taxes and totals', () => {
  it('asks the tax engine for input tax only once there is something priced', () => {
    expect(purchaseTaxRequest({ companyId: null, date: '2026-11-22' }, [{ quantity: 1, unitPrice: 10 }])).toBeNull();
    expect(purchaseTaxRequest({ companyId: 'c1', date: '2026-11-22' }, [{ quantity: 0, unitPrice: 10 }])).toBeNull();
    const request = purchaseTaxRequest({ companyId: 'c1', date: '2026-11-22', currencyCode: 'USD', vendorId: 'p4', pricesIncludeTax: true }, [
      { quantity: 2, unitPrice: 10, taxCodeIds: ['tx1'] },
      { quantity: null, unitPrice: 5 },
    ]);
    expect(request).toMatchObject({ companyId: 'c1', direction: 'Input', currencyCode: 'USD', partnerId: 'p4', pricesIncludeTax: true, applyWithholding: true });
    expect(request?.lines).toEqual([{ key: '0', quantity: 2, unitPrice: 10, discountPercent: null, taxCodeIds: ['tx1'], taxCategoryId: null, withholdingTaxCodeId: null, noWithholding: false }]);
  });

  it("falls back to the lines' net and the saved taxes", () => {
    const labels = { tax: 'Taxes', withholding: 'Withheld' };
    const name = () => '';
    expect(purchaseTotals(null, [{ quantity: 2, unitPrice: 100, discountPercent: 10 }], { taxTotal: 25.2, withholdingTotal: 1.8 }, labels, { name })).toEqual({
      subtotal: 200,
      discount: 20,
      taxes: [
        { code: 'TAX', label: 'Taxes', amount: 25.2 },
        { code: 'WHT', label: 'Withheld', amount: 1.8, withholding: true },
      ],
      total: 205.2,
    });
    expect(purchaseTotals(null, [{ quantity: 1, unitPrice: 10 }], null, labels, { name }).taxes).toEqual([]);
  });
});

describe('purchasing: holds and debit notes', () => {
  const bill = {
    lines: [
      { id: 'bl1', description: 'Rice', quantity: 10, unitPrice: 46, taxCodeIds: ['tx1'] },
      { id: 'bl2', description: 'Oil', quantity: 12, unitPrice: 90, taxCodeIds: null },
    ],
    exceptions: [
      { billLineId: 'bl1', kind: 'Price', expected: 40, actual: 46 },
      { billLineId: 'bl2', kind: 'Quantity', expected: 10, actual: 12 },
    ],
  } as unknown as BillDto;

  it('suggests the debit note that resolves the exceptions', () => {
    expect(linesFromExceptions(bill)).toEqual([
      { kind: 'PriceDifference', billLineId: 'bl1', description: 'Rice', quantity: 10, unitPrice: 6, taxCodeIds: ['tx1'] },
      { kind: 'PriceDifference', billLineId: 'bl2', description: 'Oil', quantity: 2, unitPrice: 90, taxCodeIds: [] },
    ]);
  });

  it('lists held bills first, then late orders by days late, one line per order', () => {
    const late = [
      { orderId: 'o1', number: 'PO-1', vendorName: 'Nile Oils', itemId: 'i1', description: null, daysLate: 3 },
      { orderId: 'o1', number: 'PO-1', vendorName: 'Nile Oils', itemId: 'i2', description: null, daysLate: 9 },
      { orderId: 'o2', number: 'PO-2', vendorName: 'Arab Packaging', itemId: null, description: 'Cartons', daysLate: 5 },
      { orderId: 'o3', number: 'PO-3', vendorName: 'X', itemId: null, description: null, daysLate: 0 },
    ] as unknown as OpenOrderRow[];
    const holds = [{ billId: 'b1', number: 'BILL-1', vendorName: 'Nile Oils', reason: 'Price', status: 'Active', placedAt: '2026-11-20T10:00:00Z' }] as unknown as HoldRow[];
    const items = attentionItems(late, holds, (id) => `item ${id}`);
    expect(items.map((i) => [i.kind, i.number, i.days ?? null, i.item ?? null])).toEqual([
      ['hold', 'BILL-1', null, null],
      ['late', 'PO-1', 9, 'item i2'],
      ['late', 'PO-2', 5, 'Cartons'],
    ]);
    expect(items[0].route).toEqual(['/purchasing/bills', 'b1']);
    expect(attentionItems(late, holds, String, 2).length).toBe(2);
  });
});

describe('purchasing: vendor data', () => {
  it('grades and explains the vendor score', () => {
    expect(ratingScore(90, 2, 1)).toBe(94.2);
    expect(ratingScore(100, 0, -5)).toBe(100);
    expect(ratingTone(94.2)).toBe('success');
    expect(ratingTone(70)).toBe('warning');
    expect(ratingTone(40)).toBe('danger');
  });

  it('refuses a validity that ends before it starts', () => {
    expect(validPeriod('2026-01-01', '2026-12-31')).toBe(true);
    expect(validPeriod(null, '2026-12-31')).toBe(true);
    expect(validPeriod('2026-12-31', '2026-01-01')).toBe(false);
  });
});
