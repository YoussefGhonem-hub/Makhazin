import type { OrderDto } from '../../../core/api/api-purchasing.types';

/** Where a released order stands with its goods: open, late (a line past its expected date), or complete. */
export type OrderProgressState = 'open' | 'late' | 'complete' | null;

/** Null for a draft, an unreleased or a cancelled order; else open, late or complete. */
export function orderState(order: Pick<OrderDto, 'status' | 'isOpen' | 'lines'> | null): OrderProgressState {
  if (!order || order.status !== 'Posted') return null;
  if (!order.isOpen) return 'complete';
  return order.lines.some((l) => l.progress.isLate && l.progress.remaining > 0) ? 'late' : 'open';
}

/** Sums of a released order's progress, in the lines' units (for the summary). */
export function orderProgress(order: Pick<OrderDto, 'lines'>): { ordered: number; received: number; billed: number; remaining: number } {
  return order.lines.reduce(
    (s, l) => ({ ordered: s.ordered + l.progress.ordered, received: s.received + l.progress.received, billed: s.billed + l.progress.billed, remaining: s.remaining + l.progress.remaining }),
    { ordered: 0, received: 0, billed: 0, remaining: 0 },
  );
}
