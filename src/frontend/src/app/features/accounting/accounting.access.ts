/**
 * P5 General ledger (ADR 0006): the module key and the permission resources of the backend catalog
 * (src/backend/src/Modules/…/AccountingModule.cs). A permission key is `<resource>.<action>`, the actions
 * being view, create, edit, approve, post, cancel, print, export (as the resource supports).
 *
 * ```ts
 * import { perm } from '../../core/session/permission-keys';
 * permission: perm(ACCOUNTING.accounts, 'view')   // 'gl.accounts.view'
 * ```
 */
export const ACCOUNTING_MODULE = 'accounting';

export const ACCOUNTING = {
  accounts: 'gl.accounts',
  journals: 'gl.journals',
  periods: 'gl.periods',
  currencies: 'gl.currencies',
  postingSetup: 'gl.postingSetup',
  dimensions: 'gl.dimensions',
  reports: 'gl.reports',
} as const;

/** The document and entity types of the module (custom fields, attachments, timeline, recycle bin). */
export const ACCOUNTING_ENTITIES = {
  journal: 'gl.journal',
  account: 'gl.account',
} as const;

/** The module's sensitive permissions (SPEC §4.1) that its screens check. */
export const ACCOUNTING_SENSITIVE = {
  postClosedPeriod: 'sensitive.postClosedPeriod',
} as const;

/** Who may open the module's home: any of these. */
export const ACCOUNTING_HOME: readonly string[] = ['gl.accounts.view', 'gl.journals.view', 'gl.reports.view', 'gl.periods.view', 'gl.currencies.view', 'gl.postingSetup.view', 'gl.dimensions.view'];

/** Who may open the module's settings: any of these. */
export const ACCOUNTING_SETTINGS: readonly string[] = ['gl.postingSetup.view', 'gl.periods.view', 'gl.currencies.view', 'gl.dimensions.view'];
