import type { RecurrenceFrequency } from '../../../core/api/api-accounting.types';
import { parseIsoDate, toIsoDate } from '../../../shared/ui/calendar';

export const FREQUENCIES: readonly RecurrenceFrequency[] = ['Monthly', 'Quarterly', 'SemiAnnually', 'Yearly'];

const MONTHS: Record<RecurrenceFrequency, number> = { Monthly: 1, Quarterly: 3, SemiAnnually: 6, Yearly: 12 };

/** A day of a month; a day past its end means its last day (the server's rule). */
function onDay(year: number, month: number, day: number): Date {
  const last = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(day, last));
}

/** The first due date on or after the start. */
export function firstDue(start: string, dayOfMonth: number): string {
  const date = parseIsoDate(start);
  if (!date) return start;
  const sameMonth = onDay(date.getFullYear(), date.getMonth(), dayOfMonth);
  return toIsoDate(sameMonth >= date ? sameMonth : onDay(date.getFullYear(), date.getMonth() + 1, dayOfMonth));
}

/** The next due dates of a schedule, at most `count`, up to the end date. */
export function upcoming(schedule: { startDate: string; endDate: string | null; frequency: RecurrenceFrequency; dayOfMonth: number; nextRunDate?: string | null }, count = 6): string[] {
  const dates: string[] = [];
  let next: string | null = schedule.nextRunDate ?? firstDue(schedule.startDate, schedule.dayOfMonth);
  while (next && dates.length < count) {
    if (schedule.endDate && next > schedule.endDate) break;
    dates.push(next);
    const date = parseIsoDate(next);
    next = date ? toIsoDate(onDay(date.getFullYear(), date.getMonth() + MONTHS[schedule.frequency], schedule.dayOfMonth)) : null;
  }
  return dates;
}
