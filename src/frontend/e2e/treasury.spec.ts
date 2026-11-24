import { expect, test } from './fixtures';

/**
 * Treasury (P7) in the browser, with the API mocked (e2e/mocks/treasury.ts and the shared lookups).
 * Screenshots of the module's main screens go to e2e/baselines/<platform>/<project>/treasury/ through
 * `moduleShot('treasury', '<screen>')` (from ./fixtures), so no two modules can write the same file:
 *
 *   test('home', async ({ page, prepare }) => {
 *     await prepare({ signedIn: true, modules: ['treasury'] });
 *     await page.goto('/treasury');
 *     await settle(page);
 *     await expect(page).toHaveScreenshot(moduleShot('treasury', 'home'));
 *   });
 */
const TITLE = { ar: 'الخزينة والبنوك', en: 'Treasury and banks' };

test.describe('treasury', () => {
  test('the menu opens the module', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['treasury'] });
    await page.goto('/');
    const entry = page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true });
    await expect(entry).toBeVisible({ timeout: 30_000 });
    await entry.click();
    await expect(page).toHaveURL(/\/treasury$/);
    await expect(page.locator('mk-empty-state')).toBeVisible();
  });

  test('is closed when the module is off for the tenant', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await prepare({ signedIn: true });
    await page.goto('/treasury');
    await expect(page).toHaveURL(/\/status\/module-disabled$/, { timeout: 30_000 });
    await expect(page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true })).toHaveCount(0);
  });
});
