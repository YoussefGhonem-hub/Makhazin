import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { POS_HOME, POS_MODULE } from './pos.access';

/**
 * P13 Point of sale screens, mounted lazily at /pos (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/pos/settings/…), never in features/settings.
 */
export const POS_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: POS_HOME, module: POS_MODULE, titleKey: 'pos.title' },
    loadComponent: () => import('./pos-home.page').then((m) => m.PosHomePage),
  },
];
