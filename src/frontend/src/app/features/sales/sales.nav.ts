import type { NavContribution } from '../../shell/nav.types';
import { SALES_HOME, SALES_MODULE } from './sales.access';

/**
 * P12 Sales (ADR 0014): what the module adds to the menu. Placeholder: one entry for the module's root.
 * Replace it with the module's own entries (ids prefixed with the module; permission or anyOf, and
 * the module key, on each). Settings screens go to the `settings` group (order 110), reports
 * to `reports` (order 10). Import only types and the module's access constants here: the shell loads every
 * module's menu at start.
 */
export const SALES_NAV: readonly NavContribution[] = [
  {
    group: 'operations',
    order: 10,
    entries: [
      {
        id: 'sales',
        labelKey: 'sales.title',
        icon: 'shopping-bag',
        url: '/sales',
        anyOf: SALES_HOME,
        module: SALES_MODULE,
        tenant: true,
      },
    ],
  },
];
