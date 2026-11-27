import { expect, moduleShot, screenshotOptions, settle, test, type Page } from './fixtures';

/**
 * Tax (P8) in the browser, with the API mocked (e2e/mocks/tax.ts and the shared lookups).
 * Screenshots of the module's main screens go to e2e/baselines/<platform>/<project>/tax/ through
 * `moduleShot('tax', '<screen>')` (from ./fixtures), so no two modules can write the same file.
 */
const TITLE = { ar: 'الضرائب', en: 'Taxes' };
const once = (combo: { density: string; theme: string }) => combo.density !== 'desktop' || combo.theme !== 'light';

async function open(page: Page, url: string, ready: (page: Page) => Promise<void>) {
  await page.goto(url);
  await ready(page);
  await page.evaluate(() => document.querySelectorAll('*').forEach((e) => e.scrollTop && (e.scrollTop = 0)));
  await settle(page);
}

test.describe('tax', () => {
  test('the menu opens the module, whose home shows last month and what needs attention', async ({ page, prepare, combo }) => {
    test.skip(once(combo), 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['tax'] });
    await page.goto('/');
    const entry = page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true });
    await expect(entry).toBeVisible({ timeout: 30_000 });
    await entry.click();
    await expect(page).toHaveURL(/\/tax$/);
    // October's VAT due, and the input VAT account that does not agree with the register.
    await expect(page.locator('mk-ticket-card')).toContainText('123,900', { timeout: 30_000 });
    const attention = page.locator('.card li');
    await expect(attention).toHaveCount(1);
    await attention.getByRole('link').click();
    await expect(page).toHaveURL(/\/tax\/reports\/vat-return$/);
    await expect(page.getByText('1,200.00').first()).toBeVisible({ timeout: 30_000 });
  });

  test('is closed when the module is off for the tenant', async ({ page, prepare, combo }) => {
    test.skip(once(combo), 'Behaviour: once per language');
    await prepare({ signedIn: true });
    await page.goto('/tax');
    await expect(page).toHaveURL(/\/status\/module-disabled$/, { timeout: 30_000 });
    await expect(page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true })).toHaveCount(0);
  });

  test('the ETA credentials are sent once and never shown again', async ({ page, prepare, combo }) => {
    test.skip(once(combo), 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['tax'] });
    await page.goto('/tax/settings/e-receipts');
    await expect(page.getByText('…4f2a')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: combo.locale === 'ar' ? 'استبدال' : 'Replace' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('#eta-client')).toHaveValue('');
    await expect(dialog.locator('#eta-secret')).toHaveValue('');
    await dialog.locator('#eta-client').fill('b9c1e0d2-77aa-4f2a-9e10-2a8c5d1f4f2b');
    await dialog.locator('#eta-secret').fill('s3cr3t-From-The-ETA-portal');
    const request = page.waitForRequest((r) => r.method() === 'PUT' && r.url().includes('/api/tax/e-receipts/credentials?companyId=c1'));
    await dialog.getByRole('button', { name: combo.locale === 'ar' ? 'حفظ' : 'Save' }).click();
    expect((await request).postDataJSON()).toEqual({ clientId: 'b9c1e0d2-77aa-4f2a-9e10-2a8c5d1f4f2b', clientSecret: 's3cr3t-From-The-ETA-portal' });
    await expect(dialog).toHaveCount(0);
    // Nothing on the page holds the secret any more.
    await expect(page.locator('body')).not.toContainText('s3cr3t-From-The-ETA-portal');
    expect(await page.locator('input').evaluateAll((inputs) => inputs.some((i) => (i as HTMLInputElement).value.includes('s3cr3t')))).toBe(false);
  });

  test('readiness links each problem to its fix', async ({ page, prepare, combo }) => {
    test.skip(once(combo), 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['tax'] });
    await page.goto('/tax/readiness');
    const settings = page.locator('section.check').first();
    await expect(settings.locator('li')).toHaveCount(3, { timeout: 30_000 });
    await expect(page.locator('li.branch.off')).toHaveCount(1);
    await settings.getByRole('link').click();
    await expect(page).toHaveURL(/\/tax\/settings$/);
  });

  test('home', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['tax'] });
    await open(page, '/tax', async (p) => {
      await expect(p.locator('mk-ticket-card')).toBeVisible({ timeout: 30_000 });
      await expect(p.locator('.card li')).toHaveCount(1);
    });
    await expect(page).toHaveScreenshot(moduleShot('tax', 'home'), screenshotOptions(page));
  });

  test('tax code', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['tax'] });
    await open(page, '/tax/codes/tx1', async (p) => {
      await expect(p.locator('#code')).toHaveValue('VAT14', { timeout: 30_000 });
    });
    await expect(page).toHaveScreenshot(moduleShot('tax', 'tax-code'), screenshotOptions(page));
  });

  test('VAT return', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['tax'] });
    await open(page, '/tax/reports/vat-return', async (p) => {
      await expect(p.getByText('1,200.00').first()).toBeVisible({ timeout: 30_000 });
    });
    await expect(page).toHaveScreenshot(moduleShot('tax', 'vat-return'), screenshotOptions(page));
  });

  test('e-invoice readiness', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['tax'] });
    await open(page, '/tax/readiness', async (p) => {
      await expect(p.locator('li.branch')).toHaveCount(2, { timeout: 30_000 });
    });
    await expect(page).toHaveScreenshot(moduleShot('tax', 'readiness'), screenshotOptions(page));
  });

  test('e-receipts', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['tax'] });
    await open(page, '/tax/settings/e-receipts', async (p) => {
      await expect(p.getByText('…4f2a')).toBeVisible({ timeout: 30_000 });
    });
    await expect(page).toHaveScreenshot(moduleShot('tax', 'e-receipts'), screenshotOptions(page));
  });
});
