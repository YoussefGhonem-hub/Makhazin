import type { NavContribution } from '../../shell/nav.types';
import { TREASURY_HOME, TREASURY_MODULE } from './treasury.access';

/**
 * P7 Treasury, banks and cheques (ADR 0008): what the module adds to the menu. Import only types and the module's
 * access constants here: the shell loads every module's menu at start.
 */
export const TREASURY_NAV: readonly NavContribution[] = [
  {
    group: 'finance',
    order: 20,
    entries: [
      { id: 'treasury', labelKey: 'treasury.title', icon: 'vault', url: '/treasury', anyOf: TREASURY_HOME, module: TREASURY_MODULE, tenant: true },
      { id: 'treasuryAccounts', labelKey: 'treasury.accounts.title', icon: 'landmark', url: '/treasury/accounts', permission: 'tr.accounts.view', module: TREASURY_MODULE, tenant: true },
      { id: 'treasuryReceipts', labelKey: 'treasury.lists.receipts.title', icon: 'arrow-down', url: '/treasury/receipts', permission: 'tr.receipts.view', module: TREASURY_MODULE, tenant: true },
      { id: 'treasuryPayments', labelKey: 'treasury.lists.payments.title', icon: 'arrow-up', url: '/treasury/payments', permission: 'tr.payments.view', module: TREASURY_MODULE, tenant: true },
      { id: 'treasuryExpenses', labelKey: 'treasury.lists.expenses.title', icon: 'receipt', url: '/treasury/expenses', permission: 'tr.expenses.view', module: TREASURY_MODULE, tenant: true },
      { id: 'treasuryTransfers', labelKey: 'treasury.lists.transfers.title', icon: 'arrow-left-right', url: '/treasury/transfers', permission: 'tr.transfers.view', module: TREASURY_MODULE, tenant: true },
      { id: 'treasuryCustody', labelKey: 'treasury.custodians.title', icon: 'hand-coins', url: '/treasury/custody', permission: 'tr.custody.view', module: TREASURY_MODULE, tenant: true },
      { id: 'treasuryCustodySettlements', labelKey: 'treasury.lists.custodySettlements.title', icon: 'receipt-text', url: '/treasury/custody-settlements', permission: 'tr.custody.view', module: TREASURY_MODULE, tenant: true },
      { id: 'treasuryChequesIn', labelKey: 'treasury.cheques.incoming.title', icon: 'ticket', url: '/treasury/cheques/incoming', permission: 'tr.cheques.view', module: TREASURY_MODULE, tenant: true },
      { id: 'treasuryChequesOut', labelKey: 'treasury.cheques.outgoing.title', icon: 'send', url: '/treasury/cheques/outgoing', permission: 'tr.cheques.view', module: TREASURY_MODULE, tenant: true },
    ],
  },
  {
    group: 'reports',
    order: 20,
    entries: [{ id: 'treasuryReports', labelKey: 'treasury.reports.title', icon: 'chart-line', url: '/treasury/reports', permission: 'tr.reports.view', module: TREASURY_MODULE, tenant: true }],
  },
  {
    group: 'settings',
    order: 120,
    entries: [
      { id: 'treasurySettings', labelKey: 'treasury.settings.title', icon: 'vault', url: '/treasury/settings', permission: 'tr.setup.view', module: TREASURY_MODULE, tenant: true },
      { id: 'treasuryCategories', labelKey: 'treasury.categories.title', icon: 'tags', url: '/treasury/settings/expense-categories', permission: 'tr.setup.view', module: TREASURY_MODULE, tenant: true },
    ],
  },
];
