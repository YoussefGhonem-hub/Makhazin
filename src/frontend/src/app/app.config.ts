import { provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  isDevMode,
} from '@angular/core';
import {
  Router,
  ViewTransitionInfo,
  provideRouter,
  withComponentInputBinding,
  withViewTransitions,
} from '@angular/router';
import { routes } from './app.routes';
import { authInterceptor } from './core/auth/auth.interceptor';
import { I18n } from './core/i18n/i18n.service';
import { IdleSignOut } from './features/access/idle-sign-out';
import { deviceKeyInterceptor } from './features/access/trusted-browser';
import { provideServiceWorker } from '@angular/service-worker';

let lastPath = '';

/**
 * Page transitions (DESIGN §13.3): a horizontal shared axis, reversed for Back (browser history)
 * and mirrored in Arabic (styles/_motion.scss); a fade-through when only the query changes (tabs).
 */
function onViewTransitionCreated({ transition }: ViewTransitionInfo): void {
  const router = inject(Router);
  const navigation = router.currentNavigation();
  const root = document.documentElement;
  const target = navigation?.finalUrl ? router.serializeUrl(navigation.finalUrl) : router.url;
  const path = target.split(/[?#]/)[0];
  root.classList.toggle('mk-nav-back', navigation?.trigger === 'popstate');
  root.classList.toggle('mk-nav-fade', path === lastPath);
  lastPath = path;
  transition.finished.finally(() => root.classList.remove('mk-nav-back', 'mk-nav-fade'));
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(
      routes,
      withComponentInputBinding(),
      withViewTransitions({ skipInitialTransition: true, onViewTransitionCreated }),
    ),
    // The trusted-device key (ADR 0012 §12) goes with sign-in, refresh and tenant switch on a registered device.
    provideHttpClient(withFetch(), withInterceptors([authInterceptor, deviceKeyInterceptor])),
    provideAppInitializer(() => inject(I18n).init()),
    // Idle sign-out (ADR 0012 §12): watches the tenant period from /api/me once signed in.
    provideAppInitializer(() => void inject(IdleSignOut)),
    provideServiceWorker('ngsw-worker.js', {
      enabled: !isDevMode(),
      registrationStrategy: 'registerWhenStable:30000',
    }),
  ],
};
