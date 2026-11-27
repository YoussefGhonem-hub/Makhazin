import type { NavContribution } from '../../shell/nav.types';
import { ACCOUNTING_HOME, ACCOUNTING_MODULE, ACCOUNTING_SETTINGS } from './accounting.access';

/**
 * P5 General ledger (ADR 0006): what the module adds to the menu. The home links to the rest of the
 * module's screens (recurring entries, opening balances, currencies, FX revaluation, dimensions). Import
 * only types and the module's access constants here: the shell loads every module's menu at start.
 */
export const ACCOUNTING_NAV: readonly NavContribution[] = [
  {
    group: 'finance',
    order: 10,
    entries: [
      { id: 'accounting', labelKey: 'accounting.title', icon: 'calculator', url: '/accounting', anyOf: ACCOUNTING_HOME, module: ACCOUNTING_MODULE, tenant: true },
      { id: 'accountingAccounts', labelKey: 'accounting.accounts.title', icon: 'list-tree', url: '/accounting/accounts', permission: 'gl.accounts.view', module: ACCOUNTING_MODULE, tenant: true },
      { id: 'accountingJournals', labelKey: 'accounting.journals.title', icon: 'receipt-text', url: '/accounting/journals', permission: 'gl.journals.view', module: ACCOUNTING_MODULE, tenant: true },
      { id: 'accountingPeriods', labelKey: 'accounting.periods.title', icon: 'calendar-check', url: '/accounting/periods', permission: 'gl.periods.view', module: ACCOUNTING_MODULE, tenant: true },
    ],
  },
  {
    group: 'reports',
    order: 10,
    entries: [{ id: 'accountingReports', labelKey: 'accounting.reports.title', icon: 'chart-column', url: '/accounting/reports', permission: 'gl.reports.view', module: ACCOUNTING_MODULE, tenant: true }],
  },
  {
    group: 'settings',
    order: 110,
    entries: [{ id: 'accountingSettings', labelKey: 'accounting.settings.title', icon: 'calculator', url: '/accounting/settings', anyOf: ACCOUNTING_SETTINGS, module: ACCOUNTING_MODULE, tenant: true }],
  },
];
