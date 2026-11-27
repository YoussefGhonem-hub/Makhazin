import { expect, moduleShot, settle, test, type Page } from './fixtures';
import type { MockOptions } from './mock-api';
import { accessRequests, useAccessFixtures } from './mocks/access';

/**
 * Access and approvals (ADR 0012) in the browser, with the API mocked (e2e/mocks/access.ts): roles
 * with limits and denies, effective access, duty conflicts, the access review, approval rules with
 * escalation, approval settings, delegations, security, trusted devices and the platform staff.
 * Screenshots go to e2e/baselines/<platform>/<project>/access/; behaviour runs once per language.
 */

const FIRST_LOAD = { timeout: 30_000 };

const T = {
  ar: {
    save: 'حفظ',
    upTo: 'حتى',
    unlimited: 'بلا حد',
    deny: 'المنع',
    denyPrint: 'منع طباعة في طلبات العينات',
    more: 'إجراءات أخرى',
    copy: 'نسخ إلى دور جديد',
    createCopy: 'إنشاء النسخة',
    never: 'أبدًا',
    denied: 'الممنوع',
    deniedBySalesRep: 'يمنعها مندوب مبيعات',
    accountant: 'محاسب',
    newRule: 'قاعدة جديدة',
    create: 'إنشاء',
    exportPdf: 'PDF',
    person: 'شخص',
    newDelegation: 'تفويض الموافقات',
    endNow: 'إنهاء الآن',
    registerDevice: 'تسجيل جهاز',
    trustHere: 'استخدام هذا المتصفح جهازًا معتمدًا',
    addStaff: 'إضافة حساب',
    addAccount: 'إضافة الحساب',
    billing: 'المالية والفوترة',
    preset15: '15 دقيقة',
  },
  en: {
    save: 'Save',
    upTo: 'Up to',
    unlimited: 'Unlimited',
    deny: 'Deny',
    denyPrint: 'Deny Print on Sample requests',
    more: 'More actions',
    copy: 'Copy into a new role',
    createCopy: 'Create the copy',
    never: 'Never',
    denied: 'Denied',
    deniedBySalesRep: 'Denied by Sales Rep',
    accountant: 'Accountant',
    newRule: 'New rule',
    create: 'Create',
    exportPdf: 'PDF',
    person: 'A person',
    newDelegation: 'Delegate approvals',
    endNow: 'End now',
    registerDevice: 'Register a device',
    trustHere: 'Use this browser as the device',
    addStaff: 'Add a staff account',
    addAccount: 'Add the account',
    billing: 'Finance and billing',
    preset15: '15 minutes',
  },
};

test.beforeEach(() => {
  test.setTimeout(90_000);
  useAccessFixtures(true);
});

test.afterEach(() => useAccessFixtures(false));

function behaviourOnly(combo: { density: string; theme: string }): void {
  test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
}

/** A platform administrator who is also in a tenant (the staff console needs the platform role). */
function platformAdmin(combo: { locale: 'ar' | 'en'; theme: string }): MockOptions['profile'] {
  return { locale: combo.locale, themeMode: combo.theme === 'dark' ? 'Dark' : 'Light', isPlatformAdmin: true } as MockOptions['profile'];
}

async function saveBar(page: Page, label: string): Promise<void> {
  await page.locator('mk-save-bar').getByRole('button', { name: label, exact: true }).click();
}

const lastRequest = (method: string, path: string) => [...accessRequests].reverse().find((r) => r.method === method && r.path === path);

test.describe('access screenshots', () => {
  const screens: { name: string; url: string; ready: (page: Page) => Promise<void>; options?: (combo: { locale: 'ar' | 'en'; theme: string }) => MockOptions }[] = [
    { name: 'role-editor', url: '/settings/roles/r5', ready: (page) => expect(page.getByTestId('role-limits')).toBeVisible(FIRST_LOAD) },
    { name: 'effective-access', url: '/settings/users/u3/access', ready: (page) => expect(page.getByTestId('effective-summary')).toBeVisible(FIRST_LOAD) },
    { name: 'access-review', url: '/settings/access-review', ready: (page) => expect(page.getByTestId('review-summary')).toBeVisible(FIRST_LOAD) },
    { name: 'duty-conflicts', url: '/settings/duty-conflicts', ready: (page) => expect(page.getByText('pu.orders.create').or(page.locator('mk-data-grid')).first()).toBeVisible(FIRST_LOAD) },
    { name: 'delegations', url: '/settings/delegations', ready: (page) => expect(page.getByText('سارة أحمد').first()).toBeVisible(FIRST_LOAD) },
    {
      name: 'approval-rule',
      url: '/settings/approval-rules/ar-seeded',
      // The steps with their escalation, rather than the header fields.
      ready: async (page) => {
        await expect(page.getByTestId('rule-seeded')).toBeVisible(FIRST_LOAD);
        await page.locator('li.step').first().scrollIntoViewIfNeeded();
      },
    },
    { name: 'devices', url: '/settings/devices', ready: (page) => expect(page.getByText('Tablet — Alexandria').first()).toBeVisible(FIRST_LOAD) },
    {
      name: 'platform-staff',
      url: '/platform/staff',
      ready: (page) => expect(page.getByText('hala@makhazin.app').first()).toBeVisible(FIRST_LOAD),
      options: (combo) => ({ profile: platformAdmin(combo) }),
    },
  ];

  for (const screen of screens) {
    test(screen.name, async ({ page, prepare, combo }) => {
      await prepare({ signedIn: true, modules: ['identity'], ...(screen.options?.(combo) ?? {}) });
      await page.goto(screen.url);
      await screen.ready(page);
      await settle(page);
      await expect(page).toHaveScreenshot(moduleShot('access', screen.name));
    });
  }
});

test.describe('roles: limits, denies, defaults, copy', () => {
  test('a role saves its limits and explicit denies; a copy starts a new role', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    const t = T[combo.locale];
    await prepare({ signedIn: true, modules: ['identity'] });
    await page.goto('/settings/roles/r5');
    await expect(page.getByTestId('role-limits')).toBeVisible(FIRST_LOAD);

    // Today's defaults: the role misses one of them (Cancel is denied); Reset is offered.
    await expect(page.getByTestId('role-defaults')).toContainText(combo.locale === 'ar' ? 'صلاحية افتراضية واحدة' : '1 of today');

    const limits = page.getByTestId('role-limits').locator('.limit');
    await page.locator('#limit-discount-amount').fill('7.5');
    await limits.nth(1).getByRole('radio', { name: t.unlimited, exact: true }).click();
    await limits.nth(2).getByRole('radio', { name: t.upTo, exact: true }).click();
    await page.locator('#limit-cashPayout-amount').fill('3000');
    await page.locator('#limit-cashPayout-amount').blur();

    // Deny printing sample requests: a deny wins over any allow from another role.
    await page.getByRole('radio', { name: t.deny, exact: true }).click();
    await page.getByRole('button', { name: t.denyPrint }).click();
    await expect(page.getByRole('button', { name: t.denyPrint })).toHaveAttribute('aria-pressed', 'true');

    await saveBar(page, t.save);
    await expect.poll(() => lastRequest('PUT', '/api/roles/r5')).toBeTruthy();
    const body = lastRequest('PUT', '/api/roles/r5')!.body as { limits: unknown[]; denies: string[]; permissions: string[]; maxDiscountPercent: number };
    expect(body.limits).toEqual([
      { kind: 'discount', amount: 7.5 },
      { kind: 'approval', amount: null },
      { kind: 'cashPayout', amount: 3000 },
    ]);
    expect(body.maxDiscountPercent).toBe(7.5);
    expect(body.denies).toEqual(['samples.requests.cancel', 'samples.requests.print']);
    expect(body.permissions).not.toContain('samples.requests.print');

    // Copy into a new custom role.
    await page.getByRole('button', { name: t.more }).click();
    await page.getByRole('menuitem', { name: t.copy }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('#copy-nameEn')).toHaveValue('Copy of Sales Rep');
    await dialog.getByRole('button', { name: t.createCopy }).click();
    await expect(page).toHaveURL(/\/settings\/roles\/r-copy$/);
    expect(lastRequest('POST', '/api/roles/r5/copy')?.body).toEqual({ nameAr: 'نسخة من مندوب مبيعات', nameEn: 'Copy of Sales Rep' });
  });

  test('the Account Owner holds everything and owner-only screens are locked for other roles', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    await prepare({ signedIn: true, modules: ['identity'] });
    await page.goto('/settings/roles/r1');
    await expect(page.locator('mk-permission-matrix')).toBeVisible(FIRST_LOAD);
    // The General Manager: every allow ticked and read-only; the owner-only screens locked.
    const subscription = page.locator('tr.owner-only').first();
    await expect(subscription.locator('mk-icon.lock')).toBeVisible();
    await expect(subscription.locator('mk-checkbox')).toHaveCount(0);
    await page.goto('/settings/roles/r-owner');
    await expect(page.locator('mk-permission-matrix')).toBeVisible(FIRST_LOAD);
    await expect(page.locator('tr.owner-only mk-icon.lock')).toHaveCount(0);
    // No allow/deny switch: denies never reach the Account Owner.
    await expect(page.getByRole('radio', { name: T[combo.locale].deny, exact: true })).toHaveCount(0);
  });
});

test.describe('people: roles, duties, devices, effective access', () => {
  test('saving roles that conflict warns; the device restriction is saved', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    const t = T[combo.locale];
    await prepare({ signedIn: true, modules: ['identity'] });
    await page.goto('/settings/users/u3');
    await expect(page.locator('#r-r2')).toBeAttached(FIRST_LOAD);

    await page.locator('#r-r2').click();
    await page.getByRole('button', { name: combo.locale === 'ar' ? 'حفظ الأدوار' : 'Save roles' }).click();
    await expect(page.getByTestId('member-warnings')).toContainText(combo.locale === 'ar' ? 'طلب العينة وصرفها' : 'Requesting and issuing samples');
    expect((lastRequest('PUT', '/api/users/u3/roles')?.body as { roleIds: string[] }).roleIds.sort()).toEqual(['r2', 'r5', 'r6']);

    const device = page.getByTestId('member-device');
    await device.getByRole('radio', { name: t.never, exact: true }).click();
    await device.getByRole('button', { name: t.save, exact: true }).click();
    await expect.poll(() => lastRequest('PUT', '/api/users/u3/device-restriction')?.body).toEqual({ required: false });
  });

  test('effective access explains each permission by role, with limits and conflicts', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    const t = T[combo.locale];
    await prepare({ signedIn: true, modules: ['identity'] });
    await page.goto('/settings/users/u3/access');
    const summary = page.getByTestId('effective-summary');
    await expect(summary).toBeVisible(FIRST_LOAD);
    await expect(page.getByTestId('effective-conflicts')).toContainText(combo.locale === 'ar' ? 'طلب العينة وصرفها' : 'Requesting and issuing samples');
    // Discount: the most generous of 5% (Sales Rep) and 2% (Cashier).
    await expect(summary).toContainText('5%');

    await page.getByRole('radio', { name: t.denied, exact: true }).click();
    await expect(page.locator('mk-data-grid')).toContainText(t.deniedBySalesRep);
  });
});

test.describe('duties and the access review', () => {
  test('a duty conflict rule is added from two permissions; a built-in rule keeps its permissions', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    const t = T[combo.locale];
    await prepare({ signedIn: true, modules: ['identity'] });
    await page.goto('/settings/duty-conflicts');
    await expect(page.locator('mk-data-grid')).toContainText(combo.locale === 'ar' ? 'إنشاء أمر الشراء وسداد المورد' : 'Creating a purchase order', FIRST_LOAD);

    await page.getByRole('main').getByRole('button', { name: t.newRule, exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#rule-nameAr').fill('تعديل الأسعار والاعتماد');
    await dialog.locator('#rule-nameEn').fill('Editing prices and approving');
    await dialog.locator('#rule-a').click();
    await page.getByRole('option').filter({ hasText: 'sensitive.editPrice' }).click();
    await dialog.locator('#rule-b').click();
    await page.getByRole('option').filter({ hasText: 'samples.requests.approve' }).click();
    await dialog.getByRole('button', { name: t.create, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(lastRequest('POST', '/api/access/conflict-rules')?.body).toEqual({
      nameAr: 'تعديل الأسعار والاعتماد',
      nameEn: 'Editing prices and approving',
      permissionA: 'sensitive.editPrice',
      permissionB: 'samples.requests.approve',
      isActive: true,
    });

    await page.locator('mk-data-grid').getByText(combo.locale === 'ar' ? 'إنشاء أمر الشراء وسداد المورد' : 'Creating a purchase order and paying the vendor').first().click();
    await expect(page.getByRole('dialog').locator('#rule-a')).toBeDisabled();
  });

  test('the access review filters by role, opens a member and exports', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    await prepare({ signedIn: true, modules: ['identity'] });
    await page.goto('/settings/access-review?role=r6');
    const grid = page.locator('mk-data-grid');
    await expect(grid).toContainText('Omar Khaled', FIRST_LOAD);
    await expect(grid).not.toContainText('mona@audit.example');

    await grid.getByText('Omar Khaled').first().click();
    const detail = page.getByTestId('review-detail');
    await expect(detail).toContainText(combo.locale === 'ar' ? 'طلب العينة وصرفها' : 'Requesting and issuing samples');
    await expect(detail.getByRole('link').filter({ hasText: combo.locale === 'ar' ? 'الصلاحيات الفعلية' : 'Effective access' })).toHaveAttribute('href', '/settings/users/u3/access');
    await page.keyboard.press('Escape');

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: T[combo.locale].exportPdf, exact: true }).click();
    await download;
    expect(lastRequest('GET', '/api/access/review/export')?.query).toBe(`?format=pdf&lang=${combo.locale}`);
  });
});

test.describe('approvals: escalation, settings, delegation', () => {
  test('a seeded rule is marked and escalates to a role or a person', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    const t = T[combo.locale];
    await prepare({ signedIn: true, modules: ['identity'] });
    await page.goto('/settings/approval-rules/ar-seeded');
    await expect(page.getByTestId('rule-seeded')).toBeVisible(FIRST_LOAD);
    await expect(page.locator('#escalate-role-0')).toContainText(combo.locale === 'ar' ? 'المدير العام' : 'General Manager');

    await page.getByRole('radiogroup', { name: combo.locale === 'ar' ? 'يُصعَّد إلى' : 'Escalate to' }).getByRole('radio', { name: t.person, exact: true }).click();
    await page.locator('#escalate-0').click();
    await page.getByRole('option').first().click();
    await saveBar(page, t.save);
    await expect.poll(() => lastRequest('PUT', '/api/approval-rules/ar-seeded')).toBeTruthy();
    const step = (lastRequest('PUT', '/api/approval-rules/ar-seeded')!.body as { steps: Record<string, unknown>[] }).steps[0];
    expect(step).toMatchObject({ approverRoleId: 'r5', escalateAfterHours: 24, escalateToRoleId: null });
    expect(step['escalateToUserId']).toBeTruthy();
  });

  test('the creator rule is switched off in the approval settings', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    await prepare({ signedIn: true, modules: ['identity'] });
    await page.goto('/settings/approval-settings');
    await expect(page.locator('#creator-limit')).toBeVisible(FIRST_LOAD);
    await page.locator('#creator-on').click();
    await expect(page.locator('#creator-limit')).toHaveCount(0);
    await saveBar(page, T[combo.locale].save);
    await expect.poll(() => lastRequest('PUT', '/api/approval-settings')?.body).toEqual({ creatorApprovalLimit: null });
  });

  test('approvals are delegated for a period and a delegation is ended early', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    const t = T[combo.locale];
    await prepare({ signedIn: true, modules: ['identity'] });
    await page.goto('/settings/delegations');
    await expect(page.locator('mk-data-grid')).toContainText('إجازة سنوية', FIRST_LOAD);

    await page.getByRole('main').getByRole('button', { name: t.newDelegation, exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#del-to').click();
    await page.getByRole('option').filter({ hasText: 'سارة' }).first().click();
    await dialog.locator('#del-end').fill('2026-12-05');
    await dialog.locator('#del-end').blur();
    await dialog.locator('#del-reason').fill('Annual leave');
    await dialog.locator('mk-submit-button').click();
    await expect(dialog).toHaveCount(0);
    const body = lastRequest('POST', '/api/approvals/delegations')?.body as Record<string, unknown>;
    expect(body).toMatchObject({ toUserId: 'u2', startsAt: null, fromUserId: null, documentTypeKey: null, reason: 'Annual leave' });
    expect(new Date(body['endsAt'] as string).getTime()).toBe(new Date('2026-12-05T23:59:59+02:00').getTime());

    await page.getByRole('button', { name: t.endNow }).first().click();
    await page.getByRole('alertdialog').getByRole('button', { name: t.endNow }).click();
    await expect.poll(() => accessRequests.some((r) => r.method === 'POST' && /\/api\/approvals\/delegations\/[\w-]+\/revoke$/.test(r.path))).toBe(true);
  });
});

test.describe('sessions and the platform team', () => {
  test('the idle sign-out period is saved; a device is registered and trusted here', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    const t = T[combo.locale];
    await prepare({ signedIn: true, modules: ['identity'] });
    await page.goto('/settings/security');
    await expect(page.locator('#idle-minutes')).toBeVisible(FIRST_LOAD);
    await page.getByRole('button', { name: t.preset15, exact: true }).click();
    await saveBar(page, t.save);
    await expect.poll(() => lastRequest('PUT', '/api/access/settings')?.body).toEqual({ idleTimeoutMinutes: 15 });

    await page.goto('/settings/devices');
    await expect(page.locator('mk-data-grid')).toContainText('Tablet — Alexandria', FIRST_LOAD);
    await page.getByRole('main').getByRole('button', { name: t.registerDevice, exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#device-name').fill('Cashier 2');
    await dialog.locator('mk-submit-button').click();
    await expect(page.getByTestId('device-key')).toContainText('k3Y-0nce-8f2c-41aa');
    expect(lastRequest('POST', '/api/devices')?.body).toMatchObject({ name: 'Cashier 2', branchId: 'b1' });
    await page.getByRole('button', { name: t.trustHere }).click();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mk.trustedDevice') ?? 'null')?.key)).toBe('k3Y-0nce-8f2c-41aa');
  });

  test('a staff account is added with a one-time password', async ({ page, prepare, combo }) => {
    behaviourOnly(combo);
    const t = T[combo.locale];
    await prepare({ signedIn: true, profile: platformAdmin(combo) });
    await page.goto('/platform/staff');
    await expect(page.locator('mk-data-grid')).toContainText('hala@makhazin.app', FIRST_LOAD);
    await page.getByRole('main').getByRole('button', { name: t.addStaff, exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#staff-email').fill('nada@makhazin.app');
    await dialog.locator('#staff-name').fill('Nada Samir');
    await dialog.locator('#new-billing').click();
    await dialog.getByRole('button', { name: t.addAccount }).click();
    await expect(page.getByTestId('staff-password')).toContainText('Tmp-7Hq2-Wx9p');
    expect(lastRequest('POST', '/api/platform/staff')?.body).toEqual({ email: 'nada@makhazin.app', displayName: 'Nada Samir', roles: ['support', 'billing'] });
  });
});
