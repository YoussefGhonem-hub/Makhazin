import { Routes } from '@angular/router';
import { authGuard, permissionGuard, tenantGuard } from '../../../core/session/guards';
import { perm } from '../../../core/session/permission-keys';
import { POS, POS_MODULE } from '../pos.access';

/**
 * The cashier's till (P13, DESIGN §10.3): full screen, outside the shell (no menu, no bottom bar),
 * mounted at /pos/till in app.routes.ts with no guard of its own there — the guards live here, so the
 * offline till can swap the online sign-in check (authGuard refreshes the token over the network)
 * for one that trusts the registered device without editing a shared file.
 *
 * The sign-in check sits on a parent route: guards of one route run together, and the tenant and
 * permission checks need the restored session.
 */
export const POS_TILL_ROUTES: Routes = [
  {
    path: '',
    canMatch: [authGuard],
    children: [
      {
        path: '',
        canMatch: [tenantGuard, permissionGuard],
        data: { permission: perm(POS.sales, 'create'), module: POS_MODULE, titleKey: 'pos.till.title' },
        loadComponent: () => import('./till.page').then((m) => m.TillPage),
      },
    ],
  },
];
