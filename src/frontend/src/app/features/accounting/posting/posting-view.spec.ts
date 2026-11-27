import type { AccountDto, PostingPurposeDto, PostingRuleDto, PostingSuggestionDto } from '../../../core/api/api-accounting.types';
import { bySpecificity, fixable, problemCount, purposeGroups, purposeRows } from './posting-view';

const purpose = (key: string, groupEn: string, nameEn: string) => ({ key, groupEn, groupAr: groupEn, nameEn, nameAr: nameEn }) as unknown as PostingPurposeDto;
const rule = (purposeKey: string, accountId: string, changes: Partial<PostingRuleDto> = {}) =>
  ({ id: `${purposeKey}-${accountId}`, purpose: purposeKey, accountId, accountCode: accountId, accountNameAr: accountId, accountNameEn: accountId, itemGroupId: null, partnerGroupId: null, ...changes }) as unknown as PostingRuleDto;
const account = (id: string, changes: Partial<AccountDto> = {}) => ({ id, isGroup: false, isActive: true, ...changes }) as unknown as AccountDto;
const suggestion = (purposeKey: string, changes: Partial<PostingSuggestionDto>) => ({ purpose: purposeKey, code: '120290', accountId: null, parentId: null, ...changes }) as unknown as PostingSuggestionDto;

// The purposes an old chart lacks (120290, 420190, …) come back as suggestions.
const purposes = [purpose('inventory', 'Inventory', 'Inventory'), purpose('goodsInTransit', 'Inventory', 'Goods in transit'), purpose('salesReturns', 'Sales', 'Sales returns'), purpose('cash', 'Treasury', 'Cash')];
const rules = [
  rule('inventory', '1201'),
  rule('inventory', '1202', { itemGroupId: 'ig' }),
  rule('inventory', '1203', { itemGroupId: 'ig', partnerGroupId: 'pg' }),
  rule('cash', '11'),
];
const accounts = [account('1201'), account('1202', { isActive: false }), account('11', { isGroup: true })];
const suggestions = [suggestion('goodsInTransit', { code: '120290', parentId: '12' }), suggestion('salesReturns', { code: '420190' })];

describe('posting setup view', () => {
  it('finds each purpose its default, its overrides and what is wrong', () => {
    const rows = purposeRows(purposes, rules, suggestions, accounts);
    expect(rows.map((r) => [r.purpose.key, r.problem])).toEqual([
      ['inventory', null],
      ['goodsInTransit', 'missing'],
      ['salesReturns', 'missing'],
      ['cash', 'group'],
    ]);
    expect(rows[0].overrides.map((r) => r.accountId)).toEqual(['1202', '1203']);
    expect(rows[1].suggestion?.code).toBe('120290');
    expect(problemCount(rows)).toBe(3);
  });

  it('flags an inactive default account, and trusts the rules when the chart is hidden', () => {
    const rows = purposeRows([purpose('x', 'G', 'X')], [rule('x', '1202')], [], accounts);
    expect(rows[0].problem).toBe('inactive');
    expect(purposeRows(purposes, rules, [], null).find((r) => r.purpose.key === 'cash')!.problem).toBeNull();
  });

  it('fixes in one click the purposes whose account or parent exists', () => {
    const rows = purposeRows(purposes, rules, suggestions, accounts);
    expect(fixable(rows).map((r) => r.purpose.key)).toEqual(['goodsInTransit']);
  });

  it('groups, filters and searches the purposes', () => {
    const rows = purposeRows(purposes, rules, suggestions, accounts);
    expect(purposeGroups(rows).map((g) => [g.key, g.rows.length])).toEqual([
      ['Inventory', 2],
      ['Sales', 1],
      ['Treasury', 1],
    ]);
    expect(purposeGroups(rows, 'missing').flatMap((g) => g.rows.map((r) => r.purpose.key))).toEqual(['goodsInTransit', 'salesReturns', 'cash']);
    expect(purposeGroups(rows, 'overrides').flatMap((g) => g.rows.map((r) => r.purpose.key))).toEqual(['inventory']);
    expect(purposeGroups(rows, 'all', 'transit').flatMap((g) => g.rows.map((r) => r.purpose.key))).toEqual(['goodsInTransit']);
    expect(purposeGroups(rows, 'all', '1201').flatMap((g) => g.rows.map((r) => r.purpose.key))).toEqual(['inventory']);
  });

  it('orders overrides as the engine resolves them', () => {
    const sorted = [rules[0], rule('i', 'p', { partnerGroupId: 'pg' }), rules[1], rules[2]].filter((r) => r.itemGroupId || r.partnerGroupId).sort(bySpecificity);
    expect(sorted.map((r) => r.accountId)).toEqual(['1203', '1202', 'p']);
  });
});
