import type { NavContribution } from '../../shell/nav.types';
import { PARTNERS_MODULE } from './partners.access';

/**
 * P6 Customers and vendors (ADR 0007): what the module adds to the menu. Import only types and the module's access
 * constants here: the shell loads every module's menu at start.
 */
export const PARTNERS_NAV: readonly NavContribution[] = [
  {
    group: 'operations',
    order: 50,
    entries: [
      { id: 'partners', labelKey: 'partners.title', icon: 'contact', url: '/partners', permission: 'bp.partners.view', module: PARTNERS_MODULE, tenant: true },
      { id: 'partnersOpenItems', labelKey: 'partners.ledger.title', icon: 'list-check', url: '/partners/open-items', permission: 'bp.ledger.view', module: PARTNERS_MODULE, tenant: true },
      { id: 'partnersSettlements', labelKey: 'partners.settlements.title', icon: 'handshake', url: '/partners/settlements', permission: 'bp.settlements.view', module: PARTNERS_MODULE, tenant: true },
    ],
  },
  {
    group: 'reports',
    order: 50,
    entries: [{ id: 'partnersReports', labelKey: 'partners.reports.title', icon: 'chart-column', url: '/partners/reports', permission: 'bp.reports.view', module: PARTNERS_MODULE, tenant: true }],
  },
  {
    group: 'settings',
    order: 150,
    entries: [
      { id: 'partnersSettings', labelKey: 'partners.settings.title', icon: 'contact', url: '/partners/settings', permission: 'bp.setup.view', module: PARTNERS_MODULE, tenant: true },
      { id: 'partnersOpening', labelKey: 'partners.opening.title', icon: 'file-up', url: '/partners/opening-balances', permission: 'bp.ledger.create', module: PARTNERS_MODULE, tenant: true },
    ],
  },
];
