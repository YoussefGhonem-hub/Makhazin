import type { NavContribution } from '../../shell/nav.types';
import { POS_HOME, POS_MODULE } from './pos.access';

/**
 * P13 Point of sale (ADR 0015): what the module adds to the menu. Placeholder: one entry for the module's root.
 * Replace it with the module's own entries (ids prefixed with the module; permission or anyOf, and
 * the module key, on each). Settings screens go to the `settings` group (order 140), reports
 * to `reports` (order 40). Import only types and the module's access constants here: the shell loads every
 * module's menu at start.
 */
export const POS_NAV: readonly NavContribution[] = [
  {
    group: 'operations',
    order: 40,
    entries: [
      {
        id: 'pos',
        labelKey: 'pos.title',
        icon: 'point-of-sale',
        url: '/pos',
        anyOf: POS_HOME,
        module: POS_MODULE,
        tenant: true,
      },
    ],
  },
];
