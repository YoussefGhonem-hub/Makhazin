import type { components } from '../../src/app/core/api/schema';
import type { ModuleMock } from './index';
import { fail, noContent, ok } from './respond';

type S = components['schemas'];

/**
 * Access and approvals additions (P1–P3 roles scope, ADR 0012): fixtures for roles with denies and
 * limits, members, the access review, conflict rules, delegations, approval settings, security,
 * trusted devices and the platform staff (shapes from openapi/v1.json, checked with `satisfies`).
 *
 * The endpoints that only these screens call are always answered. The richer roles, catalog and
 * people replace the Stage 1 fixtures of e2e/mock-api.ts only while a test turns them on with
 * `useAccessFixtures(true)` (reset in `afterEach`), so the Stage 1 screenshots keep their data.
 * `module` is `identity` (always on): `prepare({ signedIn: true, modules: ['identity'] })` grants the
 * access screens' permissions below.
 */

/** What the access screens sent, for the tests to check (one test at a time per worker). */
export const accessRequests: { method: string; path: string; body: unknown; query: string }[] = [];

const state = { rich: false };

/** Serves the access fixtures for roles, the catalog, members and approval rules (off by default). */
export function useAccessFixtures(on: boolean): void {
  state.rich = on;
  accessRequests.length = 0;
  security = { idleTimeoutMinutes: 30 };
  approvalSettings = { creatorApprovalLimit: 50000 };
}

const OWNER_ID = '0193a000-0000-7000-8000-0000000000a1';

// ---- The catalog: screens, owner-only screens, sensitive permissions, limit kinds ---------------
const actions = (...list: string[]) => list;
export const accessCatalog = {
  resources: [
    { key: 'identity.users', moduleKey: 'identity', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'المستخدمون', nameEn: 'Users', actions: actions('View', 'Create', 'Edit', 'Export'), ownerOnly: false },
    { key: 'identity.roles', moduleKey: 'identity', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'الأدوار والصلاحيات', nameEn: 'Roles and permissions', actions: actions('View', 'Create', 'Edit'), ownerOnly: false },
    { key: 'identity.owners', moduleKey: 'identity', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'أصحاب الحساب', nameEn: 'Account owners', actions: actions('Edit'), ownerOnly: true },
    { key: 'identity.accessReview', moduleKey: 'identity', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'مراجعة الصلاحيات', nameEn: 'Access review', actions: actions('View', 'Export'), ownerOnly: false },
    { key: 'platform.subscription', moduleKey: 'platform', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'الاشتراك والفوترة', nameEn: 'Subscription and billing', actions: actions('View', 'Edit'), ownerOnly: true },
    { key: 'core.approvalRules', moduleKey: 'core', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'قواعد الموافقة', nameEn: 'Approval rules', actions: actions('View', 'Create', 'Edit'), ownerOnly: false },
    { key: 'samples.requests', moduleKey: 'samples', groupAr: 'المبيعات', groupEn: 'Sales', nameAr: 'طلبات العينات', nameEn: 'Sample requests', actions: actions('View', 'Create', 'Edit', 'Approve', 'Post', 'Cancel', 'Print', 'Export'), ownerOnly: false },
    { key: 'samples.fulfilments', moduleKey: 'samples', groupAr: 'المبيعات', groupEn: 'Sales', nameAr: 'صرف العينات', nameEn: 'Sample fulfilments', actions: actions('View', 'Create', 'Post', 'Print'), ownerOnly: false },
    { key: 'org.branches', moduleKey: 'organization', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'الفروع', nameEn: 'Branches', actions: actions('View', 'Create', 'Edit', 'Export'), ownerOnly: false },
  ],
  sensitive: [
    { key: 'sensitive.viewCost', moduleKey: 'identity', nameAr: 'رؤية التكلفة', nameEn: 'View cost', readOnly: true, ownerOnly: false },
    { key: 'sensitive.viewPurchasePrice', moduleKey: 'identity', nameAr: 'رؤية سعر الشراء', nameEn: 'View purchase price', readOnly: true, ownerOnly: false },
    { key: 'sensitive.viewMargin', moduleKey: 'identity', nameAr: 'رؤية هامش الربح', nameEn: 'View margin', readOnly: true, ownerOnly: false },
    { key: 'sensitive.editPrice', moduleKey: 'identity', nameAr: 'تعديل السعر', nameEn: 'Edit price', readOnly: false, ownerOnly: false },
    { key: 'sensitive.discountAboveLimit', moduleKey: 'identity', nameAr: 'خصم فوق النسبة المسموحة', nameEn: "Discount above the role's limit", readOnly: false, ownerOnly: false },
  ],
  limitKinds: ['discount', 'approval', 'cashPayout'],
} satisfies S['PermissionCatalogDto'];

// ---- Roles: owner, manager, predefined with limits and denies, a package role, an external role --
function role(r: Partial<S['RoleDto']> & Pick<S['RoleDto'], 'id' | 'nameAr' | 'nameEn'>): S['RoleDto'] {
  return {
    key: null,
    descriptionAr: null,
    descriptionEn: null,
    isSystem: true,
    grantsAll: false,
    requiresTwoFactor: false,
    maxDiscountPercent: null,
    permissions: [],
    memberCount: 1,
    rowVersion: 'AAAAAAAACAA=',
    denies: [],
    limits: [],
    isAccountOwner: false,
    moduleKey: null,
    isExternal: false,
    requiresTrustedDevice: false,
    warnings: [],
    ...r,
  } satisfies S['RoleDto'];
}

export const accessRoles: S['RoleDto'][] = [
  role({ id: 'r-owner', key: 'account-owner', nameAr: 'صاحب الحساب', nameEn: 'Account Owner', descriptionAr: 'كل شيء ومعه الاشتراك والفوترة', descriptionEn: 'Everything, plus subscription and billing', grantsAll: true, isAccountOwner: true, requiresTwoFactor: true }),
  role({ id: 'r1', key: 'general-manager', nameAr: 'المدير العام', nameEn: 'General Manager', descriptionAr: 'كل الموديولات والتقارير', descriptionEn: 'All modules and reports', grantsAll: true, requiresTwoFactor: true, memberCount: 1 }),
  role({
    id: 'r2',
    key: 'accountant',
    nameAr: 'محاسب',
    nameEn: 'Accountant',
    permissions: ['org.branches.view', 'samples.requests.view', 'samples.requests.post', 'samples.requests.export', 'sensitive.viewCost', 'sensitive.viewPurchasePrice'],
    limits: [{ kind: 'approval', amount: 20000 }],
    memberCount: 2,
  }),
  role({
    id: 'r5',
    key: 'sales-rep',
    nameAr: 'مندوب مبيعات',
    nameEn: 'Sales Rep',
    descriptionAr: 'عروض أسعار وأوامر بيع وتحصيل',
    descriptionEn: 'Quotations, sales orders, collection',
    maxDiscountPercent: 5,
    permissions: ['samples.requests.view', 'samples.requests.create', 'samples.requests.edit', 'samples.requests.print', 'sensitive.editPrice'],
    denies: ['samples.requests.cancel'],
    limits: [{ kind: 'discount', amount: 5 }],
    memberCount: 2,
  }),
  role({
    id: 'r6',
    key: 'cashier',
    nameAr: 'كاشير',
    nameEn: 'Cashier',
    permissions: ['samples.fulfilments.view', 'samples.fulfilments.create', 'samples.fulfilments.post', 'samples.requests.view'],
    denies: ['sensitive.viewCost'],
    limits: [{ kind: 'discount', amount: 2 }, { kind: 'cashPayout', amount: 1000 }],
    requiresTrustedDevice: true,
  }),
  role({ id: 'r-tr', key: 'treasurer', nameAr: 'أمين خزينة', nameEn: 'Treasurer', permissions: ['samples.fulfilments.view', 'samples.fulfilments.post'], limits: [{ kind: 'cashPayout', amount: 25000 }, { kind: 'approval', amount: null }], memberCount: 0 }),
  role({ id: 'r-collector', key: 'installment-collector', nameAr: 'محصّل أقساط', nameEn: 'Installment collector', moduleKey: 'installments', permissions: ['samples.requests.view'], memberCount: 0 }),
  role({ id: 'r-ext', key: 'external-accountant', nameAr: 'محاسب خارجي', nameEn: 'External accountant', isExternal: true, permissions: ['samples.requests.view', 'samples.requests.export'], memberCount: 1 }),
  role({ id: 'r-custom', nameAr: 'مراجع مخزن', nameEn: 'Stock checker', isSystem: false, permissions: ['samples.fulfilments.view', 'samples.fulfilments.print'], memberCount: 0 }),
];

const defaults: Record<string, string[]> = {
  r2: ['org.branches.view', 'samples.requests.view', 'samples.requests.post', 'samples.requests.print', 'samples.requests.export', 'sensitive.viewCost', 'sensitive.viewPurchasePrice'],
  r5: ['samples.requests.view', 'samples.requests.create', 'samples.requests.edit', 'samples.requests.print', 'samples.requests.cancel'],
  r6: ['samples.fulfilments.view', 'samples.fulfilments.create', 'samples.fulfilments.post', 'samples.requests.view'],
};

// ---- Members ---------------------------------------------------------------------------------
const scope = { allBranches: true, branchIds: [], ownCustomersOnly: false };
export const accessMembers: S['MemberDto'][] = [
  { userId: OWNER_ID, displayName: 'Youssef Ghonem', email: 'owner@alnoor.example', phone: '+201001234567', isOwner: true, isActive: true, kind: 'Member', joinedAt: '2026-11-01T08:00:00Z', roleIds: ['r-owner', 'r1'], scope, requiresTrustedDevice: null },
  { userId: 'u2', displayName: 'سارة أحمد', email: 'sara@alnoor.example', phone: null, isOwner: false, isActive: true, kind: 'Member', joinedAt: '2026-11-03T08:00:00Z', roleIds: ['r2', 'r-tr'], scope, requiresTrustedDevice: null },
  { userId: 'u3', displayName: 'Omar Khaled', email: 'omar@alnoor.example', phone: null, isOwner: false, isActive: true, kind: 'Member', joinedAt: '2026-11-05T08:00:00Z', roleIds: ['r5', 'r6'], scope: { allBranches: false, branchIds: ['b2'], ownCustomersOnly: true }, requiresTrustedDevice: null },
];

// ---- Conflict rules and the access review -----------------------------------------------------
export const accessConflictRules: S['ConflictRuleDto'][] = [
  { id: 'c-po', key: 'purchase-order-vs-vendor-payment', permissionA: 'pu.orders.create', permissionB: 'tr.payments.post', nameAr: 'إنشاء أمر الشراء وسداد المورد', nameEn: 'Creating a purchase order and paying the vendor', isActive: true, isSystem: true, isDormant: true, unknownPermissions: ['pu.orders.create', 'tr.payments.post'] },
  { id: 'c-sr', key: null, permissionA: 'samples.requests.create', permissionB: 'samples.fulfilments.post', nameAr: 'طلب العينة وصرفها', nameEn: 'Requesting and issuing samples', isActive: true, isSystem: false, isDormant: false, unknownPermissions: [] },
];

const unlimited = { maxDiscountPercent: null, approvalLimit: null, cashPayoutLimit: null };
const reviewRole = (id: string, inForce = true) => {
  const r = accessRoles.find((x) => x.id === id)!;
  return { id: r.id, key: r.key, nameAr: r.nameAr, nameEn: r.nameEn, inForce, isExternal: r.isExternal } satisfies S['AccessReviewRoleDto'];
};
export const accessReview = {
  generatedAt: '2026-11-22T07:30:00Z',
  rules: accessConflictRules,
  users: [
    {
      userId: OWNER_ID,
      displayName: 'Youssef Ghonem',
      email: 'owner@alnoor.example',
      isActive: true,
      isOwner: true,
      kind: 'Member',
      twoFactorEnabled: true,
      roles: [reviewRole('r-owner'), reviewRole('r1')],
      scope,
      scopeBranches: [],
      permissionCount: 42,
      permissions: ['identity.roles.view', 'identity.users.view', 'platform.subscription.view', 'samples.requests.post', 'sensitive.viewCost', 'sensitive.viewMargin'],
      denied: [],
      sensitivePermissions: ['sensitive.viewCost', 'sensitive.viewMargin'],
      limits: unlimited,
      requiresTrustedDevice: false,
      conflicts: [],
    },
    {
      userId: 'u2',
      displayName: 'سارة أحمد',
      email: 'sara@alnoor.example',
      isActive: true,
      isOwner: false,
      kind: 'Member',
      twoFactorEnabled: false,
      roles: [reviewRole('r2'), reviewRole('r-tr')],
      scope,
      scopeBranches: [],
      permissionCount: 8,
      permissions: ['org.branches.view', 'samples.fulfilments.post', 'samples.fulfilments.view', 'samples.requests.export', 'samples.requests.post', 'samples.requests.view', 'sensitive.viewCost', 'sensitive.viewPurchasePrice'],
      denied: [],
      sensitivePermissions: ['sensitive.viewCost', 'sensitive.viewPurchasePrice'],
      limits: { maxDiscountPercent: null, approvalLimit: null, cashPayoutLimit: 25000 },
      requiresTrustedDevice: false,
      conflicts: [],
    },
    {
      userId: 'u3',
      displayName: 'Omar Khaled',
      email: 'omar@alnoor.example',
      isActive: true,
      isOwner: false,
      kind: 'Member',
      twoFactorEnabled: true,
      roles: [reviewRole('r5'), reviewRole('r6')],
      scope: { allBranches: false, branchIds: ['b2'], ownCustomersOnly: true },
      scopeBranches: ['ALX-01'],
      permissionCount: 8,
      permissions: ['samples.fulfilments.create', 'samples.fulfilments.post', 'samples.fulfilments.view', 'samples.requests.create', 'samples.requests.edit', 'samples.requests.print', 'samples.requests.view', 'sensitive.editPrice'],
      denied: ['samples.requests.cancel', 'sensitive.viewCost'],
      sensitivePermissions: ['sensitive.editPrice'],
      limits: { maxDiscountPercent: 5, approvalLimit: null, cashPayoutLimit: 1000 },
      requiresTrustedDevice: true,
      conflicts: [{ ruleId: 'c-sr', nameAr: 'طلب العينة وصرفها', nameEn: 'Requesting and issuing samples', permissionA: 'samples.requests.create', permissionB: 'samples.fulfilments.post' }],
    },
    {
      userId: 'u6',
      displayName: 'Mona Fathy',
      email: 'mona@audit.example',
      isActive: true,
      isOwner: false,
      kind: 'External',
      twoFactorEnabled: true,
      roles: [reviewRole('r-ext'), reviewRole('r-collector', false)],
      scope,
      scopeBranches: [],
      permissionCount: 2,
      permissions: ['samples.requests.export', 'samples.requests.view'],
      denied: [],
      sensitivePermissions: [],
      limits: unlimited,
      requiresTrustedDevice: false,
      conflicts: [],
    },
  ],
} satisfies S['AccessReviewDto'];

// ---- Approvals: settings, delegations, a seeded rule escalating to a role ----------------------
let approvalSettings: S['ApprovalSettingsDto'] = { creatorApprovalLimit: 50000 };

const delegations: S['DelegationDto'][] = [
  { id: 'd1', fromUserId: OWNER_ID, fromUserName: 'Youssef Ghonem', toUserId: 'u2', toUserName: 'سارة أحمد', startsAt: '2026-11-20T06:00:00Z', endsAt: '2026-11-30T21:59:00Z', documentTypeKey: null, reason: 'إجازة سنوية', revokedAt: null, isActive: true },
  { id: 'd2', fromUserId: 'u3', fromUserName: 'Omar Khaled', toUserId: OWNER_ID, toUserName: 'Youssef Ghonem', startsAt: '2026-12-01T06:00:00Z', endsAt: '2026-12-03T21:59:00Z', documentTypeKey: 'samples.request', reason: 'Business trip', revokedAt: null, isActive: false },
  { id: 'd3', fromUserId: OWNER_ID, fromUserName: 'Youssef Ghonem', toUserId: 'u3', toUserName: 'Omar Khaled', startsAt: '2026-11-01T06:00:00Z', endsAt: '2026-11-05T21:59:00Z', documentTypeKey: null, reason: null, revokedAt: '2026-11-03T10:00:00Z', isActive: false },
];

export const seededRule = {
  id: 'ar-seeded',
  documentTypeKey: 'samples.request',
  nameAr: 'خصم فوق حد الدور',
  nameEn: "Discount above the role's limit",
  priority: 12,
  isActive: true,
  companyId: null,
  branchId: null,
  allowSelfApproval: false,
  conditions: [{ fact: 'discountAboveLimit', operator: 'GreaterThan', value: 0 }],
  steps: [{ order: 1, approverUserId: null, approverRoleId: 'r5', escalateAfterHours: 24, escalateToUserId: null, escalateToRoleId: 'r1' }],
  rowVersion: 'AAAAAAAACD0=',
  seedKey: 'samples.request:discountAboveLimit',
} satisfies S['ApprovalRuleDto'];

// ---- Sessions: idle sign-out and trusted devices -----------------------------------------------
let security: S['SecuritySettingsDto'] = { idleTimeoutMinutes: 30 };
const devices: S['TrustedDeviceDto'][] = [
  { id: 'dev1', branchId: 'b1', name: 'كاشير 1 — الفرع الرئيسي', registeredAt: '2026-11-10T08:00:00Z', registeredBy: OWNER_ID, lastUsedAt: '2026-11-22T06:45:00Z', revokedAt: null, isActive: true },
  { id: 'dev2', branchId: 'b2', name: 'Tablet — Alexandria', registeredAt: '2026-11-12T08:00:00Z', registeredBy: OWNER_ID, lastUsedAt: null, revokedAt: null, isActive: true },
  { id: 'dev3', branchId: 'b1', name: 'Old counter PC', registeredAt: '2026-10-01T08:00:00Z', registeredBy: OWNER_ID, lastUsedAt: '2026-10-30T12:00:00Z', revokedAt: '2026-11-01T09:00:00Z', isActive: false },
];

// ---- The platform team -----------------------------------------------------------------------
const staff: S['PlatformStaffDto'][] = [
  { id: OWNER_ID, displayName: 'Youssef Ghonem', email: 'owner@alnoor.example', roles: ['admin'], twoFactorEnabled: true, isActive: true, lastLoginAt: '2026-11-22T07:00:00Z' },
  { id: 's2', displayName: 'Hala Mostafa', email: 'hala@makhazin.app', roles: ['support'], twoFactorEnabled: true, isActive: true, lastLoginAt: '2026-11-21T15:20:00Z' },
  { id: 's3', displayName: 'Karim Adel', email: 'karim@makhazin.app', roles: ['billing', 'partners'], twoFactorEnabled: false, isActive: true, lastLoginAt: null },
];

export const accessMock: ModuleMock = {
  module: 'identity',
  permissions: [
    'identity.accessReview.view',
    'identity.accessReview.export',
    'identity.security.view',
    'identity.security.edit',
    'identity.devices.view',
    'identity.devices.create',
    'identity.devices.edit',
    'identity.users.edit',
    'core.approvalRules.view',
    'core.approvalRules.create',
    'core.approvalRules.edit',
    'core.audit.view',
  ],
  async handler(route, { method, path, url, body }) {
    const record = () => accessRequests.push({ method, path, body, query: url.search });
    const key = `${method} ${path}`;

    // Endpoints only the access screens call: always answered.
    switch (key) {
      case 'GET /api/access/conflict-rules':
        return ok(route, accessConflictRules);
      case 'POST /api/access/conflict-rules':
        record();
        return ok(route, { ...(body as object), id: 'c-new', key: null, isSystem: false, isDormant: false, unknownPermissions: [] } as S['ConflictRuleDto']);
      case 'GET /api/access/review':
        return ok(route, accessReview);
      case 'GET /api/access/review/export':
        record();
        return route
          .fulfill({ status: 200, contentType: 'application/pdf', headers: { 'Content-Disposition': 'attachment; filename="access-review.pdf"' }, body: '%PDF-1.4' })
          .then(() => true);
      case 'GET /api/access/settings':
        return ok(route, security);
      case 'PUT /api/access/settings':
        record();
        security = body as S['SecuritySettingsDto'];
        return ok(route, security);
      case 'GET /api/devices':
        return ok(route, devices);
      case 'POST /api/devices': {
        record();
        const request = body as S['IdentityRegisterDeviceRequest'];
        const device: S['TrustedDeviceDto'] = { id: 'dev-new', branchId: request.branchId, name: request.name, registeredAt: '2026-11-22T07:30:00Z', registeredBy: OWNER_ID, lastUsedAt: null, revokedAt: null, isActive: true };
        return ok(route, { device, deviceKey: 'k3Y-0nce-8f2c-41aa' } satisfies S['IdentityRegisteredDeviceDto']);
      }
      case 'GET /api/approval-settings':
        return ok(route, approvalSettings);
      case 'PUT /api/approval-settings':
        record();
        approvalSettings = body as S['ApprovalSettingsDto'];
        return ok(route, approvalSettings);
      case 'GET /api/approvals/delegations':
        return ok(route, url.searchParams.get('all') ? delegations : delegations.filter((d) => d.fromUserId === OWNER_ID || d.toUserId === OWNER_ID));
      case 'POST /api/approvals/delegations': {
        record();
        const request = body as S['CreateDelegationRequest'];
        return ok(route, {
          id: 'd-new',
          fromUserId: request.fromUserId ?? OWNER_ID,
          fromUserName: 'Youssef Ghonem',
          toUserId: request.toUserId,
          toUserName: 'سارة أحمد',
          startsAt: request.startsAt ?? '2026-11-22T07:30:00Z',
          endsAt: request.endsAt,
          documentTypeKey: request.documentTypeKey ?? null,
          reason: request.reason ?? null,
          revokedAt: null,
          isActive: true,
        } satisfies S['DelegationDto']);
      }
      case 'GET /api/platform/staff':
        return ok(route, staff);
      case 'POST /api/platform/staff': {
        record();
        const request = body as S['CreateStaffRequest'];
        return ok(route, {
          staff: { id: 's-new', displayName: request.displayName, email: request.email, roles: request.roles, twoFactorEnabled: false, isActive: true, lastLoginAt: null },
          temporaryPassword: 'Tmp-7Hq2-Wx9p',
        } satisfies S['CreatedStaffDto']);
      }
    }

    const revoke = path.match(/^\/api\/(devices|approvals\/delegations)\/([\w-]+)\/revoke$/);
    if (method === 'POST' && revoke) {
      record();
      return noContent(route);
    }
    const rule = path.match(/^\/api\/access\/conflict-rules\/([\w-]+)$/);
    if (rule && method === 'PUT') {
      record();
      const current = accessConflictRules.find((r) => r.id === rule[1])!;
      return ok(route, { ...current, ...(body as object) });
    }
    if (rule && method === 'DELETE') {
      record();
      return accessConflictRules.find((r) => r.id === rule[1])?.isSystem ? fail(route, 409, 'SYSTEM_RULE') : noContent(route);
    }
    const staffRoles = path.match(/^\/api\/platform\/staff\/([\w-]+)\/roles$/);
    if (staffRoles && method === 'PUT') {
      record();
      const current = staff.find((s) => s.id === staffRoles[1])!;
      return ok(route, { ...current, roles: (body as S['SetStaffRolesRequest']).roles });
    }
    if (!state.rich) return false;

    const roleDefaults = path.match(/^\/api\/roles\/([\w-]+)\/defaults$/);
    if (roleDefaults && method === 'GET') {
      const list = defaults[roleDefaults[1]];
      const allows = accessRoles.find((r) => r.id === roleDefaults[1])?.permissions ?? [];
      return ok(route, {
        roleId: roleDefaults[1],
        key: null,
        isPredefined: !!list,
        permissions: list ?? [],
        missing: (list ?? []).filter((k) => !allows.includes(k)),
        extra: allows.filter((k) => !(list ?? []).includes(k)),
      } satisfies S['RoleDefaultsDto']);
    }

    // The richer roles, catalog, members and rules: only while a test turns them on.
    switch (key) {
      case 'GET /api/permissions/catalog':
        return ok(route, accessCatalog);
      case 'GET /api/roles':
        return ok(route, accessRoles);
      case 'GET /api/approval-rules':
        return ok(route, [seededRule]);
      case 'GET /api/approval-rules/ar-seeded':
        return ok(route, seededRule);
      case 'PUT /api/approval-rules/ar-seeded':
        record();
        return ok(route, { ...seededRule, ...(body as object), rowVersion: 'AAAAAAAACD1=' });
    }
    const roleId = path.match(/^\/api\/roles\/([\w-]+)$/);
    if (roleId && method === 'GET') {
      const found = accessRoles.find((r) => r.id === roleId[1]);
      return found ? ok(route, found) : fail(route, 404, 'NOT_FOUND');
    }
    if (roleId && method === 'PUT') {
      record();
      const found = accessRoles.find((r) => r.id === roleId[1])!;
      const request = body as S['SaveRoleRequest'];
      return ok(route, {
        ...found,
        ...request,
        denies: request.denies ?? [],
        limits: request.limits ?? [],
        rowVersion: 'AAAAAAAACAB=',
        warnings: (request.permissions ?? []).includes('samples.fulfilments.post') && (request.permissions ?? []).includes('samples.requests.create') ? [{ ruleId: 'c-sr', nameAr: 'طلب العينة وصرفها', nameEn: 'Requesting and issuing samples', permissionA: 'samples.requests.create', permissionB: 'samples.fulfilments.post' }] : [],
      } as S['RoleDto']);
    }
    const copy = path.match(/^\/api\/roles\/([\w-]+)\/copy$/);
    if (copy && method === 'POST') {
      record();
      const found = accessRoles.find((r) => r.id === copy[1])!;
      return ok(route, { ...found, ...(body as object), id: 'r-copy', key: null, isSystem: false, memberCount: 0 });
    }
    const reset = path.match(/^\/api\/roles\/([\w-]+)\/reset-defaults$/);
    if (reset && method === 'POST') {
      record();
      const found = accessRoles.find((r) => r.id === reset[1])!;
      return ok(route, { ...found, permissions: defaults[reset[1]] ?? found.permissions, denies: [] });
    }
    const member = path.match(/^\/api\/users\/([\w-]+)$/);
    if (member && method === 'GET' && member[1] !== 'lookup' && member[1] !== 'invitations') {
      const found = accessMembers.find((m) => m.userId === member[1]);
      return found ? ok(route, found) : fail(route, 404, 'NOT_FOUND');
    }
    const memberRoles = path.match(/^\/api\/users\/([\w-]+)\/roles$/);
    if (memberRoles && method === 'PUT') {
      record();
      const roleIds = (body as S['SetRolesRequest']).roleIds;
      const warnings = roleIds.includes('r5') && roleIds.includes('r6') ? [{ ruleId: 'c-sr', nameAr: 'طلب العينة وصرفها', nameEn: 'Requesting and issuing samples', permissionA: 'samples.requests.create', permissionB: 'samples.fulfilments.post' }] : [];
      return ok(route, { userId: memberRoles[1], roleIds, warnings } satisfies S['UserRolesResult']);
    }
    const device = path.match(/^\/api\/users\/([\w-]+)\/device-restriction$/);
    if (device && method === 'PUT') {
      record();
      const found = accessMembers.find((m) => m.userId === device[1])!;
      return ok(route, { ...found, requiresTrustedDevice: (body as S['DeviceRestrictionRequest']).required });
    }
    return false;
  },
};
