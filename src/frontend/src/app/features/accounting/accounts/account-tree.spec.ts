import type { AccountDto } from '../../../core/api/api-accounting.types';
import { childrenOf, defaultCashFlow, defaultCategory, defaultNormalBalance, matchingIds, nextCode, pathOf, possibleParents, toSaveRequest, visibleNodes, withDescendants } from './account-tree';

function account(id: string, code: string, parentId: string | null, changes: Partial<AccountDto> = {}): AccountDto {
  return {
    id,
    companyId: 'c1',
    code,
    nameAr: `حساب ${code}`,
    nameEn: `Account ${code}`,
    parentId,
    level: 1,
    type: 'Asset',
    normalBalance: 'Debit',
    category: 'CashAndEquivalents',
    cashFlow: 'Cash',
    isGroup: false,
    isControl: false,
    isActive: true,
    currencyCode: null,
    systemRole: null,
    notes: null,
    rowVersion: 'AAAA',
    ...changes,
  };
}

// 1 Assets › 11 Current assets › 1101 Cash, 1102 Bank; 2 Liabilities › 21 Payables.
const chart = [
  account('1', '1', null, { isGroup: true, nameEn: 'Assets', nameAr: 'الأصول' }),
  account('11', '11', '1', { isGroup: true, nameEn: 'Current assets', nameAr: 'الأصول المتداولة' }),
  account('1102', '1102', '11', { nameEn: 'Bank', nameAr: 'البنك' }),
  account('1101', '1101', '11', { nameEn: 'Cash', nameAr: 'الصندوق' }),
  account('2', '2', null, { isGroup: true, type: 'Liability', nameEn: 'Liabilities', nameAr: 'الخصوم' }),
  account('21', '21', '2', { isGroup: true, type: 'Liability', nameEn: 'Payables', nameAr: 'الدائنون', isActive: false }),
];

describe('chart of accounts tree', () => {
  it('gives each type its normal balance, category and cash-flow activity', () => {
    expect(defaultNormalBalance('Asset')).toBe('Debit');
    expect(defaultNormalBalance('Expense')).toBe('Debit');
    expect(defaultNormalBalance('Revenue')).toBe('Credit');
    expect(defaultCategory('Liability')).toBe('CurrentLiabilities');
    expect(defaultCategory('Expense')).toBe('OperatingExpenses');
    expect(defaultCashFlow('FixedAssets')).toBe('Investing');
    expect(defaultCashFlow('Equity')).toBe('Financing');
    expect(defaultCashFlow('Revenue')).toBe('None');
  });

  it('groups children in code order, and treats an orphan as a root', () => {
    const tree = childrenOf([...chart, account('x', '9', 'missing')]);
    expect(tree.get(null)!.map((a) => a.code)).toEqual(['1', '2', '9']);
    expect(tree.get('11')!.map((a) => a.code)).toEqual(['1101', '1102']);
  });

  it('shows the expanded branches only, and opens every parent of a search match', () => {
    expect(visibleNodes(chart, new Set()).map((n) => n.account.code)).toEqual(['1', '2']);
    const open = visibleNodes(chart, new Set(['1', '11']));
    expect(open.map((n) => [n.account.code, n.depth])).toEqual([
      ['1', 0],
      ['11', 1],
      ['1101', 2],
      ['1102', 2],
      ['2', 0],
    ]);
    expect(open[0]).toMatchObject({ children: 1, expanded: true });
    expect(visibleNodes(chart, new Set(), { search: 'bank' }).map((n) => n.account.code)).toEqual(['1', '11', '1102']);
  });

  it('matches by code prefix, either name, type and activity', () => {
    expect(matchingIds(chart, {})).toBeNull();
    expect([...matchingIds(chart, { search: '110' })!].sort()).toEqual(['1', '11', '1101', '1102']);
    expect([...matchingIds(chart, { search: 'الصندوق' })!].sort()).toEqual(['1', '11', '1101']);
    expect([...matchingIds(chart, { type: 'Liability' })!].sort()).toEqual(['2', '21']);
    expect(matchingIds(chart, { type: 'Liability', activeOnly: true })!.has('21')).toBe(false);
  });

  it('never moves an account under itself or its own children', () => {
    expect([...withDescendants(chart, '1')].sort()).toEqual(['1', '11', '1101', '1102']);
    expect(possibleParents(chart, 'Asset', '11').map((a) => a.code)).toEqual(['1']);
    expect(possibleParents(chart, 'Asset', null).map((a) => a.code)).toEqual(['1', '11']);
    expect(possibleParents(chart, 'Liability', null).map((a) => a.code)).toEqual(['2', '21']);
  });

  it('suggests the next free code under a parent', () => {
    expect(nextCode(chart, chart[1])).toBe('1103');
    expect(nextCode(chart, chart[4])).toBe('22');
    expect(nextCode(chart, chart[2])).toBe('110201');
    expect(nextCode([account('a', '5', null, { isGroup: true })], account('a', '5', null))).toBe('51');
    expect(nextCode(chart, null)).toBe('3');
    expect(nextCode([], null)).toBe('1');
    expect(nextCode([account('t', 'CASH', null)], account('t', 'CASH', null))).toBeNull();
    // A taken code is skipped.
    expect(nextCode([...chart, account('z', '1103', null)], chart[1])).toBe('1104');
  });

  it('walks the path from the root and builds a save body that keeps the rest', () => {
    expect(pathOf(chart, '1101').map((a) => a.code)).toEqual(['1', '11', '1101']);
    expect(pathOf(chart, null)).toEqual([]);
    const body = toSaveRequest(chart[3], { parentId: '1', isActive: false });
    expect(body).toMatchObject({ code: '1101', parentId: '1', isActive: false, type: 'Asset', rowVersion: 'AAAA' });
    expect(body).not.toHaveProperty('id');
  });
});
