import type { PaymentTermInstallmentDto, PaymentTermKind } from '../../../core/api/api-partners.types';
import { roundTo } from '../../../core/i18n/format';

/** One due date of a sample amount under payment terms. */
export interface SampleDue {
  date: string;
  amount: number;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
};

/** The last day of a date's month. */
export function endOfMonth(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
}

/** The percentages add up to 100 and every installment has a share. */
export function installmentsValid(rows: readonly { percent: number | null }[]): boolean {
  return rows.length > 0 && rows.every((r) => (r.percent ?? 0) > 0) && roundTo(rows.reduce((sum, r) => sum + (r.percent ?? 0), 0), 4) === 100;
}

/**
 * The due dates of an amount dated `date` under the terms, as the server computes them: net days, days after the
 * month's end, or installments by percentage whose last one takes the rounding.
 */
export function sampleSchedule(kind: PaymentTermKind, days: number, installments: readonly Pick<PaymentTermInstallmentDto, 'percent' | 'days'>[], date: string, amount: number, decimals = 2): SampleDue[] {
  if (kind === 'Net') return [{ date: addDays(date, days), amount }];
  if (kind === 'EndOfMonth') return [{ date: addDays(endOfMonth(date), days), amount }];
  let left = amount;
  return installments.map((row, i) => {
    const share = i === installments.length - 1 ? roundTo(left, decimals) : roundTo((amount * row.percent) / 100, decimals);
    left -= share;
    return { date: addDays(date, row.days), amount: share };
  });
}
