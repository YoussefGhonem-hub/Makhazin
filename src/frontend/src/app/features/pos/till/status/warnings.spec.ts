import { describe, expect, it } from 'vitest';
import { deadlineLevel, tillWarnings, type TillWarningInput } from './warnings';

const NOW = Date.parse('2026-11-21T08:00:00Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const base: TillWarningInput = { eReceipts: true, oldestUnsent: null, now: NOW, heartbeatLevel: 0, rejected: 0, corrections: 0, revoked: false, sessionEnded: false, etaPending: false };

describe("the till's warnings", () => {
  it('warns at 12 h and 20 h of the oldest unsynced receipt, and at the 24 h deadline', () => {
    expect(deadlineLevel({ ...base, oldestUnsent: hoursAgo(11.9) })).toBe(0);
    expect(deadlineLevel({ ...base, oldestUnsent: hoursAgo(12) })).toBe(12);
    expect(deadlineLevel({ ...base, oldestUnsent: hoursAgo(20.5) })).toBe(20);
    expect(deadlineLevel({ ...base, oldestUnsent: hoursAgo(30) })).toBe(24);
    // The heartbeat's level counts while the till still holds receipts; e-receipts off: no deadline.
    expect(deadlineLevel({ ...base, oldestUnsent: hoursAgo(1), heartbeatLevel: 20 })).toBe(20);
    expect(deadlineLevel({ ...base, oldestUnsent: null, heartbeatLevel: 20 })).toBe(0);
    expect(deadlineLevel({ ...base, eReceipts: false, oldestUnsent: hoursAgo(30) })).toBe(0);
  });

  it('lists them most urgent first', () => {
    const all = tillWarnings({ ...base, oldestUnsent: hoursAgo(13), rejected: 2, corrections: 1, revoked: true, sessionEnded: true, etaPending: true });
    expect(all.map((w) => w.kind)).toEqual(['revoked', 'sessionEnded', 'deadline', 'rejected', 'corrections']);
    expect(tillWarnings({ ...base, etaPending: true })).toEqual([{ kind: 'etaPending' }]);
    expect(tillWarnings({ ...base, eReceipts: false, corrections: 3, etaPending: true, rejected: 1 })).toEqual([{ kind: 'rejected', count: 1 }]);
    expect(tillWarnings(base)).toEqual([]);
  });
});
