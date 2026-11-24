import type { NavContribution } from '../../shell/nav.types';
import { PURCHASING_HOME, PURCHASING_MODULE } from './purchasing.access';

/**
 * P11 Purchasing (ADR 0013): what the module adds to the menu. Placeholder: one entry for the module's root.
 * Replace it with the module's own entries (ids prefixed with the module; permission or anyOf, and
 * the module key, on each). Settings screens go to the `settings` group (order 120), reports
 * to `reports` (order 20). Import only types and the module's access constants here: the shell loads every
 * module's menu at start.
 */
export const PURCHASING_NAV: readonly NavContribution[] = [
  {
    group: 'operations',
    order: 20,
    entries: [
      {
        id: 'purchasing',
        labelKey: 'purchasing.title',
        icon: 'shopping-cart',
        url: '/purchasing',
        anyOf: PURCHASING_HOME,
        module: PURCHASING_MODULE,
        tenant: true,
      },
    ],
  },
];
