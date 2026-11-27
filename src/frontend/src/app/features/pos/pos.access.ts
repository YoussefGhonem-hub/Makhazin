/**
 * P13 Point of sale (ADR 0015): the module key and the permission resources of the backend catalog
 * (src/backend/src/Modules/…/PosModule.cs). A permission key is `<resource>.<action>`, the actions
 * being view, create, edit, approve, post, cancel, print, export (as the resource supports).
 *
 * ```ts
 * import { perm } from '../../core/session/permission-keys';
 * permission: perm(POS.terminals, 'view')   // 'pos.terminals.view'
 * ```
 */
export const POS_MODULE = 'pos';

export const POS = {
  terminals: 'pos.terminals',
  shifts: 'pos.shifts',
  sales: 'pos.sales',
  returns: 'pos.returns',
  cashMovements: 'pos.cashMovements',
  setup: 'pos.setup',
  reports: 'pos.reports',
} as const;

/** The module's sensitive permissions (SPEC §4.1) that its screens check. */
export const POS_SENSITIVE = {
  /** Approve at a till with a PIN (a discount above the limit, a return, a cash out): the holder sets their own PIN. */
  override: 'sensitive.posOverride',
  /** Every shift of the branches in scope; without it the API answers only one's own shifts and receipts. */
  allShifts: 'sensitive.posAllShifts',
} as const;

/** Who may open the cashier's till (/pos/till). */
export const POS_TILL = 'pos.sales.create';

/** Who may open the module's home: any of these (a cashier with the till only sees its link and their own shift). */
export const POS_HOME: readonly string[] = ['pos.terminals.view', 'pos.shifts.view', 'pos.sales.view', 'pos.cashMovements.view', 'pos.reports.view', 'pos.setup.view', POS_TILL];

/** The module's settings (the settings page itself, its cash reasons) and the supervisor's own PIN. */
export const POS_SETTINGS: readonly string[] = ['pos.setup.view'];
