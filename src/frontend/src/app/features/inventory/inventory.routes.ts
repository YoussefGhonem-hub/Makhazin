import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { INVENTORY_HOME, INVENTORY_MODULE } from './inventory.access';

/**
 * P9–P10 Inventory screens, mounted lazily at /inventory (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/inventory/settings/…), never in features/settings.
 */
export const INVENTORY_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: INVENTORY_HOME, module: INVENTORY_MODULE, titleKey: 'inventory.title' },
    loadComponent: () => import('./inventory-home.page').then((m) => m.InventoryHomePage),
  },
];
