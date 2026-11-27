import { expect, moduleShot, screenshotOptions, settle, test } from './fixtures';

/**
 * Treasury (P7) in the browser, with the API mocked (e2e/mocks/treasury.ts and the shared lookups).
 * Screenshots of the module's main screens go to e2e/baselines/<platform>/<project>/treasury/ through
 * `moduleShot('treasury', '<screen>')` (from ./fixtures), so no two modules can write the same file.
 */
const TITLE = { ar: 'الخزينة والبنوك', en: 'Treasury and banks' };
const FIRST_LOAD = { timeout: 30_000 };

test.describe('treasury', () => {
  test('the menu opens the module', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['treasury'] });
    await page.goto('/');
    const entry = page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true });
    await expect(entry).toBeVisible(FIRST_LOAD);
    await entry.click();
    await expect(page).toHaveURL(/\/treasury$/);
    // The cash position: every box and bank with its balance.
    await expect(page.getByText('CASH-01').first()).toBeVisible();
    await expect(page.getByText('NBE-01').first()).toBeVisible();
  });

  test('is closed when the module is off for the tenant', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await prepare({ signedIn: true });
    await page.goto('/treasury');
    await expect(page).toHaveURL(/\/status\/module-disabled$/, FIRST_LOAD);
    await expect(page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true })).toHaveCount(0);
  });

  test('the due-cheques alert opens the cheques in the safe due by its date', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await prepare({ signedIn: true, modules: ['treasury'] });
    const queries: Record<string, unknown>[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/lists/tr.incomingCheques/query') queries.push(r.postDataJSON() as Record<string, unknown>);
    });
    await page.goto('/treasury/cheques/incoming?due=2026-11-29');
    await expect(page.getByText('558120').first()).toBeVisible(FIRST_LOAD);
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    const filters = JSON.stringify(queries.at(-1)?.['filters']);
    expect(filters).toContain('"field":"status","op":"eq","value":"InSafe"');
    expect(filters).toContain('"field":"dueDate","op":"lte","value":"2026-11-29"');
    // Collected and bounced cheques are not in the safe.
    await expect(page.getByText('300981')).toHaveCount(0);
  });

  test('cheques in the safe are deposited at a bank together', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    const ar = combo.locale === 'ar';
    await prepare({ signedIn: true, modules: ['treasury'] });
    const sent: Record<string, unknown>[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/treasury/cheques/incoming/deposit') sent.push(r.postDataJSON() as Record<string, unknown>);
    });
    await page.goto('/treasury/cheques/incoming');
    const grid = page.locator('mk-data-grid');
    await expect(grid.getByText('100234').first()).toBeVisible(FIRST_LOAD);
    for (const number of ['100234', '100235']) {
      await grid.getByRole('row').filter({ hasText: number }).getByRole('checkbox').check();
    }
    await page.getByRole('button', { name: ar ? 'إيداع شيكين' : 'Deposit 2 cheques' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('#d-bank').click();
    await page.getByRole('option').filter({ hasText: 'NBE-01' }).click();
    await dialog.getByRole('button', { name: ar ? 'إيداع في البنك' : 'Deposit at the bank' }).click();
    await expect(dialog).toBeHidden();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ bankAccountId: 't2', date: '2026-11-22' });
    expect([...(sent[0]['chequeIds'] as string[])].sort()).toEqual(['ch1', 'ch2']);
  });
});

test.describe('treasury vouchers opened from a document', () => {
  test('a payment opened from a bill settles it; one on hold is not settled', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    const ar = combo.locale === 'ar';
    await prepare({ signedIn: true, modules: ['treasury'] });
    await page.goto('/treasury/payments/new?partner=p3&sourceType=pu.bill&sourceId=b77');
    await expect(page.getByText('BILL-2026-00077').first()).toBeVisible(FIRST_LOAD);
    await expect(page.locator('mk-document-totals')).toContainText('18,240.50');

    // The prefill is where the voucher starts: leaving it asks nothing.
    await page.locator('mk-side-menu').getByRole('link', { name: ar ? 'سندات الصرف' : 'Payment vouchers', exact: true }).click();
    await expect(page).toHaveURL(/\/treasury\/payments$/);
    await expect(page.locator('mk-treasury-documents-page')).toBeVisible();

    await page.goto('/treasury/payments/new?partner=p3&sourceType=pu.bill&sourceId=b80');
    await expect(page.locator('.banner').filter({ hasText: 'BILL-2026-00080' })).toBeVisible(FIRST_LOAD);
    await expect(page.locator('mk-document-totals')).not.toContainText('6,400.00');
  });
});

test.describe('treasury screens', () => {
  const SCREENS = [
    { name: 'home', url: '/treasury', ready: 'NBE-01' },
    { name: 'accounts', url: '/treasury/accounts', ready: 'CASH-02' },
    { name: 'receipt', url: '/treasury/receipts/v1', ready: 'RV-2026-00091' },
    { name: 'cheques', url: '/treasury/cheques/incoming', ready: '558120' },
    { name: 'reconciliation', url: '/treasury/reconciliations/rc1', ready: 'TRF-88213' },
  ] as const;

  for (const screen of SCREENS) {
    test(screen.name, async ({ page, prepare }) => {
      await prepare({ signedIn: true, modules: ['treasury'] });
      await page.goto(screen.url);
      await expect(page.getByText(screen.ready).first()).toBeVisible(FIRST_LOAD);
      await settle(page);
      await expect(page).toHaveScreenshot(moduleShot('treasury', screen.name), screenshotOptions(page));
    });
  }
});
