import type { AllocationMethod } from '../../../core/api/api-purchasing.types';

/** A receipt line a landed cost goes to, with what each method weighs it by. */
export interface AllocationBasis {
  value: number | null;
  quantity: number;
  weight: number;
  volume: number;
  manual: number | null;
}

/** Why an allocation cannot be made (the same refusals as the server's). */
export type AllocationProblem = 'targets' | 'basisZero' | 'manualTotal' | null;

/**
 * Largest remainder (the server's `LandedCostAllocation.Spread`): each share rounded down to the
 * decimals, the units left over go to the largest remainders (ties: the first line), so the shares
 * add up to the amount exactly.
 */
export function spread(amount: number, weights: readonly number[], decimals = 2): number[] {
  const total = weights.reduce((s, w) => s + w, 0);
  const unit = 1 / 10 ** decimals;
  const sign = amount < 0 ? -1 : 1;
  const absolute = Math.abs(amount);
  const raw = weights.map((w) => (total === 0 ? 0 : (absolute * w) / total));
  // Work in whole units to avoid binary fractions.
  const units = raw.map((r) => Math.floor(Math.round((r / unit) * 1e6) / 1e6));
  let left = Math.round(absolute / unit) - units.reduce((s, u) => s + u, 0);
  const order = raw.map((r, i) => ({ remainder: r / unit - units[i], index: i })).sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    units[index] += 1;
    left -= 1;
  }
  return units.map((u) => Number(((u * sign) / 10 ** decimals).toFixed(decimals)));
}

/** The weight of each target for a method. */
export function basisOf(targets: readonly AllocationBasis[], method: AllocationMethod): number[] {
  return targets.map((t) => {
    switch (method) {
      case 'Value':
        return t.value ?? 0;
      case 'Quantity':
        return t.quantity;
      case 'Weight':
        return t.weight;
      case 'Volume':
        return t.volume;
      default:
        return t.manual ?? 0;
    }
  });
}

/**
 * The share of `amount` (base currency) on each target, as posting will make it; or the reason it
 * cannot be allocated: no targets, a basis that adds up to zero (no weights, say), or manual amounts
 * that do not add up to the total.
 */
export function allocate(amount: number, targets: readonly AllocationBasis[], method: AllocationMethod, decimals = 2): { shares: number[]; problem: AllocationProblem } {
  if (targets.length === 0) return { shares: [], problem: 'targets' };
  if (method === 'Manual') {
    const given = targets.map((t) => t.manual ?? 0);
    const sum = Number(given.reduce((s, g) => s + g, 0).toFixed(decimals));
    return { shares: given, problem: targets.some((t) => t.manual === null || t.manual < 0) || sum !== Number(amount.toFixed(decimals)) ? 'manualTotal' : null };
  }
  const weights = basisOf(targets, method);
  if (weights.some((w) => w < 0) || weights.reduce((s, w) => s + w, 0) <= 0) return { shares: targets.map(() => 0), problem: 'basisZero' };
  return { shares: spread(amount, weights, decimals), problem: null };
}
