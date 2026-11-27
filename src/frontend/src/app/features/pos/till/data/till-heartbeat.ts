import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { PosApi } from '../../../../core/api/api-pos';
import type { DeviceHeartbeatResponse } from '../../../../core/api/api-pos.types';
import { TillChain } from './till-chain';
import { TillClock } from './till-clock';
import { TillConnectivity } from './till-connectivity';
import { TillDevice } from './till-device';
import { TILL_APP_VERSION } from './till-env';
import { TillQueue } from './till-queue';
import { TillSession } from './till-session';

export const HEARTBEAT_INTERVAL_MS = 3 * 60_000;

/**
 * The device's heartbeat (ADR 0015 §14.2 step 5, §14.5): every 3 minutes while online (and once at start) it reports its queue — how
 * many sales and returns it holds and the oldest one's time, for the 12/20/24-hour e-receipt alerts — with its model and OS. The
 * answer corrects the clock, may bring the chain head, and says whether the device was revoked.
 */
@Injectable({ providedIn: 'root' })
export class TillHeartbeat {
  private readonly api = inject(PosApi);
  private readonly device = inject(TillDevice);
  private readonly queue = inject(TillQueue);
  private readonly clock = inject(TillClock);
  private readonly chain = inject(TillChain);
  private readonly session = inject(TillSession);
  private readonly connectivity = inject(TillConnectivity);
  private readonly appVersion = inject(TILL_APP_VERSION);
  private readonly lastState = signal<DeviceHeartbeatResponse | null>(null);
  private readonly errorState = signal<unknown>(null);
  private timer: ReturnType<typeof setInterval> | null = null;
  private beating: Promise<DeviceHeartbeatResponse | null> | null = null;

  /** The last answer: `alertLevel` (0, 12, 20, 24), `submitBy`, `etaState`, `revoked`, `chainHead`. */
  readonly last = this.lastState.asReadonly();
  readonly error = this.errorState.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => void this.beat(), HEARTBEAT_INTERVAL_MS);
    void this.beat();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** One heartbeat now; null when it was not sent (offline, no device, no session) or failed ({@link error}). */
  beat(): Promise<DeviceHeartbeatResponse | null> {
    this.beating ??= this.doBeat().finally(() => (this.beating = null));
    return this.beating;
  }

  private async doBeat(): Promise<DeviceHeartbeatResponse | null> {
    if (!this.device.registered() || !this.connectivity.browserOnline()) return null;
    if (!(await this.session.ensureOnline())) return null;
    try {
      const report = this.queue.report();
      const description = await this.device.describe();
      const answer = await this.api.heartbeat(this.device.credentials(), {
        pending: report.pending,
        oldestIssuedAt: report.oldestIssuedAt,
        posModelFramework: description.posModelFramework,
        posOsVersion: description.posOsVersion,
        appVersion: this.appVersion,
      });
      this.connectivity.reportSuccess();
      this.errorState.set(null);
      this.lastState.set(answer);
      await this.clock.setServerTime(answer.serverTime);
      await this.chain.adoptServerHead(answer.chainHead);
      if (answer.revoked && !this.device.revoked()) {
        await this.device.applyRevocation();
      }
      return answer;
    } catch (error) {
      this.connectivity.reportFailure(error);
      this.errorState.set(error);
      return null;
    }
  }
}
