import type { FiscalPeriodDto, FiscalYearDto } from '../../../core/api/api-accounting.types';
import { firstDue, upcoming } from '../recurring/recurrence';
import { earlierOpenYear, fiscalYearRange, lastMonthEnd, laterClosedYear, nextPeriodStart, nextYearDate, openPeriods, periodOf } from './fiscal';

function year(name: string, start: string, end: string, status: FiscalYearDto['status'], periods: Partial<FiscalPeriodDto>[] = []): FiscalYearDto {
  return {
    id: name,
    companyId: 'c1',
    name,
    startDate: start,
    endDate: end,
    status,
    closedAt: null,
    closedBy: null,
    periods: periods.map((p, i) => ({ id: `${name}-${i + 1}`, number: i + 1, startDate: start, endDate: end, status: 'Open', closedAt: null, closedBy: null, ...p })),
  };
}

const y2025 = year('2025', '2025-01-01', '2025-12-31', 'Closed', [{ startDate: '2025-01-01', endDate: '2025-12-31', status: 'Closed' }]);
const y2026 = year('2026', '2026-01-01', '2026-12-31', 'Open', [
  { startDate: '2026-01-01', endDate: '2026-01-31', status: 'Closed' },
  { startDate: '2026-02-01', endDate: '2026-02-28' },
  { startDate: '2026-03-01', endDate: '2026-03-31' },
]);

describe('fiscal years and periods', () => {
  it('finds the period of a date', () => {
    expect(periodOf([y2025, y2026], '2026-02-14')?.period.number).toBe(2);
    expect(periodOf([y2025, y2026], '2026-02-14')?.year.name).toBe('2026');
    expect(periodOf([y2026], '2024-05-01')).toBeNull();
    expect(periodOf([y2026], null)).toBeNull();
  });

  it('reverses an accrual on the first day of the next period, or of the next month', () => {
    expect(nextPeriodStart([y2026], '2026-02-10')).toBe('2026-03-01');
    expect(nextPeriodStart([], '2026-12-15')).toBe('2027-01-01');
    expect(lastMonthEnd('2026-03-10')).toBe('2026-02-28');
    expect(lastMonthEnd('2026-01-05')).toBe('2025-12-31');
  });

  it('closes years in order and reopens the latest closed one only', () => {
    const y2027 = year('2027', '2027-01-01', '2027-12-31', 'Open');
    expect(earlierOpenYear([y2025, y2026, y2027], y2027)?.name).toBe('2026');
    expect(earlierOpenYear([y2025, y2026, y2027], y2026)).toBeNull();
    const closed2026 = { ...y2026, status: 'Closed' as const };
    expect(laterClosedYear([y2025, closed2026], y2025)?.name).toBe('2026');
    expect(laterClosedYear([y2025, y2026], y2025)).toBeNull();
  });

  it('opens the year after the last one, and counts open periods', () => {
    expect(nextYearDate([y2026, y2025], '2026-06-01')).toBe('2027-01-01');
    expect(nextYearDate([], '2026-06-01')).toBe('2026-06-01');
    expect(openPeriods(y2026)).toBe(2);
    expect(fiscalYearRange([y2026], '2026-05-05')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(fiscalYearRange([], '2030-05-05')).toEqual({ from: '2030-01-01', to: '2030-12-31' });
  });
});

describe('recurring schedules', () => {
  it('falls due on the day of the month, or its last day', () => {
    expect(firstDue('2026-01-10', 25)).toBe('2026-01-25');
    expect(firstDue('2026-01-26', 25)).toBe('2026-02-25');
    expect(firstDue('2026-02-01', 31)).toBe('2026-02-28');
  });

  it('lists the next dates up to the end date', () => {
    expect(upcoming({ startDate: '2026-01-01', endDate: null, frequency: 'Monthly', dayOfMonth: 31 }, 4)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(upcoming({ startDate: '2026-01-01', endDate: '2026-12-31', frequency: 'Quarterly', dayOfMonth: 1 })).toEqual(['2026-01-01', '2026-04-01', '2026-07-01', '2026-10-01']);
    expect(upcoming({ startDate: '2026-01-01', endDate: null, frequency: 'Yearly', dayOfMonth: 15, nextRunDate: '2027-03-15' }, 2)).toEqual(['2027-03-15', '2028-03-15']);
    expect(upcoming({ startDate: '2026-11-01', endDate: null, frequency: 'SemiAnnually', dayOfMonth: 30 }, 2)).toEqual(['2026-11-30', '2027-05-30']);
  });
});
