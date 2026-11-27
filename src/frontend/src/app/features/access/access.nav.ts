import type { NavContribution } from '../../shell/nav.types';

/**
 * Access and approvals additions (P1–P3 roles scope, ADR 0012): after the core settings (group
 * `settings`, order 90), the access review, duty conflicts, approval settings, delegations, security
 * and trusted devices; in the platform console, the staff accounts. The screens live under
 * `/settings/…` (features/settings/settings.routes.ts) and `/platform/staff`.
 * Keep this file free of imports other than types: the shell loads every module's menu at start.
 */
export const ACCESS_NAV: readonly NavContribution[] = [
  {
    group: 'settings',
    order: 90,
    entries: [
      { id: 'accessReview', labelKey: 'access.nav.accessReview', icon: 'shield-check', url: '/settings/access-review', permission: 'identity.accessReview.view', module: 'identity', tenant: true },
      { id: 'dutyConflicts', labelKey: 'access.nav.dutyConflicts', icon: 'shield-alert', url: '/settings/duty-conflicts', permission: 'identity.roles.view', module: 'identity', tenant: true },
      { id: 'approvalSettings', labelKey: 'access.nav.approvalSettings', icon: 'sliders-h', url: '/settings/approval-settings', permission: 'core.approvalRules.view', module: 'core', tenant: true },
      { id: 'delegations', labelKey: 'access.nav.delegations', icon: 'calendar-clock', url: '/settings/delegations', module: 'core', tenant: true },
      { id: 'security', labelKey: 'access.nav.security', icon: 'user-lock', url: '/settings/security', permission: 'identity.security.view', module: 'identity', tenant: true },
      { id: 'devices', labelKey: 'access.nav.devices', icon: 'laptop', url: '/settings/devices', permission: 'identity.devices.view', module: 'identity', tenant: true },
    ],
  },
  {
    group: 'platform',
    order: 90,
    entries: [{ id: 'platformStaff', labelKey: 'access.nav.platformStaff', icon: 'user-cog', url: '/platform/staff', platform: true }],
  },
];
