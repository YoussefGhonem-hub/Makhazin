import type { PartnerItemInfo } from '../../core/api/api-partners.types';
import { allocationsOf, currenciesOf, earliestDate, matchOldestFirst, matchTotals, proposeFor, sides, spreadOldestFirst } from './matching-math';

let n = 0;
const item = (id: string, remaining: number, dueDate: string, extra: Partial<PartnerItemInfo> = {}): PartnerItemInfo => ({
  id,
  entryNumber: ++n,
  companyId: 'c1',
  branchId: 'b1',
  partnerId: 'p1',
  role: 'Customer',
  kind: remaining > 0 ? 'Invoice' : 'Payment',
  accountId: 'a1',
  sourceType: 'sa.invoice',
  sourceId: `s-${id}`,
  sourceNumber: id,
  step: '',
  sequence: 1,
  date: dueDate,
  documentDate: dueDate,
  dueDate,
  currencyCode: 'EGP',
  exchangeRate: 1,
  amount: remaining,
  amountBase: remaining,
  remaining,
  remainingBase: remaining,
  isOpen: true,
  reversalOfEntryId: null,
  reversedByEntryId: null,
  description: null,
  reference: null,
  ...extra,
});

const invoices = [item('late', 300, '2026-11-10'), item('old', 500, '2026-10-01'), item('held', 900, '2026-09-01', { onHold: true })];
const receipts = [item('rv1', -600, '2026-11-05')];

describe('matching', () => {
  it('splits the items of one currency into the two sides, oldest due first', () => {
    const usd = item('usd', 50, '2026-11-01', { currencyCode: 'USD' });
    const { debits, credits } = sides([...invoices, ...receipts, usd], 'EGP');
    expect(debits.map((i) => i.id)).toEqual(['held', 'old', 'late']);
    expect(credits.map((i) => i.id)).toEqual(['rv1']);
    expect(currenciesOf([...invoices, usd])).toEqual(['EGP', 'USD']);
  });

  it('spreads an amount oldest first and skips what is on hold', () => {
    expect(spreadOldestFirst(invoices, 600, 2)).toEqual({ old: 500, late: 100 });
    expect(spreadOldestFirst(invoices, 1000, 2)).toEqual({ old: 500, late: 300 });
    expect(spreadOldestFirst(invoices, 0, 2)).toEqual({});
  });

  it('matches both sides up to the smaller one', () => {
    const picks = matchOldestFirst(invoices, receipts, 2);
    expect(picks).toEqual({ old: 500, late: 100, rv1: 600 });
    expect(matchTotals(invoices, receipts, picks, 2)).toEqual({ debit: 600, credit: 600, difference: 0, balanced: true });
    expect(matchOldestFirst(invoices, [], 2)).toEqual({});
  });

  it('proposes the rest of the other side, or the whole item when nothing is chosen there', () => {
    expect(proposeFor(invoices[1], 0, 0, 2)).toBe(500);
    expect(proposeFor(invoices[1], 0, 120.5, 2)).toBe(120.5);
    expect(proposeFor(invoices[1], 100, 900, 2)).toBe(500);
  });

  it('is balanced only when both sides are equal and more than zero', () => {
    expect(matchTotals(invoices, receipts, {}, 2).balanced).toBe(false);
    expect(matchTotals(invoices, receipts, { old: 500, rv1: 400 }, 2)).toMatchObject({ difference: 100, balanced: false });
    expect(matchTotals(invoices, receipts, { old: 0.1 + 0.2, rv1: 0.3 }, 2).balanced).toBe(true);
  });

  it('sends only the items something is taken from, dated on or after each of them', () => {
    const picks = { old: 500, late: 0, rv1: 500 };
    expect(allocationsOf(picks)).toEqual([
      { entryId: 'old', amount: 500 },
      { entryId: 'rv1', amount: 500 },
    ]);
    expect(earliestDate([...invoices, ...receipts], picks)).toBe('2026-11-05');
    expect(earliestDate(invoices, {})).toBeNull();
  });
});
