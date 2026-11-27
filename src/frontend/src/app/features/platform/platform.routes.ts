import { Routes } from '@angular/router';

/** The platform admin console (P1, Makhazin staff only; platformGuard on the parent route). */
export const PLATFORM_ROUTES: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'tenants' },
  {
    path: 'tenants',
    data: { titleKey: 'nav.tenants' },
    loadComponent: () => import('./tenants.page').then((m) => m.TenantsPage),
  },
  {
    path: 'tenants/:id',
    data: { titleKey: 'platform.tenant', back: { url: '/platform/tenants', labelKey: 'nav.tenants' }, menu: 'tenants' },
    loadComponent: () => import('./tenant-detail.page').then((m) => m.TenantDetailPage),
  },
  {
    path: 'plans',
    data: { titleKey: 'nav.plans' },
    loadComponent: () => import('./plans.page').then((m) => m.PlansPage),
  },
  {
    path: 'plans/new',
    data: { titleKey: 'platform.plans.new', back: { url: '/platform/plans', labelKey: 'nav.plans' }, menu: 'plans' },
    loadComponent: () => import('./plan-editor.page').then((m) => m.PlanEditorPage),
  },
  {
    path: 'plans/:id',
    data: { titleKey: 'platform.plans.edit', back: { url: '/platform/plans', labelKey: 'nav.plans' }, menu: 'plans' },
    loadComponent: () => import('./plan-editor.page').then((m) => m.PlanEditorPage),
  },
  {
    // The platform team (ADR 0012 §13): built with the access screens (features/access).
    path: 'staff',
    data: { titleKey: 'access.nav.platformStaff' },
    loadComponent: () => import('../access/platform-staff.page').then((m) => m.PlatformStaffPage),
  },
];
