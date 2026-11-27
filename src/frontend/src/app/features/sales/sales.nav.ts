import type { NavContribution } from '../../shell/nav.types';
import { SALES_HOME, SALES_MODULE } from './sales.access';

/**
 * P12 Sales (ADR 0014): the module's menu, one entry per group as DESIGN §7.4 shows it. The hub in `operations` (position 10) leads to
 * the documents, customers, prices and reps; the reports in `reports` (position 10); the settings in `settings` (position 110). Imports
 * only types and the module's access constants: the shell loads every module's menu at start.
 */
export const SALES_NAV: readonly NavContribution[] = [
  {
    group: 'operations',
    order: 10,
    entries: [{ id: 'sales', labelKey: 'sales.title', icon: 'shopping-bag', url: '/sales', anyOf: SALES_HOME, module: SALES_MODULE, tenant: true }],
  },
  {
    group: 'reports',
    order: 10,
    entries: [{ id: 'salesReports', labelKey: 'sales.nav.reports', icon: 'chart-column', url: '/sales/reports', permission: 'sa.reports.view', module: SALES_MODULE, tenant: true }],
  },
  {
    group: 'settings',
    order: 110,
    entries: [{ id: 'salesSettings', labelKey: 'sales.nav.settings', icon: 'sliders-h', url: '/sales/settings', permission: 'sa.setup.view', module: SALES_MODULE, tenant: true }],
  },
];
