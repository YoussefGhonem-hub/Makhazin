/**
 * P7 Treasury, banks and cheques (ADR 0008): the module key and the permission resources of the backend catalog
 * (src/backend/src/Modules/…/TreasuryModule.cs). A permission key is `<resource>.<action>`, the actions
 * being view, create, edit, approve, post, cancel, print, export (as the resource supports).
 *
 * ```ts
 * import { perm } from '../../core/session/permission-keys';
 * permission: perm(TREASURY.accounts, 'view')   // 'tr.accounts.view'
 * ```
 */
export const TREASURY_MODULE = 'treasury';

export const TREASURY = {
  accounts: 'tr.accounts',
  receipts: 'tr.receipts',
  payments: 'tr.payments',
  expenses: 'tr.expenses',
  transfers: 'tr.transfers',
  custody: 'tr.custody',
  cheques: 'tr.cheques',
  reconciliation: 'tr.reconciliation',
  setup: 'tr.setup',
  reports: 'tr.reports',
} as const;

/** The module's sensitive permissions (SPEC §4.1) that its screens check. */
export const TREASURY_SENSITIVE = {
  viewBalances: 'sensitive.viewTreasuryBalances',
  allAccounts: 'sensitive.allTreasuryAccounts',
} as const;

/** Who may open the module's home (the cash position): the accounts are what it shows. */
export const TREASURY_HOME: readonly string[] = ['tr.accounts.view'];

/** The document types of the module and the permission resource of each. */
export const TREASURY_DOCUMENTS = {
  receipts: { type: 'tr.receipt', resource: TREASURY.receipts, list: 'tr.receipts', url: '/treasury/receipts', direction: 'receipt' },
  payments: { type: 'tr.payment', resource: TREASURY.payments, list: 'tr.payments', url: '/treasury/payments', direction: 'payment' },
  expenses: { type: 'tr.expense', resource: TREASURY.expenses, list: 'tr.expenses', url: '/treasury/expenses', direction: 'payment' },
  transfers: { type: 'tr.transfer', resource: TREASURY.transfers, list: 'tr.transfers', url: '/treasury/transfers', direction: 'payment' },
  custodySettlements: { type: 'tr.custodySettlement', resource: TREASURY.custody, list: 'tr.custodySettlements', url: '/treasury/custody-settlements', direction: 'payment' },
} as const;
