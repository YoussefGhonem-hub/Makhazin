import { expect, moduleShot, screenshotOptions, settle, test, type Page } from './fixtures';

/**
 * Accounting (P5) in the browser, with the API mocked (e2e/mocks/accounting.ts and the shared lookups).
 * Screenshots of the module's main screens go to e2e/baselines/<platform>/<project>/accounting/ through
 * `moduleShot('accounting', '<screen>')` (from ./fixtures), so no two modules can write the same file.
 */
const TITLE = { ar: 'الحسابات', en: 'Accounting' };
const once = (combo: { density: string; theme: string }) => combo.density !== 'desktop' || combo.theme !== 'light';

async function open(page: Page, url: string, ready: (page: Page) => Promise<void>) {
  await page.goto(url);
  await ready(page);
  await settle(page);
}

test.describe('accounting', () => {
  test('the menu opens the module, whose home shows the year and what needs attention', async ({ page, prepare, combo }) => {
    test.skip(once(combo), 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['accounting'] });
    await page.goto('/');
    const entry = page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true });
    await expect(entry).toBeVisible({ timeout: 30_000 });
    await entry.click();
    await expect(page).toHaveURL(/\/accounting$/);
    // Net profit of the year so far, against the same dates last year.
    await expect(page.locator('mk-ticket-card')).toContainText('1,408,250', { timeout: 30_000 });
    // Six purposes the old chart lacks, a failed recurring entry, a journal waiting and two drafts.
    const attention = page.locator('section.attention li');
    await expect(attention).toHaveCount(4);
    await expect(attention.first()).toContainText(combo.locale === 'ar' ? '7' : '7 posting purposes have no account');
  });

  test('is closed when the module is off for the tenant', async ({ page, prepare, combo }) => {
    test.skip(once(combo), 'Behaviour: once per language');
    await prepare({ signedIn: true });
    await page.goto('/accounting');
    await expect(page).toHaveURL(/\/status\/module-disabled$/, { timeout: 30_000 });
    await expect(page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true })).toHaveCount(0);
  });

  test('the posting setup creates and maps the accounts an old chart lacks', async ({ page, prepare, combo }) => {
    test.skip(once(combo), 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['accounting'] });
    await page.goto('/accounting/settings/posting-setup');
    const fixAll = page.getByRole('button', { name: combo.locale === 'ar' ? 'إصلاح 6' : 'Fix 6', exact: true });
    await expect(fixAll).toBeVisible({ timeout: 30_000 });
    const request = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/accounting/posting-setup/suggestions'));
    await fixAll.click();
    await page.getByRole('alertdialog').getByRole('button', { name: combo.locale === 'ar' ? 'إنشاء وربط' : 'Create and map' }).click();
    const body = (await request).postDataJSON() as { companyId: string; purposes: string[] };
    expect(body.companyId).toBe('c1');
    expect(body.purposes.sort()).toEqual(['bankInterestIncome', 'cardClearing', 'cashInTransit', 'internalConsumption', 'purchaseExpense', 'purchasePriceVariance']);
  });

  test('a journal checks its balance as the lines change', async ({ page, prepare, combo }) => {
    test.skip(once(combo), 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['accounting'] });
    await page.goto('/accounting/journals/j1');
    const lines = page.locator('mk-line-editor').first();
    await expect(lines.locator('tbody tr[data-line]')).toHaveCount(3, { timeout: 30_000 });
    const balance = lines.locator('.balance');
    await expect(balance).toHaveClass(/on/);
    const credit = lines.locator('tbody tr[data-line="2"] [data-edit="credit"] input');
    await credit.fill('31000');
    await credit.press('Tab');
    await expect(balance).toHaveClass(/off/);
    await expect(balance).toContainText('100');
    await credit.fill('31100');
    await credit.press('Tab');
    await expect(balance).toHaveClass(/on/);
  });

  test('home', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['accounting'] });
    await open(page, '/accounting', async (p) => {
      await expect(p.locator('mk-ticket-card')).toBeVisible({ timeout: 30_000 });
      await expect(p.locator('section.attention li')).toHaveCount(4);
    });
    await expect(page).toHaveScreenshot(moduleShot('accounting', 'home'), screenshotOptions(page));
  });

  test('chart of accounts', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['accounting'] });
    await open(page, '/accounting/accounts', async (p) => {
      await expect(p.locator('[role="treegrid"] [role="row"]').nth(1)).toBeVisible({ timeout: 30_000 });
      // Every level open: 14 accounts and the header.
      await p.getByRole('button', { name: /^(Expand all|فتح الكل)$/ }).click();
      await expect(p.locator('[role="treegrid"] [role="row"]')).toHaveCount(15);
      await p.evaluate(() => document.querySelectorAll('*').forEach((e) => e.scrollTop && (e.scrollTop = 0)));
    });
    await expect(page).toHaveScreenshot(moduleShot('accounting', 'accounts'), screenshotOptions(page));
  });

  test('journal entry', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['accounting'] });
    await open(page, '/accounting/journals/j1', async (p) => {
      await expect(p.locator('mk-line-editor [data-line]')).toHaveCount(3, { timeout: 30_000 });
      // The lines and their balance, below the header.
      await p.locator('mk-line-editor .balance').scrollIntoViewIfNeeded();
    });
    await expect(page).toHaveScreenshot(moduleShot('accounting', 'journal'), screenshotOptions(page));
  });

  test('posting setup', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['accounting'] });
    await open(page, '/accounting/settings/posting-setup', async (p) => {
      await expect(p.getByText('120290').first()).toBeVisible({ timeout: 30_000 });
    });
    await expect(page).toHaveScreenshot(moduleShot('accounting', 'posting-setup'), screenshotOptions(page));
  });

  test('trial balance', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['accounting'] });
    await open(page, '/accounting/reports/trial-balance', async (p) => {
      await expect(p.getByText('1101').first()).toBeVisible({ timeout: 30_000 });
    });
    await expect(page).toHaveScreenshot(moduleShot('accounting', 'trial-balance'), screenshotOptions(page));
  });

  test('fiscal periods', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['accounting'] });
    await open(page, '/accounting/periods', async (p) => {
      await expect(p.getByText('2026').first()).toBeVisible({ timeout: 30_000 });
    });
    await expect(page).toHaveScreenshot(moduleShot('accounting', 'periods'), screenshotOptions(page));
  });
});
