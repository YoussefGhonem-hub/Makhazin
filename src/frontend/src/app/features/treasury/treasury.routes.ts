import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { TREASURY_HOME, TREASURY_MODULE } from './treasury.access';

/**
 * P7 Treasury, banks and cheques screens, mounted lazily at /treasury (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/treasury/settings/…), never in features/settings.
 */
export const TREASURY_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: TREASURY_HOME, module: TREASURY_MODULE, titleKey: 'treasury.title' },
    loadComponent: () => import('./treasury-home.page').then((m) => m.TreasuryHomePage),
  },
];
