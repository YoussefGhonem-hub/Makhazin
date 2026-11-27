import type { PartnerItemInfo, SettlementAllocation } from '../../core/api/api-partners.types';
import { roundTo } from '../../core/i18n/format';

/** How much of each open item a match takes, by item id (positive amounts). */
export type Picks = Record<string, number>;

/** Oldest due first, then oldest date, then the order they were recorded in (the server's rule). */
export function byDueDate(a: PartnerItemInfo, b: PartnerItemInfo): number {
  return a.dueDate.localeCompare(b.dueDate) || a.date.localeCompare(b.date) || a.entryNumber - b.entryNumber;
}

/** The two sides of a match: items that raise the balance (debits) and items that lower it (credits). */
export function sides(items: readonly PartnerItemInfo[], currency: string): { debits: PartnerItemInfo[]; credits: PartnerItemInfo[] } {
  const open = items.filter((i) => i.currencyCode === currency && i.remaining !== 0).sort(byDueDate);
  return { debits: open.filter((i) => i.remaining > 0), credits: open.filter((i) => i.remaining < 0) };
}

/** The currencies of the open items, the one with the most items first. */
export function currenciesOf(items: readonly PartnerItemInfo[]): string[] {
  const count = new Map<string, number>();
  for (const i of items) count.set(i.currencyCode, (count.get(i.currencyCode) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([code]) => code);
}

export function sumPicks(items: readonly PartnerItemInfo[], picks: Picks, decimals: number): number {
  return roundTo(
    items.reduce((sum, i) => sum + (picks[i.id] ?? 0), 0),
    decimals,
  );
}

export interface MatchTotals {
  debit: number;
  credit: number;
  difference: number;
  /** Both sides are chosen and equal: the match can be saved. */
  balanced: boolean;
}

export function matchTotals(debits: readonly PartnerItemInfo[], credits: readonly PartnerItemInfo[], picks: Picks, decimals: number): MatchTotals {
  const debit = sumPicks(debits, picks, decimals);
  const credit = sumPicks(credits, picks, decimals);
  const difference = roundTo(debit - credit, decimals);
  return { debit, credit, difference, balanced: debit > 0 && difference === 0 };
}

/** Spreads `amount` over items oldest due first, skipping those on hold; what is left over is not placed. */
export function spreadOldestFirst(items: readonly PartnerItemInfo[], amount: number, decimals: number): Picks {
  const picks: Picks = {};
  let left = roundTo(amount, decimals);
  for (const item of [...items].sort(byDueDate)) {
    if (left <= 0) break;
    if (item.onHold) continue;
    const take = roundTo(Math.min(left, Math.abs(item.remaining)), decimals);
    if (take <= 0) continue;
    picks[item.id] = take;
    left = roundTo(left - take, decimals);
  }
  return picks;
}

/**
 * What choosing an item proposes: the rest of the other side when it is bigger, else all the item has
 * (an item chosen first takes everything it has).
 */
export function proposeFor(item: PartnerItemInfo, own: number, other: number, decimals: number): number {
  const open = Math.abs(item.remaining);
  const missing = roundTo(other - own, decimals);
  return missing > 0 ? roundTo(Math.min(open, missing), decimals) : open;
}

/** Oldest first on both sides, up to the smaller one: the whole match the server would suggest. */
export function matchOldestFirst(debits: readonly PartnerItemInfo[], credits: readonly PartnerItemInfo[], decimals: number): Picks {
  const free = (items: readonly PartnerItemInfo[]) => items.filter((i) => !i.onHold);
  const total = (items: readonly PartnerItemInfo[]) => roundTo(items.reduce((sum, i) => sum + Math.abs(i.remaining), 0), decimals);
  const amount = Math.min(total(free(debits)), total(free(credits)));
  return amount > 0 ? { ...spreadOldestFirst(debits, amount, decimals), ...spreadOldestFirst(credits, amount, decimals) } : {};
}

/** The allocations of a manual match, without the items nothing is taken from. */
export function allocationsOf(picks: Picks): SettlementAllocation[] {
  return Object.entries(picks)
    .filter(([, amount]) => amount > 0)
    .map(([entryId, amount]) => ({ entryId, amount }));
}

/** The earliest date a match of these items may have: on or after each item's own date. */
export function earliestDate(items: readonly PartnerItemInfo[], picks: Picks): string | null {
  const dates = items.filter((i) => (picks[i.id] ?? 0) > 0).map((i) => i.date);
  return dates.length ? dates.sort().at(-1)! : null;
}
