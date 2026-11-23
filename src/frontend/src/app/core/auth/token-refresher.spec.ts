import { TestBed } from '@angular/core/testing';
import { AuthApi } from '../api/api';
import { ApiError } from '../api/api-error';
import type { AuthTokens } from '../api/api-types';
import { StorageKeys } from '../storage';
import { REFRESH_LOCK, TokenRefresher, refreshTiming } from './token-refresher';
import { TokenStore } from './token-store';

function tokens(n: number): AuthTokens {
  return {
    accessToken: `access-${n}`,
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    refreshToken: `refresh-${n}`,
    refreshTokenExpiresAt: '2099-01-01T00:00:00Z',
    tenantId: 'tenant-1',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('TokenRefresher (single-flight refresh)', () => {
  let refresh: ReturnType<typeof vi.fn>;
  let refresher: TokenRefresher;
  let store: TokenStore;
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');

  function setLocks(value: unknown): void {
    Object.defineProperty(navigator, 'locks', { configurable: true, value });
  }

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(StorageKeys.refreshToken, 'refresh-0');
    refresh = vi.fn();
    vi.spyOn(refreshTiming, 'delay').mockResolvedValue(undefined);
    TestBed.configureTestingModule({ providers: [{ provide: AuthApi, useValue: { refresh } }] });
    refresher = TestBed.inject(TokenRefresher);
    store = TestBed.inject(TokenStore);
    setLocks(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
    else setLocks(undefined);
  });

  it('shares one request between concurrent callers in a tab', async () => {
    const pending = deferred<AuthTokens>();
    refresh.mockReturnValue(pending.promise);

    const a = refresher.refresh();
    const b = refresher.refresh();
    const c = refresher.refresh();
    pending.resolve(tokens(1));

    await expect(Promise.all([a, b, c])).resolves.toEqual([tokens(1), tokens(1), tokens(1)]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith('refresh-0');
  });

  it('stores the rotated refresh token and keeps the access token in memory only', async () => {
    refresh.mockResolvedValue(tokens(1));
    await refresher.refresh();
    expect(localStorage.getItem(StorageKeys.refreshToken)).toBe('refresh-1');
    expect(store.accessToken()).toBe('access-1');
    expect(JSON.stringify(localStorage)).not.toContain('access-1');
  });

  it('starts a new request once the previous one finished', async () => {
    refresh.mockResolvedValueOnce(tokens(1)).mockResolvedValueOnce(tokens(2));
    await refresher.refresh();
    await refresher.refresh();
    expect(refresh).toHaveBeenNthCalledWith(1, 'refresh-0');
    expect(refresh).toHaveBeenNthCalledWith(2, 'refresh-1');
  });

  it('serialises tabs with the Web Lock and reads the newest token inside it', async () => {
    let held: Promise<unknown> = Promise.resolve();
    const request = vi.fn((name: string, callback: () => Promise<unknown>) => {
      const run = held.then(callback);
      held = run.catch(() => undefined);
      return run;
    });
    setLocks({ request });
    // Another tab refreshed while this one waited for the lock: its new token is in storage.
    refresh.mockImplementation(async (token: string) => {
      if (token === 'refresh-0') {
        localStorage.setItem(StorageKeys.refreshToken, 'refresh-9');
        return tokens(9);
      }
      return tokens(10);
    });

    await refresher.refresh();
    await refresher.refresh();

    expect(request).toHaveBeenCalledWith(REFRESH_LOCK, expect.any(Function));
    expect(refresh.mock.calls.map((c) => c[0])).toEqual(['refresh-0', 'refresh-9']);
  });

  it('re-reads the stored token and retries after 409 REFRESH_IN_PROGRESS', async () => {
    refresh
      .mockImplementationOnce(async () => {
        // The other tab finishes its refresh and stores the successor.
        localStorage.setItem(StorageKeys.refreshToken, 'refresh-7');
        throw new ApiError(409, 'REFRESH_IN_PROGRESS');
      })
      .mockResolvedValueOnce(tokens(8));

    await expect(refresher.refresh()).resolves.toEqual(tokens(8));
    expect(refresh.mock.calls.map((c) => c[0])).toEqual(['refresh-0', 'refresh-7']);
    expect(refreshTiming.delay).toHaveBeenCalledTimes(1);
  });

  it('gives up after a few REFRESH_IN_PROGRESS answers', async () => {
    refresh.mockRejectedValue(new ApiError(409, 'REFRESH_IN_PROGRESS'));
    await expect(refresher.refresh()).rejects.toMatchObject({ code: 'REFRESH_IN_PROGRESS' });
    expect(refresh).toHaveBeenCalledTimes(4);
  });

  it('fails without retrying when the refresh token is rejected', async () => {
    refresh.mockRejectedValue(new ApiError(401, 'INVALID_REFRESH_TOKEN'));
    await expect(refresher.refresh()).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('fails at once without a stored refresh token', async () => {
    localStorage.removeItem(StorageKeys.refreshToken);
    await expect(refresher.refresh()).rejects.toMatchObject({ code: 'NO_REFRESH_TOKEN' });
    expect(refresh).not.toHaveBeenCalled();
  });
});
