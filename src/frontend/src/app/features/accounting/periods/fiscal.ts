import type { FiscalPeriodDto, FiscalYearDto } from '../../../core/api/api-accounting.types';
import { addDays, parseIsoDate, toIsoDate } from '../../../shared/ui/calendar';

/** The fiscal period a date falls in, with its year. */
export function periodOf(years: readonly FiscalYearDto[], date: string | null | undefined): { year: FiscalYearDto; period: FiscalPeriodDto } | null {
  if (!date) return null;
  for (const year of years) {
    if (date < year.startDate || date > year.endDate) continue;
    const period = year.periods.find((p) => date >= p.startDate && date <= p.endDate);
    if (period) return { year, period };
  }
  return null;
}

/** The first day of the next period: when an accrual reverses by default. Without years, the first of next month. */
export function nextPeriodStart(years: readonly FiscalYearDto[], date: string): string {
  const found = periodOf(years, date);
  const end = found ? parseIsoDate(found.period.endDate) : endOfMonth(date);
  return end ? toIsoDate(addDays(end, 1)) : date;
}

export function endOfMonth(date: string): Date | null {
  const d = parseIsoDate(date);
  return d ? new Date(d.getFullYear(), d.getMonth() + 1, 0) : null;
}

/** The last day of the month before `date` (the usual closing and revaluation date). */
export function lastMonthEnd(date: string): string {
  const d = parseIsoDate(date);
  return d ? toIsoDate(new Date(d.getFullYear(), d.getMonth(), 0)) : date;
}

/** Why a year cannot be closed yet: an earlier year is open. */
export function earlierOpenYear(years: readonly FiscalYearDto[], year: FiscalYearDto): FiscalYearDto | null {
  return years.find((y) => y.startDate < year.startDate && y.status === 'Open') ?? null;
}

/** A closed year can be reopened when no later year is closed. */
export function laterClosedYear(years: readonly FiscalYearDto[], year: FiscalYearDto): FiscalYearDto | null {
  return years.find((y) => y.startDate > year.startDate && y.status === 'Closed') ?? null;
}

/** The day after the last year: what "open the next year" opens. */
export function nextYearDate(years: readonly FiscalYearDto[], today: string): string {
  const last = years.reduce<FiscalYearDto | null>((a, y) => (!a || y.endDate > a.endDate ? y : a), null);
  const end = last ? parseIsoDate(last.endDate) : null;
  return end ? toIsoDate(addDays(end, 1)) : today;
}

export function openPeriods(year: FiscalYearDto): number {
  return year.periods.filter((p) => p.status === 'Open').length;
}

/** The first and last day of the fiscal year a date falls in, else the calendar year. */
export function fiscalYearRange(years: readonly FiscalYearDto[], date: string): { from: string; to: string } {
  const year = years.find((y) => date >= y.startDate && date <= y.endDate);
  return year ? { from: year.startDate, to: year.endDate } : { from: `${date.slice(0, 4)}-01-01`, to: `${date.slice(0, 4)}-12-31` };
}
