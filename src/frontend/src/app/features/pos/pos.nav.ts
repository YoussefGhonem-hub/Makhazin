import type { NavContribution } from '../../shell/nav.types';
import { POS_HOME, POS_MODULE, POS_SENSITIVE, POS_TILL } from './pos.access';

const pos = { module: POS_MODULE, tenant: true } as const;

/**
 * P13 Point of sale (ADR 0015): the module's menu. Its daily screens in `operations` (position 40): the home, terminals and their devices,
 * shifts, sales and returns, cash in and out, the Egyptian e-receipts and the full-screen till; its report in `reports` (position 40); its
 * setup in `settings` (position 140): the company settings, the cash reasons and a supervisor's own PIN. Imports only types and the
 * module's access constants: the shell loads every module's menu at start.
 */
export const POS_NAV: readonly NavContribution[] = [
  {
    group: 'operations',
    order: 40,
    entries: [
      { id: 'pos', labelKey: 'pos.nav.home', icon: 'point-of-sale', url: '/pos', exact: true, anyOf: POS_HOME, ...pos },
      { id: 'posTerminals', labelKey: 'pos.nav.terminals', icon: 'monitor-smartphone', url: '/pos/terminals', permission: 'pos.terminals.view', ...pos },
      { id: 'posShifts', labelKey: 'pos.nav.shifts', icon: 'clock', url: '/pos/shifts', permission: 'pos.shifts.view', ...pos },
      { id: 'posReceipts', labelKey: 'pos.nav.receipts', icon: 'receipt', url: '/pos/receipts', permission: 'pos.sales.view', ...pos },
      { id: 'posCashMovements', labelKey: 'pos.nav.cashMovements', icon: 'hand-coins', url: '/pos/cash-movements', permission: 'pos.cashMovements.view', ...pos },
      { id: 'posEReceipts', labelKey: 'pos.nav.eReceipts', icon: 'qrcode', url: '/pos/e-receipts', permission: 'pos.sales.view', ...pos },
      { id: 'posTill', labelKey: 'pos.nav.till', icon: 'scan-barcode', url: '/pos/till', permission: POS_TILL, ...pos },
    ],
  },
  {
    group: 'reports',
    order: 40,
    entries: [{ id: 'posNegativeStock', labelKey: 'pos.nav.negativeStock', icon: 'trending-down', url: '/pos/reports/negative-stock', permission: 'pos.reports.view', ...pos }],
  },
  {
    group: 'settings',
    order: 140,
    entries: [
      { id: 'posSettings', labelKey: 'pos.nav.settings', icon: 'sliders-h', url: '/pos/settings', exact: true, permission: 'pos.setup.view', ...pos },
      { id: 'posCashReasons', labelKey: 'pos.nav.cashReasons', icon: 'arrow-left-right', url: '/pos/settings/cash-reasons', permission: 'pos.setup.view', ...pos },
      { id: 'posPin', labelKey: 'pos.nav.pin', icon: 'key', url: '/pos/settings/pin', permission: POS_SENSITIVE.override, ...pos },
    ],
  },
];
