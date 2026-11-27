import { endOfMonth, installmentsValid, sampleSchedule } from './payment-terms';

describe('payment terms', () => {
  it('counts net days from the document date', () => {
    expect(sampleSchedule('Net', 30, [], '2026-11-22', 1000)).toEqual([{ date: '2026-12-22', amount: 1000 }]);
    expect(sampleSchedule('Net', 0, [], '2026-11-22', 1000)).toEqual([{ date: '2026-11-22', amount: 1000 }]);
  });

  it('counts from the last day of the month', () => {
    expect(endOfMonth('2028-02-03')).toBe('2028-02-29');
    expect(sampleSchedule('EndOfMonth', 30, [], '2026-11-22', 50)).toEqual([{ date: '2026-12-30', amount: 50 }]);
  });

  it('splits installments and gives the last one the rounding', () => {
    const rows = [
      { percent: 33.33, days: 30 },
      { percent: 33.33, days: 60 },
      { percent: 33.34, days: 90 },
    ];
    const due = sampleSchedule('Installments', 0, rows, '2026-11-01', 100.01);
    expect(due.map((d) => d.amount)).toEqual([33.33, 33.33, 33.35]);
    expect(due.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-31', '2027-01-30']);
  });

  it('needs percentages that add up to 100', () => {
    expect(installmentsValid([{ percent: 50 }, { percent: 50 }])).toBe(true);
    expect(installmentsValid([{ percent: 33.3333 }, { percent: 66.6667 }])).toBe(true);
    expect(installmentsValid([{ percent: 60 }, { percent: 30 }])).toBe(false);
    expect(installmentsValid([{ percent: 100 }, { percent: 0 }])).toBe(false);
    expect(installmentsValid([])).toBe(false);
  });
});
