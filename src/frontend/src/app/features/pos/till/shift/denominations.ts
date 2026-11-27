import { mul, sum } from '../engine/decimal';

/**
 * The cash count at the close by denomination (UI only: the API takes the counted cash per tender). The notes and coins of the
 * currencies the till sells in; another currency gets a generic set.
 */
export interface Denomination {
  value: number;
  kind: 'note' | 'coin';
}

const note = (value: number): Denomination => ({ value, kind: 'note' });
const coin = (value: number): Denomination => ({ value, kind: 'coin' });

export const DENOMINATIONS: Readonly<Record<string, readonly Denomination[]>> = {
  EGP: [note(200), note(100), note(50), note(20), note(10), note(5), coin(1), coin(0.5), coin(0.25)],
  SAR: [note(500), note(200), note(100), note(50), note(20), note(10), note(5), coin(2), coin(1), coin(0.5), coin(0.25), coin(0.1), coin(0.05)],
};

const GENERIC: readonly Denomination[] = [note(500), note(200), note(100), note(50), note(20), note(10), note(5), coin(1), coin(0.5), coin(0.25)];

export function denominationsFor(currency: string | null | undefined): readonly Denomination[] {
  return DENOMINATIONS[(currency ?? '').toUpperCase()] ?? GENERIC;
}

/** The key of a denomination in a count (its value as text). */
export function denominationKey(d: Denomination): string {
  return String(d.value);
}

/** The cash a count by denomination makes: Σ value × pieces (whole, non-negative pieces only). */
export function countTotal(counts: Readonly<Record<string, number | null | undefined>>, denominations: readonly Denomination[]): number {
  return sum(
    denominations.map((d) => {
      const pieces = counts[denominationKey(d)] ?? 0;
      return Number.isFinite(pieces) && pieces > 0 ? mul(d.value, Math.floor(pieces)) : 0;
    }),
  );
}
