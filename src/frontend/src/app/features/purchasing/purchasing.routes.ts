import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { PURCHASING_HOME, PURCHASING_MODULE } from './purchasing.access';

/**
 * P11 Purchasing screens, mounted lazily at /purchasing (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/purchasing/settings/…), never in features/settings.
 */
export const PURCHASING_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: PURCHASING_HOME, module: PURCHASING_MODULE, titleKey: 'purchasing.title' },
    loadComponent: () => import('./purchasing-home.page').then((m) => m.PurchasingHomePage),
  },
];
