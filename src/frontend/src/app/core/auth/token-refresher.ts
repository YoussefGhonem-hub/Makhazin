import { Injectable, inject } from '@angular/core';
import { AuthApi } from '../api/api';
import { ApiError } from '../api/api-error';
import type { AuthTokens } from '../api/api-types';
import { TokenStore } from './token-store';

/** The name of the Web Lock that serialises refreshes across the tabs of this origin. */
export const REFRESH_LOCK = 'mk.auth.refresh';

const MAX_ATTEMPTS = 4;

/** Waits between retries after REFRESH_IN_PROGRESS; replaced in tests. */
export const refreshTiming = { delay: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) };

/**
 * Single-flight token refresh.
 *
 * - In one tab, concurrent callers share one request.
 * - Across tabs, `navigator.locks` lets one tab refresh at a time; each tab reads the refresh token
 *   from storage inside the lock, so it always sends the newest one (refresh tokens rotate and a
 *   reused one ends the session).
 * - If the API still answers 409 REFRESH_IN_PROGRESS (another tab used the same token a moment
 *   ago, for example without Web Locks), it re-reads the stored token and tries again.
 */
@Injectable({ providedIn: 'root' })
export class TokenRefresher {
  private readonly api = inject(AuthApi);
  private readonly store = inject(TokenStore);
  private inFlight: Promise<AuthTokens> | null = null;

  refresh(): Promise<AuthTokens> {
    this.inFlight ??= this.locked().finally(() => (this.inFlight = null));
    return this.inFlight;
  }

  private locked(): Promise<AuthTokens> {
    const locks = globalThis.navigator?.locks;
    return locks?.request ? locks.request(REFRESH_LOCK, () => this.attempt()) : this.attempt();
  }

  private async attempt(): Promise<AuthTokens> {
    for (let attempt = 1; ; attempt++) {
      const token = this.store.refreshToken;
      if (!token) {
        throw new ApiError(401, 'NO_REFRESH_TOKEN');
      }
      try {
        const tokens = await this.api.refresh(token);
        this.store.set(tokens);
        return tokens;
      } catch (error) {
        const failure = ApiError.from(error);
        if (failure.code !== 'REFRESH_IN_PROGRESS' || attempt >= MAX_ATTEMPTS) {
          throw failure;
        }
        // Another tab rotated this token; its successor appears in storage shortly.
        await refreshTiming.delay(200 * attempt);
      }
    }
  }
}
