import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { TillChain } from './till-chain';
import { TillClock } from './till-clock';
import { TillConnectivity } from './till-connectivity';
import { TillData } from './till-data';
import { TillDevice } from './till-device';
import { TillError } from './till-env';
import { TillHeartbeat } from './till-heartbeat';
import { TillNumbers } from './till-numbers';
import { TillQueue } from './till-queue';
import { TillSession } from './till-session';
import { TillDb } from './till-storage';

/**
 * - `needsDevice`: no device is registered in this browser (register one: `TillDevice.register`, then `start()` again).
 * - `needsSnapshot`: a device, but no snapshot yet and the bootstrap failed (offline at the first run): retry `start()`.
 * - `revoked`: the device was revoked; its queue still drains, nothing new can be sold.
 * - `ready`: the till can sell (from the stored snapshot while offline).
 */
export type TillRuntimeState = 'idle' | 'starting' | 'needsDevice' | 'needsSnapshot' | 'revoked' | 'ready' | 'error';

export const SNAPSHOT_REFRESH_INTERVAL_MS = 10 * 60_000;

/**
 * Starts the till's data layer in order: the tenant's database, the device, clock, numbers and chain, the snapshot and the queue from
 * storage (an offline start needs nothing more), then the queue loop, the heartbeat and a delta every 10 minutes and whenever the
 * network comes back.
 */
@Injectable({ providedIn: 'root' })
export class TillRuntime {
  private readonly db = inject(TillDb);
  private readonly session = inject(TillSession);
  private readonly device = inject(TillDevice);
  private readonly clock = inject(TillClock);
  private readonly numbers = inject(TillNumbers);
  private readonly chain = inject(TillChain);
  private readonly data = inject(TillData);
  private readonly queue = inject(TillQueue);
  private readonly heartbeat = inject(TillHeartbeat);
  private readonly connectivity = inject(TillConnectivity);
  private readonly stateSignal = signal<TillRuntimeState>('idle');
  private readonly errorSignal = signal<unknown>(null);
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopOnline: (() => void) | null = null;
  private starting: Promise<TillRuntimeState> | null = null;

  readonly state = this.stateSignal.asReadonly();
  readonly error = this.errorSignal.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  start(): Promise<TillRuntimeState> {
    this.starting ??= this.doStart().finally(() => (this.starting = null));
    return this.starting;
  }

  private async doStart(): Promise<TillRuntimeState> {
    this.stateSignal.set('starting');
    this.errorSignal.set(null);
    try {
      const tenantId = this.session.tenantId();
      if (!tenantId) throw new TillError('TILL_NO_TENANT', 'The till has no tenant (sign in).');
      await this.db.open(tenantId);
      await this.device.load();
      await Promise.all([this.clock.load(), this.numbers.load(), this.chain.load()]);
      await this.data.load();
      await this.queue.load();
      if (!this.device.record()) return this.set('needsDevice');

      this.queue.start();
      this.heartbeat.start();
      this.startRefreshing();
      if (this.device.revoked()) return this.set('revoked');
      if (!this.data.ready()) {
        try {
          await this.data.bootstrap();
        } catch (error) {
          this.errorSignal.set(error);
          return this.set(this.device.revoked() ? 'revoked' : 'needsSnapshot');
        }
      } else {
        void this.data.refresh();
      }
      return this.set(this.device.revoked() ? 'revoked' : 'ready');
    } catch (error) {
      this.errorSignal.set(error);
      return this.set('error');
    }
  }

  stop(): void {
    this.queue.stop();
    this.heartbeat.stop();
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.stopOnline?.();
    this.stopOnline = null;
  }

  private startRefreshing(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      if (this.connectivity.browserOnline() && this.data.ready()) void this.data.refresh();
    }, SNAPSHOT_REFRESH_INTERVAL_MS);
    this.stopOnline = this.connectivity.onOnline(() => {
      if (this.data.ready()) void this.data.refresh();
      void this.heartbeat.beat();
    });
  }

  private set(state: TillRuntimeState): TillRuntimeState {
    this.stateSignal.set(state);
    return state;
  }
}
