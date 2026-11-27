import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { Subject, type Observable } from 'rxjs';
import { ApiError } from '../../../../core/api/api-error';
import { PosApi } from '../../../../core/api/api-pos';
import type { PosItemStatus, PosQueueStatus, PosSyncKind, SyncItem, SyncItemResult, SyncResponse } from '../../../../core/api/api-pos.types';
import { syncOrder } from '../engine/pos-rules';
import { TillChain } from './till-chain';
import { TillClock } from './till-clock';
import { TillConnectivity } from './till-connectivity';
import { TillDevice } from './till-device';
import { TILL_NOW, TILL_RANDOM, TillError, isUnsentState } from './till-env';
import { TillNumbers } from './till-numbers';
import { TillSession } from './till-session';
import { TillDb, TillMetaKeys, type TillEntry } from './till-storage';

/**
 * - `pending`: to send. `sending`: in a request now (back to pending after a reload).
 * - `sent`: Accepted or Duplicate (kept 7 days with its result).
 * - `waiting`: a ShiftClose answered Pending (`POS_CLOSE_WAITING`): sent again with later batches.
 * - `failed`: answered Failed (a closed period, a lock timeout…): sent again after its backoff.
 * - `rejected`: Rejected or Refused: never sent again on its own (retry, discard, or remove a refused online item).
 * - `discarded`: given up by the user, kept for the record.
 */
export type QueueState = 'pending' | 'sending' | 'sent' | 'waiting' | 'failed' | 'rejected' | 'discarded';

/** Why an item is not sent yet: the server's answer, or the network (`network`: no answer, or a 5xx). */
export interface QueueItemError {
  status: PosItemStatus | 'network';
  code?: string | null;
  message?: string | null;
  details?: unknown;
  at: string;
}

export interface QueuedItem {
  clientId: string;
  kind: PosSyncKind;
  /** Exactly as first enqueued, but for `offline` ({@link TillQueue.markOffline}): the server compares a resent item's content hash (`POS_CLIENT_ID_CONFLICT`). */
  item: SyncItem;
  state: QueueState;
  /** Requests that carried it. */
  attempts: number;
  /** A failed (or waiting) item is not sent alone before this time. */
  nextAttemptAt?: string | null;
  enqueuedAt: string;
  firstSentAt?: string | null;
  sentAt?: string | null;
  discardedAt?: string | null;
  /** For the screen: the receipt, shift or movement number, the customer's name. */
  label: string;
  /** A sale or return: its ETA `dateTimeIssued` when it has an e-receipt, else its `createdAt` (the 24-hour clock of D11). */
  receiptIssuedAt?: string | null;
  lastError?: QueueItemError | null;
  result?: SyncItemResult | null;
}

export interface EnqueueMeta {
  label?: string | null;
  receiptIssuedAt?: string | null;
}

/** A failure of the queue as a whole (no answer for a batch). */
export interface QueueFailure {
  /** HTTP status; 0 for the network. */
  status: number;
  code: string;
  at: string;
}

export const SYNC_BATCH_MAX = 500;
export const SYNC_BACKOFF_BASE_MS = 5_000;
export const SYNC_BACKOFF_MAX_MS = 10 * 60_000;
export const SYNC_FLUSH_INTERVAL_MS = 15_000;
export const SYNC_SENT_RETENTION_MS = 7 * 86_400_000;

/**
 * The delay before try number `attempts + 1`: 5 s × 2^(attempts − 1), ±20 % jitter (`random` in [0, 1): 0.5 is none), never above
 * 10 minutes.
 */
export function backoffDelay(attempts: number, random: () => number): number {
  const base = Math.min(SYNC_BACKOFF_MAX_MS, SYNC_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
  const jitter = 1 + (random() * 2 - 1) * 0.2;
  return Math.round(Math.min(SYNC_BACKOFF_MAX_MS, base * jitter));
}

interface SendOutcome {
  outcome: 'ok' | 'shrink' | 'stop';
  results: Map<string, SyncItemResult>;
}

/**
 * The sync queue (ADR 0015 §5.3): every item the till makes (customers, shift opens and closes, sales, returns, cash movements) is
 * stored here before anything else happens, then sent in batches of ≤ 500 in the server's processing order (`syncOrder`). The server
 * is idempotent by client id, so a batch whose answer was lost is simply sent again, unchanged.
 */
@Injectable({ providedIn: 'root' })
export class TillQueue {
  private readonly db = inject(TillDb);
  private readonly api = inject(PosApi);
  private readonly device = inject(TillDevice);
  private readonly numbers = inject(TillNumbers);
  private readonly clock = inject(TillClock);
  private readonly chain = inject(TillChain);
  private readonly session = inject(TillSession);
  private readonly connectivity = inject(TillConnectivity);
  private readonly now = inject(TILL_NOW);
  private readonly random = inject(TILL_RANDOM);

  private map = new Map<string, QueuedItem>();
  private readonly revision = signal(0);
  private readonly syncingState = signal(false);
  private readonly lastSync = signal<string | null>(null);
  private readonly failure = signal<QueueFailure | null>(null);
  private readonly resultSubject = new Subject<{ result: SyncItemResult; item: QueuedItem }>();
  private readonly listeners = new Set<(result: SyncItemResult, item: QueuedItem) => void>();
  private lane: Promise<unknown> = Promise.resolve();
  private flushing: Promise<void> | null = null;
  private flushAgain = false;
  private queueAttempts = 0;
  private nextFlushAt = 0;
  private batchLimit = SYNC_BATCH_MAX;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopOnline: (() => void) | null = null;

  /** Oldest first. */
  readonly items = computed(() => {
    this.revision();
    return [...this.map.values()].sort((a, b) => compare(a.enqueuedAt, b.enqueuedAt) || (a.item.sequence ?? 0) - (b.item.sequence ?? 0));
  });
  /** Everything that has not reached the server (and was not discarded). */
  readonly pendingCount = computed(() => this.items().filter((q) => isUnsentState(q.state)).length);
  readonly rejected = computed(() => this.items().filter((q) => q.state === 'rejected'));
  readonly waiting = computed(() => this.items().filter((q) => q.state === 'waiting'));
  readonly failed = computed(() => this.items().filter((q) => q.state === 'failed'));
  /** The oldest sale or return not on the server yet (D11: due at the ETA within 24 hours of it). */
  readonly oldestUnsentReceiptAt = computed(() => oldestReceipt(this.items().filter((q) => isUnsentState(q.state))));
  readonly syncing = this.syncingState.asReadonly();
  readonly lastSyncAt = this.lastSync.asReadonly();
  readonly lastError = this.failure.asReadonly();
  /** Each result as it arrives (the till updates its own receipts: server id and number, e-receipt state). */
  readonly results$: Observable<{ result: SyncItemResult; item: QueuedItem }> = this.resultSubject.asObservable();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** Reads the queue from the open database: an item left `sending` (the page closed mid-request) is pending again. */
  async load(): Promise<void> {
    const storage = this.db.storage;
    const items = await storage.getAll<QueuedItem>('queue');
    const interrupted = items.filter((q) => q.state === 'sending').map((q): QueuedItem => ({ ...q, state: 'pending' }));
    if (interrupted.length) await storage.putMany('queue', interrupted.map((q): TillEntry<QueuedItem> => [q.clientId, q]));
    const byId = new Map(items.map((q) => [q.clientId, q]));
    for (const q of interrupted) byId.set(q.clientId, q);
    this.map = byId;
    this.bump();
    const state = await storage.get<{ lastSyncAt?: string | null }>('meta', TillMetaKeys.queueState);
    this.lastSync.set(state?.lastSyncAt ?? null);
    await this.purge();
  }

  /**
   * Stores an item (state pending) before it resolves. The caller builds it: `clientId` = `crypto.randomUUID()`, `createdAt` from the
   * till clock, `sequence` from `TillNumbers.nextItemSequence()`, `offline`. The same client id again with the same content answers the
   * stored item; with other content `TILL_QUEUE_DUPLICATE`.
   */
  async enqueue(item: SyncItem, meta: EnqueueMeta = {}): Promise<QueuedItem> {
    const existing = this.map.get(item.clientId) ?? (await this.db.storage.get<QueuedItem>('queue', item.clientId));
    if (existing) {
      if (JSON.stringify(existing.item) === JSON.stringify(item)) return existing;
      throw new TillError('TILL_QUEUE_DUPLICATE', `Another item with the client id ${item.clientId} is queued.`);
    }
    const queued: QueuedItem = {
      clientId: item.clientId,
      kind: item.kind,
      item: copy(item),
      state: 'pending',
      attempts: 0,
      nextAttemptAt: null,
      enqueuedAt: this.iso(),
      label: meta.label ?? labelOf(item),
      receiptIssuedAt: meta.receiptIssuedAt ?? issuedAtOf(item),
      lastError: null,
      result: null,
    };
    await this.save([queued]);
    if (this.timer !== null) void this.flush();
    return queued;
  }

  item(clientId: string): QueuedItem | null {
    return this.map.get(clientId) ?? null;
  }

  /**
   * Sends what is ready, in batches, while the server answers: pending items, failed ones whose backoff passed, waiting closes (with
   * any other batch, or alone once their backoff passed). Does nothing offline, without a device or a session, or during the queue's
   * own backoff after a network failure. One flush at a time; a call during one runs another after it.
   */
  flush(): Promise<void> {
    if (this.flushing) {
      this.flushAgain = true;
      return this.flushing;
    }
    this.flushing = this.runFlush().finally(() => {
      this.flushing = null;
      if (this.flushAgain) {
        this.flushAgain = false;
        void this.flush();
      }
    });
    return this.flushing;
  }

  /**
   * The online sale path (the customer at the counter): sends this item now, with the queued items it may depend on (customers, its
   * shift's open, what comes before it in the server's order). Its result; null when no answer came (offline, network error, no
   * session): the item stays queued, unchanged, and is sent again by the queue.
   */
  async sendNow(clientId: string): Promise<SyncItemResult | null> {
    const target = this.map.get(clientId);
    if (!target) throw new TillError('TILL_QUEUE_NOT_FOUND', `No queued item ${clientId}.`);
    if (target.state === 'sent') return target.result ?? null;
    if (!this.device.registered() || !this.connectivity.browserOnline()) return null;
    if (!(await this.session.ensureOnline())) return null;
    return this.exclusive(async () => {
      const current = this.map.get(clientId);
      if (!current || current.state === 'sent' || current.state === 'rejected' || current.state === 'discarded') {
        return current?.result ?? null;
      }
      const others = this.readyItems(this.now(), true).filter((q) => q.clientId !== clientId);
      const ordered = inSyncOrder(others.concat(current));
      let batch = ordered.slice(0, ordered.indexOf(current) + 1);
      if (batch.length > SYNC_BATCH_MAX) batch = [...batch.slice(0, SYNC_BATCH_MAX - 1), current];
      this.syncingState.set(true);
      try {
        let sent = await this.send(batch);
        if (sent.outcome === 'shrink') sent = await this.send([this.map.get(clientId) as QueuedItem]);
        return sent.results.get(clientId) ?? null;
      } finally {
        this.syncingState.set(false);
      }
    });
  }

  /** Removes an item that never reached the server's books: one never sent, or an online item the server Refused (nothing stored). */
  async remove(clientId: string): Promise<void> {
    const q = this.require(clientId);
    const refused = q.state === 'rejected' && q.lastError?.status === 'Refused';
    const neverSent = q.state === 'pending' && q.attempts === 0;
    if (!refused && !neverSent) {
      throw new TillError('TILL_QUEUE_NOT_ALLOWED', 'Only a refused online item or one never sent can be removed.');
    }
    await this.db.storage.delete('queue', clientId);
    this.map.delete(clientId);
    this.bump();
  }

  /**
   * An online item that got no answer (no network, no session, the request failed) while the customer was served and the receipt
   * printed: from now on it is an offline item, so the server posts it and flags business drift instead of refusing it (ADR 0015 §5.3:
   * an offline item is never refused for business rules — the goods have left). Safe even if the lost request did reach the server:
   * its content hash covers the client id, `createdAt` and the payload, not `offline` (Pos/Application/Sync.cs), so a copy it
   * already accepted answers Duplicate. Only an unanswered item (pending or failed without a server answer) changes.
   */
  markOffline(clientId: string): Promise<QueuedItem | null> {
    return this.exclusive(async () => {
      const q = this.map.get(clientId);
      const unanswered = !!q && (q.state === 'pending' || (q.state === 'failed' && q.lastError?.status === 'network'));
      if (!q || q.item.offline || !unanswered) return q ?? null;
      const next: QueuedItem = { ...q, item: { ...q.item, offline: true } };
      await this.save([next]);
      return next;
    });
  }

  /** A rejected (or failed) item: back to pending, sent with the next flush (its content as it is). */
  async retry(clientId: string): Promise<QueuedItem> {
    const q = this.require(clientId);
    if (q.state !== 'rejected' && q.state !== 'failed') {
      throw new TillError('TILL_QUEUE_NOT_ALLOWED', 'Only a rejected or failed item can be retried.');
    }
    const next: QueuedItem = { ...q, state: 'pending', nextAttemptAt: null };
    await this.save([next]);
    if (this.timer !== null) void this.flush();
    return next;
  }

  /** A rejected (or failed) item the user gives up: kept, `discarded`, never sent. */
  async discard(clientId: string): Promise<QueuedItem> {
    const q = this.require(clientId);
    if (q.state !== 'rejected' && q.state !== 'failed') {
      throw new TillError('TILL_QUEUE_NOT_ALLOWED', 'Only a rejected or failed item can be discarded.');
    }
    const next: QueuedItem = { ...q, state: 'discarded', discardedAt: this.iso(), nextAttemptAt: null };
    await this.save([next]);
    return next;
  }

  /** Called with each result as it arrives. Returns the unsubscribe. */
  onResult(listener: (result: SyncItemResult, item: QueuedItem) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** What the till still holds (sales and returns), for the sync's and the heartbeat's `queue` report; `excluding` a batch on its way. */
  report(excluding: ReadonlySet<string> = new Set()): PosQueueStatus {
    const held = [...this.map.values()].filter((q) => isUnsentState(q.state) && !excluding.has(q.clientId) && isReceipt(q.kind));
    return { pending: held.length, oldestIssuedAt: oldestReceipt(held) };
  }

  /** Flushes every 15 s while something is ready, at once on the browser's `online` event, and after each enqueue. */
  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      if (this.readyItems(this.now()).length > 0) void this.flush();
    }, SYNC_FLUSH_INTERVAL_MS);
    this.stopOnline = this.connectivity.onOnline(() => {
      this.nextFlushAt = 0;
      void this.flush();
    });
    void this.flush();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.stopOnline?.();
    this.stopOnline = null;
  }

  // ---- Sending ----

  private async runFlush(): Promise<void> {
    if (!this.device.registered() || !this.connectivity.browserOnline() || this.now() < this.nextFlushAt) return;
    if (this.readyItems(this.now()).length === 0) return;
    if (!(await this.session.ensureOnline())) return;
    this.syncingState.set(true);
    const done = new Set<string>();
    try {
      for (;;) {
        const step = await this.exclusive(async (): Promise<'more' | 'stop'> => {
          const ready = this.readyItems(this.now()).filter((q) => !done.has(q.clientId));
          if (ready.length === 0) return 'stop';
          const batch = inSyncOrder(ready).slice(0, this.batchLimit);
          const sent = await this.send(batch);
          if (sent.outcome === 'ok') {
            for (const q of batch) done.add(q.clientId);
            return 'more';
          }
          return sent.outcome === 'shrink' ? 'more' : 'stop';
        });
        if (step === 'stop') break;
      }
    } catch (error) {
      // The database failed (closed, full): the items stay as they are stored; the next flush tries again.
      console.error(error);
      this.failure.set({ status: -1, code: error instanceof TillError ? error.code : 'TILL_STORAGE', at: this.iso() });
    } finally {
      this.batchLimit = SYNC_BATCH_MAX;
      this.syncingState.set(false);
      await this.purge();
    }
  }

  /**
   * One request. Network failure or 5xx: the batch stays as it was (attempts counted) and the queue backs off. A 400/413 for several
   * items halves the batch (`shrink`: one unreadable item must not block the queue); for one item it is rejected. Any other refusal
   * (401, 403, a 400 about the device…) stops the flush and backs the queue off.
   */
  private async send(batch: QueuedItem[]): Promise<SendOutcome> {
    const results = new Map<string, SyncItemResult>();
    const credentials = this.device.credentials();
    const at = this.iso();
    const before = new Map(batch.map((q) => [q.clientId, q]));
    const sending = batch.map((q): QueuedItem => ({ ...q, state: 'sending', attempts: q.attempts + 1, firstSentAt: q.firstSentAt ?? at }));
    await this.save(sending);
    const queue = this.report(new Set(batch.map((q) => q.clientId)));

    let response: SyncResponse;
    try {
      response = await this.api.sync(credentials, { items: sending.map((q) => q.item), queue });
    } catch (caught) {
      const error = ApiError.from(caught);
      const restore = (extra: Partial<QueuedItem> = {}) => sending.map((q): QueuedItem => ({ ...q, state: (before.get(q.clientId) as QueuedItem).state, ...extra }));
      if (error.status === 0 || error.status >= 500) {
        this.connectivity.reportFailure(caught);
        await this.save(restore({ lastError: { status: 'network', code: error.code, at } }));
        this.backOff(error, at);
        return { outcome: 'stop', results };
      }
      // A 400 about the device (POS_DEVICE_REQUIRED) is not about an item.
      const unreadable = (error.status === 400 || error.status === 413) && !error.code.startsWith('POS_DEVICE');
      if (unreadable && batch.length > 1) {
        await this.save(restore());
        this.batchLimit = Math.max(1, Math.ceil(batch.length / 2));
        return { outcome: 'shrink', results };
      }
      if (unreadable) {
        const q = sending[0];
        const result: SyncItemResult = { clientId: q.clientId, kind: q.kind, status: 'Rejected', code: error.code, message: null, details: error.details };
        const rejected = applyResult(q, result, at, this.now(), this.random);
        await this.save([rejected]);
        results.set(q.clientId, result);
        this.notify(result, rejected);
        return { outcome: 'ok', results };
      }
      await this.save(restore());
      this.backOff(error, at);
      if (error.code === 'POS_DEVICE_REVOKED' && !this.device.revoked()) await this.device.applyRevocation();
      return { outcome: 'stop', results };
    }

    this.connectivity.reportSuccess();
    this.queueAttempts = 0;
    this.nextFlushAt = 0;
    this.failure.set(null);
    for (const result of response.results ?? []) results.set(result.clientId, result);
    const now = this.now();
    const updated = sending.map((q) => {
      const result = results.get(q.clientId);
      return result ? applyResult(q, result, at, now, this.random) : { ...q, state: (before.get(q.clientId) as QueuedItem).state };
    });
    await this.save(updated);
    this.lastSync.set(at);
    await this.db.storage.put('meta', TillMetaKeys.queueState, { lastSyncAt: at });
    await this.applyResponse(response);
    for (const q of updated) {
      const result = results.get(q.clientId);
      if (result) this.notify(result, q);
    }
    return { outcome: 'ok', results };
  }

  private async applyResponse(response: SyncResponse): Promise<void> {
    await this.clock.setServerTime(response.serverTime);
    await this.numbers.merge(response.numbers, this.device.record()?.deviceId);
    await this.chain.adoptServerHead(response.chainHead);
    if (response.revoked && !this.device.revoked()) {
      await this.device.applyRevocation();
    }
  }

  private backOff(error: ApiError, at: string): void {
    this.queueAttempts++;
    this.nextFlushAt = this.now() + backoffDelay(this.queueAttempts, this.random);
    this.failure.set({ status: error.status, code: error.code, at });
  }

  /** Ready to send: pending; failed or waiting past their backoff; `withWaiting` (or when anything else is ready) every waiting one. */
  private readyItems(now: number, withWaiting = false): QueuedItem[] {
    const due = (q: QueuedItem) => !q.nextAttemptAt || Date.parse(q.nextAttemptAt) <= now;
    const all = [...this.map.values()];
    const primary = all.filter((q) => q.state === 'pending' || ((q.state === 'failed' || q.state === 'waiting') && due(q)));
    const rideAlong = withWaiting || primary.some((q) => q.state !== 'waiting');
    const extra = rideAlong ? all.filter((q) => q.state === 'waiting' && !primary.includes(q)) : [];
    return primary.concat(extra);
  }

  private notify(result: SyncItemResult, item: QueuedItem): void {
    for (const listener of this.listeners) {
      try {
        listener(result, item);
      } catch (error) {
        console.error(error);
      }
    }
    this.resultSubject.next({ result, item });
  }

  // ---- Storage ----

  private async save(items: QueuedItem[]): Promise<void> {
    if (items.length === 0) return;
    await this.db.storage.putMany('queue', items.map((q): TillEntry<QueuedItem> => [q.clientId, q]));
    for (const q of items) this.map.set(q.clientId, q);
    this.bump();
  }

  /** Drops sent items older than 7 days. */
  private async purge(): Promise<void> {
    const limit = this.now() - SYNC_SENT_RETENTION_MS;
    const old = [...this.map.values()].filter((q) => q.state === 'sent' && Date.parse(q.sentAt ?? q.enqueuedAt) < limit).map((q) => q.clientId);
    if (old.length === 0) return;
    await this.db.storage.deleteMany('queue', old);
    for (const id of old) this.map.delete(id);
    this.bump();
  }

  private require(clientId: string): QueuedItem {
    const q = this.map.get(clientId);
    if (!q) throw new TillError('TILL_QUEUE_NOT_FOUND', `No queued item ${clientId}.`);
    return q;
  }

  /** One request at a time (a flush batch, a sendNow). */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.lane.then(work);
    this.lane = run.catch(() => undefined);
    return run;
  }

  private bump(): void {
    this.revision.update((n) => n + 1);
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }
}

/** The new state of an item after its result. */
export function applyResult(q: QueuedItem, result: SyncItemResult, at: string, now: number, random: () => number): QueuedItem {
  const error = (status: PosItemStatus): QueueItemError => ({ status, code: result.code ?? null, message: result.message ?? null, details: result.details, at });
  switch (result.status) {
    case 'Accepted':
    case 'Duplicate':
      return { ...q, state: 'sent', sentAt: at, result, lastError: null, nextAttemptAt: null };
    case 'Pending':
      return { ...q, state: 'waiting', result, lastError: null, nextAttemptAt: new Date(now + backoffDelay(q.attempts, random)).toISOString() };
    case 'Failed':
      return { ...q, state: 'failed', result, lastError: error('Failed'), nextAttemptAt: new Date(now + backoffDelay(q.attempts, random)).toISOString() };
    case 'Refused':
    case 'Rejected':
      return { ...q, state: 'rejected', result, lastError: error(result.status), nextAttemptAt: null };
    default:
      return { ...q, state: 'failed', result, lastError: error('Failed'), nextAttemptAt: new Date(now + backoffDelay(q.attempts, random)).toISOString() };
  }
}

/** The items in the server's processing order (`SyncOrdering.Order`). */
function inSyncOrder(items: QueuedItem[]): QueuedItem[] {
  return syncOrder(items.map((q) => q.item)).map((i) => items[i]);
}

function isReceipt(kind: PosSyncKind): boolean {
  return kind === 'Sale' || kind === 'Return';
}

function oldestReceipt(items: readonly QueuedItem[]): string | null {
  let oldest: string | null = null;
  let oldestMs = Infinity;
  for (const q of items) {
    if (!isReceipt(q.kind) || !q.receiptIssuedAt) continue;
    const ms = Date.parse(q.receiptIssuedAt);
    if (Number.isFinite(ms) && ms < oldestMs) {
      oldestMs = ms;
      oldest = q.receiptIssuedAt;
    }
  }
  return oldest;
}

/** A sale's or return's ETA `dateTimeIssued` (from its e-receipt JSON), else its `createdAt`; null for the other kinds. */
export function issuedAtOf(item: SyncItem): string | null {
  const receipt = item.kind === 'Sale' ? item.sale : item.kind === 'Return' ? item.return : null;
  if (!receipt) return null;
  const json = receipt.eReceipt?.json;
  if (json) {
    try {
      const issued = (JSON.parse(json) as { header?: { dateTimeIssued?: unknown } }).header?.dateTimeIssued;
      if (typeof issued === 'string' && issued) return issued;
    } catch {
      // Not readable here: the server says so; the item's own time stands in.
    }
  }
  return item.createdAt;
}

function labelOf(item: SyncItem): string {
  switch (item.kind) {
    case 'Sale':
      return item.sale?.number ?? item.kind;
    case 'Return':
      return item.return?.number ?? item.kind;
    case 'CashMovement':
      return item.cashMovement?.number ?? item.kind;
    case 'ShiftOpen':
      return item.shiftOpen?.number ?? item.kind;
    case 'Customer':
      return item.customer?.name ?? item.kind;
    default:
      return item.kind;
  }
}

function copy<T>(value: T): T {
  return typeof structuredClone === 'function' ? structuredClone(value) : (JSON.parse(JSON.stringify(value)) as T);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
