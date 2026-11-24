import type { NavContribution } from '../../shell/nav.types';
import { TREASURY_HOME, TREASURY_MODULE } from './treasury.access';

/**
 * P7 Treasury, banks and cheques (ADR 0008): what the module adds to the menu. Placeholder: one entry for the module's root.
 * Replace it with the module's own entries (ids prefixed with the module; permission or anyOf, and
 * the module key, on each). Settings screens go to the `settings` group (order 120), reports
 * to `reports` (order 20). Import only types and the module's access constants here: the shell loads every
 * module's menu at start.
 */
export const TREASURY_NAV: readonly NavContribution[] = [
  {
    group: 'finance',
    order: 20,
    entries: [
      {
        id: 'treasury',
        labelKey: 'treasury.title',
        icon: 'landmark',
        url: '/treasury',
        anyOf: TREASURY_HOME,
        module: TREASURY_MODULE,
        tenant: true,
      },
    ],
  },
];
