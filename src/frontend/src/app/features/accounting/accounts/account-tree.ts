import type { AccountCategory, AccountDto, AccountType, CashFlowActivity, NormalBalance } from '../../../core/api/api-accounting.types';
import { normalizeSearch } from '../../../shared/ui/options';

/** One visible row of the chart: the account, its depth from the root (0) and whether it opens. */
export interface AccountNode {
  account: AccountDto;
  depth: number;
  children: number;
  expanded: boolean;
}

export const ACCOUNT_TYPES: readonly AccountType[] = ['Asset', 'Liability', 'Equity', 'Revenue', 'Expense'];

/** The categories a type may use (AccountRules.Fits on the server). */
export const CATEGORIES: Record<AccountType, readonly AccountCategory[]> = {
  Asset: ['CashAndEquivalents', 'Receivables', 'Inventory', 'OtherCurrentAssets', 'FixedAssets', 'OtherNonCurrentAssets'],
  Liability: ['CurrentLiabilities', 'NonCurrentLiabilities'],
  Equity: ['Equity'],
  Revenue: ['Revenue', 'OtherIncome'],
  Expense: ['CostOfSales', 'OperatingExpenses', 'OtherExpenses', 'IncomeTax'],
};

export const CASH_FLOWS: readonly CashFlowActivity[] = ['Cash', 'Operating', 'Investing', 'Financing', 'None'];

export function defaultNormalBalance(type: AccountType): NormalBalance {
  return type === 'Asset' || type === 'Expense' ? 'Debit' : 'Credit';
}

export function defaultCategory(type: AccountType): AccountCategory {
  switch (type) {
    case 'Asset':
      return 'OtherCurrentAssets';
    case 'Liability':
      return 'CurrentLiabilities';
    case 'Equity':
      return 'Equity';
    case 'Revenue':
      return 'Revenue';
    default:
      return 'OperatingExpenses';
  }
}

export function defaultCashFlow(category: AccountCategory): CashFlowActivity {
  switch (category) {
    case 'CashAndEquivalents':
      return 'Cash';
    case 'Receivables':
    case 'Inventory':
    case 'OtherCurrentAssets':
    case 'CurrentLiabilities':
      return 'Operating';
    case 'FixedAssets':
    case 'OtherNonCurrentAssets':
      return 'Investing';
    case 'NonCurrentLiabilities':
    case 'Equity':
      return 'Financing';
    default:
      return 'None';
  }
}

export function isBalanceSheet(type: AccountType): boolean {
  return type === 'Asset' || type === 'Liability' || type === 'Equity';
}

const byCode = (a: AccountDto, b: AccountDto) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);

/** The children of every account (`null` key: the roots), in code order. Accounts whose parent is not in the list are roots. */
export function childrenOf(accounts: readonly AccountDto[]): Map<string | null, AccountDto[]> {
  const ids = new Set(accounts.map((a) => a.id));
  const map = new Map<string | null, AccountDto[]>();
  for (const account of [...accounts].sort(byCode)) {
    const key = account.parentId && ids.has(account.parentId) ? account.parentId : null;
    const list = map.get(key);
    if (list) list.push(account);
    else map.set(key, [account]);
  }
  return map;
}

export interface TreeFilter {
  search?: string;
  type?: AccountType | null;
  /** Hide inactive accounts. */
  activeOnly?: boolean;
}

/** The accounts a filter keeps: the matches, and the parents that lead to them. Null when nothing is filtered. */
export function matchingIds(accounts: readonly AccountDto[], filter: TreeFilter): Set<string> | null {
  const term = normalizeSearch(filter.search ?? '');
  if (!term && !filter.type && !filter.activeOnly) return null;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const kept = new Set<string>();
  for (const account of accounts) {
    if (filter.type && account.type !== filter.type) continue;
    if (filter.activeOnly && !account.isActive) continue;
    if (term && !account.code.toLowerCase().startsWith(term) && !normalizeSearch(account.nameAr).includes(term) && !normalizeSearch(account.nameEn).includes(term)) continue;
    let current: AccountDto | undefined = account;
    while (current && !kept.has(current.id)) {
      kept.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
  }
  return kept;
}

/** The rows on screen: the tree walked in code order, through the expanded accounts. A search opens every parent it keeps. */
export function visibleNodes(accounts: readonly AccountDto[], expanded: ReadonlySet<string>, filter: TreeFilter = {}): AccountNode[] {
  const kept = matchingIds(accounts, filter);
  const searching = !!normalizeSearch(filter.search ?? '');
  const tree = childrenOf(kept ? accounts.filter((a) => kept.has(a.id)) : accounts);
  const rows: AccountNode[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const account of tree.get(parent) ?? []) {
      const children = tree.get(account.id)?.length ?? 0;
      const open = children > 0 && (searching || expanded.has(account.id));
      rows.push({ account, depth, children, expanded: open });
      if (open) walk(account.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

/** The account and everything under it. */
export function withDescendants(accounts: readonly AccountDto[], id: string): Set<string> {
  const tree = childrenOf(accounts);
  const result = new Set<string>([id]);
  const stack = [id];
  while (stack.length) {
    for (const child of tree.get(stack.pop()!) ?? []) {
      if (!result.has(child.id)) {
        result.add(child.id);
        stack.push(child.id);
      }
    }
  }
  return result;
}

/** The accounts an account can sit under: groups of its type, outside its own branch of the tree. */
export function possibleParents(accounts: readonly AccountDto[], type: AccountType, id: string | null): AccountDto[] {
  const own = id ? withDescendants(accounts, id) : new Set<string>();
  return accounts.filter((a) => a.isGroup && a.type === type && !own.has(a.id)).sort(byCode);
}

/**
 * The next free code under a parent: one more than its highest numeric child, else the parent's code
 * and `01` (`1` under a one-digit root). Null when the codes are not numbers.
 */
export function nextCode(accounts: readonly AccountDto[], parent: AccountDto | null): string | null {
  const codes = new Set(accounts.map((a) => a.code));
  const siblings = (childrenOf(accounts).get(parent?.id ?? null) ?? []).map((a) => a.code).filter((c) => /^\d+$/.test(c));
  let next: string | null;
  if (siblings.length) {
    const highest = siblings.reduce((a, b) => (Number(b) > Number(a) ? b : a));
    next = String(Number(highest) + 1).padStart(highest.length, '0');
  } else {
    if (!parent) return '1';
    if (!/^\d+$/.test(parent.code)) return null;
    next = parent.code + (parent.code.length === 1 ? '1' : '01');
  }
  while (codes.has(next)) next = String(Number(next) + 1).padStart(next.length, '0');
  return next;
}

/** The path of an account from the root, for the breadcrumb. */
export function pathOf(accounts: readonly AccountDto[], id: string | null): AccountDto[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const path: AccountDto[] = [];
  let current = id ? byId.get(id) : undefined;
  while (current && path.length < 20) {
    path.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path;
}

/** The body of a save that changes some fields of an account and keeps the rest. */
export function toSaveRequest(account: AccountDto, changes: Partial<AccountDto> = {}) {
  const a = { ...account, ...changes };
  return {
    companyId: a.companyId,
    code: a.code,
    nameAr: a.nameAr,
    nameEn: a.nameEn,
    parentId: a.parentId,
    type: a.type,
    category: a.category,
    normalBalance: a.normalBalance,
    cashFlow: a.cashFlow,
    isGroup: a.isGroup,
    isControl: a.isControl,
    isActive: a.isActive,
    currencyCode: a.currencyCode,
    notes: a.notes,
    rowVersion: a.rowVersion,
  };
}
