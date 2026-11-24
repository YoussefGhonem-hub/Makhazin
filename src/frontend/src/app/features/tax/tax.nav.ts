import type { NavContribution } from '../../shell/nav.types';
import { TAX_HOME, TAX_MODULE } from './tax.access';

/**
 * P8 Tax engine (ADR 0009): what the module adds to the menu. Placeholder: one entry for the module's root.
 * Replace it with the module's own entries (ids prefixed with the module; permission or anyOf, and
 * the module key, on each). Settings screens go to the `settings` group (order 130), reports
 * to `reports` (order 30). Import only types and the module's access constants here: the shell loads every
 * module's menu at start.
 */
export const TAX_NAV: readonly NavContribution[] = [
  {
    group: 'finance',
    order: 30,
    entries: [
      {
        id: 'tax',
        labelKey: 'tax.title',
        icon: 'badge-percent',
        url: '/tax',
        anyOf: TAX_HOME,
        module: TAX_MODULE,
        tenant: true,
      },
    ],
  },
];
