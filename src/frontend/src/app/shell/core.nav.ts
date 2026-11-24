import type { NavContribution } from './nav.types';

/** The platform's own menu items (P0–P4): dashboard, samples, workspace, settings, platform console. */
export const CORE_NAV: readonly NavContribution[] = [
  {
    group: 'home',
    order: 0,
    entries: [{ id: 'dashboard', labelKey: 'nav.dashboard', icon: 'th-large', url: '/', exact: true, tenant: true }],
  },
  {
    group: 'samples',
    order: 0,
    entries: [
      { id: 'sampleRequests', labelKey: 'nav.sampleRequests', icon: 'file-text', url: '/samples/requests', permission: 'samples.requests.view', module: 'samples', tenant: true },
    ],
  },
  {
    group: 'workspace',
    order: 0,
    entries: [
      { id: 'approvals', labelKey: 'nav.approvals', icon: 'inbox', url: '/approvals', module: 'core', tenant: true },
      { id: 'imports', labelKey: 'nav.imports', icon: 'file-up', url: '/imports', module: 'workspace', tenant: true },
      { id: 'recycleBin', labelKey: 'nav.recycleBin', icon: 'recycle-bin', url: '/recycle-bin', module: 'workspace', tenant: true },
    ],
  },
  {
    group: 'settings',
    order: 0,
    entries: [
      { id: 'companies', labelKey: 'nav.companies', icon: 'building', url: '/settings/companies', permission: 'org.companies.view', module: 'organization', tenant: true },
      { id: 'branches', labelKey: 'nav.branches', icon: 'map-marker', url: '/settings/branches', permission: 'org.branches.view', module: 'organization', tenant: true },
      { id: 'users', labelKey: 'nav.users', icon: 'users', url: '/settings/users', permission: 'identity.users.view', module: 'identity', tenant: true },
      { id: 'roles', labelKey: 'nav.roles', icon: 'shield', url: '/settings/roles', permission: 'identity.roles.view', module: 'identity', tenant: true },
      { id: 'numberSeries', labelKey: 'nav.numberSeries', icon: 'hash', url: '/settings/number-series', permission: 'core.numberSeries.view', module: 'core', tenant: true },
      { id: 'approvalRules', labelKey: 'nav.approvalRules', icon: 'workflow', url: '/settings/approval-rules', permission: 'core.approvalRules.view', module: 'core', tenant: true },
      { id: 'printTemplates', labelKey: 'nav.printTemplates', icon: 'print', url: '/settings/print-templates', permission: 'workspace.printTemplates.view', module: 'workspace', tenant: true },
      { id: 'customFields', labelKey: 'nav.customFields', icon: 'text-cursor-input', url: '/settings/custom-fields', permission: 'workspace.customFields.view', module: 'workspace', tenant: true },
      { id: 'terminology', labelKey: 'nav.terminology', icon: 'type', url: '/settings/terminology', permission: 'workspace.terminology.view', module: 'workspace', tenant: true },
      { id: 'audit', labelKey: 'nav.audit', icon: 'history', url: '/settings/audit', permission: 'core.audit.view', module: 'core', tenant: true },
      { id: 'subscription', labelKey: 'nav.subscription', icon: 'credit-card', url: '/settings/subscription', permission: 'platform.subscription.view', module: 'platform', tenant: true },
    ],
  },
  {
    group: 'platform',
    order: 0,
    entries: [
      { id: 'tenants', labelKey: 'nav.tenants', icon: 'server', url: '/platform/tenants', platform: true },
      { id: 'plans', labelKey: 'nav.plans', icon: 'objects-column', url: '/platform/plans', platform: true },
    ],
  },
];
