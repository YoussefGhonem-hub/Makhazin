import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../../core/api/api-error';
import type { SyncItem, SyncItemResult, SyncRequest, SyncResponse } from '../../../../core/api/api-pos.types';
import { TillChain } from './till-chain';
import { TillClock } from './till-clock';
import { TillDevice } from './till-device';
import { isTillError } from './till-env';
import { TillNumbers } from './till-numbers';
import { SYNC_BACKOFF_MAX_MS, SYNC_SENT_RETENTION_MS, TillQueue, backoffDelay, issuedAtOf } from './till-queue';
import { TEST_DEVICE, TEST_TENANT, TestClock, numbersDto, provideTillTesting, seedDevice, syncItem } from './till-testing';
import { TillDb, TillMetaKeys, type MemoryTillStorage } from './till-storage';

type Status = SyncItemResult['status'];

function response(results: SyncItemResult[], overrides: Partial<SyncResponse> = {}): SyncResponse {
  return { serverTime: '2026-11-27T08:00:00Z', results, numbers: numbersDto(), revoked: false, chainHead: null, ...overrides };
}

/** Answers every item of a request with a status (per client id, default Accepted). */
function answer(statuses: Record<string, Status | { status: Status; code?: string; message?: string; details?: unknown }> = {}, overrides: Partial<SyncResponse> = {}) {
  return async (_device: unknown, request: SyncRequest): Promise<SyncResponse> =>
    response(
      request.items.map((item) => {
        const s = statuses[item.clientId] ?? 'Accepted';
        const r = typeof s === 'string' ? { status: s } : s;
        return { clientId: item.clientId, kind: item.kind, status: r.status, code: r.code ?? null, message: r.message ?? null, details: r.details, data: { echo: item.clientId } };
      }),
      overrides,
    );
}

describe('TillQueue', () => {
  let databases: Map<string, MemoryTillStorage>;
  let api: { sync: ReturnType<typeof vi.fn> };
  let clock: TestClock;
  let random: () => number;
  let online: boolean;

  async function boot(): Promise<TillQueue> {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: provideTillTesting({ databases, api, clock, random: () => random(), online: () => Promise.resolve(online) }).providers,
    });
    await TestBed.inject(TillDb).open(TEST_TENANT);
    await TestBed.inject(TillDevice).load();
    await TestBed.inject(TillNumbers).load();
    const queue = TestBed.inject(TillQueue);
    await queue.load();
    return queue;
  }

  function sentRequests(): SyncRequest[] {
    return api.sync.mock.calls.map((c) => c[1] as SyncRequest);
  }

  beforeEach(async () => {
    databases = new Map();
    clock = new TestClock();
    random = () => 0.5;
    online = true;
    api = { sync: vi.fn(answer()) };
    await seedDevice(databases);
  });

  it('stores an item before it resolves, unchanged by later edits of the caller', async () => {
    const queue = await boot();
    const item = syncItem('Sale', 's1');
    const queued = await queue.enqueue(item);
    item.sale!.total = 999;
    expect(queued.state).toBe('pending');
    expect(queued.label).toBe('T01-02-s1');
    const stored = await TestBed.inject(TillDb).storage.get<{ item: SyncItem; state: string }>('queue', 's1');
    expect(stored?.state).toBe('pending');
    expect(stored?.item.sale?.total).toBe(10);
    expect(queue.pendingCount()).toBe(1);

    // The same id again: the same item; other content: refused.
    expect((await queue.enqueue(syncItem('Sale', 's1', { sequence: queued.item.sequence, sale: queued.item.sale }))).clientId).toBe('s1');
    await expect(queue.enqueue(syncItem('Sale', 's1'))).rejects.toSatisfy((e: unknown) => isTillError(e, 'TILL_QUEUE_DUPLICATE'));
  });

  it("sends a batch in the server's processing order, with the device's credentials", async () => {
    const queue = await boot();
    await queue.enqueue(syncItem('ShiftClose', 'close-1', {}, 'shift-1'));
    await queue.enqueue(syncItem('CashMovement', 'cash-1', {}, 'shift-1'));
    await queue.enqueue(syncItem('Sale', 'sale-1', {}, 'shift-1'));
    await queue.enqueue(syncItem('ShiftOpen', 'shift-1', { createdAt: '2026-11-27T07:00:00Z' }));
    await queue.enqueue(syncItem('Customer', 'cust-1'));
    await queue.enqueue(syncItem('Return', 'ret-1', {}, 'shift-1'));

    await queue.flush();

    expect(api.sync).toHaveBeenCalledTimes(1);
    expect(api.sync.mock.calls[0][0]).toEqual({ deviceId: TEST_DEVICE, key: 'secret-key' });
    expect(sentRequests()[0].items.map((i) => i.clientId)).toEqual(['cust-1', 'shift-1', 'sale-1', 'ret-1', 'cash-1', 'close-1']);
    expect(queue.pendingCount()).toBe(0);
    expect(queue.items().every((q) => q.state === 'sent' && q.attempts === 1 && q.result?.status === 'Accepted')).toBe(true);
    expect(queue.lastSyncAt()).toBe(new Date(clock.ms).toISOString());
  });

  it('sends at most 500 items a request', async () => {
    const queue = await boot();
    for (let i = 0; i < 620; i++) await queue.enqueue(syncItem('Sale', `s${String(i).padStart(4, '0')}`));
    await queue.flush();
    expect(sentRequests().map((r) => r.items.length)).toEqual([500, 120]);
    expect(queue.pendingCount()).toBe(0);
  });

  it('maps each result status to a state', async () => {
    const queue = await boot();
    for (const id of ['acc', 'dup', 'pen', 'fail', 'ref', 'rej']) await queue.enqueue(syncItem(id === 'pen' ? 'ShiftClose' : 'Sale', id));
    api.sync.mockImplementation(
      answer({
        dup: 'Duplicate',
        pen: { status: 'Pending', code: 'POS_CLOSE_WAITING', details: { missing: ['x'] } },
        fail: { status: 'Failed', code: 'POS_SYNC_FAILED', message: 'deadlock' },
        ref: { status: 'Refused', code: 'INV_NEGATIVE_STOCK' },
        rej: { status: 'Rejected', code: 'POS_NUMBER_INVALID', details: { number: 'X' } },
      }),
    );
    const seen: string[] = [];
    queue.onResult((result, item) => seen.push(`${item.clientId}:${result.status}:${item.state}`));

    await queue.flush();

    const state = (id: string) => queue.item(id)!;
    expect(state('acc').state).toBe('sent');
    expect(state('dup').state).toBe('sent');
    expect(state('dup').result?.status).toBe('Duplicate');
    expect(state('pen').state).toBe('waiting');
    expect(state('fail').state).toBe('failed');
    expect(state('fail').lastError).toMatchObject({ status: 'Failed', code: 'POS_SYNC_FAILED', message: 'deadlock' });
    expect(state('ref').state).toBe('rejected');
    expect(state('ref').lastError).toMatchObject({ status: 'Refused', code: 'INV_NEGATIVE_STOCK' });
    expect(state('rej').state).toBe('rejected');
    expect(state('rej').lastError).toMatchObject({ status: 'Rejected', code: 'POS_NUMBER_INVALID', details: { number: 'X' } });
    expect(queue.rejected().map((q) => q.clientId).sort()).toEqual(['ref', 'rej']);
    expect(queue.waiting().map((q) => q.clientId)).toEqual(['pen']);
    expect(queue.pendingCount()).toBe(4);
    expect(seen).toContain('acc:Accepted:sent');
    expect(seen).toContain('rej:Rejected:rejected');

    // Persisted: a reload sees the same states.
    const reloaded = await boot();
    expect(reloaded.item('fail')?.state).toBe('failed');
    expect(reloaded.item('rej')?.state).toBe('rejected');
  });

  it('retries a failed item with exponential backoff and jitter (injected clock and randomness)', async () => {
    const queue = await boot();
    await queue.enqueue(syncItem('Sale', 'f1'));
    api.sync.mockImplementation(answer({ f1: { status: 'Failed', code: 'POS_SYNC_FAILED' } }));

    const delays: number[] = [];
    for (let attempt = 1; attempt <= 9; attempt++) {
      await queue.flush();
      const q = queue.item('f1')!;
      expect(q.attempts).toBe(attempt);
      delays.push(Date.parse(q.nextAttemptAt!) - clock.ms);
      // Not before its time…
      clock.advance(delays[delays.length - 1] - 1);
      await queue.flush();
      expect(api.sync).toHaveBeenCalledTimes(attempt);
      clock.advance(1);
    }
    expect(delays).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000, 600_000, 600_000]);

    // ±20 % jitter.
    expect(backoffDelay(1, () => 0)).toBe(4_000);
    expect(backoffDelay(1, () => 0.999999)).toBeCloseTo(6_000, -1);
    expect(backoffDelay(3, () => 0.25)).toBe(18_000);
    expect(backoffDelay(30, () => 0.999999)).toBe(SYNC_BACKOFF_MAX_MS);
    expect(backoffDelay(30, () => 0)).toBe(480_000);
  });

  it('a network error keeps the whole batch as it was and backs the queue off', async () => {
    const queue = await boot();
    await queue.enqueue(syncItem('Sale', 'a'));
    await queue.enqueue(syncItem('Sale', 'b'));
    api.sync.mockRejectedValueOnce(new ApiError(0, 'NETWORK'));

    await queue.flush();

    expect(queue.items().map((q) => [q.clientId, q.state, q.attempts])).toEqual([
      ['a', 'pending', 1],
      ['b', 'pending', 1],
    ]);
    expect(queue.item('a')?.lastError).toMatchObject({ status: 'network', code: 'NETWORK' });
    expect(queue.lastError()).toMatchObject({ status: 0, code: 'NETWORK' });

    // The queue waits 5 s (attempt 1) before trying again.
    await queue.flush();
    expect(api.sync).toHaveBeenCalledTimes(1);
    clock.advance(5_000);
    await queue.flush();
    expect(api.sync).toHaveBeenCalledTimes(2);
    expect(queue.pendingCount()).toBe(0);
    expect(queue.lastError()).toBeNull();
    // Sent twice with the very same content.
    expect(sentRequests()[0].items).toEqual(sentRequests()[1].items);
  });

  it('a 5xx keeps the batch too', async () => {
    const queue = await boot();
    await queue.enqueue(syncItem('Sale', 'a'));
    api.sync.mockRejectedValueOnce(new ApiError(503, 'INTERNAL_ERROR'));
    await queue.flush();
    expect(queue.item('a')?.state).toBe('pending');
    expect(queue.lastError()).toMatchObject({ status: 503 });
  });

  it('a 400 for a batch halves it until the unreadable item is alone, which is rejected; the others go through', async () => {
    const queue = await boot();
    for (const id of ['a', 'b', 'c', 'bad']) await queue.enqueue(syncItem('Sale', id));
    api.sync.mockImplementation(async (device: unknown, request: SyncRequest) => {
      if (request.items.some((i) => i.clientId === 'bad')) throw new ApiError(400, 'VALIDATION_FAILED');
      return answer()(device, request);
    });

    await queue.flush();

    expect(queue.item('bad')?.state).toBe('rejected');
    expect(queue.item('bad')?.lastError).toMatchObject({ status: 'Rejected', code: 'VALIDATION_FAILED' });
    expect(['a', 'b', 'c'].map((id) => queue.item(id)?.state)).toEqual(['sent', 'sent', 'sent']);
  });

  it('a waiting close goes again with the next batch, or alone after its backoff', async () => {
    const queue = await boot();
    await queue.enqueue(syncItem('ShiftClose', 'close'));
    api.sync.mockImplementationOnce(answer({ close: { status: 'Pending', code: 'POS_CLOSE_WAITING' } }));
    await queue.flush();
    expect(queue.item('close')?.state).toBe('waiting');

    // Alone, before its backoff: not sent.
    await queue.flush();
    expect(api.sync).toHaveBeenCalledTimes(1);

    // With another item: it rides along, after it.
    await queue.enqueue(syncItem('Sale', 'late-sale'));
    await queue.flush();
    expect(sentRequests()[1].items.map((i) => i.clientId)).toEqual(['late-sale', 'close']);
    expect(queue.item('close')?.state).toBe('sent');
  });

  it('reports what it still holds after the batch with each sync', async () => {
    const queue = await boot();
    const ereceipt = JSON.stringify({ header: { dateTimeIssued: '2026-11-27T05:00:00Z', receiptNumber: 'T01-02-000001' } });
    await queue.enqueue(syncItem('Sale', 'old', { sale: { ...syncItem('Sale', 'x').sale!, eReceipt: { json: ereceipt, uuid: 'u' } } }));
    await queue.enqueue(syncItem('Sale', 'new', { createdAt: '2026-11-27T07:30:00Z' }));
    await queue.enqueue(syncItem('Customer', 'cust'));
    expect(queue.item('old')?.receiptIssuedAt).toBe('2026-11-27T05:00:00Z');
    expect(queue.oldestUnsentReceiptAt()).toBe('2026-11-27T05:00:00Z');
    expect(queue.report()).toEqual({ pending: 2, oldestIssuedAt: '2026-11-27T05:00:00Z' });

    // A request with the customer alone reports the two sales still held.
    await queue.sendNow('cust');
    expect(sentRequests()[0].items.map((i) => i.clientId)).toEqual(['cust']);
    expect(sentRequests()[0].queue).toEqual({ pending: 2, oldestIssuedAt: '2026-11-27T05:00:00Z' });

    // The batch with both sales reports nothing left.
    await queue.flush();
    expect(sentRequests()[1].queue).toEqual({ pending: 0, oldestIssuedAt: null });
    expect(queue.oldestUnsentReceiptAt()).toBeNull();
  });

  it('applies the answer: numbers, clock, chain head', async () => {
    const queue = await boot();
    await TestBed.inject(TillNumbers).reset(TEST_DEVICE, numbersDto({ receipt: 1 }));
    await queue.enqueue(syncItem('Sale', 's'));
    api.sync.mockImplementation(
      answer(
        {},
        {
          serverTime: '2026-11-27T08:10:00Z',
          numbers: numbersDto({ receipt: 300 }),
          chainHead: { uuid: 'head', receiptNumber: 'T01-02-000299', sequence: 299, dateTimeIssued: '2026-11-27T07:00:00Z' },
        },
      ),
    );
    await queue.flush();
    expect(TestBed.inject(TillClock).offsetMs()).toBe(10 * 60_000);
    expect((await TestBed.inject(TillNumbers).next('Receipt')).sequence).toBe(300);
    expect((await TestBed.inject(TillChain).head())?.uuid).toBe('head');
  });

  it('revoked: the device is marked and the cache wiped; the queue keeps its items', async () => {
    const queue = await boot();
    const storage = TestBed.inject(TillDb).storage;
    await storage.put('items', 'i1', { id: 'i1' });
    await queue.enqueue(syncItem('Sale', 'before'));
    await queue.enqueue(syncItem('Sale', 'after'));
    api.sync.mockImplementation(answer({ after: { status: 'Rejected', code: 'POS_DEVICE_REVOKED' } }, { revoked: true }));

    await queue.flush();

    expect(TestBed.inject(TillDevice).revoked()).toBe(true);
    expect((await storage.get<{ revokedAt: string }>('meta', TillMetaKeys.device))?.revokedAt).toBeTruthy();
    expect(await storage.getAll('items')).toEqual([]);
    expect(queue.item('before')?.state).toBe('sent');
    expect(queue.item('after')?.state).toBe('rejected');
    expect((await storage.getAll('queue')).length).toBe(2);
  });

  describe('sendNow (the customer at the counter)', () => {
    it('sends the item at once and answers its result', async () => {
      const queue = await boot();
      await queue.enqueue(syncItem('Sale', 'now', { offline: false }));
      const result = await queue.sendNow('now');
      expect(result?.status).toBe('Accepted');
      expect(queue.item('now')?.state).toBe('sent');
    });

    it('sends what it depends on first (its shift open, a customer), not later items', async () => {
      const queue = await boot();
      await queue.enqueue(syncItem('ShiftOpen', 'shift-1'));
      await queue.enqueue(syncItem('Customer', 'cust'));
      await queue.enqueue(syncItem('Sale', 'now', { offline: false }, 'shift-1'));
      await queue.enqueue(syncItem('ShiftClose', 'close', {}, 'shift-1'));
      await queue.sendNow('now');
      expect(sentRequests()[0].items.map((i) => i.clientId)).toEqual(['cust', 'shift-1', 'now']);
      expect(queue.item('close')?.state).toBe('pending');
    });

    it('answers null on a network error; the item stays pending and is sent again unchanged', async () => {
      const queue = await boot();
      await queue.enqueue(syncItem('Sale', 'now', { offline: false }));
      api.sync.mockRejectedValueOnce(new ApiError(0, 'NETWORK'));

      expect(await queue.sendNow('now')).toBeNull();
      expect(queue.item('now')?.state).toBe('pending');

      clock.advance(5_000);
      await queue.flush();
      expect(queue.item('now')?.state).toBe('sent');
      expect(sentRequests()).toHaveLength(2);
      expect(sentRequests()[1].items[0]).toEqual(sentRequests()[0].items[0]);
      expect(sentRequests()[1].items[0].offline).toBe(false);
    });

    it('an unanswered online item becomes offline (the receipt was printed); an answered one does not change', async () => {
      const queue = await boot();
      await queue.enqueue(syncItem('Sale', 'now', { offline: false }));
      await queue.enqueue(syncItem('Sale', 'done', { offline: false }));
      api.sync.mockRejectedValueOnce(new ApiError(0, 'NETWORK'));
      expect(await queue.sendNow('now')).toBeNull();

      expect((await queue.markOffline('now'))?.item.offline).toBe(true);
      expect((await TestBed.inject(TillDb).storage.get<{ item: SyncItem }>('queue', 'now'))?.item.offline).toBe(true);

      api.sync.mockImplementation(answer());
      expect((await queue.sendNow('done'))?.status).toBe('Accepted');
      expect((await queue.markOffline('done'))?.item.offline).toBe(false);

      clock.advance(5_000);
      await queue.flush();
      const resent = sentRequests().at(-1)!.items.find((i) => i.clientId === 'now');
      expect(resent?.offline).toBe(true);
      expect(queue.item('now')?.state).toBe('sent');
    });

    it('answers null offline or without a session, sending nothing', async () => {
      const queue = await boot();
      await queue.enqueue(syncItem('Sale', 'now', { offline: false }));
      online = false;
      expect(await queue.sendNow('now')).toBeNull();
      expect(api.sync).not.toHaveBeenCalled();
    });

    it('a Refused online item can be removed (nothing was stored on the server)', async () => {
      const queue = await boot();
      await queue.enqueue(syncItem('Sale', 'now', { offline: false }));
      api.sync.mockImplementation(answer({ now: { status: 'Refused', code: 'POS_DISCOUNT_ABOVE_LIMIT' } }));
      expect((await queue.sendNow('now'))?.status).toBe('Refused');
      await queue.remove('now');
      expect(queue.item('now')).toBeNull();
      expect(await TestBed.inject(TillDb).storage.get('queue', 'now')).toBeUndefined();
    });
  });

  it('retry and discard a rejected item; remove refuses an item the server has', async () => {
    const queue = await boot();
    await queue.enqueue(syncItem('Sale', 'r'));
    await queue.enqueue(syncItem('Sale', 'ok'));
    api.sync.mockImplementationOnce(answer({ r: { status: 'Rejected', code: 'POS_SHIFT_NOT_FOUND' } }));
    await queue.flush();

    await expect(queue.remove('ok')).rejects.toSatisfy((e: unknown) => isTillError(e, 'TILL_QUEUE_NOT_ALLOWED'));
    await expect(queue.remove('r')).rejects.toSatisfy((e: unknown) => isTillError(e, 'TILL_QUEUE_NOT_ALLOWED'));

    // Never resent on its own.
    await queue.flush();
    expect(api.sync).toHaveBeenCalledTimes(1);

    await queue.retry('r');
    expect(queue.item('r')?.state).toBe('pending');
    api.sync.mockImplementationOnce(answer({ r: { status: 'Rejected', code: 'POS_SHIFT_NOT_FOUND' } }));
    await queue.flush();
    expect(queue.item('r')?.state).toBe('rejected');

    await queue.discard('r');
    expect(queue.item('r')?.state).toBe('discarded');
    expect(queue.pendingCount()).toBe(0);
    expect((await TestBed.inject(TillDb).storage.get<{ state: string }>('queue', 'r'))?.state).toBe('discarded');
  });

  it('an item left sending (the page closed mid-request) is pending again after a reload', async () => {
    const queue = await boot();
    await queue.enqueue(syncItem('Sale', 's'));
    let release!: () => void;
    api.sync.mockImplementationOnce(() => new Promise((_, reject) => (release = () => reject(new ApiError(0, 'NETWORK')))));
    const flushing = queue.flush();
    await vi.waitFor(() => expect(api.sync).toHaveBeenCalled());
    expect(queue.item('s')?.state).toBe('sending');

    const reloaded = await boot();
    expect(reloaded.item('s')?.state).toBe('pending');
    release();
    await flushing.catch(() => undefined);
  });

  it('drops sent items after 7 days', async () => {
    let queue = await boot();
    await queue.enqueue(syncItem('Sale', 's'));
    await queue.enqueue(syncItem('Sale', 'kept'));
    api.sync.mockImplementationOnce(answer({ kept: { status: 'Rejected', code: 'POS_NUMBER_INVALID' } }));
    await queue.flush();
    clock.advance(SYNC_SENT_RETENTION_MS + 1);
    queue = await boot();
    expect(queue.item('s')).toBeNull();
    expect(queue.item('kept')?.state).toBe('rejected');
  });

  it('does nothing offline or without a device', async () => {
    let queue = await boot();
    await queue.enqueue(syncItem('Sale', 's'));
    online = false;
    await queue.flush();
    expect(api.sync).not.toHaveBeenCalled();

    online = true;
    await TestBed.inject(TillDb).storage.delete('meta', TillMetaKeys.device);
    queue = await boot();
    expect(TestBed.inject(TillDevice).registered()).toBe(false);
    await queue.flush();
    expect(api.sync).not.toHaveBeenCalled();
  });

  it('flushes after an enqueue once started', async () => {
    const queue = await boot();
    queue.start();
    await queue.enqueue(syncItem('Sale', 's'));
    await vi.waitFor(() => expect(queue.item('s')?.state).toBe('sent'));
    queue.stop();
  });

  it("a sale's issue time is its e-receipt's dateTimeIssued, else its createdAt", () => {
    expect(issuedAtOf(syncItem('Sale', 'x', { createdAt: '2026-11-27T01:00:00Z' }))).toBe('2026-11-27T01:00:00Z');
    expect(issuedAtOf(syncItem('Customer', 'c'))).toBeNull();
  });
});
