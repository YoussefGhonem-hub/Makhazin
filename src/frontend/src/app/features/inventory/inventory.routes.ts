import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { unsavedChangesGuard } from '../../shared/forms/unsaved-changes';
import type { DocumentListConfig } from './documents/documents-list.page';
import { INVENTORY_HOME, INVENTORY_MODULE, INVENTORY_REPORTS_ACCESS, INVENTORY_SETUP } from './inventory.access';

const module = INVENTORY_MODULE;
const back = (url: string, labelKey: string) => ({ url, labelKey });
const home = back('/inventory', 'inventory.nav.home');
const reports = back('/inventory/reports', 'inventory.nav.reports');
const settings = back('/inventory/settings', 'inventory.nav.settings');

const LISTS: Record<'openings' | 'scraps' | 'issues' | 'transfers' | 'requests' | 'counts', DocumentListConfig> = {
  openings: {
    list: 'inv.openings',
    path: '/inventory/openings',
    resource: 'inv.opening',
    titleKey: 'inventory.openings.title',
    newKey: 'inventory.openings.new',
    emptyKey: 'inventory.openings.empty',
    emptyHintKey: 'inventory.openings.emptyHint',
    importKey: 'inv.openingStock',
  },
  scraps: { list: 'inv.scraps', path: '/inventory/scraps', resource: 'inv.scrap', titleKey: 'inventory.scraps.title', newKey: 'inventory.scraps.new', emptyKey: 'inventory.scraps.empty', emptyHintKey: 'inventory.scraps.emptyHint' },
  issues: {
    list: 'inv.internalIssues',
    path: '/inventory/internal-issues',
    resource: 'inv.internalIssue',
    titleKey: 'inventory.issues.title',
    newKey: 'inventory.issues.new',
    emptyKey: 'inventory.issues.empty',
    emptyHintKey: 'inventory.issues.emptyHint',
  },
  transfers: {
    list: 'inv.transfers',
    path: '/inventory/transfers',
    resource: 'inv.transfers',
    titleKey: 'inventory.transfers.title',
    newKey: 'inventory.transfers.new',
    emptyKey: 'inventory.transfers.empty',
    emptyHintKey: 'inventory.transfers.emptyHint',
  },
  requests: {
    list: 'inv.transferRequests',
    path: '/inventory/transfer-requests',
    resource: 'inv.transferRequests',
    titleKey: 'inventory.requests.title',
    newKey: 'inventory.requests.new',
    emptyKey: 'inventory.requests.empty',
    emptyHintKey: 'inventory.requests.emptyHint',
  },
  counts: { list: 'inv.counts', path: '/inventory/counts', resource: 'inv.counts', titleKey: 'inventory.counts.title', newKey: 'inventory.counts.new', emptyKey: 'inventory.counts.empty', emptyHintKey: 'inventory.counts.emptyHint' },
};

const documentsList = () => import('./documents/documents-list.page').then((m) => m.DocumentsListPage);
const documentPage = () => import('./documents/document.page').then((m) => m.InventoryDocumentPage);
const transferPage = () => import('./transfers/transfer.page').then((m) => m.TransferPage);
const requestPage = () => import('./transfers/transfer-request.page').then((m) => m.TransferRequestPage);
const countPage = () => import('./counts/count.page').then((m) => m.CountPage);
const itemForm = () => import('./items/item-form.page').then((m) => m.ItemFormPage);
const warehouseForm = () => import('./warehouses/warehouse-form.page').then((m) => m.WarehouseFormPage);
const templatePage = () => import('./labels/label-templates.page').then((m) => m.LabelTemplatePage);
const mastersPage = () => import('./masters/masters.page').then((m) => m.MastersPage);
const reportsFile = () => import('./reports/inventory-reports');

/** The routes of one kind of inventory document: its list, a new one, one of them. */
function documentRoutes(path: string, config: DocumentListConfig, load: typeof documentPage | typeof transferPage | typeof requestPage | typeof countPage, extra: Record<string, unknown> = {}): Routes {
  const r = config.resource;
  const listBack = back(config.path, config.titleKey);
  return [
    { path, canMatch: [permissionGuard], data: { permission: `${r}.view`, module, titleKey: config.titleKey, back: home, menu: 'inventory', config }, loadComponent: documentsList },
    { path: `${path}/new`, canMatch: [permissionGuard], canDeactivate: [unsavedChangesGuard], data: { permission: `${r}.create`, module, titleKey: config.newKey, back: listBack, menu: 'inventory', ...extra }, loadComponent: load },
    { path: `${path}/:id`, canMatch: [permissionGuard], canDeactivate: [unsavedChangesGuard], data: { permission: `${r}.view`, module, titleKey: config.titleKey, back: listBack, menu: 'inventory', ...extra }, loadComponent: load },
  ];
}

/**
 * P9–P10 Inventory screens, mounted lazily at /inventory (app.routes.ts, behind the tenant guard). Every route has
 * `canMatch: [permissionGuard]` with the permission, the module, the title and (below the hub) Back and the menu entry it belongs to;
 * every form and document adds the unsaved-changes guard. The module's own settings live under /inventory/settings.
 */
export const INVENTORY_ROUTES: Routes = [
  {
    path: '',
    pathMatch: 'full',
    canMatch: [permissionGuard],
    data: { anyOf: INVENTORY_HOME, module, titleKey: 'inventory.title' },
    loadComponent: () => import('./inventory-home.page').then((m) => m.InventoryHomePage),
  },

  // ---- Items -----------------------------------------------------------------------------------
  {
    path: 'items',
    canMatch: [permissionGuard],
    data: { permission: 'inv.items.view', module, titleKey: 'inventory.items.title', back: home, menu: 'inventory' },
    loadComponent: () => import('./items/items.page').then((m) => m.ItemsPage),
  },
  {
    path: 'items/new',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'inv.items.create', module, titleKey: 'inventory.items.new', back: back('/inventory/items', 'inventory.items.title'), menu: 'inventory' },
    loadComponent: itemForm,
  },
  {
    path: 'items/:id/edit',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'inv.items.edit', module, titleKey: 'inventory.items.edit', back: back('/inventory/items', 'inventory.items.title'), menu: 'inventory' },
    loadComponent: itemForm,
  },
  {
    path: 'items/:id',
    canMatch: [permissionGuard],
    data: { permission: 'inv.items.view', module, titleKey: 'inventory.items.item', back: back('/inventory/items', 'inventory.items.title'), menu: 'inventory' },
    loadComponent: () => import('./items/item.page').then((m) => m.ItemPage),
  },

  // ---- Stock -----------------------------------------------------------------------------------
  {
    path: 'stock',
    canMatch: [permissionGuard],
    data: { permission: 'inv.stock.view', module, titleKey: 'inventory.stock.title', back: home, menu: 'inventory' },
    loadComponent: () => import('./stock/stock.page').then((m) => m.StockPage),
  },
  {
    path: 'batches/:id',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'inv.stock.view', module, titleKey: 'inventory.batches.page', back: back('/inventory/stock', 'inventory.stock.title'), menu: 'inventory' },
    loadComponent: () => import('./stock/batch.page').then((m) => m.BatchPage),
  },
  {
    path: 'serials/:id',
    canMatch: [permissionGuard],
    data: { permission: 'inv.stock.view', module, titleKey: 'inventory.serials.page', back: back('/inventory/stock', 'inventory.stock.title'), menu: 'inventory' },
    loadComponent: () => import('./stock/batch.page').then((m) => m.SerialPage),
  },

  // ---- Documents -------------------------------------------------------------------------------
  ...documentRoutes('openings', LISTS.openings, documentPage, { kind: 'openings' }),
  ...documentRoutes('scraps', LISTS.scraps, documentPage, { kind: 'scraps' }),
  ...documentRoutes('internal-issues', LISTS.issues, documentPage, { kind: 'internal-issues' }),
  ...documentRoutes('transfers', LISTS.transfers, transferPage),
  ...documentRoutes('transfer-requests', LISTS.requests, requestPage),
  {
    path: 'counts/:id/count',
    canMatch: [permissionGuard],
    data: { permission: 'inv.counts.edit', module, titleKey: 'inventory.counts.sheet', back: back('/inventory/counts', 'inventory.counts.title'), menu: 'inventory' },
    loadComponent: () => import('./counts/count-sheet.page').then((m) => m.CountSheetPage),
  },
  ...documentRoutes('counts', LISTS.counts, countPage),

  // ---- Warehouse work --------------------------------------------------------------------------
  {
    path: 'flows',
    canMatch: [permissionGuard],
    data: { permission: 'inv.flows.view', module, titleKey: 'inventory.flows.title', back: home, menu: 'inventory' },
    loadComponent: () => import('./flows/flows.page').then((m) => m.FlowsPage),
  },
  {
    path: 'flows/:id',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'inv.flows.view', module, titleKey: 'inventory.flows.task', back: back('/inventory/flows', 'inventory.flows.title'), menu: 'inventory' },
    loadComponent: () => import('./flows/flow.page').then((m) => m.FlowPage),
  },
  {
    path: 'replenishment',
    canMatch: [permissionGuard],
    data: { permission: 'inv.replenishment.view', module, titleKey: 'inventory.replenishment.title', back: home, menu: 'inventory' },
    loadComponent: () => import('./replenishment/replenishment.page').then((m) => m.ReplenishmentPage),
  },
  {
    path: 'labels',
    canMatch: [permissionGuard],
    data: { permission: 'inv.labels.print', module, titleKey: 'inventory.labels.title', back: home, menu: 'inventory' },
    loadComponent: () => import('./labels/labels.page').then((m) => m.LabelsPage),
  },

  // ---- Reports ---------------------------------------------------------------------------------
  {
    path: 'reports',
    canMatch: [permissionGuard],
    data: { anyOf: INVENTORY_REPORTS_ACCESS, module, titleKey: 'inventory.reports.title', menu: 'inventoryReports' },
    loadComponent: () => import('./reports/reports.page').then((m) => m.ReportsPage),
  },
  {
    path: 'reports/stock',
    canMatch: [permissionGuard],
    data: { permission: 'inv.reports.view', module, titleKey: 'inventory.reports.stock.title', back: reports, menu: 'inventoryReports' },
    loadComponent: () => reportsFile().then((m) => m.StockReportPage),
  },
  {
    path: 'reports/item-card',
    canMatch: [permissionGuard],
    data: { permission: 'inv.reports.view', module, titleKey: 'inventory.reports.itemCard.title', back: reports, menu: 'inventoryReports' },
    loadComponent: () => reportsFile().then((m) => m.ItemCardReportPage),
  },
  {
    path: 'reports/valuation',
    canMatch: [permissionGuard],
    data: { permission: 'sensitive.viewCost', module, titleKey: 'inventory.reports.valuation.title', back: reports, menu: 'inventoryReports' },
    loadComponent: () => reportsFile().then((m) => m.ValuationReportPage),
  },
  {
    path: 'reports/cost-adjustments',
    canMatch: [permissionGuard],
    data: { permission: 'sensitive.viewCost', module, titleKey: 'inventory.reports.costAdjustments.title', back: reports, menu: 'inventoryReports' },
    loadComponent: () => import('./reports/cost-adjustments.page').then((m) => m.CostAdjustmentsPage),
  },
  {
    path: 'reports/expiring',
    canMatch: [permissionGuard],
    data: { permission: 'inv.reports.view', module, titleKey: 'inventory.reports.expiring.title', back: reports, menu: 'inventoryReports' },
    loadComponent: () => reportsFile().then((m) => m.ExpiringReportPage),
  },
  {
    path: 'reports/slow-moving',
    canMatch: [permissionGuard],
    data: { permission: 'inv.reports.view', module, titleKey: 'inventory.reports.slowMoving.title', back: reports, menu: 'inventoryReports' },
    loadComponent: () => reportsFile().then((m) => m.SlowMovingReportPage),
  },
  {
    path: 'reports/stock-aging',
    canMatch: [permissionGuard],
    data: { permission: 'inv.reports.view', module, titleKey: 'inventory.reports.aging.title', back: reports, menu: 'inventoryReports' },
    loadComponent: () => reportsFile().then((m) => m.AgingReportPage),
  },
  {
    path: 'reports/in-transit',
    canMatch: [permissionGuard],
    data: { permission: 'inv.reports.view', module, titleKey: 'inventory.reports.inTransit.title', back: reports, menu: 'inventoryReports' },
    loadComponent: () => reportsFile().then((m) => m.InTransitReportPage),
  },
  {
    path: 'reports/traceability',
    canMatch: [permissionGuard],
    data: { permission: 'inv.reports.view', module, titleKey: 'inventory.reports.trace.title', back: reports, menu: 'inventoryReports' },
    loadComponent: () => reportsFile().then((m) => m.TraceReportPage),
  },

  // ---- Settings --------------------------------------------------------------------------------
  {
    path: 'settings',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { anyOf: INVENTORY_SETUP, module, titleKey: 'inventory.settings.title', menu: 'inventorySettings' },
    loadComponent: () => import('./settings/settings.page').then((m) => m.InventorySettingsPage),
  },
  {
    path: 'settings/warehouses',
    canMatch: [permissionGuard],
    data: { permission: 'inv.warehouses.view', module, titleKey: 'inventory.warehouses.title', back: settings, menu: 'inventorySettings' },
    loadComponent: () => import('./warehouses/warehouses.page').then((m) => m.WarehousesPage),
  },
  {
    path: 'settings/warehouses/new',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'inv.warehouses.create', module, titleKey: 'inventory.warehouses.new', back: back('/inventory/settings/warehouses', 'inventory.warehouses.title'), menu: 'inventorySettings' },
    loadComponent: warehouseForm,
  },
  {
    path: 'settings/warehouses/:id',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'inv.warehouses.view', module, titleKey: 'inventory.warehouses.edit', back: back('/inventory/settings/warehouses', 'inventory.warehouses.title'), menu: 'inventorySettings' },
    loadComponent: warehouseForm,
  },
  {
    path: 'settings/units',
    canMatch: [permissionGuard],
    data: { permission: 'inv.units.view', module, titleKey: 'inventory.masters.units.title', back: settings, menu: 'inventorySettings', kind: 'units' },
    loadComponent: mastersPage,
  },
  {
    path: 'settings/categories',
    canMatch: [permissionGuard],
    data: { permission: 'inv.categories.view', module, titleKey: 'inventory.masters.categories.title', back: settings, menu: 'inventorySettings', kind: 'categories' },
    loadComponent: mastersPage,
  },
  {
    path: 'settings/groups',
    canMatch: [permissionGuard],
    data: { permission: 'inv.categories.view', module, titleKey: 'inventory.masters.groups.title', back: settings, menu: 'inventorySettings', kind: 'groups' },
    loadComponent: mastersPage,
  },
  {
    path: 'settings/brands',
    canMatch: [permissionGuard],
    data: { permission: 'inv.categories.view', module, titleKey: 'inventory.masters.brands.title', back: settings, menu: 'inventorySettings', kind: 'brands' },
    loadComponent: mastersPage,
  },
  {
    path: 'settings/barcodes',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'inv.setup.view', module, titleKey: 'inventory.barcodes.title', back: settings, menu: 'inventorySettings' },
    loadComponent: () => import('./settings/barcodes.page').then((m) => m.BarcodesPage),
  },
  {
    path: 'settings/label-templates',
    canMatch: [permissionGuard],
    data: { permission: 'inv.labels.view', module, titleKey: 'inventory.labels.templates', back: settings, menu: 'inventorySettings' },
    loadComponent: () => import('./labels/label-templates.page').then((m) => m.LabelTemplatesPage),
  },
  {
    path: 'settings/label-templates/new',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'inv.labels.create', module, titleKey: 'inventory.labels.newTemplate', back: back('/inventory/settings/label-templates', 'inventory.labels.templates'), menu: 'inventorySettings' },
    loadComponent: templatePage,
  },
  {
    path: 'settings/label-templates/:id',
    canMatch: [permissionGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'inv.labels.view', module, titleKey: 'inventory.labels.template', back: back('/inventory/settings/label-templates', 'inventory.labels.templates'), menu: 'inventorySettings' },
    loadComponent: templatePage,
  },
];
