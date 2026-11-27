import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { unsavedChangesGuard } from '../../shared/forms/unsaved-changes';
import { ACCOUNTING_HOME, ACCOUNTING_MODULE, ACCOUNTING_SETTINGS } from './accounting.access';

const module = ACCOUNTING_MODULE;
const guard = { canMatch: [permissionGuard] };
const form = { ...guard, canDeactivate: [unsavedChangesGuard] };

const toHome = { url: '/accounting', labelKey: 'accounting.title' };
const toAccounts = { url: '/accounting/accounts', labelKey: 'accounting.accounts.title' };
const toJournals = { url: '/accounting/journals', labelKey: 'accounting.journals.title' };
const toRecurring = { url: '/accounting/recurring', labelKey: 'accounting.recurring.title' };
const toReports = { url: '/accounting/reports', labelKey: 'accounting.reports.title' };
const toSettings = { url: '/accounting/settings', labelKey: 'accounting.settings.title' };

const account = () => import('./accounts/account-form.page').then((m) => m.AccountFormPage);
const journal = () => import('./journals/journal.page').then((m) => m.JournalPage);
const recurring = () => import('./recurring/recurring-form.page').then((m) => m.RecurringFormPage);
const entry = () => import('./entries/entry.page').then((m) => m.EntryPage);
const statement = () => import('./reports/statement.page').then((m) => m.StatementPage);

const report = (titleKey: string) => ({ permission: 'gl.reports.view', module, titleKey, back: toReports, menu: 'accountingReports' });

/**
 * P5 General ledger screens, mounted lazily at /accounting (app.routes.ts, behind the tenant guard). Every
 * route has its permission guard and data; forms ask before losing changes. The document type's route is
 * /accounting/journals/:id and the search's is /accounting/accounts/:id (see the backend module).
 */
export const ACCOUNTING_ROUTES: Routes = [
  { path: '', pathMatch: 'full', ...guard, data: { anyOf: ACCOUNTING_HOME, module, titleKey: 'accounting.title' }, loadComponent: () => import('./accounting-home.page').then((m) => m.AccountingHomePage) },

  // Chart of accounts
  { path: 'accounts', ...guard, data: { permission: 'gl.accounts.view', module, titleKey: 'accounting.accounts.title' }, loadComponent: () => import('./accounts/accounts.page').then((m) => m.AccountsPage) },
  { path: 'accounts/new', ...form, data: { permission: 'gl.accounts.create', module, titleKey: 'accounting.accounts.new', back: toAccounts, menu: 'accountingAccounts' }, loadComponent: account },
  { path: 'accounts/:id', ...form, data: { permission: 'gl.accounts.view', module, titleKey: 'accounting.accounts.account', back: toAccounts, menu: 'accountingAccounts' }, loadComponent: account },

  // Journals, opening balances, recurring entries, the posted ledger
  { path: 'journals', ...guard, data: { permission: 'gl.journals.view', module, titleKey: 'accounting.journals.title' }, loadComponent: () => import('./journals/journals.page').then((m) => m.JournalsPage) },
  { path: 'journals/new', ...form, data: { permission: 'gl.journals.create', module, titleKey: 'accounting.journals.new', back: toJournals, menu: 'accountingJournals' }, loadComponent: journal },
  { path: 'journals/:id', ...form, data: { permission: 'gl.journals.view', module, titleKey: 'accounting.journals.journal', back: toJournals, menu: 'accountingJournals' }, loadComponent: journal },
  {
    path: 'opening-balances',
    ...guard,
    data: { permission: 'gl.journals.view', module, titleKey: 'accounting.opening.title', back: toHome, menu: 'accountingJournals' },
    loadComponent: () => import('./journals/opening-balances.page').then((m) => m.OpeningBalancesPage),
  },
  {
    path: 'recurring',
    ...guard,
    data: { permission: 'gl.journals.view', module, titleKey: 'accounting.recurring.title', back: toJournals, menu: 'accountingJournals' },
    loadComponent: () => import('./recurring/recurring-list.page').then((m) => m.RecurringListPage),
  },
  { path: 'recurring/new', ...form, data: { permission: 'gl.journals.create', module, titleKey: 'accounting.recurring.new', back: toRecurring, menu: 'accountingJournals' }, loadComponent: recurring },
  { path: 'recurring/:id', ...form, data: { permission: 'gl.journals.view', module, titleKey: 'accounting.recurring.entry', back: toRecurring, menu: 'accountingJournals' }, loadComponent: recurring },
  { path: 'entries/source/:type/:sourceId', ...guard, data: { permission: 'gl.reports.view', module, titleKey: 'accounting.entries.entry', back: toReports, menu: 'accountingReports' }, loadComponent: entry },
  { path: 'entries/:id', ...guard, data: { permission: 'gl.reports.view', module, titleKey: 'accounting.entries.entry', back: toReports, menu: 'accountingReports' }, loadComponent: entry },

  // Periods, currencies, dimensions
  { path: 'periods', ...guard, data: { permission: 'gl.periods.view', module, titleKey: 'accounting.periods.title' }, loadComponent: () => import('./periods/periods.page').then((m) => m.PeriodsPage) },
  {
    path: 'currencies',
    ...guard,
    data: { permission: 'gl.currencies.view', module, titleKey: 'accounting.currencies.title', back: toHome, menu: 'accounting' },
    loadComponent: () => import('./currencies/currencies.page').then((m) => m.CurrenciesPage),
  },
  {
    path: 'fx-revaluations',
    ...guard,
    data: { permission: 'gl.periods.view', module, titleKey: 'accounting.fx.title', back: toHome, menu: 'accounting' },
    loadComponent: () => import('./currencies/revaluations.page').then((m) => m.RevaluationsPage),
  },
  {
    path: 'dimensions',
    ...guard,
    data: { permission: 'gl.dimensions.view', module, titleKey: 'accounting.dimensions.title', back: toSettings, menu: 'accountingSettings' },
    loadComponent: () => import('./dimensions/dimensions.page').then((m) => m.DimensionsPage),
  },

  // Settings
  { path: 'settings', pathMatch: 'full', ...guard, data: { anyOf: ACCOUNTING_SETTINGS, module, titleKey: 'accounting.settings.title' }, loadComponent: () => import('./settings/accounting-settings.page').then((m) => m.AccountingSettingsPage) },
  {
    path: 'settings/posting-setup',
    ...guard,
    data: { permission: 'gl.postingSetup.view', module, titleKey: 'accounting.posting.title', back: toSettings, menu: 'accountingSettings' },
    loadComponent: () => import('./posting/posting-setup.page').then((m) => m.PostingSetupPage),
  },

  // Reports
  { path: 'reports', pathMatch: 'full', ...guard, data: { permission: 'gl.reports.view', module, titleKey: 'accounting.reports.title' }, loadComponent: () => import('./reports/reports.page').then((m) => m.ReportsPage) },
  { path: 'reports/trial-balance', ...guard, data: report('accounting.reports.trialBalance'), loadComponent: () => import('./reports/trial-balance.page').then((m) => m.TrialBalancePage) },
  { path: 'reports/general-ledger', ...guard, data: report('accounting.reports.generalLedger'), loadComponent: () => import('./reports/general-ledger.page').then((m) => m.GeneralLedgerPage) },
  { path: 'reports/journal', ...guard, data: report('accounting.reports.journal'), loadComponent: () => import('./reports/journal-report.page').then((m) => m.JournalReportPage) },
  { path: 'reports/income-statement', ...guard, data: { ...report('accounting.reports.incomeStatement'), statement: 'income-statement' }, loadComponent: statement },
  { path: 'reports/balance-sheet', ...guard, data: { ...report('accounting.reports.balanceSheet'), statement: 'balance-sheet' }, loadComponent: statement },
  { path: 'reports/cash-flow', ...guard, data: { ...report('accounting.reports.cashFlow'), statement: 'cash-flow' }, loadComponent: statement },
];
