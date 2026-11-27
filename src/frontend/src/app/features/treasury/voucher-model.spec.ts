import type { PartnerItemInfo } from '../../core/api/api-partners.types';
import type { VoucherLineDto } from '../../core/api/api-treasury.types';
import {
  advanceAllowed,
  allocateOldest,
  allocationChoices,
  chequeCounterpartOk,
  chequeForm,
  counterpartsOf,
  lineFigures,
  lineFromDto,
  limitExceeded,
  methodsFor,
  needsAccountAmount,
  prefillFromSource,
  saveCheque,
  saveLine,
  splitAdvance,
  sumAmounts,
  taxByKey,
  voucherLineForm,
} from './voucher-model';

const dto = (extra: Partial<VoucherLineDto>): VoucherLineDto => ({
  id: 'l1',
  lineNo: 1,
  kind: 'Partner',
  partnerId: 'p1',
  role: 'Customer',
  entryKind: 'Payment',
  autoApply: false,
  accountId: null,
  expenseCategoryId: null,
  custodianId: null,
  costCenterId: null,
  amount: 1100,
  taxAmount: 0,
  total: 1100,
  description: null,
  allocations: [],
  taxCodeId: null,
  ...extra,
});

describe('voucher lines', () => {
  it('offer the counterparts and settlements of each voucher type', () => {
    expect(counterpartsOf('expenses')).toEqual(['Expense']);
    expect(counterpartsOf('receipts')[0]).toBe('Customer');
    expect(counterpartsOf('payments')[0]).toBe('Vendor');
    expect(advanceAllowed('receipts', 'Customer')).toBe(true);
    expect(advanceAllowed('receipts', 'Vendor')).toBe(false);
    expect(advanceAllowed('payments', 'Vendor')).toBe(true);
    expect(advanceAllowed('expenses', 'Expense')).toBe(false);
  });

  it('read how a saved partner line settles', () => {
    expect(lineFromDto(dto({ autoApply: true })).settlement).toEqual({ mode: 'oldest', allocations: [] });
    expect(lineFromDto(dto({ entryKind: 'Advance' })).settlement.mode).toBe('advance');
    expect(lineFromDto(dto({})).settlement.mode).toBe('none');
    const manual = lineFromDto(dto({ allocations: [{ entryId: 'e1', amount: 800 }], allocationDetails: [{ entryId: 'e1', number: 'INV-A', amount: 800 }] }));
    expect(manual.settlement).toEqual({ mode: 'manual', allocations: [{ entryId: 'e1', number: 'INV-A', amount: 800 }] });
    expect(manual.kind).toBe('Customer');
    expect(manual.counterpartId).toBe('p1');
  });

  it('are sent with only what their kind needs', () => {
    const partner = saveLine(voucherLineForm('Customer', { counterpartId: 'p1', amount: 500, settlement: { mode: 'manual', allocations: [{ entryId: 'e1', number: 'INV-A', amount: 500 }, { entryId: 'e2', number: null, amount: 0 }] } }).getRawValue());
    expect(partner).toEqual({ kind: 'Partner', amount: 500, description: null, partnerId: 'p1', role: 'Customer', isAdvance: false, autoApply: false, amountIncludesTax: false, allocations: [{ entryId: 'e1', amount: 500 }] });

    const advance = saveLine(voucherLineForm('Vendor', { counterpartId: 'p3', amount: 200, settlement: { mode: 'advance', allocations: [] } }).getRawValue());
    expect(advance).toMatchObject({ role: 'Vendor', isAdvance: true, autoApply: false, allocations: null });

    const expense = saveLine(voucherLineForm('Expense', { counterpartId: 'c1', amount: 114, taxCodeId: 'tx1', includesTax: true, costCenterId: 'cc1', description: ' كهرباء ' }).getRawValue());
    expect(expense).toEqual({ kind: 'Expense', amount: 114, description: 'كهرباء', isAdvance: false, autoApply: false, expenseCategoryId: 'c1', costCenterId: 'cc1', taxCodeId: 'tx1', taxAmount: null, amountIncludesTax: true });

    const custody = saveLine(voucherLineForm('Custody', { counterpartId: 'k1', amount: 2000, taxCodeId: 'tx1' }).getRawValue());
    expect(custody).toEqual({ kind: 'Custody', amount: 2000, description: null, isAdvance: false, autoApply: false, amountIncludesTax: false, custodianId: 'k1' });
  });

  it('a new customer or vendor line settles the oldest documents; others settle nothing', () => {
    expect(voucherLineForm('Customer').controls.settlement.value.mode).toBe('oldest');
    expect(voucherLineForm('Account').controls.settlement.value.mode).toBe('none');
  });
});

describe('voucher amounts', () => {
  it('add the tax, or take it out of an inclusive amount', () => {
    expect(lineFigures({ amount: 100, taxCodeId: 'tx1', taxAmount: null, includesTax: false }, 14, 2)).toEqual({ net: 100, tax: 14, total: 114 });
    expect(lineFigures({ amount: 114, taxCodeId: 'tx1', taxAmount: null, includesTax: true }, 14, 2)).toEqual({ net: 100, tax: 14, total: 114 });
    expect(lineFigures({ amount: 100, taxCodeId: 'tx1', taxAmount: 13.99, includesTax: false }, 14, 2)).toEqual({ net: 100, tax: 13.99, total: 113.99 });
    expect(lineFigures({ amount: 100, taxCodeId: null, taxAmount: 5, includesTax: true }, 14, 2)).toEqual({ net: 100, tax: 0, total: 100 });
  });

  it('read the tax engine by line', () => {
    const result = { lines: [{ key: '2', taxes: [{ amount: 14 }] }, { key: '0', taxes: [] }] } as unknown as Parameters<typeof taxByKey>[0];
    const map = taxByKey(result, null);
    expect(map.get('2')).toBe(14);
    expect(map.get('0')).toBe(0);
  });

  it('ask for the account amount only between two foreign currencies', () => {
    expect(needsAccountAmount('USD', 'EGP', 'EGP')).toBe(false);
    expect(needsAccountAmount('USD', 'USD', 'EGP')).toBe(false);
    expect(needsAccountAmount('USD', 'SAR', 'EGP')).toBe(true);
    expect(needsAccountAmount('EGP', 'USD', 'EGP')).toBe(true);
    expect(needsAccountAmount('EGP', null, 'EGP')).toBe(false);
  });

  it('say when the user limit of the account is passed', () => {
    const account = { paymentLimit: 5000, currencyCode: 'EGP' };
    expect(limitExceeded(account, 'EGP', 5000)).toBeNull();
    expect(limitExceeded(account, 'EGP', 5000.01)).toBe(5000);
    expect(limitExceeded(account, 'USD', 9000)).toBeNull();
    expect(limitExceeded({ ...account, paymentLimit: null }, 'EGP', 9000)).toBeNull();
  });
});

describe('methods and cheques', () => {
  it('follow the account', () => {
    expect(methodsFor('receipts', 'CashBox')).toEqual(['Cash', 'Cheque', 'Card']);
    expect(methodsFor('payments', 'CashBox')).not.toContain('Cheque');
    expect(methodsFor('payments', 'BankAccount')).toContain('Cheque');
    expect(methodsFor('expenses', 'BankAccount')).not.toContain('Cash');
  });

  it('need one counterpart a bounce can go back to', () => {
    const customer = { kind: 'Customer' as const, counterpartId: 'p1' };
    expect(chequeCounterpartOk([customer, customer])).toBe(true);
    expect(chequeCounterpartOk([customer, { kind: 'Customer', counterpartId: 'p2' }])).toBe(false);
    expect(chequeCounterpartOk([customer, { kind: 'Vendor', counterpartId: 'p1' }])).toBe(false);
    expect(chequeCounterpartOk([{ kind: 'Account', counterpartId: 'a1' }])).toBe(true);
    expect(chequeCounterpartOk([{ kind: 'Custody', counterpartId: 'k1' }])).toBe(false);
    expect(chequeCounterpartOk([])).toBe(false);
  });

  it('need a number when received, and may take the next leaf when issued', () => {
    const incoming = chequeForm('receipts', { dueDate: '2026-12-05', amount: 4000 });
    expect(incoming.controls.number.hasError('required')).toBe(true);
    const outgoing = chequeForm('payments', { dueDate: '2026-12-05', amount: 4000, payee: 'مصنع النيل', chequeBookId: 'b1', bankName: 'x' });
    expect(outgoing.valid).toBe(true);
    expect(saveCheque('payments', outgoing.getRawValue())).toEqual({ number: null, dueDate: '2026-12-05', amount: 4000, notes: null, payee: 'مصنع النيل', chequeBookId: 'b1' });
    expect(sumAmounts([{ amount: 0.1 }, { amount: 0.2 }, { amount: null }], 2)).toBe(0.3);
  });
});

describe('allocation', () => {
  const item = (id: string, remaining: number, dueDate: string, extra: Partial<PartnerItemInfo> = {}) =>
    ({ id, remaining, dueDate, date: dueDate, entryNumber: 1, sourceNumber: id.toUpperCase(), ...extra }) as PartnerItemInfo;
  const items = [item('b', 600, '2026-11-03'), item('a', 1000, '2026-11-01'), item('h', 300, '2026-10-01', { onHold: true })];

  it('goes oldest first, skips holds and keeps the rest', () => {
    const picks = allocateOldest(items, 1300, 2);
    expect(picks).toEqual({ a: 1000, b: 300 });
    expect(allocationChoices(items, picks)).toEqual([
      { entryId: 'b', number: 'B', amount: 300 },
      { entryId: 'a', number: 'A', amount: 1000 },
    ]);
    expect(allocateOldest([item('v', -250, '2026-11-01')], 400, 2)).toEqual({ v: 250 });
  });

  it('splits what is over into an advance', () => {
    const line = voucherLineForm('Customer', { counterpartId: 'p1', amount: 1500 }).getRawValue();
    expect(splitAdvance(line, 1100, 2)).toEqual({ amount: 1100, advance: 400 });
    expect(splitAdvance(line, 1500, 2)).toEqual({ amount: 1500, advance: 0 });
  });
});

describe('a voucher opened from a document', () => {
  const item = (id: string, sourceId: string, remaining: number, extra: Record<string, unknown> = {}) =>
    ({
      id, entryNumber: 1, companyId: 'c1', branchId: 'b1', partnerId: 'p3', role: 'Vendor', kind: 'Invoice', accountId: 'a2101', sourceType: 'pu.bill', sourceId, sourceNumber: `BILL-${sourceId}`, step: 'posted', sequence: 1,
      date: '2026-11-01', documentDate: '2026-11-01', dueDate: '2026-12-01', currencyCode: 'EGP', exchangeRate: 1, amount: remaining, amountBase: remaining, remaining, remainingBase: remaining, isOpen: true,
      reversalOfEntryId: null, reversedByEntryId: null, description: null, reference: null, onHold: false, ...extra,
    }) as PartnerItemInfo;

  it('settles what is still open of the document, in its currency', () => {
    const result = prefillFromSource([item('e1', 'b77', -18240.5), item('e2', 'b78', -500)], 'pu.bill', 'b77', 2);
    expect(result).toEqual({ status: 'allocated', number: 'BILL-b77', amount: 18240.5, currency: 'EGP', settlement: { mode: 'manual', allocations: [{ entryId: 'e1', number: 'BILL-b77', amount: 18240.5 }] } });
  });

  it('settles every installment of the document', () => {
    const result = prefillFromSource([item('e1', 'b77', -600, { sequence: 1 }), item('e2', 'b77', -400, { sequence: 2 })], 'pu.bill', 'b77', 2);
    expect(result.amount).toBe(1000);
    expect(result.settlement?.allocations.map((a) => a.entryId)).toEqual(['e1', 'e2']);
  });

  it('settles nothing of a document on payment hold', () => {
    expect(prefillFromSource([item('e1', 'b77', -900, { onHold: true })], 'pu.bill', 'b77', 2)).toEqual({ status: 'held', number: 'BILL-b77', amount: null, settlement: null, currency: 'EGP' });
    const partly = prefillFromSource([item('e1', 'b77', -600, { onHold: true }), item('e2', 'b77', -400, { sequence: 2 })], 'pu.bill', 'b77', 2);
    expect(partly).toMatchObject({ status: 'held', amount: 400 });
  });

  it('finds nothing for a document paid already, of another type, or unknown', () => {
    expect(prefillFromSource([item('e1', 'b77', 0, { isOpen: false })], 'pu.bill', 'b77', 2).status).toBe('missing');
    expect(prefillFromSource([item('e1', 'b77', -10)], 'sa.invoice', 'b77', 2).status).toBe('missing');
    expect(prefillFromSource([], 'pu.bill', 'zz', 2)).toEqual({ status: 'missing', number: null, amount: null, settlement: null, currency: null });
  });
});
