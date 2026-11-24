import { expect, screenshotOptions, settle, test } from './fixtures';

/**
 * Visual baselines of the main screens in every combination of language (ar/en), theme
 * (light/dark) and density (touch/desktop) — one Playwright project per combination
 * (playwright.config.ts). DESIGN §13.3, PHASES P0 exit criterion.
 */
test.describe('visual', () => {
  test('login', async ({ page, prepare, combo }) => {
    await prepare();
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', combo.locale === 'ar' ? 'rtl' : 'ltr');
    await expect(page.locator('html')).toHaveAttribute('data-theme', combo.theme);
    await expect(page.locator('html')).toHaveAttribute('data-density', combo.density);
    await settle(page);
    await expect(page).toHaveScreenshot('login.png', screenshotOptions(page));
  });

  test('shell and home', async ({ page, prepare }) => {
    await prepare({ signedIn: true });
    await page.goto('/');
    await expect(page.locator('mk-ticket-card').first()).toBeVisible({ timeout: 30_000 });
    await settle(page);
    await expect(page).toHaveScreenshot('home.png', screenshotOptions(page));
  });

  test('users list', async ({ page, prepare }) => {
    await prepare({ signedIn: true });
    await page.goto('/settings/users');
    await expect(page.getByText('sara@alnoor.example')).toBeVisible({ timeout: 30_000 });
    await settle(page);
    await expect(page).toHaveScreenshot('users.png', screenshotOptions(page));
  });

  test('role permission matrix', async ({ page, prepare }) => {
    await prepare({ signedIn: true });
    await page.goto('/settings/roles/r5');
    await expect(page.locator('mk-permission-matrix')).toBeVisible({ timeout: 30_000 });
    await settle(page);
    await page.locator('mk-permission-matrix').scrollIntoViewIfNeeded();
    await expect(page).toHaveScreenshot('role-matrix.png', screenshotOptions(page));
  });
});
