import type { NavContribution } from '../../shell/nav.types';
import { INVENTORY_HOME, INVENTORY_MODULE } from './inventory.access';

/**
 * P9–P10 Inventory (ADR 0010, 0011): what the module adds to the menu. Placeholder: one entry for the module's root.
 * Replace it with the module's own entries (ids prefixed with the module; permission or anyOf, and
 * the module key, on each). Settings screens go to the `settings` group (order 130), reports
 * to `reports` (order 30). Import only types and the module's access constants here: the shell loads every
 * module's menu at start.
 */
export const INVENTORY_NAV: readonly NavContribution[] = [
  {
    group: 'operations',
    order: 30,
    entries: [
      {
        id: 'inventory',
        labelKey: 'inventory.title',
        icon: 'warehouse',
        url: '/inventory',
        anyOf: INVENTORY_HOME,
        module: INVENTORY_MODULE,
        tenant: true,
      },
    ],
  },
];
