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
  /** Releases a bill held by the three-way match. */
  releaseHold: 'pu.bills.releaseHold',
  /** Receives more than the over-receipt tolerance allows. */
  overTolerance: 'pu.receipts.overTolerance',
} as const;

/** Who may open the module's home: any of these. */
export const PURCHASING_HOME: readonly string[] = ['pu.requests.view', 'pu.orders.view', 'pu.receipts.view', 'pu.bills.view'];

/** Who may open the reports hub: any of these. */
export const PURCHASING_REPORTS: readonly string[] = ['pu.reports.view'];

/**
 * The P3 document types of the module, as the backend registers them (PurchasingModule.cs): the
 * permission resource, the route, the list and whether the type has an approval step (a receipt has
 * none: a multi-step one is posted by its warehouse flow).
 */
export const PU_TYPES = {
  request: { key: 'pu.request', resource: PURCHASING.requests, route: '/purchasing/requests', list: 'pu.requests', approval: true },
  rfq: { key: 'pu.rfq', resource: PURCHASING.rfqs, route: '/purchasing/rfqs', list: 'pu.rfqs', approval: true },
  order: { key: 'pu.order', resource: PURCHASING.orders, route: '/purchasing/orders', list: 'pu.orders', approval: true },
  receipt: { key: 'pu.receipt', resource: PURCHASING.receipts, route: '/purchasing/receipts', list: 'pu.receipts', approval: false },
  bill: { key: 'pu.bill', resource: PURCHASING.bills, route: '/purchasing/bills', list: 'pu.bills', approval: true },
  return: { key: 'pu.return', resource: PURCHASING.returns, route: '/purchasing/returns', list: 'pu.returns', approval: true },
  debitNote: { key: 'pu.debitNote', resource: PURCHASING.debitNotes, route: '/purchasing/debit-notes', list: 'pu.debitNotes', approval: true },
  landedCost: { key: 'pu.landedCost', resource: PURCHASING.landedCosts, route: '/purchasing/landed-costs', list: 'pu.landedCosts', approval: true },
} as const;

export type PuTypeName = keyof typeof PU_TYPES;
export type PuType = (typeof PU_TYPES)[PuTypeName];

/**
 * Links into other modules (their routes; the screens that own them). A vendor bill is paid with
 * a treasury payment voucher prefilled from the bill's open item in the vendor's subledger, whose
 * source type is the bill's document type (`pu.bill`).
 */
export const PU_LINKS = {
  partner: (id: string) => `/partners/${id}`,
  replenishment: '/inventory/replenishment',
  payBill: (partnerId: string, billId: string) => ({
    url: '/treasury/payments/new',
    queryParams: { partner: partnerId, sourceType: PU_TYPES.bill.key, sourceId: billId },
  }),
  /** Vendor payables by age are the partners module's aging report (ADR 0013 §9). */
  payablesAging: { url: '/partners/reports/aging', queryParams: { role: 'Vendor' } },
  approvalRules: '/settings/approval-rules',
  numberSeries: '/settings/number-series',
  imports: (key: string) => `/imports/${key}`,
  recycleBin: '/recycle-bin',
} as const;

/** The treasury permission that makes a payment voucher (the Pay action of a bill). */
export const PU_PAY_PERMISSION = { permission: 'tr.payments.create', module: 'treasury' } as const;
