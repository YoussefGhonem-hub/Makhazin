import { HttpErrorResponse, HttpInterceptorFn, HttpRequest } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { from, throwError } from 'rxjs';
import { catchError, switchMap } from 'rxjs/operators';
import { ApiError } from '../api/api-error';
import { ANONYMOUS, RETRIED, SKIP_REFRESH } from '../api/http-context';
import { PreferencesService } from '../theme/preferences.service';
import { SessionService } from '../session/session.service';
import { TokenRefresher } from './token-refresher';
import { TokenStore } from './token-store';

function isApi(url: string): boolean {
  return url.startsWith('/api/') || url.startsWith('/hubs/');
}

function withHeaders(request: HttpRequest<unknown>, token: string | null, deviceId: string, locale: string): HttpRequest<unknown> {
  const headers: Record<string, string> = { 'X-Device-Id': deviceId, 'Accept-Language': locale };
  if (token && !request.context.get(ANONYMOUS)) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return request.clone({ setHeaders: headers });
}

/**
 * Adds `Authorization: Bearer`, `X-Device-Id` and `Accept-Language` to API calls. On a 401 it
 * refreshes the tokens once (single flight, see TokenRefresher) and retries; when the refresh
 * fails the session ends and the user goes back to sign-in.
 */
export const authInterceptor: HttpInterceptorFn = (request, next) => {
  if (!isApi(request.url)) {
    return next(request);
  }
  const store = inject(TokenStore);
  const refresher = inject(TokenRefresher);
  const session = inject(SessionService);
  const router = inject(Router);
  const locale = inject(PreferencesService).locale();
  const deviceId = store.deviceId();

  return next(withHeaders(request, store.accessToken(), deviceId, locale)).pipe(
    catchError((error: unknown) => {
      const canRefresh =
        error instanceof HttpErrorResponse &&
        error.status === 401 &&
        !request.context.get(ANONYMOUS) &&
        !request.context.get(SKIP_REFRESH) &&
        !request.context.get(RETRIED) &&
        store.refreshToken !== null;
      if (!canRefresh) {
        return throwError(() => error);
      }
      return from(refresher.refresh()).pipe(
        catchError((refreshError: unknown) => {
          // Offline is not the end of the session; anything else is.
          if (ApiError.from(refreshError).status !== 0) {
            session.expire(router.url);
          }
          return throwError(() => error);
        }),
        switchMap((tokens) => {
          const retry = request.clone({ context: request.context.set(RETRIED, true) });
          return next(withHeaders(retry, tokens.accessToken, deviceId, locale));
        }),
      );
    }),
  );
};
