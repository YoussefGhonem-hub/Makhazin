import type { NavContribution } from '../../shell/nav.types';
import { ACCOUNTING_HOME, ACCOUNTING_MODULE } from './accounting.access';

/**
 * P5 General ledger (ADR 0006): what the module adds to the menu. Placeholder: one entry for the module's root.
 * Replace it with the module's own entries (ids prefixed with the module; permission or anyOf, and
 * the module key, on each). Settings screens go to the `settings` group (order 110), reports
 * to `reports` (order 10). Import only types and the module's access constants here: the shell loads every
 * module's menu at start.
 */
export const ACCOUNTING_NAV: readonly NavContribution[] = [
  {
    group: 'finance',
    order: 10,
    entries: [
      {
        id: 'accounting',
        labelKey: 'accounting.title',
        icon: 'calculator',
        url: '/accounting',
        anyOf: ACCOUNTING_HOME,
        module: ACCOUNTING_MODULE,
        tenant: true,
      },
    ],
  },
];
