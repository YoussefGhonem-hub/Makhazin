import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { ApiError } from '../../../../core/api/api-error';
import { TILL_NOW } from './till-env';

/**
 * Is the server reachable? `online` = the browser says it is online (`navigator.onLine`) and no call failed on the network (an
 * `ApiError` with status 0) since the last one that went through. The browser's `online` event clears a failure (try again);
 * `offline` sets `browserOnline` false.
 *
 * The queue and the heartbeat try again on their own schedule while `browserOnline` holds (a server down behind a working network
 * recovers without an `online` event); the screen shows `online`.
 */
@Injectable({ providedIn: 'root' })
export class TillConnectivity {
  private readonly now = inject(TILL_NOW);
  private readonly browser = signal<boolean>(globalThis.navigator?.onLine ?? true);
  private readonly failed = signal(false);
  private readonly lastOnline = signal<string | null>(null);
  private readonly listeners = new Set<() => void>();

  readonly browserOnline = this.browser.asReadonly();
  readonly online = computed(() => this.browser() && !this.failed());
  /** The last time a call went through. */
  readonly lastOnlineAt = this.lastOnline.asReadonly();

  constructor() {
    const onOnline = () => {
      this.browser.set(true);
      this.failed.set(false);
      for (const listener of this.listeners) listener();
    };
    const onOffline = () => this.browser.set(false);
    globalThis.addEventListener?.('online', onOnline);
    globalThis.addEventListener?.('offline', onOffline);
    inject(DestroyRef).onDestroy(() => {
      globalThis.removeEventListener?.('online', onOnline);
      globalThis.removeEventListener?.('offline', onOffline);
    });
  }

  /** A call failed: offline when it failed on the network (status 0); other failures say nothing about the connection. */
  reportFailure(error: unknown): void {
    if (ApiError.from(error).status === 0) {
      this.failed.set(true);
    }
  }

  /** A call went through. */
  reportSuccess(): void {
    this.failed.set(false);
    this.browser.set(true);
    this.lastOnline.set(new Date(this.now()).toISOString());
  }

  /** Runs on the browser's `online` event (the queue flushes at once). Returns the unsubscribe. */
  onOnline(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
