/**
 * P9–P10 Inventory (ADR 0010, 0011): the module key and the permission resources of the backend catalog
 * (src/backend/src/Modules/…/InventoryModule.cs). A permission key is `<resource>.<action>`, the actions
 * being view, create, edit, approve, post, cancel, print, export (as the resource supports).
 *
 * ```ts
 * import { perm } from '../../core/session/permission-keys';
 * permission: perm(INVENTORY.items, 'view')   // 'inv.items.view'
 * ```
 */
export const INVENTORY_MODULE = 'inventory';

export const INVENTORY = {
  items: 'inv.items',
  categories: 'inv.categories',
  units: 'inv.units',
  warehouses: 'inv.warehouses',
  opening: 'inv.opening',
  scrap: 'inv.scrap',
  internalIssue: 'inv.internalIssue',
  stock: 'inv.stock',
  setup: 'inv.setup',
  reports: 'inv.reports',
  flows: 'inv.flows',
  transfers: 'inv.transfers',
  transferRequests: 'inv.transferRequests',
  counts: 'inv.counts',
  replenishment: 'inv.replenishment',
  labels: 'inv.labels',
} as const;

/** The module's sensitive permissions (SPEC §4.1) that its screens check. */
export const INVENTORY_SENSITIVE = {
  viewCost: 'sensitive.viewCost',
  sellNegativeStock: 'sensitive.sellNegativeStock',
  /** Issue another batch or serial than the issue rule (FEFO, FIFO) picks. */
  overrideIssueRule: 'sensitive.overrideIssueRule',
} as const;

/** Who may open the module's home: any of these. */
export const INVENTORY_HOME: readonly string[] = [
  'inv.items.view',
  'inv.stock.view',
  'inv.flows.view',
  'inv.transfers.view',
  'inv.transferRequests.view',
  'inv.counts.view',
  'inv.opening.view',
  'inv.scrap.view',
  'inv.internalIssue.view',
  'inv.replenishment.view',
  'inv.labels.print',
];

/** Who may open the module's documents (opening stock, scrap, internal issue): any of these. */
export const INVENTORY_DOCUMENTS: readonly string[] = ['inv.opening.view', 'inv.scrap.view', 'inv.internalIssue.view'];

/** Who may open the reports hub: the reports, or the stock (the negative stock view). */
export const INVENTORY_REPORTS_ACCESS: readonly string[] = ['inv.reports.view', 'inv.stock.view'];

/** Who may open the module's settings hub: any of these. */
export const INVENTORY_SETUP: readonly string[] = ['inv.setup.view', 'inv.warehouses.view', 'inv.units.view', 'inv.categories.view', 'inv.labels.view'];
