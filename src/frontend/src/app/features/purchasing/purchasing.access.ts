/**
 * P11 Purchasing (ADR 0013): the module key and the permission resources of the backend catalog
 * (src/backend/src/Modules/…/PurchasingModule.cs). A permission key is `<resource>.<action>`, the actions
 * being view, create, edit, approve, post, cancel, print, export (as the resource supports).
 *
 * ```ts
 * import { perm } from '../../core/session/permission-keys';
 * permission: perm(PURCHASING.requests, 'view')   // 'pu.requests.view'
 * ```
 */
export const PURCHASING_MODULE = 'purchasing';

export const PURCHASING = {
  requests: 'pu.requests',
  rfqs: 'pu.rfqs',
  orders: 'pu.orders',
  receipts: 'pu.receipts',
  bills: 'pu.bills',
  returns: 'pu.returns',
  debitNotes: 'pu.debitNotes',
  landedCosts: 'pu.landedCosts',
  priceLists: 'pu.priceLists',
  setup: 'pu.setup',
  reports: 'pu.reports',
} as const;

/** The module's sensitive permissions (SPEC §4.1) that its screens check. */
export const PURCHASING_SENSITIVE = {
  viewPurchasePrice: 'sensitive.viewPurchasePrice',
  viewCost: 'sensitive.viewCost',
} as const;

/** Who may open the module's home: any of these. */
export const PURCHASING_HOME: readonly string[] = ['pu.requests.view', 'pu.orders.view', 'pu.receipts.view', 'pu.bills.view'];
