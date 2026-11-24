import type { Page, Route } from '@playwright/test';
import { EXTRA_MOCKS, MODULE_MOCKS } from './mocks';

/**
 * A deterministic stand-in for the Makhazin API (shapes from openapi/v1.json), used by the
 * Playwright tests through page.route. Every list is fixed, so screenshots never drift.
 */
export const TENANT_ID = '0193a000-0000-7000-8000-000000000001';
const now = '2026-11-22T09:30:00Z';

export const tokens = (n = 1) => ({
  accessToken: `test-access-${n}`,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  refreshToken: `test-refresh-${n}`,
  refreshTokenExpiresAt: '2099-01-01T00:00:00Z',
  tenantId: TENANT_ID,
});

const catalogResources = [
  { key: 'identity.users', moduleKey: 'identity', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'المستخدمون', nameEn: 'Users', actions: ['view', 'create', 'edit', 'export'] },
  { key: 'identity.roles', moduleKey: 'identity', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'الأدوار والصلاحيات', nameEn: 'Roles and permissions', actions: ['view', 'create', 'edit'] },
  { key: 'org.companies', moduleKey: 'organization', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'الشركات', nameEn: 'Companies', actions: ['view', 'create', 'edit', 'export'] },
  { key: 'org.branches', moduleKey: 'organization', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'الفروع', nameEn: 'Branches', actions: ['view', 'create', 'edit', 'export'] },
  { key: 'platform.subscription', moduleKey: 'platform', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'الاشتراك', nameEn: 'Subscription', actions: ['view'] },
  { key: 'core.numberSeries', moduleKey: 'core', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'تسلسل الأرقام', nameEn: 'Number series', actions: ['view', 'create', 'edit'] },
  { key: 'core.approvalRules', moduleKey: 'core', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'قواعد الموافقة', nameEn: 'Approval rules', actions: ['view', 'create', 'edit'] },
  { key: 'core.attachments', moduleKey: 'core', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'المرفقات', nameEn: 'Attachments', actions: ['edit'] },
  { key: 'core.audit', moduleKey: 'core', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'سجل التدقيق', nameEn: 'Audit log', actions: ['view', 'export'] },
  { key: 'workspace.printTemplates', moduleKey: 'workspace', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'قوالب الطباعة', nameEn: 'Print templates', actions: ['view', 'create', 'edit'] },
  { key: 'workspace.customFields', moduleKey: 'workspace', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'الحقول المخصصة', nameEn: 'Custom fields', actions: ['view', 'create', 'edit'] },
  { key: 'workspace.terminology', moduleKey: 'workspace', groupAr: 'الإعدادات', groupEn: 'Settings', nameAr: 'المصطلحات', nameEn: 'Terminology', actions: ['view', 'edit'] },
  { key: 'samples.requests', moduleKey: 'samples', groupAr: 'العينات', groupEn: 'Samples', nameAr: 'طلبات العينات', nameEn: 'Sample requests', actions: ['view', 'create', 'edit', 'approve', 'post', 'cancel', 'print', 'export'] },
  { key: 'samples.fulfilments', moduleKey: 'samples', groupAr: 'العينات', groupEn: 'Samples', nameAr: 'صرف العينات', nameEn: 'Sample fulfilments', actions: ['view', 'create', 'edit', 'approve', 'post', 'cancel', 'print', 'export'] },
  { key: 'sales.invoices', moduleKey: 'samples', groupAr: 'المبيعات', groupEn: 'Sales', nameAr: 'فواتير المبيعات', nameEn: 'Sales invoices', actions: ['view', 'create', 'edit', 'approve', 'post', 'cancel', 'print', 'export'] },
  { key: 'sales.orders', moduleKey: 'samples', groupAr: 'المبيعات', groupEn: 'Sales', nameAr: 'أوامر البيع', nameEn: 'Sales orders', actions: ['view', 'create', 'edit', 'approve', 'cancel', 'print', 'export'] },
];
const sensitive = [
  { key: 'sensitive.viewCost', moduleKey: 'identity', nameAr: 'رؤية التكلفة', nameEn: 'View cost' },
  { key: 'sensitive.editPrice', moduleKey: 'identity', nameAr: 'تعديل السعر', nameEn: 'Edit price' },
  { key: 'sensitive.discountAboveLimit', moduleKey: 'identity', nameAr: 'خصم فوق النسبة المسموحة', nameEn: "Discount above the role's limit" },
  { key: 'sensitive.sellNegativeStock', moduleKey: 'identity', nameAr: 'البيع بالسالب', nameEn: 'Sell into negative stock' },
  { key: 'sensitive.exceedCreditLimit', moduleKey: 'identity', nameAr: 'تجاوز حد الائتمان', nameEn: 'Exceed credit limit' },
  { key: 'sensitive.postClosedPeriod', moduleKey: 'identity', nameAr: 'الترحيل في فترة مقفولة', nameEn: 'Post into a closed period' },
];
const allKeys = [...catalogResources.flatMap((r) => r.actions.map((a) => `${r.key}.${a}`)), ...sensitive.map((s) => s.key)];

export const me = {
  user: {
    id: '0193a000-0000-7000-8000-0000000000a1',
    displayName: 'Youssef Ghonem',
    email: 'owner@alnoor.example',
    phone: '+201001234567',
    locale: 'ar',
    themeMode: 'System',
    digitStyle: 'Western',
    twoFactorEnabled: true,
    mustChangePassword: false,
    isPlatformAdmin: false,
  },
  tenant: { id: TENANT_ID, slug: 'al-noor', name: 'Al Noor Trading', country: 'EG', status: 'Active', isOwner: true },
  tenants: [{ id: TENANT_ID, slug: 'al-noor', name: 'Al Noor Trading', country: 'EG', status: 'Active', isOwner: true }],
  roles: [{ id: 'r1', key: 'owner', nameAr: 'المالك', nameEn: 'Owner' }],
  permissions: allKeys,
  modules: ['core', 'identity', 'organization', 'platform', 'samples', 'workspace'],
  scope: { allBranches: true, branchIds: [], ownCustomersOnly: false },
  isSupport: false,
};

const companies = [
  { id: 'c1', code: 'ALNOOR', nameAr: 'شركة النور للتجارة', nameEn: 'Al Noor Trading', taxNumber: '312-456-789', commercialRegistration: '12345', country: 'EG', baseCurrency: 'EGP', fiscalYearStartMonth: 1, timeZone: 'Africa/Cairo', phone: '0225551234', email: 'info@alnoor.example', address: null, hasLogo: false, isActive: true, rowVersion: 'AAAAAAAAB9E=' },
  { id: 'c2', code: 'NOOR-KSA', nameAr: 'النور السعودية', nameEn: 'Al Noor KSA', taxNumber: '300123456700003', commercialRegistration: null, country: 'SA', baseCurrency: 'SAR', fiscalYearStartMonth: 1, timeZone: 'Asia/Riyadh', phone: null, email: null, address: null, hasLogo: false, isActive: true, rowVersion: 'AAAAAAAAB9I=' },
];

const branches = [
  { id: 'b1', companyId: 'c1', code: 'CAI-01', nameAr: 'الفرع الرئيسي', nameEn: 'Main branch', address: null, city: 'القاهرة', region: null, postalCode: null, phone: '0225551234', taxRegistrationNumber: null, activityCode: null, isActive: true, rowVersion: 'AAAAAAAAB9M=' },
  { id: 'b2', companyId: 'c1', code: 'ALX-01', nameAr: 'فرع الإسكندرية', nameEn: 'Alexandria', address: null, city: 'الإسكندرية', region: null, postalCode: null, phone: null, taxRegistrationNumber: null, activityCode: null, isActive: true, rowVersion: 'AAAAAAAAB9Q=' },
  { id: 'b3', companyId: 'c2', code: 'RUH-01', nameAr: 'فرع الرياض', nameEn: 'Riyadh', address: null, city: 'الرياض', region: null, postalCode: null, phone: null, taxRegistrationNumber: null, activityCode: null, isActive: true, rowVersion: 'AAAAAAAAB9U=' },
];

const roles = [
  { id: 'r1', key: 'general-manager', nameAr: 'المدير العام', nameEn: 'General Manager', descriptionAr: 'كل الصلاحيات', descriptionEn: 'Everything', isSystem: true, grantsAll: true, requiresTwoFactor: true, maxDiscountPercent: null, permissions: [], memberCount: 1, rowVersion: 'AAAAAAAACAE=' },
  { id: 'r2', key: 'accountant', nameAr: 'المحاسب', nameEn: 'Accountant', descriptionAr: 'الحسابات والتقارير', descriptionEn: 'Accounts and reports', isSystem: true, grantsAll: false, requiresTwoFactor: false, maxDiscountPercent: null, permissions: ['org.companies.view', 'org.branches.view', 'sensitive.viewCost', 'sales.invoices.view', 'sales.invoices.post', 'sales.invoices.print', 'sales.invoices.export'], memberCount: 1, rowVersion: 'AAAAAAAACAI=' },
  { id: 'r3', key: 'storekeeper', nameAr: 'أمين المخزن', nameEn: 'Storekeeper', descriptionAr: null, descriptionEn: null, isSystem: true, grantsAll: false, requiresTwoFactor: false, maxDiscountPercent: null, permissions: ['org.branches.view'], memberCount: 1, rowVersion: 'AAAAAAAACAM=' },
  { id: 'r4', key: 'purchasing-officer', nameAr: 'مسؤول المشتريات', nameEn: 'Purchasing Officer', descriptionAr: null, descriptionEn: null, isSystem: true, grantsAll: false, requiresTwoFactor: false, maxDiscountPercent: null, permissions: [], memberCount: 0, rowVersion: 'AAAAAAAACAQ=' },
  { id: 'r5', key: 'sales-rep', nameAr: 'مندوب المبيعات', nameEn: 'Sales Rep', descriptionAr: 'عملاؤه فقط', descriptionEn: 'Own customers only', isSystem: true, grantsAll: false, requiresTwoFactor: false, maxDiscountPercent: 5, permissions: ['sales.invoices.view', 'sales.invoices.create', 'sales.invoices.edit', 'sales.orders.view', 'sales.orders.create'], memberCount: 2, rowVersion: 'AAAAAAAACAU=' },
  { id: 'r6', key: 'cashier', nameAr: 'الكاشير', nameEn: 'Cashier', descriptionAr: null, descriptionEn: null, isSystem: true, grantsAll: false, requiresTwoFactor: false, maxDiscountPercent: 2, permissions: ['sales.invoices.view', 'sales.invoices.create', 'sales.invoices.print'], memberCount: 1, rowVersion: 'AAAAAAAACAY=' },
];

const scope = { allBranches: true, branchIds: [], ownCustomersOnly: false };
const members = [
  { userId: me.user.id, displayName: 'Youssef Ghonem', email: 'owner@alnoor.example', phone: '+201001234567', isOwner: true, isActive: true, kind: 'Member', joinedAt: '2026-11-01T08:00:00Z', roleIds: ['r1'], scope },
  { userId: 'u2', displayName: 'سارة أحمد', email: 'sara@alnoor.example', phone: null, isOwner: false, isActive: true, kind: 'Member', joinedAt: '2026-11-03T08:00:00Z', roleIds: ['r2'], scope },
  { userId: 'u3', displayName: 'Omar Khaled', email: 'omar@alnoor.example', phone: null, isOwner: false, isActive: true, kind: 'Member', joinedAt: '2026-11-05T08:00:00Z', roleIds: ['r5'], scope: { allBranches: false, branchIds: ['b2'], ownCustomersOnly: true } },
  { userId: 'u4', displayName: 'محمود علي', email: 'mahmoud@alnoor.example', phone: null, isOwner: false, isActive: true, kind: 'Member', joinedAt: '2026-11-07T08:00:00Z', roleIds: ['r3'], scope },
  { userId: 'u5', displayName: 'Nour Hassan', email: 'nour@alnoor.example', phone: null, isOwner: false, isActive: false, kind: 'Member', joinedAt: '2026-11-08T08:00:00Z', roleIds: ['r6'], scope },
  { userId: 'u6', displayName: 'Mona Fathy', email: 'mona@audit.example', phone: null, isOwner: false, isActive: true, kind: 'ExternalAccountant', joinedAt: '2026-11-10T08:00:00Z', roleIds: ['r2'], scope },
];

const invitations = [
  { id: 'i1', email: 'karim@alnoor.example', displayName: 'Karim', roleIds: ['r5'], allBranches: true, branchIds: [], ownCustomersOnly: true, createdAt: '2026-11-20T08:00:00Z', expiresAt: '2026-11-27T08:00:00Z', invitedByName: 'Youssef Ghonem' },
];

export interface MockOptions {
  /** Credentials the login endpoint accepts. */
  password?: string;
  /** What a correct login answers. */
  loginStatus?: 'Ok' | 'TwoFactorRequired' | 'TwoFactorSetupRequired';
  /** Responses that stay pending (to show skeletons). */
  hang?: RegExp;
  /** The preferences saved on the profile (they win over the device at sign-in). */
  profile?: { locale?: 'ar' | 'en'; themeMode?: 'System' | 'Light' | 'Dark' };
  /**
   * Stage 2 modules turned on for the tenant (`['sales', 'inventory']`): they join `me.modules` and their
   * mock's permissions (e2e/mocks/<module>.ts) are granted. Off by default, so the Stage 1 screenshots
   * never change when a module adds menu entries.
   */
  modules?: string[];
  /** More permissions to grant (another sensitive permission…). */
  grant?: string[];
  /** Permissions to take away (a user without `sensitive.viewCost`…). */
  revoke?: string[];
}

/** The signed-in user's `/api/me` for these options. */
export function meFor(options: MockOptions) {
  const modules = options.modules ?? [];
  const granted = MODULE_MOCKS.filter((m) => modules.includes(m.module)).flatMap((m) => m.permissions);
  const permissions = [...new Set([...me.permissions, ...granted, ...(options.grant ?? [])])].filter((p) => !options.revoke?.includes(p));
  return { ...me, user: { ...me.user, ...options.profile }, modules: [...new Set([...me.modules, ...modules])], permissions };
}

export function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: status >= 400 ? 'application/problem+json' : 'application/json', body: JSON.stringify(body) });
}

export function problem(route: Route, status: number, code: string, extra: Record<string, unknown> = {}) {
  return json(route, { status, title: code, code, ...extra }, status);
}

/** Answers every /api call the screens make. Unknown calls fail loudly with 501. */
export async function mockApi(page: Page, options: MockOptions = {}): Promise<{ calls: string[] }> {
  const calls: string[] = [];
  const password = options.password ?? 'Passw0rd!23';
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    calls.push(`${method} ${path}`);
    if (options.hang?.test(path)) {
      return; // never answered
    }
    let body: Record<string, unknown> | null = null;
    try {
      body = request.postDataJSON?.() as Record<string, unknown> | null;
    } catch {
      body = null; // multipart uploads
    }
    // Areas with their own fixtures (e2e/mocks/*): the first that answers wins.
    for (const mock of EXTRA_MOCKS) {
      if (await mock(route, { method, path, url, body })) return;
    }

    switch (`${method} ${path}`) {
      case 'POST /api/auth/refresh':
        return body?.['refreshToken'] ? json(route, tokens(2)) : problem(route, 401, 'INVALID_REFRESH_TOKEN');
      case 'POST /api/auth/login':
        if (body?.['password'] !== password) return problem(route, 401, 'INVALID_CREDENTIALS');
        if (options.loginStatus === 'TwoFactorRequired') {
          return json(route, { status: 'TwoFactorRequired', challenge: 'challenge-1', methods: ['authenticator', 'email', 'recovery'] });
        }
        if (options.loginStatus === 'TwoFactorSetupRequired') {
          return json(route, { status: 'TwoFactorSetupRequired', challenge: 'setup-1', methods: [] });
        }
        return json(route, { status: 'Ok', tokens: tokens(1) });
      case 'POST /api/auth/2fa/verify':
        return body?.['code'] === '123456' ? json(route, { status: 'Ok', tokens: tokens(1) }) : problem(route, 400, 'INVALID_CODE');
      case 'POST /api/auth/2fa/email-code':
        return route.fulfill({ status: 204 });
      case 'POST /api/auth/logout':
        return route.fulfill({ status: 204 });
      case 'GET /api/me':
        return json(route, meFor(options));
      case 'PUT /api/me/preferences':
        return route.fulfill({ status: 204 });
      case 'GET /api/companies':
        return json(route, companies);
      case 'GET /api/branches':
        return json(route, url.searchParams.get('companyId') ? branches.filter((b) => b.companyId === url.searchParams.get('companyId')) : branches);
      case 'GET /api/users':
        return json(route, members);
      case 'GET /api/users/invitations':
        return json(route, invitations);
      case 'GET /api/roles':
        return json(route, roles);
      case 'GET /api/permissions/catalog':
        return json(route, { resources: catalogResources, sensitive });
      case 'GET /api/signup/plans':
        return json(route, [{ key: 'standard', nameAr: 'الباقة القياسية', nameEn: 'Standard', descriptionAr: null, descriptionEn: null, maxUsers: 10, trialDays: 14, modules: [] }]);
    }
    const role = path.match(/^\/api\/roles\/(\w+)$/);
    if (method === 'GET' && role) {
      const found = roles.find((r) => r.id === role[1]);
      return found ? json(route, found) : problem(route, 404, 'NOT_FOUND');
    }
    return problem(route, 501, 'NOT_MOCKED', { path, now });
  });
  return { calls };
}
