import { expect, moduleShot, screenshotOptions, settle, test } from './fixtures';

/**
 * Customers and vendors (P6) in the browser, with the API mocked (e2e/mocks/partners.ts and the shared lookups).
 * Screenshots of the module's main screens go to e2e/baselines/<platform>/<project>/partners/ through
 * `moduleShot('partners', '<screen>')` (from ./fixtures), so no two modules can write the same file.
 */
const TITLE = { ar: 'العملاء والموردون', en: 'Customers and vendors' };
const FIRST_LOAD = { timeout: 30_000 };
const P1 = { ar: 'أسواق النور', en: 'Al Noor Markets' };

test.describe('partners', () => {
  test('the menu opens the module', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['partners'] });
    await page.goto('/');
    const entry = page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true });
    await expect(entry).toBeVisible(FIRST_LOAD);
    await entry.click();
    await expect(page).toHaveURL(/\/partners$/);
    await expect(page.locator('mk-data-grid').getByText(P1[combo.locale], { exact: true }).first()).toBeVisible();
  });

  test('is closed when the module is off for the tenant', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await prepare({ signedIn: true });
    await page.goto('/partners');
    await expect(page).toHaveURL(/\/status\/module-disabled$/, FIRST_LOAD);
    await expect(page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true })).toHaveCount(0);
  });

  test('a new customer needs a name, then is saved and opened', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    const ar = combo.locale === 'ar';
    await prepare({ signedIn: true, modules: ['partners'] });
    const sent: Record<string, unknown>[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/partners') sent.push(r.postDataJSON() as Record<string, unknown>);
    });
    await page.goto('/partners/new?role=customer');
    await expect(page.locator('#nameAr')).toBeVisible(FIRST_LOAD);

    const saveBar = page.locator('mk-save-bar');
    await saveBar.getByRole('button', { name: ar ? 'إنشاء' : 'Create' }).click();
    await expect(page.locator('#nameAr')).toHaveAttribute('aria-invalid', 'true');
    expect(sent).toHaveLength(0);

    await page.locator('#nameAr').fill('مخبز الأمل');
    await page.locator('#nameEn').fill('Al Amal Bakery');
    await saveBar.getByRole('button', { name: ar ? 'إنشاء' : 'Create' }).click();
    await expect(page).toHaveURL(/\/partners\/p1$/, FIRST_LOAD);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ nameAr: 'مخبز الأمل', nameEn: 'Al Amal Bakery', country: 'EG' });
    expect(JSON.stringify(sent[0]['roles'])).toContain('Customer');
  });

  test('the ledger shows the open items, the one on payment hold marked', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    const ar = combo.locale === 'ar';
    await prepare({ signedIn: true, modules: ['partners'] });
    await page.goto('/partners/p1?tab=ledger');
    await expect(page.getByText('INV-2026-00431').first()).toBeVisible(FIRST_LOAD);
    await expect(page.locator('mk-badge').getByText(ar ? 'موقوف عن السداد' : 'On hold', { exact: true }).first()).toBeVisible();
  });
});

test.describe('partners screens', () => {
  const SCREENS = [
    { name: 'list', url: '/partners', ready: 'mk-data-grid' },
    { name: 'partner', url: '/partners/p1', ready: 'mk-ticket-card' },
    { name: 'form', url: '/partners/new', ready: '#nameAr' },
    { name: 'aging', url: '/partners/reports/aging?role=Customer', ready: 'mk-report-page mk-data-grid' },
  ] as const;

  for (const screen of SCREENS) {
    test(screen.name, async ({ page, prepare }) => {
      await prepare({ signedIn: true, modules: ['partners'] });
      await page.goto(screen.url);
      await expect(page.locator(screen.ready).first()).toBeVisible(FIRST_LOAD);
      if (screen.name !== 'form') await expect(page.getByText('C-0001').first()).toBeVisible(FIRST_LOAD);
      await settle(page);
      await expect(page).toHaveScreenshot(moduleShot('partners', screen.name), screenshotOptions(page));
    });
  }
});
