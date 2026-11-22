import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import type { AuthTokens } from '../api/api-types';
import { SessionService } from '../session/session.service';
import { StorageKeys } from '../storage';
import { authInterceptor } from './auth.interceptor';
import { TokenRefresher } from './token-refresher';
import { TokenStore } from './token-store';

const fresh: AuthTokens = {
  accessToken: 'access-new',
  accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  refreshToken: 'refresh-new',
  refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  tenantId: 't1',
};

describe('authInterceptor', () => {
  let http: HttpClient;
  let backend: HttpTestingController;
  let refresh: ReturnType<typeof vi.fn>;
  let expire: ReturnType<typeof vi.fn>;
  let store: TokenStore;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(StorageKeys.refreshToken, 'refresh-old');
    refresh = vi.fn().mockResolvedValue(fresh);
    expire = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: TokenRefresher, useValue: { refresh } },
        { provide: SessionService, useValue: { expire } },
      ],
    });
    http = TestBed.inject(HttpClient);
    backend = TestBed.inject(HttpTestingController);
    store = TestBed.inject(TokenStore);
    store.set({ ...fresh, accessToken: 'access-old', refreshToken: 'refresh-old' });
  });

  afterEach(() => backend.verify());

  it('sends the bearer token, the device id and the language', async () => {
    const response = firstValueFrom(http.get('/api/me'));
    const request = backend.expectOne('/api/me');
    expect(request.request.headers.get('Authorization')).toBe('Bearer access-old');
    expect(request.request.headers.get('X-Device-Id')).toBe(store.deviceId());
    expect(request.request.headers.get('Accept-Language')).toMatch(/^(ar|en)$/);
    request.flush({ ok: true });
    await expect(response).resolves.toEqual({ ok: true });
  });

  it('keeps the same device id across requests', () => {
    http.get('/api/a').subscribe();
    http.get('/api/b').subscribe();
    const [a, b] = [backend.expectOne('/api/a'), backend.expectOne('/api/b')];
    expect(a.request.headers.get('X-Device-Id')).toBe(b.request.headers.get('X-Device-Id'));
    a.flush({});
    b.flush({});
  });

  it('leaves requests to other origins alone', () => {
    http.get('https://example.com/data').subscribe();
    const request = backend.expectOne('https://example.com/data');
    expect(request.request.headers.has('Authorization')).toBe(false);
    expect(request.request.headers.has('X-Device-Id')).toBe(false);
    request.flush({});
  });

  it('refreshes once on 401 and retries with the new token', async () => {
    const response = firstValueFrom(http.get('/api/users'));
    backend.expectOne('/api/users').flush({ code: 'UNAUTHORIZED' }, { status: 401, statusText: 'Unauthorized' });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r));
    const retry = backend.expectOne('/api/users');
    expect(retry.request.headers.get('Authorization')).toBe('Bearer access-new');
    retry.flush([{ id: 1 }]);
    await expect(response).resolves.toEqual([{ id: 1 }]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not loop when the retry is also refused', async () => {
    const response = firstValueFrom(http.get('/api/users'));
    backend.expectOne('/api/users').flush({}, { status: 401, statusText: 'Unauthorized' });
    await new Promise((r) => setTimeout(r));
    backend.expectOne('/api/users').flush({}, { status: 401, statusText: 'Unauthorized' });
    await expect(response).rejects.toMatchObject({ status: 401 });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('ends the session when the refresh fails', async () => {
    refresh.mockRejectedValue({ status: 401 });
    const response = firstValueFrom(http.get('/api/users'));
    backend.expectOne('/api/users').flush({}, { status: 401, statusText: 'Unauthorized' });
    await expect(response).rejects.toMatchObject({ status: 401 });
    expect(expire).toHaveBeenCalled();
  });

  it('does not refresh for other errors', async () => {
    const response = firstValueFrom(http.get('/api/users'));
    backend.expectOne('/api/users').flush({ code: 'PERMISSION_DENIED' }, { status: 403, statusText: 'Forbidden' });
    await expect(response).rejects.toMatchObject({ status: 403 });
    expect(refresh).not.toHaveBeenCalled();
  });
});
