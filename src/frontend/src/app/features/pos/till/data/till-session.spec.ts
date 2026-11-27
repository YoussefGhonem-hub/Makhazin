import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Route, Router, UrlSegment, UrlTree, provideRouter, type PartialMatchRouteSnapshot } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PosApi } from '../../../../core/api/api-pos';
import type { MeDto } from '../../../../core/api/api-types';
import { SessionService } from '../../../../core/session/session.service';
import { StorageKeys } from '../../../../core/storage';
import { TILL_NOW } from './till-env';
import {
  TILL_RESTORE_WAIT_MS,
  TILL_SESSION_KEY,
  TillSession,
  decideOfflineAccess,
  tillAccessGuard,
  tillAuthGuard,
  type OfflineAccessInput,
  type TillSessionCache,
} from './till-session';
import { TEST_TENANT, deviceRecord, seedDevice } from './till-testing';
import { TILL_STORAGE_FACTORY, memoryTillStorageFactory, type MemoryTillStorage } from './till-storage';

const NOW = Date.parse('2026-11-27T08:00:00Z');
const DAY = 86_400_000;

function cache(overrides: Partial<TillSessionCache> = {}): TillSessionCache {
  return {
    userId: 'user-1',
    tenantId: TEST_TENANT,
    displayName: 'Mona',
    permissions: ['pos.sales.create'],
    modules: ['pos'],
    at: new Date(NOW - DAY).toISOString(),
    login: 'mona@example.com',
    ...overrides,
  };
}

describe('decideOfflineAccess', () => {
  const ok: OfflineAccessInput = {
    hasRefreshToken: true,
    cached: cache(),
    device: { tenantId: TEST_TENANT, revokedAt: null },
    lastLogin: 'mona@example.com',
    now: NOW,
  };

  it('allows when every condition holds', () => {
    expect(decideOfflineAccess(ok)).toEqual({ allow: true });
  });

  it('refuses without the refresh token (the session really ended)', () => {
    expect(decideOfflineAccess({ ...ok, hasRefreshToken: false })).toEqual({ allow: false, reason: 'noRefreshToken' });
  });

  it('refuses without a cached session', () => {
    expect(decideOfflineAccess({ ...ok, cached: null })).toEqual({ allow: false, reason: 'noCachedSession' });
  });

  it('refuses when someone else signed in on this browser since', () => {
    expect(decideOfflineAccess({ ...ok, lastLogin: 'other@example.com' })).toEqual({ allow: false, reason: 'otherLogin' });
    // Unknown on either side: not a reason.
    expect(decideOfflineAccess({ ...ok, lastLogin: null }).allow).toBe(true);
  });

  it('refuses without a registered device, or with one of another tenant', () => {
    expect(decideOfflineAccess({ ...ok, device: null })).toEqual({ allow: false, reason: 'noDevice' });
    expect(decideOfflineAccess({ ...ok, device: { tenantId: 'other', revokedAt: null } })).toEqual({ allow: false, reason: 'otherTenant' });
  });

  it('refuses a cache as old as the refresh token lifetime (14 days)', () => {
    expect(decideOfflineAccess({ ...ok, cached: cache({ at: new Date(NOW - 14 * DAY + 1000).toISOString() }) }).allow).toBe(true);
    expect(decideOfflineAccess({ ...ok, cached: cache({ at: new Date(NOW - 14 * DAY).toISOString() }) })).toEqual({ allow: false, reason: 'expired' });
    expect(decideOfflineAccess({ ...ok, cached: cache({ at: 'garbage' }) })).toEqual({ allow: false, reason: 'expired' });
  });

  it('refuses a revoked device', () => {
    expect(decideOfflineAccess({ ...ok, device: { tenantId: TEST_TENANT, revokedAt: '2026-11-26T00:00:00Z' } })).toEqual({ allow: false, reason: 'revoked' });
  });
});

describe('till guards', () => {
  let databases: Map<string, MemoryTillStorage>;
  let session: {
    restore: ReturnType<typeof vi.fn>;
    signedIn: ReturnType<typeof signal<boolean>>;
    me: ReturnType<typeof signal<MeDto | null>>;
    user: () => MeDto['user'] | null;
    tenant: () => MeDto['tenant'] | null;
    can: (p?: string | null, m?: string | null) => boolean;
    canAny: () => boolean;
    hasModule: (m: string) => boolean;
    landingUrl: () => string;
  };
  const route: Route = { path: '', data: { permission: 'pos.sales.create', module: 'pos' } };
  const segments = [new UrlSegment('pos', {}), new UrlSegment('till', {})];
  const snapshot = {} as PartialMatchRouteSnapshot;

  function me(permissions = ['pos.sales.create'], modules = ['pos']): MeDto {
    return {
      user: { id: 'user-1', displayName: 'Mona' },
      tenant: { id: TEST_TENANT },
      permissions,
      modules,
    } as unknown as MeDto;
  }

  beforeEach(async () => {
    localStorage.clear();
    databases = new Map();
    const meState = signal<MeDto | null>(null);
    const signedIn = signal(false);
    session = {
      restore: vi.fn(async () => false),
      signedIn,
      me: meState,
      user: () => meState()?.user ?? null,
      tenant: () => meState()?.tenant ?? null,
      can: (p, m) => (!m || (meState()?.modules ?? []).includes(m)) && (!p || (meState()?.permissions ?? []).includes(p)),
      canAny: () => true,
      hasModule: (m) => (meState()?.modules ?? []).includes(m),
      landingUrl: () => '/select-tenant',
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: SessionService, useValue: session },
        { provide: PosApi, useValue: {} },
        { provide: TILL_STORAGE_FACTORY, useValue: memoryTillStorageFactory(databases) },
        { provide: TILL_NOW, useValue: () => NOW },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  function signIn(value = me()): void {
    session.me.set(value);
    session.signedIn.set(true);
    session.restore.mockResolvedValue(true);
  }

  function run(guard: typeof tillAuthGuard) {
    return TestBed.runInInjectionContext(() => guard(route, segments, snapshot)) as Promise<boolean | UrlTree> | boolean | UrlTree;
  }

  function serialized(result: unknown): string {
    return result instanceof UrlTree ? TestBed.inject(Router).serializeUrl(result) : String(result);
  }

  function prepareOffline(overrides: Partial<TillSessionCache> = {}): Promise<void> {
    localStorage.setItem(StorageKeys.refreshToken, 'refresh-1');
    localStorage.setItem(StorageKeys.lastLogin, 'mona@example.com');
    localStorage.setItem(TILL_SESSION_KEY, JSON.stringify(cache(overrides)));
    return seedDevice(databases, deviceRecord());
  }

  it('online: resumes the session, caches it and allows', async () => {
    signIn();
    localStorage.setItem(StorageKeys.lastLogin, 'mona@example.com');
    expect(await run(tillAuthGuard)).toBe(true);
    const cached = JSON.parse(localStorage.getItem(TILL_SESSION_KEY)!) as TillSessionCache;
    expect(cached).toMatchObject({ userId: 'user-1', tenantId: TEST_TENANT, displayName: 'Mona', permissions: ['pos.sales.create'], modules: ['pos'], login: 'mona@example.com' });
    expect(cached.at).toBe(new Date(NOW).toISOString());
    expect(TestBed.inject(TillSession).mode()).toBe('online');
  });

  it('online: the access guard is tenantGuard + permissionGuard', async () => {
    signIn(me(['other.permission']));
    expect(serialized(await run(tillAccessGuard))).toBe('/status/forbidden');
    signIn(me(['pos.sales.create'], []));
    expect(serialized(await run(tillAccessGuard))).toBe('/status/module-disabled');
    signIn({ ...me(), tenant: null } as unknown as MeDto);
    expect(serialized(await run(tillAccessGuard))).toBe('/select-tenant');
    signIn();
    expect(await run(tillAccessGuard)).toBe(true);
  });

  it('offline: allowed on the cached session of a registered device', async () => {
    await prepareOffline();
    expect(await run(tillAuthGuard)).toBe(true);
    const till = TestBed.inject(TillSession);
    expect(till.mode()).toBe('offline');
    expect(till.offline()).toBe(true);
    expect(till.user()).toEqual({ id: 'user-1', displayName: 'Mona' });
    expect(till.tenantId()).toBe(TEST_TENANT);
    expect(till.can('pos.sales.create', 'pos')).toBe(true);
    expect(till.can('pos.returns.create')).toBe(false);
    expect(await run(tillAccessGuard)).toBe(true);
  });

  it('offline: the access guard needs the module and the permission in the cache', async () => {
    await prepareOffline({ permissions: ['pos.shifts.view'] });
    expect(await run(tillAuthGuard)).toBe(true);
    expect(serialized(await run(tillAccessGuard))).toBe('/status/forbidden');
  });

  it('to sign-in, as authGuard, when the offline start is not allowed', async () => {
    await prepareOffline();
    localStorage.removeItem(StorageKeys.refreshToken);
    expect(serialized(await run(tillAuthGuard))).toBe('/login?returnUrl=%2Fpos%2Ftill');
  });

  it('to sign-in when the device is revoked', async () => {
    await prepareOffline();
    await seedDevice(databases, deviceRecord({ revokedAt: '2026-11-26T00:00:00Z' }));
    expect(serialized(await run(tillAuthGuard))).toBe('/login?returnUrl=%2Fpos%2Ftill');
  });

  it('to sign-in when no device is registered in this browser', async () => {
    await prepareOffline();
    databases.clear();
    expect(serialized(await run(tillAuthGuard))).toBe('/login?returnUrl=%2Fpos%2Ftill');
    expect(TestBed.inject(TillSession).offline()).toBe(false);
  });

  it('a network that hangs: offline after the wait when allowed', async () => {
    vi.useFakeTimers();
    await prepareOffline();
    session.restore.mockReturnValue(new Promise(() => undefined));
    const result = run(tillAuthGuard) as Promise<boolean | UrlTree>;
    await vi.advanceTimersByTimeAsync(TILL_RESTORE_WAIT_MS);
    expect(await result).toBe(true);
  });

  it('ensureOnline resumes the session when back online, and notices when it ended', async () => {
    await prepareOffline();
    await run(tillAuthGuard);
    const till = TestBed.inject(TillSession);

    session.restore.mockImplementationOnce(async () => {
      localStorage.removeItem(StorageKeys.refreshToken);
      return false;
    });
    expect(await till.ensureOnline()).toBe(false);
    expect(till.sessionEnded()).toBe(true);

    signIn();
    expect(await till.ensureOnline()).toBe(true);
  });
});
