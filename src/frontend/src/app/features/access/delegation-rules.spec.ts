import { DelegationDraft, delegationProblems, delegationRequest, delegationStatus, localInstant } from './delegation-rules';

const now = new Date(2026, 10, 22, 9, 30);

function draft(overrides: Partial<DelegationDraft> = {}): DelegationDraft {
  return { fromUserId: 'me', toUserId: 'u2', startDate: null, startTime: null, endDate: '2026-12-05', endTime: null, documentTypeKey: null, reason: '', ...overrides };
}

describe('delegation status (it ends by itself; ending it early revokes it)', () => {
  const period = { startsAt: new Date(2026, 10, 20).toISOString(), endsAt: new Date(2026, 10, 25).toISOString(), revokedAt: null };

  it('is scheduled before its start, active during, ended after', () => {
    expect(delegationStatus(period, new Date(2026, 10, 19))).toBe('scheduled');
    expect(delegationStatus(period, now)).toBe('active');
    expect(delegationStatus(period, new Date(2026, 10, 25))).toBe('ended');
  });

  it('is revoked once ended early, whatever the dates', () => {
    expect(delegationStatus({ ...period, revokedAt: now.toISOString() }, now)).toBe('revoked');
  });
});

describe('the delegation form', () => {
  it('ends at the end of the chosen day unless a time is given', () => {
    expect(localInstant('2026-12-05', null, 'end')).toEqual(new Date(2026, 11, 5, 23, 59, 59));
    expect(localInstant('2026-12-05', '17:30', 'end')).toEqual(new Date(2026, 11, 5, 17, 30));
    expect(localInstant('2026-12-01', null, 'start')).toEqual(new Date(2026, 11, 1, 0, 0));
  });

  it('accepts a delegation that starts now and ends later', () => {
    expect(delegationProblems(draft(), 'me', now)).toEqual([]);
  });

  it('needs someone else to hand over to, and an end', () => {
    expect(delegationProblems(draft({ toUserId: null, endDate: null }), 'me', now)).toEqual([
      { field: 'toUserId', code: 'REQUIRED' },
      { field: 'endDate', code: 'REQUIRED' },
    ]);
    expect(delegationProblems(draft({ toUserId: 'me', fromUserId: null }), 'me', now)).toEqual([{ field: 'toUserId', code: 'SAME_USER' }]);
  });

  it('refuses an end before the start, in the past, or more than a year after the start', () => {
    expect(delegationProblems(draft({ startDate: '2026-12-10' }), 'me', now)).toEqual([{ field: 'endDate', code: 'ENDS_BEFORE_START' }]);
    expect(delegationProblems(draft({ startDate: '2026-11-01', endDate: '2026-11-10' }), 'me', now)).toEqual([{ field: 'endDate', code: 'OUT_OF_RANGE' }]);
    expect(delegationProblems(draft({ endDate: '2028-01-01' }), 'me', now)).toEqual([{ field: 'endDate', code: 'OUT_OF_RANGE' }]);
  });

  it('builds the request: no start when it starts now, no "from" for one\'s own approvals', () => {
    const request = delegationRequest(draft({ documentTypeKey: 'sa.order', reason: '  Annual leave ' }), 'me', now);
    expect(request).toEqual({
      toUserId: 'u2',
      endsAt: new Date(2026, 11, 5, 23, 59, 59).toISOString(),
      startsAt: null,
      fromUserId: null,
      documentTypeKey: 'sa.order',
      reason: 'Annual leave',
    });
    const forSomeone = delegationRequest(draft({ fromUserId: 'u3', startDate: '2026-11-24', startTime: '08:00' }), 'me', now);
    expect(forSomeone.fromUserId).toBe('u3');
    expect(forSomeone.startsAt).toBe(new Date(2026, 10, 24, 8, 0).toISOString());
  });
});
