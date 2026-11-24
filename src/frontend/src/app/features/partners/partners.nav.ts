import type { NavContribution } from '../../shell/nav.types';
import { PARTNERS_HOME, PARTNERS_MODULE } from './partners.access';

/**
 * P6 Customers and vendors (ADR 0007): what the module adds to the menu. Placeholder: one entry for the module's root.
 * Replace it with the module's own entries (ids prefixed with the module; permission or anyOf, and
 * the module key, on each). Settings screens go to the `settings` group (order 150), reports
 * to `reports` (order 50). Import only types and the module's access constants here: the shell loads every
 * module's menu at start.
 */
export const PARTNERS_NAV: readonly NavContribution[] = [
  {
    group: 'operations',
    order: 50,
    entries: [
      {
        id: 'partners',
        labelKey: 'partners.title',
        icon: 'contact',
        url: '/partners',
        anyOf: PARTNERS_HOME,
        module: PARTNERS_MODULE,
        tenant: true,
      },
    ],
  },
];
