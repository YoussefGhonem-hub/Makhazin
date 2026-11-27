import { Route, Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { unsavedChangesGuard } from '../../shared/forms/unsaved-changes';
import { TREASURY_HOME, TREASURY_MODULE } from './treasury.access';
import { TREASURY_PROVIDERS } from './treasury-errors';

const ACCOUNTS = { url: '/treasury/accounts', labelKey: 'treasury.accounts.title' };
const REPORTS = { url: '/treasury/reports', labelKey: 'treasury.reports.title' };
const SETTINGS = { url: '/treasury/settings', labelKey: 'treasury.settings.title' };

function page(path: string, permission: string, titleKey: string, load: Route['loadComponent'], extra: Partial<Route> & { data?: Record<string, unknown> } = {}): Route {
  const { data, ...rest } = extra;
  return { path, canMatch: [permissionGuard], data: { permission, module: TREASURY_MODULE, titleKey, ...data }, loadComponent: load, ...rest };
}

/** The list, a new one and one document of a kind (receipts, payments, expenses, transfers, custody settlements). */
function documents(path: string, resource: string, kind: string, menu: string, load: Route['loadComponent'], extra: Record<string, unknown> = {}): Route[] {
  const back = { url: `/treasury/${path}`, labelKey: `treasury.lists.${kind}.title` };
  const list = () => import('./documents-list.page').then((m) => m.TreasuryDocumentsPage);
  return [
    page(path, `${resource}.view`, `treasury.lists.${kind}.title`, list, { pathMatch: 'full', data: { kind } }),
    page(`${path}/new`, `${resource}.create`, `treasury.lists.${kind}.new`, load, { canDeactivate: [unsavedChangesGuard], data: { ...extra, back, menu } }),
    page(`${path}/:id`, `${resource}.view`, `treasury.lists.${kind}.title`, load, { canDeactivate: [unsavedChangesGuard], data: { ...extra, back, menu } }),
  ];
}

const voucher = () => import('./voucher.page').then((m) => m.VoucherPage);

/**
 * P7 Treasury, banks and cheques screens, mounted lazily at /treasury (app.routes.ts, behind the tenant guard). Every
 * route: `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`; forms add
 * `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too (/treasury/settings/…). The payment
 * limit errors of this module name which limit was passed (TREASURY_PROVIDERS).
 */
export const TREASURY_ROUTES: Routes = [
  {
    path: '',
    providers: TREASURY_PROVIDERS,
    children: [
      {
        path: '',
        pathMatch: 'full',
        canMatch: [permissionGuard],
        data: { anyOf: TREASURY_HOME, module: TREASURY_MODULE, titleKey: 'treasury.home.title' },
        loadComponent: () => import('./treasury-home.page').then((m) => m.TreasuryHomePage),
      },

      page('accounts', 'tr.accounts.view', 'treasury.accounts.title', () => import('./accounts-list.page').then((m) => m.TreasuryAccountsPage), { pathMatch: 'full' }),
      page('accounts/new', 'tr.accounts.create', 'treasury.accounts.new.all', () => import('./account-form.page').then((m) => m.TreasuryAccountFormPage), {
        canDeactivate: [unsavedChangesGuard],
        data: { back: ACCOUNTS, menu: 'treasuryAccounts' },
      }),
      page('accounts/:id', 'tr.accounts.view', 'treasury.accounts.title', () => import('./account.page').then((m) => m.TreasuryAccountPage), {
        pathMatch: 'full',
        data: { back: ACCOUNTS, menu: 'treasuryAccounts' },
      }),
      page('accounts/:id/edit', 'tr.accounts.edit', 'treasury.account.editTitle', () => import('./account-form.page').then((m) => m.TreasuryAccountFormPage), {
        canDeactivate: [unsavedChangesGuard],
        data: { back: ACCOUNTS, menu: 'treasuryAccounts' },
      }),

      ...documents('receipts', 'tr.receipts', 'receipts', 'treasuryReceipts', voucher, { voucherPath: 'receipts' }),
      ...documents('payments', 'tr.payments', 'payments', 'treasuryPayments', voucher, { voucherPath: 'payments' }),
      ...documents('expenses', 'tr.expenses', 'expenses', 'treasuryExpenses', voucher, { voucherPath: 'expenses' }),
      ...documents('transfers', 'tr.transfers', 'transfers', 'treasuryTransfers', () => import('./transfer.page').then((m) => m.TransferPage)),
      ...documents('custody-settlements', 'tr.custody', 'custodySettlements', 'treasuryCustodySettlements', () =>
        import('./custody-settlement.page').then((m) => m.CustodySettlementPage),
      ),

      page('custody', 'tr.custody.view', 'treasury.custodians.title', () => import('./custodians.page').then((m) => m.CustodiansPage), { pathMatch: 'full' }),
      page('custody/:id', 'tr.custody.view', 'treasury.custodians.title', () => import('./custody.page').then((m) => m.CustodyPage), {
        data: { back: { url: '/treasury/custody', labelKey: 'treasury.custodians.title' }, menu: 'treasuryCustody' },
      }),

      { path: 'cheques', pathMatch: 'full', redirectTo: 'cheques/incoming' },
      page('cheques/incoming', 'tr.cheques.view', 'treasury.cheques.incoming.title', () => import('./cheques-list.page').then((m) => m.ChequesPage), {
        pathMatch: 'full',
        data: { direction: 'incoming' },
      }),
      page('cheques/outgoing', 'tr.cheques.view', 'treasury.cheques.outgoing.title', () => import('./cheques-list.page').then((m) => m.ChequesPage), {
        pathMatch: 'full',
        data: { direction: 'outgoing' },
      }),
      page('cheques/incoming/:id', 'tr.cheques.view', 'treasury.cheques.incoming.title', () => import('./cheque.page').then((m) => m.ChequePage), {
        data: { direction: 'incoming', back: { url: '/treasury/cheques/incoming', labelKey: 'treasury.cheques.incoming.title' }, menu: 'treasuryChequesIn' },
      }),
      page('cheques/outgoing/:id', 'tr.cheques.view', 'treasury.cheques.outgoing.title', () => import('./cheque.page').then((m) => m.ChequePage), {
        data: { direction: 'outgoing', back: { url: '/treasury/cheques/outgoing', labelKey: 'treasury.cheques.outgoing.title' }, menu: 'treasuryChequesOut' },
      }),

      page('statements/import', 'tr.reconciliation.create', 'treasury.statements.importTitle', () => import('./statement-import.page').then((m) => m.StatementImportPage), {
        data: { back: ACCOUNTS, menu: 'treasuryAccounts' },
      }),
      page('statements/:id', 'tr.reconciliation.view', 'treasury.statements.title', () => import('./statement.page').then((m) => m.StatementPage), {
        data: { back: ACCOUNTS, menu: 'treasuryAccounts' },
      }),
      page('reconciliations/:id', 'tr.reconciliation.view', 'treasury.reconciliation.title', () => import('./reconciliation.page').then((m) => m.ReconciliationPage), {
        data: { back: ACCOUNTS, menu: 'treasuryAccounts' },
      }),

      page('reports', 'tr.reports.view', 'treasury.reports.title', () => import('./reports/treasury-reports.page').then((m) => m.TreasuryReportsPage), { pathMatch: 'full' }),
      page('reports/book', 'tr.reports.view', 'treasury.reports.book', () => import('./reports/book.page').then((m) => m.TreasuryBookPage), {
        data: { back: REPORTS, menu: 'treasuryReports' },
      }),
      page('reports/cheques', 'tr.reports.view', 'treasury.reports.cheques', () => import('./reports/cheques-report.page').then((m) => m.ChequesReportPage), {
        data: { back: REPORTS, menu: 'treasuryReports' },
      }),
      page('reports/custody', 'tr.reports.view', 'treasury.reports.custody', () => import('./reports/custody-report.page').then((m) => m.CustodyReportPage), {
        data: { back: REPORTS, menu: 'treasuryReports' },
      }),
      page('reports/reconciliation', 'tr.reports.view', 'treasury.reports.reconciliation', () => import('./reports/reconciliation-status.page').then((m) => m.ReconciliationStatusPage), {
        data: { back: REPORTS, menu: 'treasuryReports' },
      }),

      page('settings', 'tr.setup.view', 'treasury.settings.title', () => import('./settings/treasury-settings.page').then((m) => m.TreasurySettingsPage), {
        pathMatch: 'full',
        canDeactivate: [unsavedChangesGuard],
      }),
      page('settings/expense-categories', 'tr.setup.view', 'treasury.categories.title', () => import('./settings/expense-categories.page').then((m) => m.ExpenseCategoriesPage), {
        data: { back: SETTINGS, menu: 'treasuryCategories' },
      }),
    ],
  },
];
