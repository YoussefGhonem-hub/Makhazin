import { Routes } from '@angular/router';
import { permissionGuard } from '../../core/session/guards';
import { unsavedChangesGuard } from '../../shared/forms/unsaved-changes';

const back = (url: string, labelKey: string) => ({ url, labelKey });

/**
 * Settings (P1–P4): organisation, users, roles, the subscription, and the document and workspace settings; with the
 * access and approvals additions of ADR 0012 (features/access): effective access, duty conflicts, the access review,
 * approval settings, delegations, security (idle sign-out) and trusted devices.
 */
export const SETTINGS_ROUTES: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'companies' },
  {
    path: 'companies',
    canMatch: [permissionGuard],
    data: { permission: 'org.companies.view', module: 'organization', titleKey: 'nav.companies' },
    loadComponent: () => import('./companies/companies.page').then((m) => m.CompaniesPage),
  },
  {
    path: 'companies/new',
    canMatch: [permissionGuard],
    data: { permission: 'org.companies.create', module: 'organization', titleKey: 'org.company.new', back: back('/settings/companies', 'nav.companies'), menu: 'companies' },
    loadComponent: () => import('./companies/company-form.page').then((m) => m.CompanyFormPage),
  },
  {
    path: 'companies/:id',
    canMatch: [permissionGuard],
    data: { permission: 'org.companies.view', module: 'organization', titleKey: 'org.company.edit', back: back('/settings/companies', 'nav.companies'), menu: 'companies' },
    loadComponent: () => import('./companies/company-form.page').then((m) => m.CompanyFormPage),
  },
  {
    path: 'branches',
    canMatch: [permissionGuard],
    data: { permission: 'org.branches.view', module: 'organization', titleKey: 'nav.branches' },
    loadComponent: () => import('./branches/branches.page').then((m) => m.BranchesPage),
  },
  {
    path: 'branches/new',
    canMatch: [permissionGuard],
    data: { permission: 'org.branches.create', module: 'organization', titleKey: 'org.branch.new', back: back('/settings/branches', 'nav.branches'), menu: 'branches' },
    loadComponent: () => import('./branches/branch-form.page').then((m) => m.BranchFormPage),
  },
  {
    path: 'branches/:id',
    canMatch: [permissionGuard],
    data: { permission: 'org.branches.view', module: 'organization', titleKey: 'org.branch.edit', back: back('/settings/branches', 'nav.branches'), menu: 'branches' },
    loadComponent: () => import('./branches/branch-form.page').then((m) => m.BranchFormPage),
  },
  {
    path: 'users',
    canMatch: [permissionGuard],
    data: { permission: 'identity.users.view', module: 'identity', titleKey: 'nav.users' },
    loadComponent: () => import('./users/users.page').then((m) => m.UsersPage),
  },
  {
    path: 'users/:id',
    canMatch: [permissionGuard],
    data: { permission: 'identity.users.view', module: 'identity', titleKey: 'users.member', back: back('/settings/users', 'nav.users'), menu: 'users' },
    loadComponent: () => import('./users/member.page').then((m) => m.MemberPage),
  },
  {
    path: 'users/:id/access',
    canMatch: [permissionGuard],
    data: { permission: 'identity.users.view', module: 'identity', titleKey: 'access.nav.effectiveAccess', back: back('/settings/users', 'nav.users'), menu: 'users' },
    loadComponent: () => import('../access/effective-access.page').then((m) => m.EffectiveAccessPage),
  },
  {
    path: 'roles',
    canMatch: [permissionGuard],
    data: { permission: 'identity.roles.view', module: 'identity', titleKey: 'nav.roles' },
    loadComponent: () => import('./roles/roles.page').then((m) => m.RolesPage),
  },
  {
    path: 'roles/new',
    canMatch: [permissionGuard],
    data: { permission: 'identity.roles.create', module: 'identity', titleKey: 'roles.new', back: back('/settings/roles', 'nav.roles'), menu: 'roles' },
    canDeactivate: [unsavedChangesGuard],
    loadComponent: () => import('./roles/role-editor.page').then((m) => m.RoleEditorPage),
  },
  {
    path: 'roles/:id',
    canMatch: [permissionGuard],
    data: { permission: 'identity.roles.view', module: 'identity', titleKey: 'roles.edit', back: back('/settings/roles', 'nav.roles'), menu: 'roles' },
    canDeactivate: [unsavedChangesGuard],
    loadComponent: () => import('./roles/role-editor.page').then((m) => m.RoleEditorPage),
  },
  {
    path: 'duty-conflicts',
    canMatch: [permissionGuard],
    data: { permission: 'identity.roles.view', module: 'identity', titleKey: 'access.nav.dutyConflicts' },
    loadComponent: () => import('../access/duty-conflicts.page').then((m) => m.DutyConflictsPage),
  },
  {
    path: 'access-review',
    canMatch: [permissionGuard],
    data: { permission: 'identity.accessReview.view', module: 'identity', titleKey: 'access.nav.accessReview' },
    loadComponent: () => import('../access/access-review.page').then((m) => m.AccessReviewPage),
  },
  {
    path: 'security',
    canMatch: [permissionGuard],
    data: { permission: 'identity.security.view', module: 'identity', titleKey: 'access.nav.security' },
    canDeactivate: [unsavedChangesGuard],
    loadComponent: () => import('../access/security.page').then((m) => m.SecurityPage),
  },
  {
    path: 'devices',
    canMatch: [permissionGuard],
    data: { permission: 'identity.devices.view', module: 'identity', titleKey: 'access.nav.devices' },
    loadComponent: () => import('../access/devices.page').then((m) => m.DevicesPage),
  },
  {
    path: 'subscription',
    canMatch: [permissionGuard],
    data: { permission: 'platform.subscription.view', module: 'platform', titleKey: 'nav.subscription' },
    loadComponent: () => import('./subscription/subscription.page').then((m) => m.SubscriptionPage),
  },
  {
    path: 'number-series',
    canMatch: [permissionGuard],
    data: { permission: 'core.numberSeries.view', module: 'core', titleKey: 'nav.numberSeries' },
    loadComponent: () => import('./number-series/number-series.page').then((m) => m.NumberSeriesPage),
  },
  {
    path: 'approval-rules',
    canMatch: [permissionGuard],
    data: { permission: 'core.approvalRules.view', module: 'core', titleKey: 'nav.approvalRules' },
    loadComponent: () => import('./approval-rules/approval-rules.page').then((m) => m.ApprovalRulesPage),
  },
  {
    path: 'approval-rules/new',
    canMatch: [permissionGuard],
    data: { permission: 'core.approvalRules.create', module: 'core', titleKey: 'rules.new', back: back('/settings/approval-rules', 'nav.approvalRules'), menu: 'approvalRules' },
    canDeactivate: [unsavedChangesGuard],
    loadComponent: () => import('./approval-rules/approval-rule-editor.page').then((m) => m.ApprovalRuleEditorPage),
  },
  {
    path: 'approval-rules/:id',
    canMatch: [permissionGuard],
    data: { permission: 'core.approvalRules.view', module: 'core', titleKey: 'rules.edit', back: back('/settings/approval-rules', 'nav.approvalRules'), menu: 'approvalRules' },
    canDeactivate: [unsavedChangesGuard],
    loadComponent: () => import('./approval-rules/approval-rule-editor.page').then((m) => m.ApprovalRuleEditorPage),
  },
  {
    path: 'approval-settings',
    canMatch: [permissionGuard],
    data: { permission: 'core.approvalRules.view', module: 'core', titleKey: 'access.nav.approvalSettings' },
    canDeactivate: [unsavedChangesGuard],
    loadComponent: () => import('../access/approval-settings.page').then((m) => m.ApprovalSettingsPage),
  },
  {
    // Anyone delegates their own approvals; seeing everyone's needs core.approvalRules.view (the API decides).
    path: 'delegations',
    canMatch: [permissionGuard],
    data: { module: 'core', titleKey: 'access.nav.delegations' },
    loadComponent: () => import('../access/delegations.page').then((m) => m.DelegationsPage),
  },
  {
    path: 'print-templates',
    canMatch: [permissionGuard],
    data: { permission: 'workspace.printTemplates.view', module: 'workspace', titleKey: 'nav.printTemplates' },
    loadComponent: () => import('./print-templates/print-templates.page').then((m) => m.PrintTemplatesPage),
  },
  {
    path: 'print-templates/new',
    canMatch: [permissionGuard],
    data: { permission: 'workspace.printTemplates.create', module: 'workspace', titleKey: 'print.new', back: back('/settings/print-templates', 'nav.printTemplates'), menu: 'printTemplates' },
    loadComponent: () => import('./print-templates/print-template-designer.page').then((m) => m.PrintTemplateDesignerPage),
  },
  {
    path: 'print-templates/:id',
    canMatch: [permissionGuard],
    data: { permission: 'workspace.printTemplates.view', module: 'workspace', titleKey: 'print.edit', back: back('/settings/print-templates', 'nav.printTemplates'), menu: 'printTemplates' },
    loadComponent: () => import('./print-templates/print-template-designer.page').then((m) => m.PrintTemplateDesignerPage),
  },
  {
    path: 'custom-fields',
    canMatch: [permissionGuard],
    data: { permission: 'workspace.customFields.view', module: 'workspace', titleKey: 'nav.customFields' },
    loadComponent: () => import('./custom-fields/custom-fields.page').then((m) => m.CustomFieldsPage),
  },
  {
    path: 'terminology',
    canMatch: [permissionGuard],
    data: { permission: 'workspace.terminology.view', module: 'workspace', titleKey: 'nav.terminology' },
    loadComponent: () => import('./terminology/terminology.page').then((m) => m.TerminologyPage),
  },
  {
    path: 'audit',
    canMatch: [permissionGuard],
    data: { permission: 'core.audit.view', module: 'core', titleKey: 'nav.audit' },
    loadComponent: () => import('./audit/audit.page').then((m) => m.AuditPage),
  },
];
