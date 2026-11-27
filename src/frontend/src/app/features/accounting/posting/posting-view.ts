import type { AccountDto, PostingPurposeDto, PostingRuleDto, PostingSuggestionDto } from '../../../core/api/api-accounting.types';
import { normalizeSearch } from '../../../shared/ui/options';

/** One purpose of the posting setup: its company default, its overrides, what is wrong with it. */
export interface PurposeRow {
  purpose: PostingPurposeDto;
  rule: PostingRuleDto | null;
  overrides: PostingRuleDto[];
  /** The template account that would fill an unmapped purpose. */
  suggestion: PostingSuggestionDto | null;
  /** `missing`: no account, so documents that need it fail. `inactive` / `group`: its account takes no postings. */
  problem: 'missing' | 'inactive' | 'group' | null;
}

export interface PurposeGroup {
  key: string;
  nameAr: string;
  nameEn: string;
  rows: PurposeRow[];
}

export type PostingFilter = 'all' | 'missing' | 'overrides';

/** The setup of a company, purpose by purpose. `accounts` is null when the user may not see the chart. */
export function purposeRows(purposes: readonly PostingPurposeDto[], rules: readonly PostingRuleDto[], suggestions: readonly PostingSuggestionDto[], accounts: readonly AccountDto[] | null): PurposeRow[] {
  const byId = new Map((accounts ?? []).map((a) => [a.id, a]));
  return purposes.map((purpose) => {
    const own = rules.filter((r) => r.purpose === purpose.key);
    const rule = own.find((r) => !r.itemGroupId && !r.partnerGroupId) ?? null;
    const account = rule ? byId.get(rule.accountId) : undefined;
    return {
      purpose,
      rule,
      overrides: own.filter((r) => r.itemGroupId || r.partnerGroupId),
      suggestion: suggestions.find((s) => s.purpose === purpose.key) ?? null,
      problem: !rule ? 'missing' : account?.isGroup ? 'group' : account && !account.isActive ? 'inactive' : null,
    };
  });
}

/** The rows a filter and a search keep, in the groups the modules declare, in their order. */
export function purposeGroups(rows: readonly PurposeRow[], filter: PostingFilter = 'all', search = ''): PurposeGroup[] {
  const term = normalizeSearch(search);
  const groups = new Map<string, PurposeGroup>();
  for (const row of rows) {
    if (filter === 'missing' && !row.problem) continue;
    if (filter === 'overrides' && !row.overrides.length) continue;
    const { purpose, rule } = row;
    if (term && ![purpose.nameAr, purpose.nameEn, purpose.key, rule?.accountCode, rule?.accountNameAr, rule?.accountNameEn].some((t) => t && normalizeSearch(t).includes(term))) continue;
    const group = groups.get(purpose.groupEn) ?? { key: purpose.groupEn, nameAr: purpose.groupAr, nameEn: purpose.groupEn, rows: [] };
    group.rows.push(row);
    groups.set(purpose.groupEn, group);
  }
  return [...groups.values()];
}

export function problemCount(rows: readonly PurposeRow[]): number {
  return rows.filter((r) => r.problem).length;
}

/** The unmapped purposes one click can fix (an account exists, or its parent does). */
export function fixable(rows: readonly PurposeRow[]): PurposeRow[] {
  return rows.filter((r) => r.problem === 'missing' && r.suggestion && (r.suggestion.accountId || r.suggestion.parentId));
}

/** Overrides of the same purpose: the most specific first (item and partner group, item group, partner group), as the engine resolves. */
export function bySpecificity(a: PostingRuleDto, b: PostingRuleDto): number {
  const rank = (r: PostingRuleDto) => (r.itemGroupId && r.partnerGroupId ? 0 : r.itemGroupId ? 1 : 2);
  return rank(a) - rank(b);
}
