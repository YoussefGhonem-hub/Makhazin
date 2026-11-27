import type { DimensionValueDto, GeneralLedgerDto, JournalReportDto, StatementDto, TrialBalanceDto, TrialBalanceRow } from '../../../core/api/api-accounting.types';
import { dimensionRows, possibleValueParents } from '../dimensions/dimension-tree';
import { changePercent, journalRows, ledgerRows, statementRows, trialBalanceLevel, trialBalanceRows } from './report-rows';

const tbRow = (accountId: string, level: number, isGroup: boolean, closingDebit: number) => ({ accountId, code: accountId, nameAr: accountId, nameEn: accountId, level, isGroup, closingDebit }) as unknown as TrialBalanceRow;
const name = (a: { nameAr: string; nameEn: string }) => a.nameEn;

describe('accounting report rows', () => {
  // 1 › 11 › 111 (posted), 1 › 12 (posted at level 2), and a level-1 postable account 3.
  const tb = { rows: [tbRow('1', 1, true, 300), tbRow('11', 2, true, 100), tbRow('111', 3, false, 100), tbRow('12', 2, false, 200), tbRow('3', 1, false, 50)] } as unknown as TrialBalanceDto;

  it('cuts the trial balance at a level so that each amount shows once', () => {
    expect(trialBalanceRows(tb, 'leaves').map((r) => r.id)).toEqual(['111', '12', '3']);
    expect(trialBalanceRows(tb, '1').map((r) => r.id)).toEqual(['1', '3']);
    expect(trialBalanceRows(tb, '2').map((r) => r.id)).toEqual(['11', '12', '3']);
    expect(trialBalanceRows(tb, 'tree').map((r) => [r.id, r.indent])).toEqual([
      ['1', 0],
      ['11', 1],
      ['111', 2],
      ['12', 1],
      ['3', 0],
    ]);
    expect(trialBalanceLevel('2')).toBe(2);
    expect(trialBalanceLevel('tree')).toBeNull();
  });

  it('gives each account of the statement an opening, its lines with the running balance, and a closing', () => {
    const report = {
      from: '2026-01-01',
      to: '2026-01-31',
      accounts: [
        {
          accountId: 'a',
          code: '1101',
          nameAr: 'الصندوق',
          nameEn: 'Cash',
          openingBalance: 500,
          closingBalance: 700,
          lines: [{ entryId: 'e1', entryNumber: 7, date: '2026-01-05', sourceType: 'sa.invoice', sourceId: 's1', sourceNumber: 'INV-1', kind: 'Standard', description: null, branchId: 'b', costCenterId: null, currencyCode: 'USD', debit: 4, credit: 0, debitBase: 200, creditBase: 0, balance: 700 }],
        },
      ],
    } as unknown as GeneralLedgerDto;
    const rows = ledgerRows(report, name);
    expect(rows.map((r) => [r.kind, r.date, r.balance])).toEqual([
      ['opening', '2026-01-01', 500],
      ['line', '2026-01-05', 700],
      ['closing', '2026-01-31', 700],
    ]);
    expect(rows[1]).toMatchObject({ account: '1101 · Cash', amount: 4, debit: 200, credit: null, sourceType: 'sa.invoice' });
  });

  it('flattens the journal into its lines, a line without text taking the entry text', () => {
    const report = {
      entries: [
        {
          entryId: 'e1',
          entryNumber: 3,
          date: '2026-02-01',
          kind: 'Manual',
          sourceType: 'gl.journal',
          sourceId: 'j1',
          sourceNumber: 'JV-3',
          description: 'Rent',
          lines: [
            { lineNo: 1, accountId: 'x', accountCode: '5101', accountNameAr: 'الإيجار', accountNameEn: 'Rent', description: null, branchId: 'b', debitBase: 1000, creditBase: 0 },
            { lineNo: 2, accountId: 'y', accountCode: '1101', accountNameAr: 'الصندوق', accountNameEn: 'Cash', description: 'Paid', branchId: 'b', debitBase: 0, creditBase: 1000 },
          ],
        },
      ],
    } as unknown as JournalReportDto;
    expect(journalRows(report, name).map((r) => [r.id, r.account, r.description, r.debit, r.credit])).toEqual([
      ['e1:1', 'Rent', 'Rent', 1000, null],
      ['e1:2', 'Cash', 'Paid', null, 1000],
    ]);
  });

  it('works out the change against the comparison', () => {
    expect(changePercent(120, 100)).toBe(20);
    expect(changePercent(-50, -100)).toBe(50);
    expect(changePercent(10, 0)).toBeNull();
    expect(changePercent(10, null)).toBeNull();
  });

  it('marks sections, accounts and totals, and hides the sections with nothing in them', () => {
    const line = (key: string, level: number, amount: number, changes: object = {}) => ({ key, level, amount, compare: null, isTotal: false, accountId: null, nameAr: key, nameEn: key, ...changes });
    const report = {
      lines: [
        line('revenue', 1, 0),
        line('revenue.a', 2, 900, { accountId: 'r1', compare: 600 }),
        line('revenue.total', 1, 900, { isTotal: true, compare: 600 }),
        line('otherIncome', 1, 0),
        line('otherIncome.total', 1, 0, { isTotal: true }),
        line('netProfit', 0, 900, { isTotal: true }),
      ],
    } as unknown as StatementDto;
    const all = statementRows(report, false);
    expect(all.map((r) => [r.key, r.kind])).toEqual([
      ['revenue', 'section'],
      ['revenue.a', 'account'],
      ['revenue.total', 'total'],
      ['otherIncome', 'section'],
      ['otherIncome.total', 'total'],
      ['netProfit', 'result'],
    ]);
    expect(all[1]).toMatchObject({ indent: 1, percent: 50 });
    expect(statementRows(report).map((r) => r.key)).toEqual(['revenue', 'revenue.a', 'revenue.total', 'netProfit']);
  });
});

describe('dimension values tree', () => {
  const value = (id: string, code: string, parentId: string | null, isActive = true) => ({ id, code, parentId, isActive, nameAr: code, nameEn: code }) as unknown as DimensionValueDto;
  const values = [value('b', 'B', null), value('a', 'A', null), value('a2', 'A2', 'a'), value('a1', 'A1', 'a'), value('a11', 'A11', 'a1'), value('x', 'X', 'gone', false)];

  it('walks the values in code order under their parents', () => {
    expect(dimensionRows(values).map((r) => [r.code, r.depth])).toEqual([
      ['A', 0],
      ['A1', 1],
      ['A11', 2],
      ['A2', 1],
      ['B', 0],
      ['X', 0],
    ]);
    // A loop still shows every value.
    expect(dimensionRows([value('p', 'P', 'q'), value('q', 'Q', 'p')]).map((r) => r.code)).toEqual(['P', 'Q']);
  });

  it('never puts a value under itself or its own children, nor under an inactive one', () => {
    expect(possibleValueParents(values, 'a').map((v) => v.id)).toEqual(['b']);
    expect(possibleValueParents(values, null).map((v) => v.id)).toEqual(['b', 'a', 'a2', 'a1', 'a11']);
  });
});
