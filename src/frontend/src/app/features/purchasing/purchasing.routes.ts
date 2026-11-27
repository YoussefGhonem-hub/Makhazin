import { Route, Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { unsavedChangesGuard } from '../../shared/forms/unsaved-changes';
import { PU_TYPES, PURCHASING, PURCHASING_HOME, PURCHASING_MODULE, PURCHASING_REPORTS, PuTypeName } from './purchasing.access';

const module = PURCHASING_MODULE;
const list = () => import('./shared/pu-list.page').then((m) => m.PuListPage);

/** The list, new and detail routes of one document type. */
function documentRoutes(name: PuTypeName, path: string, load: Route['loadComponent'], options: { creatable: boolean }): Routes {
  const type = PU_TYPES[name];
  const titleKey = `purchasing.lists.${name}.title`;
  const back = { url: type.route, labelKey: titleKey };
  const routes: Routes = [
    {
      path,
      canMatch: [permissionGuard],
      data: { permission: `${type.resource}.view`, module, titleKey, puType: name },
      loadComponent: list,
    },
  ];
  if (options.creatable) {
    routes.push({
      path: `${path}/new`,
      canMatch: [permissionGuard],
      canDeactivate: [unsavedChangesGuard],
      data: { permission: `${type.resource}.create`, module, titleKey: `purchasing.types.${name}`, back, menu: `purchasing${name[0].toUpperCase()}${name.slice(1)}s` },
      loadComponent: load,
    });
  }
  routes.push({
    path: `${path}/:id`,
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: `${type.resource}.view`, module, titleKey: `purchasing.types.${name}`, back, menu: `purchasing${name[0].toUpperCase()}${name.slice(1)}s` },
    loadComponent: load,
  });
  return routes;
}

const reportsBack = { url: '/purchasing/reports', labelKey: 'purchasing.reports.title' };
function report(path: string, titleKey: string, load: Route['loadComponent']): Route {
  return { path: `reports/${path}`, canMatch: [permissionGuard], data: { permission: `${PURCHASING.reports}.view`, module, titleKey, back: reportsBack, menu: 'purchasingReports' }, loadComponent: load };
}

/**
 * P11 Purchasing screens, mounted lazily at /purchasing (app.routes.ts, behind the tenant guard). Every route:
 * `canMatch: [permissionGuard]` with `data: { permission | anyOf, module, titleKey, back?, menu? }`;
 * forms add `canDeactivate: [unsavedChangesGuard]`. The module's own settings live here too
 * (/purchasing/settings/…), never in features/settings.
 */
export const PURCHASING_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: PURCHASING_HOME, module, titleKey: 'purchasing.title' },
    loadComponent: () => import('./purchasing-home.page').then((m) => m.PurchasingHomePage),
  },
  ...documentRoutes('request', 'requests', () => import('./requests/request.page').then((m) => m.RequestPage), { creatable: true }),
  {
    path: 'rfqs/:id/compare',
    canMatch: [permissionGuard],
    data: { permission: `${PURCHASING.rfqs}.view`, module, titleKey: 'purchasing.compare.titlePlain', back: { url: PU_TYPES.rfq.route, labelKey: 'purchasing.lists.rfq.title' }, menu: 'purchasingRfqs' },
    loadComponent: () => import('./rfqs/rfq-compare.page').then((m) => m.RfqComparePage),
  },
  ...documentRoutes('rfq', 'rfqs', () => import('./rfqs/rfq.page').then((m) => m.RfqPage), { creatable: true }),
  ...documentRoutes('order', 'orders', () => import('./orders/order.page').then((m) => m.OrderPage), { creatable: true }),
  ...documentRoutes('receipt', 'receipts', () => import('./receipts/receipt.page').then((m) => m.ReceiptPage), { creatable: false }),
  ...documentRoutes('bill', 'bills', () => import('./bills/bill.page').then((m) => m.BillPage), { creatable: true }),
  ...documentRoutes('return', 'returns', () => import('./returns/return.page').then((m) => m.ReturnPage), { creatable: false }),
  ...documentRoutes('debitNote', 'debit-notes', () => import('./debit-notes/debit-note.page').then((m) => m.DebitNotePage), { creatable: true }),
  ...documentRoutes('landedCost', 'landed-costs', () => import('./landed-costs/landed-cost.page').then((m) => m.LandedCostPage), { creatable: true }),
  {
    path: 'price-lists',
    canMatch: [permissionGuard],
    data: { permission: `${PURCHASING.priceLists}.view`, module, titleKey: 'purchasing.priceLists.title' },
    loadComponent: () => import('./vendors/price-lists.page').then((m) => m.PriceListsPage),
  },
  {
    path: 'vendors/:partnerId',
    canMatch: [permissionGuard],
    data: { anyOf: ['pu.priceLists.view', 'pu.reports.view', 'pu.orders.view'], module, titleKey: 'purchasing.vendor.title', back: { url: '/purchasing/reports/vendor-rating', labelKey: 'purchasing.reports.vendorRating.title' }, menu: 'purchasingReports' },
    loadComponent: () => import('./vendors/vendor.page').then((m) => m.VendorPage),
  },
  {
    path: 'settings',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: `${PURCHASING.setup}.view`, module, titleKey: 'purchasing.settings.title' },
    loadComponent: () => import('./settings/purchasing-settings.page').then((m) => m.PurchasingSettingsPage),
  },
  {
    path: 'reports',
    canMatch: [permissionGuard],
    data: { anyOf: PURCHASING_REPORTS, module, titleKey: 'purchasing.reports.title' },
    loadComponent: () => import('./reports/reports-hub.page').then((m) => m.PurchasingReportsHubPage),
  },
  report('open-orders', 'purchasing.reports.openOrders.title', () => import('./reports/open-orders.report').then((m) => m.OpenOrdersReportPage)),
  report('purchases', 'purchasing.reports.purchases.title', () => import('./reports/purchases.report').then((m) => m.PurchasesReportPage)),
  report('price-history', 'purchasing.reports.priceHistory.title', () => import('./reports/price-history.report').then((m) => m.PriceHistoryReportPage)),
  report('grni', 'purchasing.reports.grni.title', () => import('./reports/grni.report').then((m) => m.GrniReportPage)),
  report('holds', 'purchasing.reports.holds.title', () => import('./reports/holds.report').then((m) => m.HoldsReportPage)),
  report('vendor-rating', 'purchasing.reports.vendorRating.title', () => import('./reports/vendor-rating.report').then((m) => m.VendorRatingReportPage)),
];
