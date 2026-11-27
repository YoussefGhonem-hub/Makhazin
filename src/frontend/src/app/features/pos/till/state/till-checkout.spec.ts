import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncItem, SyncItemResult, SyncRequest, SyncResponse } from '../../../../core/api/api-pos.types';
import { TillChain } from '../data/till-chain';
import { TillConnectivity } from '../data/till-connectivity';
import { TillData } from '../data/till-data';
import { TillDevice } from '../data/till-device';
import { TillNumbers } from '../data/till-numbers';
import { TillQueue } from '../data/till-queue';
import { TillSession } from '../data/till-session';
import { TEST_TENANT, TestClock, numbersDto, provideTillTesting, seedDevice, snapshotDto } from '../data/till-testing';
import { TillDb, type MemoryTillStorage } from '../data/till-storage';
import { etaUuid } from '../engine/eta-receipt';
import { CASHIER, E_RECEIPT, ITEMS, METHODS, PRICING, T, TAXES, UNITS } from '../sale/sale-testing';
import { TillCart } from './till-cart';
import { TillCheckout } from './till-checkout';
import { TillReceipts } from './till-receipts';
import { TillShift } from './till-shift';

// The till's sale path end to end over the data layer (in-memory database, a fake API): numbered, sealed on the chain, saved, queued,
// sent online; a refusal keeps the number and the previousUUID for the rebuild and never moves the chain.
describe('TillCheckout', () => {
  let databases: Map<string, MemoryTillStorage>;
  let online: ReturnType<typeof signal<boolean>>;
  let api: { sync: ReturnType<typeof vi.fn>; heartbeat: ReturnType<typeof vi.fn> };
  let answers: Record<string, Partial<SyncItemResult>>;

  function respond(request: SyncRequest): SyncResponse {
    return {
      serverTime: '2026-11-27T08:00:00Z',
      revoked: false,
      numbers: numbersDto({ receipt: 124, shift: 8, cash: 4 }),
      chainHead: null,
      results: request.items.map((item: SyncItem) => ({ clientId: item.clientId, kind: item.kind, status: 'Accepted', data: null, ...answers[item.kind] })),
    };
  }

  async function boot() {
    TestBed.resetTestingModule();
    const testing = provideTillTesting({ databases, api, clock: new TestClock(), online: () => Promise.resolve(online()) });
    TestBed.configureTestingModule({
      providers: [
        ...testing.providers,
        {
          provide: TillSession,
          useValue: {
            ensureOnline: () => Promise.resolve(online()),
            tenantId: () => TEST_TENANT,
            user: signal({ id: 'user-1', displayName: 'Sara' }),
            can: () => true,
            sessionEnded: signal(false),
          },
        },
        {
          provide: TillConnectivity,
          useValue: { online, browserOnline: online, lastOnlineAt: signal(null), reportFailure: () => undefined, reportSuccess: () => undefined, onOnline: () => () => undefined },
        },
      ],
    });
    await TestBed.inject(TillDb).open(TEST_TENANT);
    await TestBed.inject(TillDevice).load();
    await TestBed.inject(TillNumbers).load();
    await TestBed.inject(TillChain).load();
    await TestBed.inject(TillQueue).load();
    await TestBed.inject(TillData).apply(
      snapshotDto({
        numbers: numbersDto({ receipt: 124, shift: 8, cash: 4 }),
        terminal: { ...snapshotDto().terminal!, paymentMethods: METHODS },
        cashier: CASHIER,
        pricing: PRICING,
        taxes: TAXES,
        eReceipt: E_RECEIPT,
        catalog: { generatedAt: '2026-11-27T08:00:00Z', since: null, changed: ITEMS, units: UNITS, taxCategories: [], scaleFormats: [] },
      }),
    );
    await TestBed.inject(TillShift).load();
    await TestBed.inject(TillReceipts).load();
    return { checkout: TestBed.inject(TillCheckout), cart: TestBed.inject(TillCart), shift: TestBed.inject(TillShift), queue: TestBed.inject(TillQueue), chain: TestBed.inject(TillChain) };
  }

  beforeEach(async () => {
    databases = new Map();
    online = signal(false);
    answers = {};
    api = { sync: vi.fn(async (_device: unknown, request: SyncRequest) => respond(request)), heartbeat: vi.fn() };
    await seedDevice(databases);
  });

  it('sells offline: numbered, sealed on the chain head, saved, queued as the integration tests build it', async () => {
    const { checkout, cart, shift, queue, chain } = await boot();
    expect((await shift.open(500, null)).ok).toBe(true);
    cart.add({ itemId: T.a, quantity: 2 });

    const outcome = await checkout.paySale([{ key: 'c', methodKey: 'cash', kind: 'Cash', amount: 300, reference: null }]);
    expect(outcome.kind).toBe('done');
    if (outcome.kind !== 'done') return;
    const queued = queue.item(outcome.record.id)!;
    expect(queued.item).toMatchObject({ kind: 'Sale', offline: true });
    expect(queued.item.sale).toMatchObject({
      shiftId: shift.current()!.id,
      number: 'T01-02-000124',
      date: '2026-11-27',
      total: 228,
      pricesIncludeTax: true,
      tenders: [{ methodKey: 'cash', amount: 300, reference: null }],
      customerId: null,
      override: null,
    });
    const eReceipt = queued.item.sale!.eReceipt!;
    expect(await etaUuid(eReceipt.json)).toBe(eReceipt.uuid);
    expect(JSON.parse(eReceipt.json).header.previousUUID).toBe('');
    expect((await chain.head())?.uuid).toBe(eReceipt.uuid);
    expect(outcome.record).toMatchObject({ number: 'T01-02-000124', totals: { total: 228, change: 72 } });
    expect(shift.current()!.receiptIds).toEqual([outcome.record.id]);
    expect(cart.isEmpty()).toBe(true);
    expect(api.sync).not.toHaveBeenCalled();
  });

  it('online, a refused sale leaves nothing behind and is rebuilt with the same number and previousUUID', async () => {
    const { checkout, cart, shift, queue, chain } = await boot();
    await shift.open(500, null);
    cart.add({ itemId: T.a, quantity: 1 });
    await checkout.paySale([{ key: 'c', methodKey: 'cash', kind: 'Cash', amount: 114, reference: null }]);
    const head = (await chain.head())!.uuid;

    online.set(true);
    answers = { Sale: { status: 'Refused', code: 'INV_NEGATIVE_STOCK' } };
    cart.add({ itemId: T.b, quantity: 1 });
    const refused = await checkout.paySale([{ key: 'c', methodKey: 'cash', kind: 'Cash', amount: 57, reference: null }]);
    expect(refused).toMatchObject({ kind: 'refused', result: { status: 'Refused', code: 'INV_NEGATIVE_STOCK' } });
    expect(queue.items().filter((q) => q.kind === 'Sale')).toHaveLength(1);
    expect((await chain.head())!.uuid).toBe(head);
    expect(cart.reservation()).toMatchObject({ number: 'T01-02-000125', previousUuid: head });
    expect(shift.current()!.receiptIds).toHaveLength(1);

    answers = {};
    const done = await checkout.paySale([{ key: 'c', methodKey: 'cash', kind: 'Cash', amount: 57, reference: null }]);
    expect(done.kind).toBe('done');
    const sent = (api.sync.mock.calls.at(-1)![1] as SyncRequest).items.find((i) => i.kind === 'Sale')!;
    expect(sent).toMatchObject({ offline: false, sale: { number: 'T01-02-000125' } });
    expect(JSON.parse(sent.sale!.eReceipt!.json).header.previousUUID).toBe(head);
    expect((await chain.head())!.uuid).toBe(sent.sale!.eReceipt!.uuid);
    expect(cart.reservation()).toBeNull();
  });

  it('closes the shift naming every receipt and cash movement, with the local figures', async () => {
    const { checkout, cart, shift, queue } = await boot();
    await shift.open(500, null);
    cart.add({ itemId: T.a, quantity: 1 });
    const sale = await checkout.paySale([{ key: 'c', methodKey: 'cash', kind: 'Cash', amount: 200, reference: null }]);
    await shift.cashMovement({ direction: 'Out', reasonId: 'r-1', amount: 30, notes: null, override: null });
    const outcome = await shift.close([{ methodKey: 'cash', counted: 580 }], null);
    expect(outcome.ok).toBe(true);
    const s = shift.current()!;
    expect(s.status).toBe('closing');
    // 500 + 114 − 30
    expect(s.close?.totals.cashVariance).toBe(-4);
    const close = queue.items().find((q) => q.kind === 'ShiftClose')!.item.shiftClose!;
    expect(close).toMatchObject({ shiftId: s.id, counts: [{ methodKey: 'cash', counted: 580 }], receiptIds: [sale.kind === 'done' ? sale.record.id : ''], cashMovementIds: [s.movements[0].id] });
  });
});
