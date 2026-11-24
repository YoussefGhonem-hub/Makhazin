/**
 * P12 Sales (ADR 0014): the module key and the permission resources of the backend catalog
 * (src/backend/src/Modules/…/SalesModule.cs). A permission key is `<resource>.<action>`, the actions
 * being view, create, edit, approve, post, cancel, print, export (as the resource supports).
 *
 * ```ts
 * import { perm } from '../../core/session/permission-keys';
 * permission: perm(SALES.quotations, 'view')   // 'sa.quotations.view'
 * ```
 */
export const SALES_MODULE = 'sales';

export const SALES = {
  quotations: 'sa.quotations',
  orders: 'sa.orders',
  deliveries: 'sa.deliveries',
  invoices: 'sa.invoices',
  returns: 'sa.returns',
  creditNotes: 'sa.creditNotes',
  collections: 'sa.collections',
  priceLists: 'sa.priceLists',
  discounts: 'sa.discounts',
  reps: 'sa.reps',
  setup: 'sa.setup',
  reports: 'sa.reports',
} as const;

/** The module's sensitive permissions (SPEC §4.1) that its screens check. */
export const SALES_SENSITIVE = {
  viewCost: 'sensitive.viewCost',
  viewMargin: 'sensitive.viewMargin',
  editPrice: 'sensitive.editPrice',
  discountAboveLimit: 'sensitive.discountAboveLimit',
  sellNegativeStock: 'sensitive.sellNegativeStock',
  exceedCreditLimit: 'sensitive.exceedCreditLimit',
} as const;

/** Who may open the module's home: any of these. */
export const SALES_HOME: readonly string[] = ['sa.quotations.view', 'sa.orders.view', 'sa.invoices.view', 'sa.deliveries.view'];
