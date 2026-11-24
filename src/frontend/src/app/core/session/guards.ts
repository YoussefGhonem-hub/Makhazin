import { inject } from '@angular/core';
import { CanMatchFn, Route, Router, UrlSegment, UrlTree } from '@angular/router';
import { SessionService } from './session.service';

/** Route data read by {@link permissionGuard}: the permission and the module that owns it. */
export interface AccessData {
  permission?: string;
  /** At least one of these (a module's home that several roles open). */
  anyOf?: readonly string[];
  module?: string;
}

function requestedUrl(router: Router, segments: UrlSegment[]): string {
  const navigation = router.currentNavigation();
  return navigation?.extractedUrl.toString() ?? '/' + segments.map((s) => s.path).join('/');
}

/** Signed in (resuming the session from the stored refresh token when needed). */
export const authGuard: CanMatchFn = async (_route: Route, segments: UrlSegment[]): Promise<boolean | UrlTree> => {
  const session = inject(SessionService);
  const router = inject(Router);
  if (await session.restore()) {
    return true;
  }
  const returnUrl = requestedUrl(router, segments);
  return router.createUrlTree(['/login'], { queryParams: returnUrl && returnUrl !== '/' ? { returnUrl } : {} });
};

/** Sign-in pages: a signed-in user goes straight to the app. */
export const guestGuard: CanMatchFn = async (): Promise<boolean | UrlTree> => {
  const session = inject(SessionService);
  const router = inject(Router);
  if (await session.restore()) {
    return router.parseUrl(session.landingUrl());
  }
  return true;
};

/** Working inside a tenant (the token carries `tid`). */
export const tenantGuard: CanMatchFn = (): boolean | UrlTree => {
  const session = inject(SessionService);
  return session.tenant() ? true : inject(Router).parseUrl(session.landingUrl());
};

/** Makhazin staff only (the platform console). */
export const platformGuard: CanMatchFn = (): boolean | UrlTree => {
  const session = inject(SessionService);
  return session.isPlatformAdmin() ? true : inject(Router).parseUrl('/status/forbidden');
};

/**
 * `canMatch: [permissionGuard]` with `data: { permission: 'identity.users.view', module: 'identity' }`
 * (or `anyOf: [...]` for a page several permissions open). Without the permission, or with the module
 * switched off, the user lands on the no-access page.
 */
export const permissionGuard: CanMatchFn = (route: Route): boolean | UrlTree => {
  const session = inject(SessionService);
  const data = (route.data ?? {}) as AccessData;
  if (session.can(data.permission, data.module) && (!data.anyOf?.length || session.canAny(data.anyOf, data.module))) {
    return true;
  }
  const code = data.module && !session.hasModule(data.module) ? 'module-disabled' : 'forbidden';
  return inject(Router).parseUrl(`/status/${code}`);
};
