import { Route, Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { unsavedChangesGuard } from '../../shared/forms/unsaved-changes';
import type { SalesListConfig } from './documents/sales-list.page';
import { SALES_HOME, SALES_MODULE, SALES_PRICING } from './sales.access';

const module = SALES_MODULE;
const back = (url: string, labelKey: string) => ({ url, labelKey });
const home = back('/sales', 'sales.title');
const reports = back('/sales/reports', 'sales.nav.reports');

/** The lists of the module (documents and masters), one config each: list key, where rows open, who may add one. */
export const SALES_LISTS: Record<string, SalesListConfig> = {
  quotations: { list: 'sa.quotations', path: '/sales/quotations', resource: 'sa.quotations', kind: 'quotation', titleKey: 'sales.quotations.title', newKey: 'sales.quotations.new' },
  orders: { list: 'sa.orders', path: '/sales/orders', resource: 'sa.orders', kind: 'order', titleKey: 'sales.orders.title', newKey: 'sales.orders.new' },
  deliveries: { list: 'sa.deliveries', path: '/sales/deliveries', resource: 'sa.deliveries', kind: 'delivery', titleKey: 'sales.deliveries.title', newKey: null },
  invoices: { list: 'sa.invoices', path: '/sales/invoices', resource: 'sa.invoices', kind: 'invoice', titleKey: 'sales.invoices.title', newKey: 'sales.invoices.new' },
  returns: { list: 'sa.returns', path: '/sales/returns', resource: 'sa.returns', kind: 'return', titleKey: 'sales.returns.title', newKey: null },
  creditNotes: { list: 'sa.creditNotes', path: '/sales/credit-notes', resource: 'sa.creditNotes', kind: 'creditNote', titleKey: 'sales.creditNotes.title', newKey: 'sales.creditNotes.new' },
  priceLists: { list: 'sa.priceLists', path: '/sales/price-lists', resource: 'sa.priceLists', kind: 'priceList', titleKey: 'sales.priceLists.title', newKey: 'sales.priceLists.new' },
  discounts: { list: 'sa.discounts', path: '/sales/discounts', resource: 'sa.discounts', kind: 'discount', titleKey: 'sales.discounts.title', newKey: 'sales.discounts.new' },
  reps: { list: 'sa.reps', path: '/sales/reps', resource: 'sa.reps', kind: 'rep', titleKey: 'sales.reps.title', newKey: 'sales.reps.new' },
};

const listPage = () => import('./documents/sales-list.page').then((m) => m.SalesListPage);
const documentPage = () => import('./documents/sales-document.page').then((m) => m.SalesDocumentPage);

/** A list route and its document routes (`new` and `:id`) for one resource. */
function family(key: keyof typeof SALES_LISTS, load: Route['loadComponent'], options: { create?: boolean; data?: Record<string, unknown> } = {}): Route[] {
  const config = SALES_LISTS[key];
  const list = back(config.path, config.titleKey);
  const routes: Route[] = [
    {
      path: config.path.slice('/sales/'.length),
      canMatch: [permissionGuard],
      data: { permission: `${config.resource}.view`, module, titleKey: config.titleKey, back: home, menu: 'sales', config },
      loadComponent: listPage,
    },
  ];
  if (options.create ?? true) {
    routes.push({
      path: `${config.path.slice('/sales/'.length)}/new`,
      canMatch: [permissionGuard],
      canDeactivate: [unsavedChangesGuard],
      data: { permission: `${config.resource}.create`, module, titleKey: config.newKey, back: list, menu: 'sales', ...options.data },
      loadComponent: load,
    });
  }
  routes.push({
    path: `${config.path.slice('/sales/'.length)}/:id`,
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: `${config.resource}.view`, module, titleKey: config.titleKey, back: list, menu: 'sales', ...options.data },
    loadComponent: load,
  });
  return routes;
}

/**
 * P12 Sales screens, mounted lazily at /sales (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/sales/settings), never in features/settings.
 */
export const SALES_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: SALES_HOME, module, titleKey: 'sales.title' },
    loadComponent: () => import('./sales-home.page').then((m) => m.SalesHomePage),
  },
  ...family('quotations', documentPage, { data: { kind: 'quotation' } }),
  ...family('orders', documentPage, { data: { kind: 'order' } }),
  {
    path: 'deliveries/pending',
    canMatch: [permissionGuard],
    data: { permission: 'sa.deliveries.view', module, titleKey: 'sales.pending.title', back: back('/sales/deliveries', 'sales.deliveries.title'), menu: 'sales' },
    loadComponent: () => import('./deliveries/pending-deliveries.page').then((m) => m.PendingDeliveriesPage),
  },
  ...family('deliveries', () => import('./deliveries/delivery.page').then((m) => m.DeliveryPage), { create: false }),
  ...family('invoices', documentPage, { data: { kind: 'invoice' } }),
  ...family('returns', () => import('./returns/return.page').then((m) => m.ReturnPage), { create: false }),
  ...family('creditNotes', () => import('./credit-notes/credit-note.page').then((m) => m.CreditNotePage)),
  ...family('priceLists', () => import('./pricing/price-list.page').then((m) => m.PriceListPage)),
  {
    path: 'item-prices',
    canMatch: [permissionGuard],
    data: { permission: 'sa.priceLists.view', module, titleKey: 'sales.itemPrices.title', back: home, menu: 'sales' },
    loadComponent: () => import('./pricing/item-prices.page').then((m) => m.ItemPricesPage),
  },
  {
    path: 'price-check',
    canMatch: [permissionGuard],
    data: { anyOf: SALES_PRICING, module, titleKey: 'sales.priceCheck.title', back: home, menu: 'sales' },
    loadComponent: () => import('./pricing/price-check.page').then((m) => m.PriceCheckPage),
  },
  ...family('discounts', () => import('./discounts/discount-rule.page').then((m) => m.DiscountRulePage)),
  ...family('reps', () => import('./reps/rep.page').then((m) => m.RepPage)),
  {
    path: 'customers',
    canMatch: [permissionGuard],
    data: { permission: 'sa.setup.view', module, titleKey: 'sales.customers.title', back: home, menu: 'sales' },
    loadComponent: () => import('./customers/customers.page').then((m) => m.CustomersPage),
  },
  {
    path: 'customers/:partnerId',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'sa.setup.view', module, titleKey: 'sales.customer.title', back: back('/sales/customers', 'sales.customers.title'), menu: 'sales' },
    loadComponent: () => import('./customers/customer.page').then((m) => m.CustomerPage),
  },
  {
    path: 'settings',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'sa.setup.view', module, titleKey: 'sales.nav.settings', menu: 'salesSettings' },
    loadComponent: () => import('./settings/settings.page').then((m) => m.SalesSettingsPage),
  },
  {
    path: 'reports',
    canMatch: [permissionGuard],
    data: { permission: 'sa.reports.view', module, titleKey: 'sales.nav.reports', menu: 'salesReports' },
    loadComponent: () => import('./reports/reports.page').then((m) => m.SalesReportsPage),
  },
  {
    path: 'reports/sales',
    canMatch: [permissionGuard],
    data: { permission: 'sa.reports.view', module, titleKey: 'sales.reports.sales.title', back: reports, menu: 'salesReports' },
    loadComponent: () => import('./reports/sales-report.page').then((m) => m.SalesAnalysisPage),
  },
  {
    path: 'reports/invoice-margins',
    canMatch: [permissionGuard],
    // Margin per invoice is the report's whole point: without the margin permission it is not offered (no blank columns).
    data: { permission: 'sa.reports.view', anyOf: ['sensitive.viewMargin'], module, titleKey: 'sales.reports.margins.title', back: reports, menu: 'salesReports' },
    loadComponent: () => import('./reports/margins-report.page').then((m) => m.InvoiceMarginsPage),
  },
  {
    path: 'reports/open-orders',
    canMatch: [permissionGuard],
    data: { permission: 'sa.reports.view', module, titleKey: 'sales.reports.openOrders.title', back: reports, menu: 'salesReports' },
    loadComponent: () => import('./reports/open-orders-report.page').then((m) => m.OpenOrdersPage),
  },
  {
    path: 'reports/commissions',
    canMatch: [permissionGuard],
    data: { permission: 'sa.reports.view', module, titleKey: 'sales.reports.commissions.title', back: reports, menu: 'salesReports' },
    loadComponent: () => import('./reports/commissions-report.page').then((m) => m.CommissionsPage),
  },
];
