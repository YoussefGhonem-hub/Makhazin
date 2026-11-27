import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { unsavedChangesGuard } from '../../shared/forms/unsaved-changes';
import { PARTNERS_MODULE } from './partners.access';

const BACK = { url: '/partners', labelKey: 'partners.title' };
const REPORTS = { url: '/partners/reports', labelKey: 'partners.reports.title' };

/**
 * P6 Customers and vendors screens, mounted lazily at /partners (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/partners/settings/…), never in features/settings.
 */
export const PARTNERS_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { permission: 'bp.partners.view', module: PARTNERS_MODULE, titleKey: 'partners.title' },
    loadComponent: () => import('./partners-list.page').then((m) => m.PartnersListPage),
  },
  {
    path: 'new',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'bp.partners.create', module: PARTNERS_MODULE, titleKey: 'partners.form.newTitle', back: BACK, menu: 'partners' },
    loadComponent: () => import('./partner-form.page').then((m) => m.PartnerFormPage),
  },
  {
    path: 'open-items',
    canMatch: [permissionGuard],
    data: { permission: 'bp.ledger.view', module: PARTNERS_MODULE, titleKey: 'partners.ledger.title' },
    loadComponent: () => import('./open-items.page').then((m) => m.OpenItemsPage),
  },
  {
    path: 'settlements',
    canMatch: [permissionGuard],
    data: { permission: 'bp.settlements.view', module: PARTNERS_MODULE, titleKey: 'partners.settlements.title' },
    loadComponent: () => import('./settlements.page').then((m) => m.SettlementsPage),
  },
  {
    path: 'opening-balances',
    canMatch: [permissionGuard],
    data: { permission: 'bp.ledger.view', module: PARTNERS_MODULE, titleKey: 'partners.opening.title' },
    loadComponent: () => import('./opening-balances.page').then((m) => m.OpeningBalancesPage),
  },
  {
    path: 'settings',
    canMatch: [permissionGuard],
    data: { permission: 'bp.setup.view', module: PARTNERS_MODULE, titleKey: 'partners.settings.title' },
    loadComponent: () => import('./settings/partners-settings.page').then((m) => m.PartnersSettingsPage),
  },
  {
    path: 'reports',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { permission: 'bp.reports.view', module: PARTNERS_MODULE, titleKey: 'partners.reports.title' },
    loadComponent: () => import('./reports/partners-reports.page').then((m) => m.PartnersReportsPage),
  },
  {
    path: 'reports/aging',
    canMatch: [permissionGuard],
    data: { permission: 'bp.reports.view', module: PARTNERS_MODULE, titleKey: 'partners.reports.aging', back: REPORTS, menu: 'partnersReports' },
    loadComponent: () => import('./reports/aging.page').then((m) => m.AgingPage),
  },
  {
    path: 'reports/reconciliation',
    canMatch: [permissionGuard],
    data: { permission: 'bp.reports.view', module: PARTNERS_MODULE, titleKey: 'partners.reports.reconciliation', back: REPORTS, menu: 'partnersReports' },
    loadComponent: () => import('./reports/reconciliation.page').then((m) => m.PartnerReconciliationPage),
  },
  {
    path: 'reports/statement',
    canMatch: [permissionGuard],
    data: { permission: 'bp.reports.view', module: PARTNERS_MODULE, titleKey: 'partners.statement.title', back: REPORTS, menu: 'partnersReports' },
    loadComponent: () => import('./statement.page').then((m) => m.StatementPage),
  },
  {
    path: ':id',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { permission: 'bp.partners.view', module: PARTNERS_MODULE, titleKey: 'partners.title', back: BACK, menu: 'partners' },
    loadComponent: () => import('./partner.page').then((m) => m.PartnerPage),
  },
  {
    path: ':id/edit',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'bp.partners.edit', module: PARTNERS_MODULE, titleKey: 'partners.form.editTitle', back: BACK, menu: 'partners' },
    loadComponent: () => import('./partner-form.page').then((m) => m.PartnerFormPage),
  },
  {
    path: ':id/matching',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'bp.ledger.view', module: PARTNERS_MODULE, titleKey: 'partners.matching.title', back: BACK, menu: 'partners' },
    loadComponent: () => import('./matching.page').then((m) => m.MatchingPage),
  },
  {
    path: ':id/statement',
    canMatch: [permissionGuard],
    data: { permission: 'bp.reports.view', module: PARTNERS_MODULE, titleKey: 'partners.statement.title', back: BACK, menu: 'partners' },
    loadComponent: () => import('./statement.page').then((m) => m.StatementPage),
  },
];
