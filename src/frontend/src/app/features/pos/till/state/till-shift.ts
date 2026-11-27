import { Injectable, computed, inject, signal } from '@angular/core';
import type { CountItem, PosCashDirection, ShiftCloseResultData, SnapshotShift, SyncItemResult } from '../../../../core/api/api-pos.types';
import { add } from '../engine/decimal';
import { TillDb } from '../data/till-storage';
import { TillNumbers } from '../data/till-numbers';
import { TillQueue } from '../data/till-queue';
import type { OverrideGrant } from '../sale/cart';
import { cashMovementItem, shiftCloseItem, shiftOpenItem } from '../sale/sync-items';
import { localTotals, openedShift, reconcileShift, resumedShift, type TillShiftRecord } from '../shift/shift-record';
import { TillContext } from './till-context';
import { TillReceipts } from './till-receipts';

/** `meta.tillShift`: the current shift (the till screen's, beside the data layer's meta keys). */
export const SHIFT_META_KEY = 'tillShift';

/** What an action sent online came back with: done (or queued offline), or the server's refusal to show. */
export type TillActionOutcome = { ok: true; result: SyncItemResult | null } | { ok: false; result: SyncItemResult };

/**
 * The current shift (ADR 0015 §4): opened with a float (`ShiftOpen`), resumed from the snapshot's `openShift` after a reinstall, cash in
 * and out (`CashMovement`), closed with a count (`ShiftClose` naming every receipt and cash movement it made). Online each item is sent
 * at once (`sendNow`): a refusal is shown and the item removed (nothing was stored); offline it waits in the queue.
 */
@Injectable({ providedIn: 'root' })
export class TillShift {
  private readonly db = inject(TillDb);
  private readonly ctx = inject(TillContext);
  private readonly numbers = inject(TillNumbers);
  private readonly queue = inject(TillQueue);
  private readonly receipts = inject(TillReceipts);
  private readonly state = signal<TillShiftRecord | null>(null);

  readonly current = this.state.asReadonly();
  readonly isOpen = computed(() => this.state()?.status === 'open');
  /** The close is on its way or waits for items (`POS_CLOSE_WAITING`): how many the server still waits for. */
  readonly waitingFor = computed(() => {
    const close = this.state()?.close;
    if (!close || this.state()?.status !== 'closing') return null;
    return close.result?.missing?.length ?? null;
  });

  constructor() {
    this.queue.onResult((result) => void this.applyResult(result));
  }

  async load(): Promise<TillShiftRecord | null> {
    const record = (await this.db.storage.get<TillShiftRecord>('meta', SHIFT_META_KEY)) ?? null;
    this.state.set(record);
    return record;
  }

  /** At start and after each snapshot: resume the server's open shift when the till has none of its own. */
  async reconcile(server: SnapshotShift | null | undefined): Promise<void> {
    const local = this.state();
    // A shift this till closed whose close has not reached the server yet is not resumed.
    const closing = !!server && this.queue.items().some((q) => q.kind === 'ShiftClose' && q.state !== 'discarded' && q.item.shiftClose?.shiftId === server.id);
    if (!closing && reconcileShift(local, server) === 'resume' && server) {
      const name = server.cashierId === this.ctx.who().id ? this.ctx.who().name : '';
      await this.save(resumedShift(server, name));
    }
  }

  private async save(record: TillShiftRecord | null): Promise<void> {
    if (record) await this.db.storage.put('meta', SHIFT_META_KEY, record);
    else await this.db.storage.delete('meta', SHIFT_META_KEY);
    this.state.set(record);
  }

  private async change(fn: (record: TillShiftRecord) => TillShiftRecord): Promise<TillShiftRecord | null> {
    const next = await this.db.storage.update<TillShiftRecord | null>('meta', SHIFT_META_KEY, (current) => (current ? fn(current) : null));
    this.state.set(next);
    return next;
  }

  /** Opens a shift with its float (the client id is the shift's id). */
  async open(openingFloat: number, notes: string | null): Promise<TillActionOutcome> {
    const who = this.ctx.who();
    const { number } = await this.numbers.next('Shift');
    const stamp = await this.ctx.stamp();
    const item = shiftOpenItem(stamp, { number, openingFloat, cashierId: who.id || null, notes });
    await this.save(openedShift({ id: stamp.clientId, number, openedAt: stamp.createdAt, openingFloat, cashierId: who.id, cashierName: who.name }));
    await this.queue.enqueue(item, { label: number });
    const result = stamp.offline ? null : await this.queue.sendNow(stamp.clientId);
    if (!stamp.offline && !result) await this.queue.markOffline(stamp.clientId);
    if (result && (result.status === 'Refused' || result.status === 'Rejected')) {
      if (result.status === 'Refused') await this.queue.remove(stamp.clientId);
      await this.save(null);
      return { ok: false, result };
    }
    return { ok: true, result };
  }

  /** Forgets a closed shift (the next one can be opened). */
  async dismiss(): Promise<void> {
    if (this.state()?.status !== 'open') await this.save(null);
  }

  async addReceipt(id: string): Promise<void> {
    await this.change((s) => (s.receiptIds.includes(id) ? s : { ...s, receiptIds: [...s.receiptIds, id] }));
  }

  async removeReceipt(id: string): Promise<void> {
    await this.change((s) => ({ ...s, receiptIds: s.receiptIds.filter((r) => r !== id) }));
  }

  /** A sale given up with lines on it (declared to the server as a voided receipt). */
  async voidReceipt(amount: number): Promise<void> {
    await this.change((s) => ({ ...s, voidedReceipts: s.voidedReceipts + 1, voidedAmount: add(s.voidedAmount, Math.max(0, amount)) }));
  }

  /** Cash in or out with a reason of that direction. */
  async cashMovement(input: { direction: Exclude<PosCashDirection, null>; reasonId: string; amount: number; notes: string | null; override: OverrideGrant | null }): Promise<TillActionOutcome> {
    const shift = this.state();
    if (!shift || shift.status !== 'open') throw new Error('No open shift.');
    const { number } = await this.numbers.next('CashMovement');
    const stamp = await this.ctx.stamp();
    const item = cashMovementItem(stamp, { shiftId: shift.id, number, date: this.ctx.today(), ...input });
    await this.change((s) => ({
      ...s,
      movements: [...s.movements, { id: stamp.clientId, number, direction: input.direction, reasonId: input.reasonId, amount: input.amount, at: stamp.createdAt, offline: stamp.offline }],
    }));
    await this.queue.enqueue(item, { label: number });
    const result = stamp.offline ? null : await this.queue.sendNow(stamp.clientId);
    if (!stamp.offline && !result) await this.queue.markOffline(stamp.clientId);
    if (result && (result.status === 'Refused' || result.status === 'Rejected')) {
      if (result.status === 'Refused') await this.queue.remove(stamp.clientId);
      await this.change((s) => ({ ...s, movements: s.movements.filter((m) => m.id !== stamp.clientId) }));
      return { ok: false, result };
    }
    return { ok: true, result };
  }

  /**
   * Closes the shift with the counts per tender: the item names every receipt and cash movement of the shift. Accepted: closed;
   * Pending: closing, waiting for the items that have not arrived; offline: closing until it is sent.
   */
  async close(counts: CountItem[], notes: string | null): Promise<TillActionOutcome> {
    const shift = this.state();
    if (!shift || shift.status !== 'open') throw new Error('No open shift.');
    const stamp = await this.ctx.stamp();
    const item = shiftCloseItem(stamp, {
      shiftId: shift.id,
      counts,
      receiptIds: shift.receiptIds,
      cashMovementIds: shift.movements.map((m) => m.id),
      voidedReceipts: shift.voidedReceipts,
      voidedAmount: shift.voidedAmount,
      notes,
    });
    const totals = localTotals(shift, this.receipts.forShift(shift.id), this.ctx.methods(), counts);
    await this.change((s) => ({ ...s, status: 'closing', close: { clientId: stamp.clientId, at: stamp.createdAt, counts, notes, result: null, totals } }));
    await this.queue.enqueue(item, { label: shift.number });
    const result = stamp.offline ? null : await this.queue.sendNow(stamp.clientId);
    if (!stamp.offline && !result) await this.queue.markOffline(stamp.clientId);
    if (result && (result.status === 'Refused' || result.status === 'Rejected')) {
      if (result.status === 'Refused') await this.queue.remove(stamp.clientId);
      await this.change((s) => ({ ...s, status: 'open', close: null }));
      return { ok: false, result };
    }
    return { ok: true, result };
  }

  /** A close's answer (now or from a later batch): Accepted closes it, Pending says what it waits for. */
  private async applyResult(result: SyncItemResult): Promise<void> {
    const shift = this.state();
    if (!shift || result.kind !== 'ShiftClose' || shift.close?.clientId !== result.clientId) return;
    const data = (result.data ?? null) as ShiftCloseResultData | null;
    if (result.status === 'Accepted' || result.status === 'Duplicate') {
      const closed = !data?.status || data.status === 'Closed';
      await this.change((s) => (s.close ? { ...s, status: closed ? 'closed' : 'closing', close: { ...s.close, result: data } } : s));
    } else if (result.status === 'Pending') {
      await this.change((s) => (s.close ? { ...s, status: 'closing', close: { ...s.close, result: data } } : s));
    }
  }
}
