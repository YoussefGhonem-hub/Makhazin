import { Injectable, computed, inject, signal } from '@angular/core';
import { TILL_NOW } from './till-env';
import { TillDb, TillMetaKeys } from './till-storage';

/** `meta.clock`: how far the server's clock is from this device's (server − local, ms), as last measured. */
export interface TillClockRecord {
  offsetMs: number;
  /** The server time the offset came from. */
  serverTime: string;
  /** The local time it arrived (ms since the epoch). */
  measuredAt: number;
}

/**
 * The till's clock (ADR 0015 §14.2 step 1): the device's own time corrected by the server's (`serverTime` of the bootstrap, the delta,
 * the sync answer and the heartbeat). The offset is measured when the answer arrives, so the corrected time lags the server's by the
 * network delay: an ETA `dateTimeIssued` is never ahead of the server.
 */
@Injectable({ providedIn: 'root' })
export class TillClock {
  private readonly db = inject(TillDb);
  private readonly localNow = inject(TILL_NOW);
  private readonly state = signal<TillClockRecord | null>(null);

  /** Server − local in ms (0 until the first answer). */
  readonly offsetMs = computed(() => this.state()?.offsetMs ?? 0);
  /** True once a server time was seen (now or in an earlier run). */
  readonly synced = computed(() => this.state() !== null);

  /** Restores the last offset (offline start). */
  async load(): Promise<void> {
    this.state.set((await this.db.storage.get<TillClockRecord>('meta', TillMetaKeys.clock)) ?? null);
  }

  /** Takes the server's time from an answer; persisted before it resolves. An unreadable time is ignored. */
  async setServerTime(iso: string | null | undefined): Promise<void> {
    const server = iso ? Date.parse(iso) : NaN;
    if (!Number.isFinite(server)) return;
    const local = this.localNow();
    const record: TillClockRecord = { offsetMs: server - local, serverTime: iso as string, measuredAt: local };
    this.state.set(record);
    await this.db.storage.put('meta', TillMetaKeys.clock, record);
  }

  /** The corrected time. */
  now(): Date {
    return new Date(this.nowMs());
  }

  nowMs(): number {
    return this.localNow() + this.offsetMs();
  }

  /** The corrected time as ISO 8601 with milliseconds (`createdAt` of the sync items). */
  nowIso(): string {
    return this.now().toISOString();
  }

  /** ETA `dateTimeIssued`: the corrected UTC time to the second, truncated (never rounded up), `yyyy-MM-ddTHH:mm:ssZ`. */
  etaIssuedAt(): string {
    return etaDateTime(this.nowMs());
  }

  /** The business date (`yyyy-MM-dd`) in the company's time zone (an IANA name); the device's own zone when none or unknown. */
  today(timeZone?: string | null): string {
    return dateInZone(this.nowMs(), timeZone);
  }
}

/** `yyyy-MM-ddTHH:mm:ssZ` of a time in ms, the milliseconds dropped (so it is never later than the time). */
export function etaDateTime(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** `yyyy-MM-dd` of a time in a time zone (IANA); the device's zone when the name is empty or unknown. */
export function dateInZone(ms: number, timeZone?: string | null): string {
  const date = new Date(ms);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      calendar: 'gregory',
      numberingSystem: 'latn',
    }).formatToParts(date);
  } catch {
    // RangeError: an unknown time zone.
    parts = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: '2-digit', day: '2-digit', calendar: 'gregory', numberingSystem: 'latn' }).formatToParts(date);
  }
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
