import { DestroyRef, Injectable, computed, effect, inject, untracked } from '@angular/core';
import { Notify } from '../../core/errors/notify.service';
import { SessionService } from '../../core/session/session.service';
import { readLocal, writeLocal } from '../../core/storage';
import { ConfirmService } from '../../shared/ui/confirm';

/** The tenant setting's range (`TenantSecuritySettings.MinIdleMinutes / MaxIdleMinutes`). */
export const IDLE_MIN_MINUTES = 5;
export const IDLE_MAX_MINUTES = 24 * 60;
/** How long before the sign-out the "Still there?" question shows. */
export const IDLE_WARNING_SECONDS = 60;
/** The last activity of any tab of this browser, so a busy tab keeps the quiet ones signed in. */
export const LAST_ACTIVITY_KEY = 'mk.lastActivity';
/** Activity is recorded at most this often (and the server records it every minute anyway). */
const RECORD_EVERY_MS = 5_000;
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;

export type IdlePhase = 'active' | 'warning' | 'expired';

/**
 * Where an idle period stands: `active` until the warning, then `warning` for the last
 * {@link IDLE_WARNING_SECONDS}, then `expired`. `msLeft` is the time to the sign-out.
 */
export function idlePhase(lastActivity: number, now: number, minutes: number, warningSeconds = IDLE_WARNING_SECONDS): { phase: IdlePhase; msLeft: number; msToNext: number } {
  const limit = minutes * 60_000;
  const warnAt = Math.max(0, limit - warningSeconds * 1000);
  const idle = Math.max(0, now - lastActivity);
  const msLeft = limit - idle;
  if (msLeft <= 0) return { phase: 'expired', msLeft: 0, msToNext: 0 };
  if (idle >= warnAt) return { phase: 'warning', msLeft, msToNext: msLeft };
  return { phase: 'active', msLeft, msToNext: warnAt - idle };
}

/**
 * The app's own idle sign-out (ADR 0012 §12): with the tenant's `security.idleTimeoutMinutes` from
 * `/api/me`, a session with no activity in any tab of this browser for that long is signed out after
 * a one-minute "Still there?" question. The server enforces the same period on refresh
 * (`SESSION_IDLE`); this timer only makes it visible and ends the session on the device too.
 *
 * It starts by itself once injected; the shell injects it once (one line: `inject(IdleSignOut);`).
 */
@Injectable({ providedIn: 'root' })
export class IdleSignOut {
  private readonly session = inject(SessionService);
  private readonly confirm = inject(ConfirmService);
  private readonly notify = inject(Notify);

  /** The tenant's idle period in minutes, or null when off (or signed out, or in a support session). */
  readonly minutes = computed(() => {
    if (!this.session.signedIn() || this.session.isSupport()) return null;
    const minutes = this.session.me()?.security?.idleTimeoutMinutes ?? null;
    return minutes && minutes > 0 ? minutes : null;
  });

  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastRecorded = 0;
  private warning = false;
  private ending = false;
  private readonly onActivity = () => this.activity();
  private readonly onStorage = (event: StorageEvent) => {
    if (event.key === LAST_ACTIVITY_KEY) this.schedule();
  };
  private listening = false;

  constructor() {
    effect(() => {
      const minutes = this.minutes();
      untracked(() => (minutes ? this.watch() : this.stop()));
    });
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  /** The last activity seen by any tab (now, when none was recorded). */
  lastActivity(): number {
    const stored = Number(readLocal(LAST_ACTIVITY_KEY));
    return Number.isFinite(stored) && stored > 0 ? stored : 0;
  }

  /** Records activity (throttled); answers the warning when it shows. */
  activity(now = Date.now()): void {
    if (this.warning) return; // Only "Stay signed in" ends the warning, so a stray scroll cannot.
    if (now - this.lastRecorded < RECORD_EVERY_MS) return;
    this.lastRecorded = now;
    writeLocal(LAST_ACTIVITY_KEY, String(now));
    this.schedule();
  }

  private watch(): void {
    if (!this.listening && typeof globalThis.addEventListener === 'function') {
      for (const name of ACTIVITY_EVENTS) globalThis.addEventListener(name, this.onActivity, { passive: true, capture: true });
      globalThis.addEventListener('storage', this.onStorage);
      this.listening = true;
    }
    // A fresh sign-in counts as activity.
    this.lastRecorded = 0;
    this.activity();
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.listening) {
      for (const name of ACTIVITY_EVENTS) globalThis.removeEventListener(name, this.onActivity, { capture: true });
      globalThis.removeEventListener('storage', this.onStorage);
      this.listening = false;
    }
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const minutes = this.minutes();
    if (!minutes || this.ending) return;
    const state = idlePhase(this.lastActivity() || Date.now(), Date.now(), minutes);
    if (state.phase === 'expired') {
      void this.signOut(minutes);
      return;
    }
    if (state.phase === 'warning') {
      if (!this.warning) void this.warn(minutes, state.msLeft);
      this.timer = setTimeout(() => this.schedule(), state.msLeft);
      return;
    }
    // Another tab was busy while this one asked "Still there?": the question no longer applies.
    if (this.warning) this.confirm.answer(true);
    this.timer = setTimeout(() => this.schedule(), Math.min(state.msToNext, 2_147_000_000));
  }

  private async warn(minutes: number, msLeft: number): Promise<void> {
    this.warning = true;
    await this.confirm.ask({
      titleKey: 'access.idle.title',
      messageKey: 'access.idle.message',
      params: { seconds: Math.ceil(msLeft / 1000) },
      acceptKey: 'access.idle.stay',
    });
    this.warning = false;
    if (this.ending || !this.minutes()) return;
    // Any answer (Stay, Cancel, Escape) shows someone is there; the time running out answers through signOut().
    if (idlePhase(this.lastActivity(), Date.now(), minutes).phase === 'expired') {
      void this.signOut(minutes);
      return;
    }
    this.lastRecorded = 0;
    this.activity();
  }

  private async signOut(minutes: number): Promise<void> {
    if (this.ending) return;
    this.ending = true;
    this.stop();
    if (this.warning) this.confirm.answer(false);
    writeLocal(LAST_ACTIVITY_KEY, null);
    try {
      await this.session.signOut();
      this.notify.info('access.idle.signedOut', { minutes });
    } finally {
      this.ending = false;
    }
  }
}
