import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { TillClock, dateInZone, etaDateTime } from './till-clock';
import { TEST_TENANT, TestClock, provideTillTesting } from './till-testing';
import { TillDb, type MemoryTillStorage } from './till-storage';

describe('TillClock', () => {
  let databases: Map<string, MemoryTillStorage>;
  let local: TestClock;

  async function boot(): Promise<TillClock> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: provideTillTesting({ databases, clock: local }).providers });
    await TestBed.inject(TillDb).open(TEST_TENANT);
    const clock = TestBed.inject(TillClock);
    await clock.load();
    return clock;
  }

  beforeEach(() => {
    databases = new Map();
    local = new TestClock(Date.parse('2026-11-27T08:00:00.000Z'));
  });

  it('uses the local time until the server speaks', async () => {
    const clock = await boot();
    expect(clock.synced()).toBe(false);
    expect(clock.nowIso()).toBe('2026-11-27T08:00:00.000Z');
  });

  it('corrects the local time by the server offset, persisted across a reload', async () => {
    let clock = await boot();
    // The device is 90.5 s behind the server.
    await clock.setServerTime('2026-11-27T08:01:30.500Z');
    expect(clock.offsetMs()).toBe(90_500);
    local.advance(10_000);
    expect(clock.nowIso()).toBe('2026-11-27T08:01:40.500Z');

    clock = await boot();
    expect(clock.synced()).toBe(true);
    expect(clock.nowIso()).toBe('2026-11-27T08:01:40.500Z');

    // A device ahead of the server is pulled back.
    await clock.setServerTime('2026-11-27T07:58:00Z');
    expect(clock.nowIso()).toBe('2026-11-27T07:58:00.000Z');
  });

  it('ignores an unreadable server time', async () => {
    const clock = await boot();
    await clock.setServerTime('not a time');
    await clock.setServerTime(null);
    expect(clock.synced()).toBe(false);
  });

  it('writes the ETA time in UTC to the second, truncated: never ahead of the server', async () => {
    const clock = await boot();
    await clock.setServerTime('2026-11-27T10:15:59.999Z');
    expect(clock.etaIssuedAt()).toBe('2026-11-27T10:15:59Z');
    expect(Date.parse(clock.etaIssuedAt())).toBeLessThanOrEqual(clock.nowMs());
    expect(etaDateTime(Date.parse('2026-01-02T03:04:05.000Z'))).toBe('2026-01-02T03:04:05Z');
    expect(etaDateTime(Date.parse('2026-01-02T03:04:05.999Z'))).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("gives the business date in the company's time zone", async () => {
    const clock = await boot();
    // 23:30 UTC is already the next day in Cairo (UTC+2) and Riyadh (UTC+3), the same day in UTC.
    await clock.setServerTime('2026-11-27T23:30:00Z');
    expect(clock.today('Africa/Cairo')).toBe('2026-11-28');
    expect(clock.today('Asia/Riyadh')).toBe('2026-11-28');
    expect(clock.today('UTC')).toBe('2026-11-27');
    expect(dateInZone(Date.parse('2026-11-27T21:59:00Z'), 'Africa/Cairo')).toBe('2026-11-27');
    // An unknown zone falls back to the device's own instead of throwing.
    expect(clock.today('Mars/Olympus')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
