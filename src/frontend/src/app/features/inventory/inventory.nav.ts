import type { NavContribution } from '../../shell/nav.types';
import { INVENTORY_HOME, INVENTORY_MODULE, INVENTORY_REPORTS_ACCESS, INVENTORY_SETUP } from './inventory.access';

/**
 * P9–P10 Inventory (ADR 0010, 0011): the module's menu, one entry per group as DESIGN §7.4 shows it. The module's hub in `operations`
 * (position 30) leads to its daily screens; its reports in `reports` (position 30); its setup in `settings` (position 130). Imports only
 * types and the module's access constants: the shell loads every module's menu at start.
 */
export const INVENTORY_NAV: readonly NavContribution[] = [
  {
    group: 'operations',
    order: 30,
    entries: [{ id: 'inventory', labelKey: 'inventory.nav.home', icon: 'warehouse', url: '/inventory', anyOf: INVENTORY_HOME, module: INVENTORY_MODULE, tenant: true }],
  },
  {
    group: 'reports',
    order: 30,
    entries: [{ id: 'inventoryReports', labelKey: 'inventory.nav.reports', icon: 'boxes', url: '/inventory/reports', anyOf: INVENTORY_REPORTS_ACCESS, module: INVENTORY_MODULE, tenant: true }],
  },
  {
    group: 'settings',
    order: 130,
    entries: [{ id: 'inventorySettings', labelKey: 'inventory.nav.settings', icon: 'shelving-unit', url: '/inventory/settings', anyOf: INVENTORY_SETUP, module: INVENTORY_MODULE, tenant: true }],
  },
];
