import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { ACCOUNTING_HOME, ACCOUNTING_MODULE } from './accounting.access';

/**
 * P5 General ledger screens, mounted lazily at /accounting (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/accounting/settings/…), never in features/settings.
 */
export const ACCOUNTING_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: ACCOUNTING_HOME, module: ACCOUNTING_MODULE, titleKey: 'accounting.title' },
    loadComponent: () => import('./accounting-home.page').then((m) => m.AccountingHomePage),
  },
];
