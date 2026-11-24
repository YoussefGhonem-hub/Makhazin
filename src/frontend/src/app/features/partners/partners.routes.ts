import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { PARTNERS_HOME, PARTNERS_MODULE } from './partners.access';

/**
 * P6 Customers and vendors screens, mounted lazily at /partners (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/partners/settings/…), never in features/settings.
 */
export const PARTNERS_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: PARTNERS_HOME, module: PARTNERS_MODULE, titleKey: 'partners.title' },
    loadComponent: () => import('./partners-home.page').then((m) => m.PartnersHomePage),
  },
];
