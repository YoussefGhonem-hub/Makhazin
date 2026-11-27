import { Injectable, computed, inject, signal } from '@angular/core';
import { CanMatchFn, PartialMatchRouteSnapshot, Route, Router, UrlSegment, UrlTree } from '@angular/router';
import { TokenStore } from '../../../../core/auth/token-store';
import { permissionGuard, tenantGuard, type AccessData } from '../../../../core/session/guards';
import { SessionService } from '../../../../core/session/session.service';
import { StorageKeys, readLocal, writeLocal } from '../../../../core/storage';
import { TillConnectivity } from './till-connectivity';
import { TillDevice, type TillDeviceRecord } from './till-device';
import { TILL_NOW } from './till-env';
import { TillDb } from './till-storage';

/** localStorage key of the cached session (the till starts offline from it). */
export const TILL_SESSION_KEY = 'mk.pos.session';

/** The backend's `RefreshTokenDays`: a refresh token older than this is dead, and so is an offline start on it. */
export const TILL_OFFLINE_MAX_DAYS = 14;

/** How long the till guard waits for the session to resume before it looks at the offline start (a network that hangs). */
export const TILL_RESTORE_WAIT_MS = 6000;

/** What the till keeps of the last signed-in session, to sell offline in its name. */
export interface TillSessionCache {
  userId: string;
  tenantId: string;
  displayName: string;
  permissions: string[];
  modules: string[];
  /** When it was cached (the session was live then: its refresh token is at most this old). */
  at: string;
  /** The sign-in name (`mk.lastLogin`) at that time: another sign-in since on this browser voids the cache. */
  login?: string | null;
}

export type OfflineDenial = 'noRefreshToken' | 'noCachedSession' | 'otherLogin' | 'noDevice' | 'otherTenant' | 'expired' | 'revoked';

export interface OfflineAccessInput {
  /** `TokenStore.refreshToken` is still stored (SessionService clears it on a real auth failure, keeps it when only the network failed). */
  hasRefreshToken: boolean;
  cached: TillSessionCache | null;
  /** The device registered in this browser for the cached tenant. */
  device: Pick<TillDeviceRecord, 'tenantId' | 'revokedAt'> | null;
  /** `mk.lastLogin` now. */
  lastLogin?: string | null;
  now: number;
  maxAgeDays?: number;
}

export type OfflineAccess = { allow: true } | { allow: false; reason: OfflineDenial };

/**
 * May the till start without the server? Only when ALL hold: the refresh token is still stored, a session was cached, nobody else
 * signed in on this browser since, a device is registered for the cached tenant, the cache is younger than the refresh token's
 * lifetime, and the device is not revoked.
 */
export function decideOfflineAccess(input: OfflineAccessInput): OfflineAccess {
  const { cached, device } = input;
  if (!input.hasRefreshToken) return { allow: false, reason: 'noRefreshToken' };
  if (!cached?.userId || !cached.tenantId) return { allow: false, reason: 'noCachedSession' };
  if (cached.login && input.lastLogin && cached.login !== input.lastLogin) return { allow: false, reason: 'otherLogin' };
  if (!device) return { allow: false, reason: 'noDevice' };
  if (device.tenantId !== cached.tenantId) return { allow: false, reason: 'otherTenant' };
  const at = Date.parse(cached.at);
  const maxAgeMs = (input.maxAgeDays ?? TILL_OFFLINE_MAX_DAYS) * 86_400_000;
  if (!Number.isFinite(at) || input.now - at >= maxAgeMs) return { allow: false, reason: 'expired' };
  if (device.revokedAt) return { allow: false, reason: 'revoked' };
  return { allow: true };
}

export function readSessionCache(): TillSessionCache | null {
  const text = readLocal(TILL_SESSION_KEY);
  if (!text) return null;
  try {
    const value = JSON.parse(text) as TillSessionCache;
    return value && typeof value === 'object' && typeof value.userId === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Who works the till, signed in or not. Online it is the live session (`SessionService`); offline it is the cached one, allowed by
 * {@link tillAuthGuard} through {@link decideOfflineAccess}. There is no cashier PIN or quick sign-in: offline the till sells in the
 * name of the last user who signed in on it.
 */
@Injectable({ providedIn: 'root' })
export class TillSession {
  private readonly session = inject(SessionService);
  private readonly tokens = inject(TokenStore);
  private readonly db = inject(TillDb);
  private readonly device = inject(TillDevice);
  private readonly connectivity = inject(TillConnectivity);
  private readonly now = inject(TILL_NOW);
  private readonly cacheState = signal<TillSessionCache | null>(readSessionCache());
  private readonly offlineAllowed = signal(false);
  private readonly ended = signal(false);
  private resuming: Promise<boolean> | null = null;

  /** Online: signed in. Offline: started from the cache (the guard allowed it). */
  readonly mode = computed<'online' | 'offline'>(() => (this.session.signedIn() ? 'online' : 'offline'));
  readonly cached = this.cacheState.asReadonly();
  /** True while the till runs on the cached session. */
  readonly offline = computed(() => !this.session.signedIn() && this.offlineAllowed());
  /** The session cannot be resumed any more (the refresh token is gone): the cashier signs in again; the queue stays on the device. */
  readonly sessionEnded = this.ended.asReadonly();
  readonly user = computed<{ id: string; displayName: string } | null>(() => {
    const live = this.session.user();
    if (live) return { id: live.id, displayName: live.displayName };
    const cache = this.cacheState();
    return cache && this.offlineAllowed() ? { id: cache.userId, displayName: cache.displayName } : null;
  });
  /** The tenant whose till this is. */
  readonly tenantId = computed<string | null>(() => this.session.tenant()?.id ?? (this.offlineAllowed() ? (this.cacheState()?.tenantId ?? null) : null));

  /** The permission (and module) of the live session, else of the cache while offline. */
  can(permission: string, module?: string | null): boolean {
    if (this.session.signedIn()) return this.session.can(permission, module);
    const cache = this.cacheState();
    if (!cache || !this.offlineAllowed()) return false;
    return (!module || cache.modules.includes(module)) && cache.permissions.includes(permission);
  }

  /** Writes the live session to the cache (called while signed in, in a tenant). */
  cacheSession(): void {
    const me = this.session.me();
    if (!me?.tenant) return;
    const cache: TillSessionCache = {
      userId: me.user.id,
      tenantId: me.tenant.id,
      displayName: me.user.displayName,
      permissions: [...me.permissions],
      modules: [...me.modules],
      at: new Date(this.now()).toISOString(),
      login: readLocal(StorageKeys.lastLogin),
    };
    writeLocal(TILL_SESSION_KEY, JSON.stringify(cache));
    this.cacheState.set(cache);
    this.offlineAllowed.set(false);
    this.ended.set(false);
  }

  /** May the till start offline now? Reads the cache, the refresh token and the device of the cached tenant. */
  async checkOffline(): Promise<OfflineAccess> {
    const cached = readSessionCache();
    this.cacheState.set(cached);
    let device: TillDeviceRecord | null = null;
    if (cached?.tenantId && this.tokens.refreshToken) {
      try {
        await this.db.open(cached.tenantId);
        device = await this.device.load();
      } catch {
        device = null;
      }
    }
    const decision = decideOfflineAccess({
      hasRefreshToken: !!this.tokens.refreshToken,
      cached,
      device,
      lastLogin: readLocal(StorageKeys.lastLogin),
      now: this.now(),
    });
    this.offlineAllowed.set(decision.allow);
    return decision;
  }

  /**
   * Before a call to the server: signed in, or resume the session when the network is back. False when it cannot be had now
   * (offline, or the session ended: then {@link sessionEnded} is true and the UI sends the cashier to sign in).
   */
  ensureOnline(): Promise<boolean> {
    if (this.session.signedIn()) return Promise.resolve(true);
    if (!this.connectivity.browserOnline()) return Promise.resolve(false);
    this.resuming ??= this.resume().finally(() => (this.resuming = null));
    return this.resuming;
  }

  private async resume(): Promise<boolean> {
    const ok = await this.session.restore();
    this.afterRestore(ok);
    return ok;
  }

  /** After `SessionService.restore()`: cache the live session, or mark the session ended when the refresh token is gone. */
  afterRestore(ok: boolean): void {
    if (ok) {
      this.cacheSession();
    } else if (!this.tokens.refreshToken) {
      // SessionService dropped the refresh token: not the network, the session itself is over.
      this.ended.set(true);
      this.offlineAllowed.set(false);
    }
  }
}

// ------------------------------------------------------------------------------------------------
// Route guards (till.routes.ts)
// ------------------------------------------------------------------------------------------------

function requestedUrl(router: Router, segments: UrlSegment[]): string {
  const navigation = router.currentNavigation();
  return navigation?.extractedUrl.toString() ?? '/' + segments.map((s) => s.path).join('/');
}

/** Resolves `'timeout'` after `ms` unless cancelled. */
function timeout(ms: number): { promise: Promise<'timeout'>; cancel: () => void } {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<'timeout'>((resolve) => (handle = setTimeout(() => resolve('timeout'), ms)));
  return { promise, cancel: () => clearTimeout(handle) };
}

/**
 * The till's sign-in check (the parent route's `canMatch`). Signed in, or the session resumes: allowed online, exactly as `authGuard`.
 * Otherwise allowed offline only by {@link decideOfflineAccess}; else to sign-in, as `authGuard` sends.
 *
 * A network that hangs: after {@link TILL_RESTORE_WAIT_MS} the offline start is looked at; when it is not allowed the guard keeps
 * waiting for the session (the same answer as `authGuard`, later).
 */
export const tillAuthGuard: CanMatchFn = async (_route: Route, segments: UrlSegment[]): Promise<boolean | UrlTree> => {
  const session = inject(SessionService);
  const router = inject(Router);
  const till = inject(TillSession);

  const restoring = session.restore();
  // Whenever it ends: cache the session, or notice that it ended (the till may already run offline).
  void restoring.then((ok) => till.afterRestore(ok));
  const wait = timeout(TILL_RESTORE_WAIT_MS);
  const first = await Promise.race([restoring, wait.promise]);
  wait.cancel();
  if (first === 'timeout' && (await till.checkOffline()).allow) {
    return true;
  }
  const restored = first === 'timeout' ? await restoring : first;
  if (restored) {
    till.cacheSession();
    return true;
  }
  if ((await till.checkOffline()).allow) {
    return true;
  }
  const returnUrl = requestedUrl(router, segments);
  return router.createUrlTree(['/login'], { queryParams: returnUrl && returnUrl !== '/' ? { returnUrl } : {} });
};

/**
 * The till's access check (the child route's `canMatch`, with `data: { permission, module }`). Online: `tenantGuard` and
 * `permissionGuard`, as every screen. Offline: the cached session holds the module and the permission, else no access.
 */
export const tillAccessGuard: CanMatchFn = (route: Route, segments: UrlSegment[], snapshot: PartialMatchRouteSnapshot) => {
  const session = inject(SessionService);
  if (session.signedIn()) {
    // Both run now, in the injection context.
    const tenant = tenantGuard(route, segments, snapshot);
    const permission = permissionGuard(route, segments, snapshot);
    return tenant === true ? permission : tenant;
  }
  const till = inject(TillSession);
  const data = (route.data ?? {}) as AccessData;
  const allowed = till.offline() && (!data.permission || till.can(data.permission, data.module)) && (!data.anyOf?.length || data.anyOf.some((p) => till.can(p, data.module)));
  return allowed ? true : inject(Router).parseUrl('/status/forbidden');
};
