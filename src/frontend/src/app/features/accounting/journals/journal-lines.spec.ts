import type { JournalLineDto } from '../../../core/api/api-accounting.types';
import {
  columnsOf,
  engineLineError,
  fromJournalLine,
  isBlankJournalLine,
  journalColumns,
  journalLineForm,
  journalTotals,
  lineBase,
  lineProblem,
  lineRate,
  remainingPercent,
  splitProblem,
  splitTotal,
  toJournalLine,
  type JournalCurrency,
} from './journal-lines';

const egp: JournalCurrency = { currency: 'EGP', rate: 1, baseCurrency: 'EGP', baseDecimals: 2 };
const usd: JournalCurrency = { currency: 'USD', rate: 48.5, baseCurrency: 'EGP', baseDecimals: 2 };
const line = (debit: number | null, credit: number | null, currencyCode: string | null = null, exchangeRate: number | null = null) => ({ debit, credit, currencyCode, exchangeRate });

describe('journal lines', () => {
  it('clears the other side when one is typed, and knows a blank line', () => {
    const form = journalLineForm({ debit: 100 });
    expect(isBlankJournalLine(form)).toBe(false);
    form.controls.credit.setValue(40);
    expect(form.controls.debit.value).toBeNull();
    expect(isBlankJournalLine(journalLineForm())).toBe(true);
    expect(isBlankJournalLine(journalLineForm({ description: '  ' }))).toBe(true);
  });

  it('needs an account and exactly one side', () => {
    expect(lineProblem({ accountId: null, debit: 10, credit: null })).toBe('account');
    expect(lineProblem({ accountId: 'a', debit: null, credit: null })).toBe('amount');
    expect(lineProblem({ accountId: 'a', debit: 10, credit: 5 })).toBe('amount');
    expect(lineProblem({ accountId: 'a', debit: null, credit: 5 })).toBeNull();
  });

  it('takes the entry currency and rate unless the line has its own', () => {
    expect(lineRate({ currencyCode: null, exchangeRate: null }, usd)).toEqual({ currency: 'USD', rate: 48.5 });
    expect(lineRate({ currencyCode: 'EGP', exchangeRate: 3 }, usd)).toEqual({ currency: 'EGP', rate: 1 });
    expect(lineRate({ currencyCode: 'EUR', exchangeRate: 52 }, usd)).toEqual({ currency: 'EUR', rate: 52 });
    expect(lineRate({ currencyCode: 'EUR', exchangeRate: null }, usd)).toEqual({ currency: 'EUR', rate: 0 });
  });

  it('balances a one-currency entry in its currency, ignoring blank lines', () => {
    const t = journalTotals([line(1000, null), line(null, 600), line(null, 400), line(null, null)], egp);
    expect(t).toMatchObject({ debit: 1000, credit: 1000, difference: 0, balanced: true, mixed: false, lines: 3 });
    expect(journalTotals([line(1000, null), line(null, 999.99)], egp)).toMatchObject({ difference: 0.01, balanced: false });
    // One line, or nothing at all, is never balanced.
    expect(journalTotals([line(0, 0)], egp).balanced).toBe(false);
  });

  it('tolerates the base rounding of each line in one foreign currency', () => {
    const rate: JournalCurrency = { ...usd, rate: 48.3333 };
    const t = journalTotals([line(10.01, null), line(10.01, null), line(null, 20.02)], rate);
    expect(t.difference).toBe(0);
    expect(t.balanced).toBe(true);
    expect(t.debitBase).toBe(967.64);
    expect(t.creditBase).toBe(967.63);
  });

  it('balances an entry of several currencies in base', () => {
    const t = journalTotals([line(100, null, 'USD', 50), line(null, 5000, 'EGP')], { ...egp });
    expect(t).toMatchObject({ mixed: true, debitBase: 5000, creditBase: 5000, difference: 0, balanced: true });
    const off = journalTotals([line(100, null, 'USD', 50), line(null, 4900, 'EGP')], egp);
    expect(off).toMatchObject({ mixed: true, difference: 100, balanced: false });
    expect(lineBase(line(100, null, 'USD', 50.255), 'debit', egp)).toBe(5025.5);
  });

  it('splits a cost center at exactly 100 %', () => {
    expect(splitTotal([{ costCenterId: 'a', percent: 33.3333 }, { costCenterId: 'b', percent: 66.6667 }])).toBe(100);
    expect(splitProblem([])).toBe('empty');
    expect(splitProblem([{ costCenterId: null, percent: 50 }])).toBe('share');
    expect(splitProblem([{ costCenterId: 'a', percent: 50 }, { costCenterId: 'a', percent: 50 }])).toBe('duplicate');
    expect(splitProblem([{ costCenterId: 'a', percent: 60 }, { costCenterId: 'b', percent: 30 }])).toBe('total');
    expect(splitProblem([{ costCenterId: 'a', percent: 60 }, { costCenterId: 'b', percent: 40 }])).toBeNull();
    expect(remainingPercent([{ percent: 60 }, { percent: null }])).toBe(40);
    expect(remainingPercent([{ percent: 80 }, { percent: 30 }])).toBe(0);
  });

  it('shows the optional columns the lines use, and base columns for several currencies', () => {
    const header = { branchId: 'b1', currencyCode: 'EGP', exchangeRate: 1 };
    const saved = { id: 'l1', accountId: 'a', branchId: 'b2', currencyCode: 'USD', exchangeRate: 50, debit: 10, credit: 0, projectId: null, salesRepId: 's' } as unknown as JournalLineDto;
    expect(columnsOf([saved], header)).toEqual({ branch: true, currency: true, project: false, salesRep: true });
    const fields = (mixed: boolean) => journalColumns({ branch: false, currency: true, project: false, salesRep: false, mixed, entry: () => egp, branchOptions: [] }).map((c) => c.field);
    expect(fields(false)).toEqual(['accountId', 'description', 'currencyCode', 'exchangeRate', 'debit', 'credit', 'costCenterId']);
    expect(fields(true)).toContain('debitBase');
  });

  it('round-trips a line: what follows the entry stays empty, a split replaces the cost center', () => {
    const header = { branchId: 'b1', currencyCode: 'EGP', exchangeRate: 1 };
    const saved = { id: 'l1', accountId: 'a', branchId: 'b1', currencyCode: 'EGP', exchangeRate: 1, debit: 0, credit: 250, description: null, costCenterId: null, costCenterSplit: null, projectId: null, salesRepId: null } as unknown as JournalLineDto;
    const values = fromJournalLine(saved, header);
    expect(values).toMatchObject({ branchId: null, currencyCode: null, exchangeRate: null, debit: null, credit: 250, description: '' });
    const form = journalLineForm({ ...values, costCenterId: 'cc', costCenterSplit: [{ costCenterId: 'x', percent: 100 }] });
    expect(toJournalLine(form.getRawValue())).toMatchObject({ accountId: 'a', debit: 0, credit: 250, description: null, costCenterId: null, costCenterSplit: [{ costCenterId: 'x', percent: 100 }] });
  });

  it('puts an engine error on its line', () => {
    expect(engineLineError('GL_ACCOUNT_INACTIVE', { line: 2 })).toEqual({ 'lines.1': 'GL_ACCOUNT_INACTIVE' });
    expect(engineLineError('GL_UNBALANCED', {})).toEqual({});
  });
});
