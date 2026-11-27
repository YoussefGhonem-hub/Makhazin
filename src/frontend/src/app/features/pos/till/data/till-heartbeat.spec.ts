import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../../core/api/api-error';
import type { DeviceHeartbeatResponse } from '../../../../core/api/api-pos.types';
import { TillChain } from './till-chain';
import { TillClock } from './till-clock';
import { TillConnectivity } from './till-connectivity';
import { TillDevice } from './till-device';
import { TILL_APP_VERSION } from './till-env';
import { TillHeartbeat } from './till-heartbeat';
import { TillQueue } from './till-queue';
import { TEST_TENANT, TestClock, provideTillTesting, seedDevice, syncItem } from './till-testing';
import { TillDb, type MemoryTillStorage } from './till-storage';

describe('TillHeartbeat', () => {
  let databases: Map<string, MemoryTillStorage>;
  let api: { heartbeat: ReturnType<typeof vi.fn> };
  const answer: DeviceHeartbeatResponse = {
    serverTime: '2026-11-27T08:02:00Z',
    revoked: false,
    etaSerial: 'MKZ-1',
    etaState: 'Active',
    alertLevel: 12,
    submitBy: '2026-11-28T05:00:00Z',
    chainHead: { uuid: 'h', receiptNumber: 'T01-02-000010', sequence: 10, dateTimeIssued: '2026-11-27T05:00:00Z' },
  };

  async function boot(): Promise<TillHeartbeat> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [...provideTillTesting({ databases, api, clock: new TestClock() }).providers, { provide: TILL_APP_VERSION, useValue: '1.2.3' }],
    });
    await TestBed.inject(TillDb).open(TEST_TENANT);
    await TestBed.inject(TillDevice).load();
    await TestBed.inject(TillQueue).load();
    return TestBed.inject(TillHeartbeat);
  }

  beforeEach(async () => {
    databases = new Map();
    api = { heartbeat: vi.fn(async () => answer) };
    await seedDevice(databases);
  });

  it('reports the queue, model and OS; keeps the answer; corrects the clock; adopts the chain head', async () => {
    const heartbeat = await boot();
    await TestBed.inject(TillQueue).enqueue(syncItem('Sale', 's1', { createdAt: '2026-11-27T05:00:00Z' }));

    expect(await heartbeat.beat()).toEqual(answer);

    const body = api.heartbeat.mock.calls[0][1];
    expect(body).toMatchObject({ pending: 1, oldestIssuedAt: '2026-11-27T05:00:00Z', appVersion: '1.2.3' });
    expect(body.posModelFramework).toMatch(/^Makhazin PWA/);
    expect(heartbeat.last()?.alertLevel).toBe(12);
    expect(TestBed.inject(TillClock).offsetMs()).toBe(2 * 60_000);
    expect((await TestBed.inject(TillChain).head())?.uuid).toBe('h');
  });

  it('revoked: marks the device and wipes the cache', async () => {
    api.heartbeat.mockResolvedValue({ ...answer, revoked: true });
    const heartbeat = await boot();
    await TestBed.inject(TillDb).storage.put('items', 'i', { id: 'i' });
    await heartbeat.beat();
    expect(TestBed.inject(TillDevice).revoked()).toBe(true);
    expect(await TestBed.inject(TillDb).storage.getAll('items')).toEqual([]);
  });

  it('a network failure is reported to the connectivity, not thrown', async () => {
    api.heartbeat.mockRejectedValue(new ApiError(0, 'NETWORK'));
    const heartbeat = await boot();
    expect(await heartbeat.beat()).toBeNull();
    expect(TestBed.inject(TillConnectivity).online()).toBe(false);
    expect(heartbeat.error()).toBeInstanceOf(ApiError);
  });
});
