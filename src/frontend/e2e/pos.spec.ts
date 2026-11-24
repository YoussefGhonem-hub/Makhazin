import { expect, test } from './fixtures';

/**
 * Point of sale (P13) in the browser, with the API mocked (e2e/mocks/pos.ts and the shared lookups).
 * Screenshots of the module's main screens go to e2e/baselines/<platform>/<project>/pos/ through
 * `moduleShot('pos', '<screen>')` (from ./fixtures), so no two modules can write the same file:
 *
 *   test('home', async ({ page, prepare }) => {
 *     await prepare({ signedIn: true, modules: ['pos'] });
 *     await page.goto('/pos');
 *     await settle(page);
 *     await expect(page).toHaveScreenshot(moduleShot('pos', 'home'));
 *   });
 */
const TITLE = { ar: 'نقاط البيع', en: 'Point of sale' };

test.describe('pos', () => {
  test('the menu opens the module', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['pos'] });
    await page.goto('/');
    const entry = page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true });
    await expect(entry).toBeVisible({ timeout: 30_000 });
    await entry.click();
    await expect(page).toHaveURL(/\/pos$/);
    await expect(page.locator('mk-empty-state')).toBeVisible();
  });

  test('is closed when the module is off for the tenant', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await prepare({ signedIn: true });
    await page.goto('/pos');
    await expect(page).toHaveURL(/\/status\/module-disabled$/, { timeout: 30_000 });
    await expect(page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true })).toHaveCount(0);
  });
});

test.describe('pos till', () => {
  test('opens full screen, outside the shell', async ({ page, prepare, combo }) => {
    test.skip(combo.theme !== 'light' || combo.locale !== 'ar', 'Behaviour: once per density');
    await prepare({ signedIn: true, modules: ['pos'] });
    await page.goto('/pos/till');
    await expect(page.locator('mk-till-page h1')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('mk-side-menu, mk-bottom-bar, mk-nav-rail')).toHaveCount(0);
  });
});
