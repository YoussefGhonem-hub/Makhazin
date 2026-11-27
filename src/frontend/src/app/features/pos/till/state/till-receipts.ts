import { Injectable, computed, inject, signal } from '@angular/core';
import type { SaleResultData, ReturnResultData, SyncItemResult } from '../../../../core/api/api-pos.types';
import { TILL_NOW } from '../data/till-env';
import { TillDb, type TillEntry } from '../data/till-storage';
import type { TillReceiptRecord } from '../receipt/receipt-record';

/** How long the till keeps its own receipts (reprints, returns of its sales offline). */
export const RECEIPT_RETENTION_DAYS = 90;

/**
 * The till's own receipts (the `receipts` store of the till database, keyed by the client id): saved before printing, updated with
 * the sync results (the server's number and flags, the e-receipt state), read back for reprints, returns and the shift's figures.
 */
@Injectable({ providedIn: 'root' })
export class TillReceipts {
  private readonly db = inject(TillDb);
  private readonly now = inject(TILL_NOW);
  private readonly map = signal<ReadonlyMap<string, TillReceiptRecord>>(new Map());

  /** Newest first. */
  readonly all = computed(() => [...this.map().values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)));
  /** Receipts whose e-receipt the server says needs a correction (or arrived late). */
  readonly needingCorrection = computed(() => this.all().filter((r) => r.server?.eReceiptState === 'NeedsCorrection' || r.server?.eReceiptState === 'Late'));

  async load(): Promise<void> {
    const storage = this.db.storage;
    const records = await storage.getAll<TillReceiptRecord>('receipts');
    const limit = this.now() - RECEIPT_RETENTION_DAYS * 86_400_000;
    const old = records.filter((r) => Date.parse(r.createdAt) < limit).map((r) => r.id);
    if (old.length) await storage.deleteMany('receipts', old);
    const keep = new Set(old);
    this.map.set(new Map(records.filter((r) => !keep.has(r.id)).map((r) => [r.id, r])));
  }

  get(id: string): TillReceiptRecord | null {
    return this.map().get(id) ?? null;
  }

  /** A receipt of this till by its number (the device's, or the server's once synced). */
  byNumber(number: string): TillReceiptRecord | null {
    const text = number.trim().toUpperCase();
    if (!text) return null;
    for (const r of this.map().values()) {
      if (r.number.toUpperCase() === text || r.server?.number?.toUpperCase() === text) return r;
    }
    return null;
  }

  forShift(shiftId: string): TillReceiptRecord[] {
    return this.all().filter((r) => r.shiftId === shiftId);
  }

  /** Persisted before it resolves. */
  async save(...records: TillReceiptRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.db.storage.putMany('receipts', records.map((r): TillEntry<TillReceiptRecord> => [r.id, r]));
    this.map.update((current) => {
      const next = new Map(current);
      for (const r of records) next.set(r.id, r);
      return next;
    });
  }

  async remove(id: string): Promise<void> {
    await this.db.storage.delete('receipts', id);
    this.map.update((current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }

  /** A sync result of a sale or return: the server's receipt id and number, its flags and the e-receipt's state. */
  async applyResult(result: SyncItemResult): Promise<void> {
    if (result.kind !== 'Sale' && result.kind !== 'Return') return;
    const record = this.get(result.clientId);
    if (!record) return;
    const data = (result.data ?? null) as Partial<SaleResultData & ReturnResultData> | null;
    await this.save({
      ...record,
      server: {
        status: result.status,
        receiptId: data?.receiptId ?? record.server?.receiptId ?? null,
        number: data?.number ?? record.server?.number ?? null,
        flags: result.flags ?? [],
        code: result.code ?? null,
        eReceiptState: data?.eReceipt?.state ?? record.server?.eReceiptState ?? null,
        chainStatus: data?.eReceipt?.chainStatus ?? record.server?.chainStatus ?? null,
        at: new Date(this.now()).toISOString(),
      },
    });
  }
}
