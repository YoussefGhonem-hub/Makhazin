import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { TAX_HOME, TAX_MODULE } from './tax.access';

/**
 * P8 Tax engine screens, mounted lazily at /tax (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/tax/settings/…), never in features/settings.
 */
export const TAX_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: TAX_HOME, module: TAX_MODULE, titleKey: 'tax.title' },
    loadComponent: () => import('./tax-home.page').then((m) => m.TaxHomePage),
  },
];
