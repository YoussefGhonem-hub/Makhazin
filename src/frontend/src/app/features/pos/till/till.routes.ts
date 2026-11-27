import { Routes } from '@angular/router';
import { perm } from '../../../core/session/permission-keys';
import { POS, POS_MODULE } from '../pos.access';
import { tillAccessGuard, tillAuthGuard } from './data/till-session';

/**
 * The cashier's till (P13, DESIGN §10.3): full screen, outside the shell (no menu, no bottom bar), mounted at /pos/till in
 * app.routes.ts with no guard of its own there — the guards live here.
 *
 * The sign-in check sits on a parent route (guards of one route run together, and the access check needs its answer):
 * `tillAuthGuard` resumes the session as `authGuard` does and, only when that fails, lets the till start offline on the cached
 * session of a registered, unrevoked device (data/till-session.ts, `decideOfflineAccess`). `tillAccessGuard` runs `tenantGuard` and
 * `permissionGuard` online and checks the cached modules and permissions offline.
 */
export const POS_TILL_ROUTES: Routes = [
  {
    path: '',
    canMatch: [tillAuthGuard],
    children: [
      {
        path: '',
        canMatch: [tillAccessGuard],
        data: { permission: perm(POS.sales, 'create'), module: POS_MODULE, titleKey: 'pos.till.title' },
        loadComponent: () => import('./till.page').then((m) => m.TillPage),
      },
    ],
  },
];
