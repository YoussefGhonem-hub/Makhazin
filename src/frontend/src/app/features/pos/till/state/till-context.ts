import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { I18n } from '../../../../core/i18n/i18n.service';
import { POS_MODULE } from '../../pos.access';
import { TillClock } from '../data/till-clock';
import { TillConnectivity } from '../data/till-connectivity';
import { TillData } from '../data/till-data';
import { TillDevice } from '../data/till-device';
import { TILL_NOW } from '../data/till-env';
import { TillNumbers } from '../data/till-numbers';
import { TillSession } from '../data/till-session';
import { activeMethods } from '../payment/tender';
import { eReceiptsOn } from '../sale/e-receipt';
import type { ItemStamp } from '../sale/sync-items';

/**
 * What every till screen reads: the snapshot's configuration (company, terminal methods, cashier limits), who works the till, whether
 * the server can be reached, the business date, a clock tick for the relative times and the D11 warnings, and the stamp of a new sync
 * item (client id, corrected time, the device's sequence, offline).
 */
@Injectable({ providedIn: 'root' })
export class TillContext {
  private readonly data = inject(TillData);
  private readonly session = inject(TillSession);
  private readonly connectivity = inject(TillConnectivity);
  private readonly clock = inject(TillClock);
  private readonly numbers = inject(TillNumbers);
  private readonly device = inject(TillDevice);
  private readonly i18n = inject(I18n);
  private readonly localNow = inject(TILL_NOW);
  private readonly tickState = signal(this.localNow());
  private timer: ReturnType<typeof setInterval> | null = null;

  readonly config = this.data.config;
  readonly company = computed(() => this.config()?.company ?? null);
  readonly currency = computed(() => this.company()?.baseCurrency ?? 'EGP');
  readonly decimals = computed(() => this.company()?.currencyDecimals ?? 2);
  readonly terminal = computed(() => this.config()?.terminal ?? null);
  readonly methods = computed(() => activeMethods(this.terminal()?.paymentMethods));
  readonly cashMethod = computed(() => this.methods().find((m) => m.kind === 'Cash') ?? null);
  /** The cashier's limits (the snapshot of who bootstrapped; refreshed with the deltas). */
  readonly cashier = computed(() => this.config()?.cashier ?? null);
  readonly user = this.session.user;
  readonly deviceRecord = this.device.record;
  /** The server can be reached (the browser is online and the last call went through). */
  readonly online = this.connectivity.online;
  /** Moves every 30 s (relative times, the 12/20-hour warnings, the business date). */
  readonly tick = this.tickState.asReadonly();
  readonly today = computed(() => {
    this.tickState();
    return this.clock.today(this.company()?.timeZone);
  });
  /** The company issues Egyptian e-receipts today (D11). */
  readonly eReceipt = computed(() => {
    const config = this.config()?.eReceipt;
    return eReceiptsOn(config, this.today()) ? config : null;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopTicking());
  }

  startTicking(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => this.tickState.set(this.localNow()), 30_000);
  }

  stopTicking(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** The permission of the session (or of the cached one offline), in the POS module. */
  can(permission: string): boolean {
    return this.session.can(permission, POS_MODULE);
  }

  /** The bilingual name of a record in the current language. */
  name(record: { nameAr?: string | null; nameEn?: string | null } | null | undefined): string {
    return this.i18n.name(record);
  }

  /** The stamp of a new sync item: a new client id (or the one given), the corrected time, the next sequence, offline now. */
  async stamp(clientId: string = newClientId()): Promise<ItemStamp> {
    const sequence = await this.numbers.nextItemSequence();
    return { clientId, createdAt: this.clock.nowIso(), sequence, offline: !this.connectivity.online() };
  }

  /** The cashier's id and name (the live session, else the cached one offline). */
  who(): { id: string; name: string } {
    const user = this.user();
    return { id: user?.id ?? this.cashier()?.userId ?? '', name: user?.displayName ?? this.cashier()?.displayName ?? '' };
  }
}

/** A new client id (a document's id on the server). */
export function newClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0'));
  hex[6] = `4${hex[6][1]}`;
  hex[8] = ((parseInt(hex[8], 16) & 0x3f) | 0x80).toString(16);
  const s = hex.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}
