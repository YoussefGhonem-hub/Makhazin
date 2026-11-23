import { HttpContextToken } from '@angular/common/http';

/** The request needs no access token (sign-in, sign-up, invitation links). */
export const ANONYMOUS = new HttpContextToken<boolean>(() => false);

/** A 401 on this request must not trigger a token refresh (the refresh call itself, logout). */
export const SKIP_REFRESH = new HttpContextToken<boolean>(() => false);

/** Set on the retry after a refresh, so a request is retried at most once. */
export const RETRIED = new HttpContextToken<boolean>(() => false);
