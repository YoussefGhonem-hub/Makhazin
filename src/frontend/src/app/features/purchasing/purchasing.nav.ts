import type { NavContribution, NavEntry } from '../../shell/nav.types';
import { PURCHASING, PURCHASING_HOME, PURCHASING_MODULE } from './purchasing.access';

const entry = (id: string, labelKey: string, icon: NavEntry['icon'], url: string, permission: string): NavEntry => ({
  id,
  labelKey,
  icon,
  url,
  permission,
  module: PURCHASING_MODULE,
  tenant: true,
});

/**
 * P11 Purchasing (ADR 0013): what the module adds to the menu — the module's hub and its document
 * lists (operations, position 20), its reports hub (reports, 20) and its settings (settings, 120).
 * Each entry needs its list's view permission, and the module on for the tenant.
 */
export const PURCHASING_NAV: readonly NavContribution[] = [
  {
    group: 'operations',
    order: 20,
    entries: [
      { id: 'purchasing', labelKey: 'purchasing.title', icon: 'shopping-cart', url: '/purchasing', exact: true, anyOf: PURCHASING_HOME, module: PURCHASING_MODULE, tenant: true },
      entry('purchasingRequests', 'purchasing.nav.requests', 'clipboard-list', '/purchasing/requests', `${PURCHASING.requests}.view`),
      entry('purchasingRfqs', 'purchasing.nav.rfqs', 'git-compare', '/purchasing/rfqs', `${PURCHASING.rfqs}.view`),
      entry('purchasingOrders', 'purchasing.nav.orders', 'file-text', '/purchasing/orders', `${PURCHASING.orders}.view`),
      entry('purchasingReceipts', 'purchasing.nav.receipts', 'package-check', '/purchasing/receipts', `${PURCHASING.receipts}.view`),
      entry('purchasingBills', 'purchasing.nav.bills', 'receipt', '/purchasing/bills', `${PURCHASING.bills}.view`),
      entry('purchasingReturns', 'purchasing.nav.returns', 'package-minus', '/purchasing/returns', `${PURCHASING.returns}.view`),
      entry('purchasingDebitNotes', 'purchasing.nav.debitNotes', 'file-minus', '/purchasing/debit-notes', `${PURCHASING.debitNotes}.view`),
      entry('purchasingLandedCosts', 'purchasing.nav.landedCosts', 'ship', '/purchasing/landed-costs', `${PURCHASING.landedCosts}.view`),
      entry('purchasingPriceLists', 'purchasing.nav.priceLists', 'tags', '/purchasing/price-lists', `${PURCHASING.priceLists}.view`),
    ],
  },
  {
    group: 'reports',
    order: 20,
    entries: [entry('purchasingReports', 'purchasing.nav.reports', 'chart-column', '/purchasing/reports', `${PURCHASING.reports}.view`)],
  },
  {
    group: 'settings',
    order: 120,
    entries: [entry('purchasingSettings', 'purchasing.nav.settings', 'sliders-h', '/purchasing/settings', `${PURCHASING.setup}.view`)],
  },
];
