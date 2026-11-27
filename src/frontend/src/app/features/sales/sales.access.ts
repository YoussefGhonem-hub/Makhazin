/**
 * P12 Sales (ADR 0014): the module key and the permission resources of the backend catalog
 * (src/backend/src/Modules/Sales/Makhazin.Modules.Sales/SalesModule.cs). A permission key is `<resource>.<action>`, the actions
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
  /** Sells below an item's minimum price without an approval (ADR 0014 §5). */
  sellBelowMinimum: 'sensitive.sellBelowMinimum',
} as const;

/** The P3 document types of the module (`/api/documents/<type>/…`). */
export const SALES_TYPES = {
  quotation: 'sa.quotation',
  order: 'sa.order',
  delivery: 'sa.delivery',
  invoice: 'sa.invoice',
  posSale: 'sa.posSale',
  return: 'sa.return',
  creditNote: 'sa.creditNote',
} as const;

/** Who may open the module's home: any of these. */
export const SALES_HOME: readonly string[] = ['sa.quotations.view', 'sa.orders.view', 'sa.invoices.view', 'sa.deliveries.view'];

/** Who may open the price and discount screens. */
export const SALES_PRICING: readonly string[] = ['sa.priceLists.view', 'sa.discounts.view'];

/** Other modules' screens the sales screens link to (they stay those modules'). */
export const SALES_LINKS = {
  /** P7: a receipt voucher prefilled for one open item (`?partner=&sourceType=&sourceId=`). */
  receiptNew: '/treasury/receipts/new',
  receiptsCreate: 'tr.receipts.create',
  /** P6: the customer's master record, statement (with its email) and the receivables aging. */
  partner: '/partners',
  partnersView: 'bp.partners.view',
  partnersReports: 'bp.reports.view',
  aging: '/partners/reports/aging',
  /** P10: the warehouse flow screen of a 2–3 step delivery or return. */
  flow: '/inventory/flows',
  flowsView: 'inv.flows.view',
  /** P3: numbering of every document type. */
  numbering: '/settings/number-series',
  numberingView: 'core.numberSeries.view',
  /** P3: the approval rules (the seeded credit, minimum-price and discount rules). */
  approvalRules: '/settings/approval-rules',
  approvalRulesView: 'core.approvalRules.view',
} as const;
