import { Injectable, computed, inject, signal } from '@angular/core';
import type { DeviceNumbersDto } from '../../../../core/api/api-pos.types';
import { formatNumber, type PosNumberKind } from '../engine/pos-rules';
import { TillError } from './till-env';
import { TillDb, TillMetaKeys } from './till-storage';

/**
 * `meta.numbers`: the LAST number used of each of the device's series (ADR 0015 §3), and of the sync items' `sequence`. A number is
 * counted here before it is handed out, so it is never given twice, whatever happens after (a reload, a crash, a sale abandoned).
 */
export interface TillCounters {
  deviceId: string;
  /** `T01-02`. */
  prefix: string;
  /** Receipts: sales and returns share the series. */
  receipt: number;
  shift: number;
  cashMovement: number;
  /** The sync items' `sequence` (the device's own order of what it made). */
  item: number;
}

const FIELD: Record<PosNumberKind, 'receipt' | 'shift' | 'cashMovement'> = {
  Receipt: 'receipt',
  Shift: 'shift',
  CashMovement: 'cashMovement',
};

/**
 * The device's number series (receipts `T01-02-000124`, shifts `T01-02-S0008`, cash movements `T01-02-C0004`) and the sync item
 * sequence. Every call is serialized here and is an atomic read-modify-write in the database (`TillStorage.update`), so two quick
 * calls, two tabs or a reload never get the same number. The server's high-water marks (bootstrap, sync) only move a counter forward.
 */
@Injectable({ providedIn: 'root' })
export class TillNumbers {
  private readonly db = inject(TillDb);
  private readonly state = signal<TillCounters | null>(null);
  private lane: Promise<unknown> = Promise.resolve();

  readonly counters = this.state.asReadonly();
  /** The numbers the next calls will give (for display; {@link next} is what reserves one). */
  readonly upcoming = computed(() => {
    const c = this.state();
    return c
      ? {
          receipt: formatNumber(c.prefix, 'Receipt', c.receipt + 1),
          shift: formatNumber(c.prefix, 'Shift', c.shift + 1),
          cashMovement: formatNumber(c.prefix, 'CashMovement', c.cashMovement + 1),
        }
      : null;
  });

  async load(): Promise<TillCounters | null> {
    const counters = (await this.db.storage.get<TillCounters>('meta', TillMetaKeys.numbers)) ?? null;
    this.state.set(counters);
    return counters;
  }

  /** Reserves the next number of a series: persisted before it resolves. Throws TILL_NUMBERS_UNKNOWN before the first bootstrap. */
  next(kind: PosNumberKind): Promise<{ number: string; sequence: number }> {
    const field = FIELD[kind];
    return this.serial(async () => {
      const counters = await this.db.storage.update<TillCounters>('meta', TillMetaKeys.numbers, (current) => {
        if (!current?.prefix) {
          throw new TillError('TILL_NUMBERS_UNKNOWN', 'The device has no number series yet (register it and load its data first).');
        }
        return { ...current, [field]: current[field] + 1 };
      });
      this.state.set(counters);
      return { number: formatNumber(counters.prefix, kind, counters[field]), sequence: counters[field] };
    });
  }

  /** Reserves the next sync item `sequence`. */
  nextItemSequence(): Promise<number> {
    return this.serial(async () => {
      const counters = await this.db.storage.update<TillCounters>('meta', TillMetaKeys.numbers, (current) => {
        if (!current?.prefix) {
          throw new TillError('TILL_NUMBERS_UNKNOWN', 'The device has no number series yet (register it and load its data first).');
        }
        return { ...current, item: current.item + 1 };
      });
      this.state.set(counters);
      return counters.item;
    });
  }

  /**
   * Takes the server's next numbers (bootstrap, delta, sync, registration): each counter moves forward to `next* − 1` when that is
   * higher, never back (what this device made offline and has not synced yet is ahead of the server).
   */
  merge(numbers: DeviceNumbersDto | null | undefined, deviceId?: string): Promise<TillCounters | null> {
    if (!numbers) return Promise.resolve(this.state());
    return this.serial(async () => {
      const counters = await this.db.storage.update<TillCounters>('meta', TillMetaKeys.numbers, (current) => {
        const base: TillCounters =
          current && (!deviceId || current.deviceId === deviceId)
            ? current
            : { deviceId: deviceId ?? current?.deviceId ?? '', prefix: numbers.prefix, receipt: 0, shift: 0, cashMovement: 0, item: current?.item ?? 0 };
        return {
          ...base,
          prefix: numbers.prefix || base.prefix,
          receipt: Math.max(base.receipt, (numbers.nextReceipt ?? 1) - 1),
          shift: Math.max(base.shift, (numbers.nextShift ?? 1) - 1),
          cashMovement: Math.max(base.cashMovement, (numbers.nextCashMovement ?? 1) - 1),
        };
      });
      this.state.set(counters);
      return counters;
    });
  }

  /** Starts the counters of a newly registered device from the server's numbers (the old device's are not this one's). */
  reset(deviceId: string, numbers: DeviceNumbersDto): Promise<TillCounters> {
    return this.serial(async () => {
      const counters: TillCounters = {
        deviceId,
        prefix: numbers.prefix,
        receipt: Math.max(0, numbers.nextReceipt - 1),
        shift: Math.max(0, numbers.nextShift - 1),
        cashMovement: Math.max(0, numbers.nextCashMovement - 1),
        item: 0,
      };
      await this.db.storage.put('meta', TillMetaKeys.numbers, counters);
      this.state.set(counters);
      return counters;
    });
  }

  /** Forgets the counters (the device was forgotten). */
  clear(): Promise<void> {
    return this.serial(async () => {
      await this.db.storage.delete('meta', TillMetaKeys.numbers);
      this.state.set(null);
    });
  }

  /** One call at a time in this tab (the database's transaction keeps tabs apart). */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.lane.then(work);
    this.lane = run.catch(() => undefined);
    return run;
  }
}
