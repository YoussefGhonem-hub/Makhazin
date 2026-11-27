import { daysToDue, depositable, dueBucket, incomingActions, outgoingActions } from './cheque-model';

describe('cheques', () => {
  it('take the steps of their state machine', () => {
    expect(incomingActions('InSafe')).toEqual(['deposit']);
    expect(incomingActions('Deposited')).toEqual(['collect', 'bounce']);
    expect(incomingActions('Collected')).toEqual([]);
    expect(incomingActions('Bounced')).toEqual([]);
    expect(outgoingActions('Issued')).toEqual(['clear', 'cancel']);
    expect(outgoingActions('Cleared')).toEqual([]);
  });

  it('fall due in buckets', () => {
    expect(daysToDue('2026-11-20', '2026-11-22')).toBe(-2);
    expect(daysToDue('2026-12-22', '2026-11-22')).toBe(30);
    expect([-1, 0, 7, 8, 30, 31, 90, 91].map(dueBucket)).toEqual(['overdue', '0-7', '0-7', '8-30', '8-30', '31-90', '31-90', '90+']);
  });

  it('are deposited together only from the safe and in one currency', () => {
    expect(depositable([{ status: 'InSafe', currencyCode: 'EGP' }, { status: 'InSafe', currencyCode: 'EGP' }])).toEqual({ ok: true, currency: 'EGP' });
    expect(depositable([{ status: 'InSafe', currencyCode: 'EGP' }, { status: 'InSafe', currencyCode: 'USD' }]).ok).toBe(false);
    expect(depositable([{ status: 'Deposited', currencyCode: 'EGP' }]).ok).toBe(false);
    expect(depositable([]).ok).toBe(false);
  });
});
