import type { NavContribution } from '../../shell/nav.types';
import { TAX_HOME, TAX_MODULE, TAX_SETTINGS } from './tax.access';

/**
 * P8 Tax engine (ADR 0009): what the module adds to the menu. The home links to the rest (categories,
 * partner profiles, unit and item codes, the simulator, e-invoice readiness and status). Import only
 * types and the module's access constants here: the shell loads every module's menu at start.
 */
export const TAX_NAV: readonly NavContribution[] = [
  {
    group: 'finance',
    order: 30,
    entries: [
      { id: 'tax', labelKey: 'tax.title', icon: 'badge-percent', url: '/tax', anyOf: TAX_HOME, module: TAX_MODULE, tenant: true },
      { id: 'taxCodes', labelKey: 'tax.codes.title', icon: 'percent', url: '/tax/codes', permission: 'tax.codes.view', module: TAX_MODULE, tenant: true },
      { id: 'taxRegister', labelKey: 'tax.register.title', icon: 'book-open', url: '/tax/register', permission: 'tax.register.view', module: TAX_MODULE, tenant: true },
    ],
  },
  {
    group: 'reports',
    order: 30,
    entries: [{ id: 'taxVatReturn', labelKey: 'tax.vat.title', icon: 'file-check', url: '/tax/reports/vat-return', permission: 'tax.reports.view', module: TAX_MODULE, tenant: true }],
  },
  {
    group: 'settings',
    order: 130,
    entries: [{ id: 'taxSettings', labelKey: 'tax.settings.title', icon: 'badge-percent', url: '/tax/settings', anyOf: TAX_SETTINGS, module: TAX_MODULE, tenant: true }],
  },
];
