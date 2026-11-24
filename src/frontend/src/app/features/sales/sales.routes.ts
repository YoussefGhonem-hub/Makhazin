import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { SALES_HOME, SALES_MODULE } from './sales.access';

/**
 * P12 Sales screens, mounted lazily at /sales (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/sales/settings/…), never in features/settings.
 */
export const SALES_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: SALES_HOME, module: SALES_MODULE, titleKey: 'sales.title' },
    loadComponent: () => import('./sales-home.page').then((m) => m.SalesHomePage),
  },
];
