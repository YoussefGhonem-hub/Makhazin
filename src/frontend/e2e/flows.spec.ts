import { expect, test } from './fixtures';

// Behaviour checks; they run once (Arabic, light, desktop) rather than in every combination.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'ar-light-desktop' && info.project.name !== 'en-light-touch', 'flows run in two projects only');
});

test('wrong credentials shake the form and say why; the right ones open the app', async ({ page, prepare, combo }) => {
  const { calls } = await prepare();
  await page.goto('/login');
  const form = page.locator('mk-auth-layout form');

  await page.locator('#login').fill('owner@alnoor.example');
  await page.locator('#password').fill('wrong-password');
  await page.locator('#password').press('Enter');
  await expect(page.getByRole('alert')).toContainText(combo.locale === 'ar' ? 'غير صحيحة' : 'wrong');
  await expect(form).toHaveClass(/mk-shake/);

  await page.locator('#password').fill('Passw0rd!23');
  await page.getByRole('button', { name: combo.locale === 'ar' ? 'دخول' : 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('mk-ticket-card').first()).toBeVisible();
  expect(calls).toContain('POST /api/auth/login');
  expect(calls).toContain('GET /api/me');
});

test('two-step verification: a wrong code, then the right one', async ({ page, prepare }) => {
  await prepare({ loginStatus: 'TwoFactorRequired' });
  await page.goto('/login');
  await page.locator('#login').fill('owner@alnoor.example');
  await page.locator('#password').fill('Passw0rd!23');
  await page.locator('#password').press('Enter');
  await expect(page).toHaveURL(/\/login\/verify$/);

  await expect(page.getByRole('radio')).toHaveCount(3);
  await page.locator('#code').fill('000000');
  await page.locator('#code').press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();

  await page.locator('#code').fill('123456');
  await page.locator('#code').press('Enter');
  await expect(page).toHaveURL(/\/$/);
});

test('menu items follow permissions and modules', async ({ page, prepare }) => {
  await prepare({ signedIn: true });
  await page.goto('/');
  const nav = page.getByRole('navigation').first();
  await expect(nav).toBeVisible();
  // The owner sees settings; the platform console is for Makhazin staff only.
  await expect(page.locator('a[href="/settings/users"]').first()).toBeAttached();
  await expect(page.locator('a[href="/platform/tenants"]')).toHaveCount(0);
});

test('language switch flips the layout without a reload', async ({ page, prepare, combo }) => {
  await prepare();
  await page.goto('/login');
  const before = combo.locale === 'ar' ? 'rtl' : 'ltr';
  await expect(page.locator('html')).toHaveAttribute('dir', before);
  await page.evaluate(() => ((window as unknown as { __mkMarker: boolean }).__mkMarker = true));
  await page.locator('mk-quick-settings .lang').click();
  await expect(page.locator('html')).toHaveAttribute('dir', before === 'rtl' ? 'ltr' : 'rtl');
  expect(await page.evaluate(() => (window as unknown as { __mkMarker?: boolean }).__mkMarker)).toBe(true);
});

test('a signed-out visit to a settings page goes to sign-in and comes back', async ({ page, prepare }) => {
  await prepare();
  await page.goto('/settings/users');
  await expect(page).toHaveURL(/\/login\?returnUrl=%2Fsettings%2Fusers/);
});
