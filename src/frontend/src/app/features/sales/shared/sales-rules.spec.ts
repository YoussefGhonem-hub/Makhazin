import type { SalesDocumentDto, SalesLineDto } from '../../../core/api/api-sales.types';
import { applyScan } from '../deliveries/scan-lines';
import { seesJournal } from './sales-journal';
import {
  addDays,
  afterRules,
  collectLink,
  creditRefusal,
  creditTone,
  daysBetween,
  documentExceptions,
  effectiveUnitPrice,
  isBelowMinimum,
  lineDeliveryState,
  manualPercent,
  netUnitPrice,
  orderDeliveryState,
  pricedLineAmounts,
  priceSourceKey,
  quotationState,
} from './sales-rules';

const progress = (ordered: number, delivered: number, closed = 0) => ({
  lineId: 'l',
  lineNo: 1,
  ordered,
  delivered,
  invoiced: 0,
  closed,
  remainingToDeliver: Math.max(0, ordered - delivered - closed),
  remainingToInvoice: 0,
  reserved: 0,
  isLate: false,
});

describe('sales line arithmetic (ADR 0014 §4, SalesLineMath)', () => {
  it('takes the rule discounts off the list price: the percent first, then the amount per unit, never below zero', () => {
    expect(afterRules({ quantity: 1, unitPrice: 20, ruleDiscountPercent: 10, ruleDiscountAmount: 0.5 })).toBe(17.5);
    expect(afterRules({ quantity: 1, unitPrice: 2, ruleDiscountAmount: 5 })).toBe(0);
    // A free line of a quantity deal is worth nothing.
    expect(afterRules({ quantity: 1, unitPrice: 20, isFree: true })).toBe(0);
  });

  it('applies the manual line discount after the rules, and the document discount for the minimum-price check', () => {
    expect(netUnitPrice({ quantity: 1, unitPrice: 20, ruleDiscountPercent: 10, discountPercent: 5 })).toBe(17.1);
    expect(effectiveUnitPrice({ quantity: 1, unitPrice: 20, ruleDiscountPercent: 10, discountPercent: 5 }, 10)).toBe(15.39);
  });

  it('gives the line gross, its discount (rules and manual) and its net, in the currency decimals', () => {
    expect(pricedLineAmounts({ quantity: 3, unitPrice: 19.99, ruleDiscountPercent: 10, discountPercent: 0 })).toEqual({ gross: 59.97, discount: 6, net: 53.97 });
    expect(pricedLineAmounts({ quantity: 2, unitPrice: 1.2345, discountPercent: 0 }, 3)).toEqual({ gross: 2.469, discount: 0, net: 2.469 });
    expect(pricedLineAmounts({ quantity: null, unitPrice: 10 })).toEqual({ gross: 0, discount: 0, net: 0 });
  });

  it('flags a line below the item minimum price, the document discount included; free lines never', () => {
    const line = { quantity: 1, unitPrice: 20, minimumPrice: 15, discountPercent: 20 };
    expect(isBelowMinimum(line, null)).toBe(false); // 16 ≥ 15
    expect(isBelowMinimum(line, 10)).toBe(true); // 14.4 < 15
    expect(isBelowMinimum({ ...line, isFree: true }, 50)).toBe(false);
    expect(isBelowMinimum({ ...line, minimumPrice: null }, 90)).toBe(false);
  });

  it('combines the manual line and document discounts as the role limit sees them', () => {
    expect(manualPercent(10, 10)).toBe(19);
    expect(manualPercent(null, 5)).toBe(5);
    expect(manualPercent(150, 0)).toBe(100);
  });

  it('names where a price came from', () => {
    expect(priceSourceKey('DefaultPriceList')).toBe('sales.priceSource.DefaultPriceList');
    expect(priceSourceKey(null)).toBe('sales.priceSource.None');
  });
});

describe('exceptions and credit', () => {
  const doc = (over: Partial<SalesDocumentDto>) =>
    ({
      creditStatus: 'Ok',
      belowMinimum: false,
      discountAboveLimit: false,
      maxManualDiscountPercent: 0,
      creditExposureBase: null,
      creditLimitBase: null,
      creditOverdueDays: 0,
      lines: [] as SalesLineDto[],
      ...over,
    }) as SalesDocumentDto;

  it('lists the credit excess, the lines below the minimum and a discount above the role limit', () => {
    const lines = [{ belowMinimum: true }, { belowMinimum: false }, { belowMinimum: true }] as SalesLineDto[];
    const found = documentExceptions(doc({ creditStatus: 'ApprovalRequired', creditExposureBase: 12_000, creditLimitBase: 10_000, creditOverdueDays: 40, belowMinimum: true, discountAboveLimit: true, maxManualDiscountPercent: 12.5, lines }));
    expect(found.map((e) => e.kind)).toEqual(['credit', 'belowMinimum', 'discount']);
    expect(found[0].params).toEqual({ exposure: 12_000, limit: 10_000, days: 40 });
    expect(found[1].params).toEqual({ count: 2 });
    expect(found[2].params).toEqual({ percent: 12.5 });
  });

  it('records an override as such and finds nothing on an ordinary document', () => {
    expect(documentExceptions(doc({ creditStatus: 'Overridden' })).map((e) => e.kind)).toEqual(['creditOverridden']);
    expect(documentExceptions(doc({}))).toEqual([]);
    expect(creditTone('ApprovalRequired')).toBe('warning');
    expect(creditTone('NotChecked')).toBeNull();
  });

  it('reads the figures of a refused credit check', () => {
    expect(creditRefusal({ exposure: 1200, limit: 1000, available: -200, days: 45 })).toEqual({ exposure: 1200, limit: 1000, available: -200, days: 45, maxDays: null });
    expect(creditRefusal({ exposureBase: 5, limitBase: 4, availableBase: -1, oldestOverdueDays: 3, maxOverdueDays: 2 })).toEqual({ exposure: 5, limit: 4, available: -1, days: 3, maxDays: 2 });
    expect(creditRefusal(null).exposure).toBeNull();
  });
});

describe('orders, quotations and collecting', () => {
  it('tells a line delivered in full, in part, not at all, or closed short', () => {
    expect(lineDeliveryState(progress(10, 0))).toBe('none');
    expect(lineDeliveryState(progress(10, 4))).toBe('partial');
    expect(lineDeliveryState(progress(10, 10))).toBe('full');
    expect(lineDeliveryState(progress(10, 4, 6))).toBe('closed');
    expect(lineDeliveryState(null)).toBe('none');
  });

  it('gives the order the state of its stock lines (services do not count)', () => {
    expect(orderDeliveryState([{ isStock: true, progress: progress(10, 10) }, { isStock: true, progress: progress(5, 0) }])).toBe('partial');
    expect(orderDeliveryState([{ isStock: true, progress: progress(10, 10) }, { isStock: false, progress: progress(1, 0) }])).toBe('full');
    expect(orderDeliveryState([{ isStock: true, progress: progress(10, 2, 8) }])).toBe('closed');
    expect(orderDeliveryState([])).toBe('none');
  });

  it('knows a quotation expired, about to, answered or replaced', () => {
    const q = (over: Partial<SalesDocumentDto>) => ({ status: 'Posted', validUntil: '2026-12-31', response: null, ...over }) as SalesDocumentDto;
    expect(quotationState(q({}), '2026-11-27')).toBe('open');
    expect(quotationState(q({ validUntil: '2026-11-29' }), '2026-11-27')).toBe('expiring');
    expect(quotationState(q({ validUntil: '2026-11-20' }), '2026-11-27')).toBe('expired');
    expect(quotationState(q({ response: { accepted: true } as SalesDocumentDto['response'] }), '2026-11-27')).toBe('accepted');
    expect(quotationState(q({ status: 'Cancelled' }), '2026-11-27')).toBe('superseded');
    expect(quotationState(q({ status: 'Draft' }), '2026-11-27')).toBe('draft');
  });

  it('counts days across months and years', () => {
    expect(daysBetween('2026-11-27', '2026-12-04')).toBe(7);
    expect(addDays('2026-12-25', 14)).toBe('2027-01-08');
  });

  it('collects a posted customer invoice through the receipt voucher, its ledger source type being the invoice type', () => {
    const invoice = { id: 'inv1', typeKey: 'sa.invoice', status: 'Posted', customerId: 'p1', remainingAmount: 120 } as SalesDocumentDto;
    expect(collectLink(invoice)).toEqual({ url: '/treasury/receipts/new', queryParams: { partner: 'p1', sourceType: 'sa.invoice', sourceId: 'inv1' } });
    expect(collectLink({ ...invoice, typeKey: 'sa.posSale' })?.queryParams.sourceType).toBe('sa.posSale');
    // Nothing to collect: a draft, a walk-in sale, a settled invoice.
    expect(collectLink({ ...invoice, status: 'Draft' })).toBeNull();
    expect(collectLink({ ...invoice, customerId: null })).toBeNull();
    expect(collectLink({ ...invoice, remainingAmount: 0 })).toBeNull();
  });
});

describe('scanning a delivery', () => {
  const rows = [
    { orderLineId: 'a', itemId: 'i1', unitId: 'u-pcs', quantity: 2 },
    { orderLineId: 'b', itemId: 'i1', unitId: 'u-ctn10', quantity: 0 },
    { orderLineId: 'c', itemId: 'i4', unitId: 'u-kg', quantity: 0 },
  ];
  const left: Record<string, number> = { a: 3, b: 5, c: 10 };
  const remaining = (id: string) => left[id] ?? null;

  it('adds one to the line of the scanned item in the code unit', () => {
    expect(applyScan(rows, { itemId: 'i1', unitId: 'u-ctn10', quantity: null }, remaining)).toEqual({ index: 1, quantity: 1, capped: false });
    expect(applyScan(rows, { itemId: 'i1', unitId: 'u-pcs', quantity: null }, remaining)).toEqual({ index: 0, quantity: 3, capped: false });
  });

  it('takes a scale label weight, and stops at what remains of the order line', () => {
    expect(applyScan(rows, { itemId: 'i4', unitId: 'u-kg', quantity: 1.25 }, remaining)).toEqual({ index: 2, quantity: 1.25, capped: false });
    const full = [{ ...rows[0], quantity: 3 }];
    expect(applyScan(full, { itemId: 'i1', unitId: 'u-pcs', quantity: null }, remaining)).toEqual({ index: 0, quantity: 3, capped: true });
  });

  it('finds no line for an unknown code or an item not on the delivery', () => {
    expect(applyScan(rows, null, remaining).index).toBeNull();
    expect(applyScan(rows, { itemId: 'i9', unitId: 'u-pcs', quantity: null }, remaining).index).toBeNull();
  });
});

describe('the journal of a sales document', () => {
  it('shows only to who reads the ledger and may see costs (an entry total is the cost of goods)', () => {
    const can = (...granted: string[]) => (p: string) => granted.includes(p);
    expect(seesJournal(can('gl.reports.view', 'sensitive.viewCost'))).toBe(true);
    expect(seesJournal(can('gl.reports.view'))).toBe(false);
    expect(seesJournal(can('sensitive.viewCost'))).toBe(false);
  });
});
