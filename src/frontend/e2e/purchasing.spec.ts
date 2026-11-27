import { expect, moduleShot, screenshotOptions, settle, test, type Combo, type Page } from './fixtures';
import { ORDER } from './mocks/purchasing';

/**
 * Purchasing (P11) in the browser, with the API mocked (e2e/mocks/purchasing.ts and the shared lookups):
 * the hub, the order list, a released and late purchase order, a receipt draft (batches, scanning, the
 * over-receipt tolerance), a bill on payment hold (three-way match, release, Pay), the RFQ comparison and
 * its award, the settings and the open-orders report. Screenshots go to
 * e2e/baselines/<platform>/<project>/purchasing/ through `moduleShot('purchasing', '<screen>')`.
 */
const TITLE = { ar: 'المشتريات', en: 'Purchasing' };
const T = {
  openOrders: { ar: 'أوامر الشراء المفتوحة', en: 'Open purchase orders' },
  post: { ar: 'ترحيل', en: 'Post' },
  overTolerance: { ar: 'يتجاوز ما يسمح به الأمر', en: 'is above what the order allows' },
  scan: { ar: 'امسح أو اكتب الباركود', en: 'Scan or type a barcode' },
  scanned: { ar: 'السطر 1 أصبح', en: 'line 1 now' },
  onHold: { ar: 'الدفع موقوف', en: 'Payment on hold' },
  release: { ar: 'فك الإيقاف', en: 'Release hold' },
  reason: { ar: 'السبب', en: 'Reason' },
  released: { ar: 'فُك الإيقاف في', en: 'The hold was released on' },
  pay: { ar: 'دفع', en: 'Pay' },
  awardChosen: { ar: 'ترسية الموردين المختارين', en: 'Award the chosen vendors' },
  created: { ar: 'مسودات أوامر الشراء المُنشأة', en: 'Purchase order drafts created' },
  unitPrice: { ar: 'سعر الوحدة', en: 'Unit price' },
};

const behaviour = (combo: Combo) => test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');

async function shot(page: Page, name: string) {
  await settle(page);
  await expect(page).toHaveScreenshot(moduleShot('purchasing', name), screenshotOptions(page));
}

test.describe('purchasing', () => {
  test('the menu opens the module hub', async ({ page, prepare, combo }) => {
    behaviour(combo);
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/');
    const entry = page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true });
    await expect(entry).toBeVisible({ timeout: 30_000 });
    await entry.click();
    await expect(page).toHaveURL(/\/purchasing$/);
    await expect(page.getByText(T.openOrders[combo.locale]).first()).toBeVisible();
  });

  test('is closed when the module is off for the tenant', async ({ page, prepare, combo }) => {
    behaviour(combo);
    await prepare({ signedIn: true });
    await page.goto('/purchasing');
    await expect(page).toHaveURL(/\/status\/module-disabled$/, { timeout: 30_000 });
    await expect(page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true })).toHaveCount(0);
  });

  // ---- Screenshots of the main screens (all eight projects) -------------------------------------
  test('home', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing');
    await expect(page.locator('mk-ticket-card')).toBeVisible({ timeout: 30_000 });
    await shot(page, 'home');
  });

  test('order list', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing/orders');
    await expect(page.getByText('PO-2026-00042').first()).toBeVisible({ timeout: 30_000 });
    await shot(page, 'orders');
  });

  test('purchase order', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing/orders/o1');
    await expect(page.locator('mk-line-editor')).toBeVisible({ timeout: 30_000 });
    // The lines with what was received, billed and is still expected.
    await page.locator('mk-line-editor').scrollIntoViewIfNeeded();
    await shot(page, 'order');
  });

  test('goods receipt', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing/receipts/g1');
    await expect(page.locator('mk-pu-fixed-lines')).toBeVisible({ timeout: 30_000 });
    await page.locator('mk-pu-fixed-lines').scrollIntoViewIfNeeded();
    await shot(page, 'receipt');
  });

  test('bill on hold', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing/bills/b1');
    await expect(page.locator('.banner.danger')).toBeVisible({ timeout: 30_000 });
    // The three-way match and the payment of the held bill.
    await expect(page.locator('section.match td').first()).toBeVisible();
    await page.locator('section.match').scrollIntoViewIfNeeded();
    await shot(page, 'bill');
  });

  test('rfq comparison', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing/rfqs/q1/compare');
    await expect(page.locator('.vendor.winner')).toBeVisible({ timeout: 30_000 });
    await shot(page, 'compare');
  });

  test('settings', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing/settings');
    await expect(page.locator('mk-settings-page form')).toBeVisible({ timeout: 30_000 });
    await shot(page, 'settings');
  });

  test('open orders report', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing/reports/open-orders');
    await expect(page.getByText('PO-2026-00045').first()).toBeVisible({ timeout: 30_000 });
    await shot(page, 'open-orders');
  });

  // ---- Behaviour (once per language) --------------------------------------------------------------
  test('a user without purchase prices sees no price, not a blank', async ({ page, prepare, combo }) => {
    behaviour(combo);
    await prepare({ signedIn: true, modules: ['purchasing'], revoke: ['sensitive.viewPurchasePrice'] });
    // The server leaves the [SensitiveField] properties out for such a user.
    const hidden = new Set(['unitPrice', 'netAmount', 'taxAmount', 'withholdingAmount', 'netTotal', 'taxTotal', 'withholdingTotal', 'total', 'totalBase']);
    const strip = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !hidden.has(k)));
    const blind = { ...strip(ORDER), lines: ORDER.lines.map((l) => strip(l)) };
    await page.route('**/api/purchasing/orders/o1', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(blind) }));
    await page.goto('/purchasing/orders/o1');
    await expect(page.locator('mk-document-page')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('mk-line-editor th', { hasText: T.unitPrice[combo.locale] })).toHaveCount(0);
    await expect(page.locator('mk-document-totals')).toHaveCount(0);
  });

  test('receiving above the tolerance explains the limit', async ({ page, prepare, combo }) => {
    behaviour(combo);
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing/receipts/g1');
    await expect(page.locator('mk-pu-fixed-lines')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: T.post[combo.locale], exact: true }).click();
    await expect(page.locator('mk-toast-host')).toContainText(T.overTolerance[combo.locale]);
    await expect(page.locator('mk-toast-host')).toContainText('46');
  });

  test('a scan adds to its line and its batch', async ({ page, prepare, combo }) => {
    behaviour(combo);
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing/receipts/g1');
    const box = page.getByPlaceholder(T.scan[combo.locale]);
    await expect(box).toBeVisible({ timeout: 30_000 });
    await box.fill('6221234500011');
    await box.press('Enter');
    await expect(page.locator('mk-toast-host')).toContainText(T.scanned[combo.locale]);
    await expect(page.locator('mk-pu-fixed-lines input').first()).toHaveValue(/41/);
  });

  test('a held bill is released, then can be paid in the treasury', async ({ page, prepare, combo }) => {
    behaviour(combo);
    // The treasury makes the payment voucher: its module and the right to create payments.
    await prepare({ signedIn: true, modules: ['purchasing', 'treasury'], grant: ['tr.payments.create'] });
    await page.goto('/purchasing/bills/b1');
    await expect(page.getByText(T.onHold[combo.locale])).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('link', { name: T.pay[combo.locale], exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: T.release[combo.locale], exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(T.reason[combo.locale]).fill('السعر الجديد معتمد من الإدارة');
    const released = page.waitForRequest((r) => r.url().endsWith('/api/purchasing/bills/b1/release-hold') && r.method() === 'POST');
    await dialog.getByRole('button', { name: T.release[combo.locale], exact: true }).click();
    expect((await released).postDataJSON()).toEqual({ reason: 'السعر الجديد معتمد من الإدارة' });
    await expect(page.getByText(T.released[combo.locale])).toBeVisible();
    const pay = page.getByRole('link', { name: T.pay[combo.locale], exact: true });
    await expect(pay).toBeVisible();
    const href = (await pay.getAttribute('href')) ?? '';
    expect(href).toContain('/treasury/payments/new');
    expect(href).toContain('partner=p3');
    expect(href).toContain('sourceType=pu.bill');
    expect(href).toContain('sourceId=b1');
  });

  test('the comparison awards the best vendor of each line', async ({ page, prepare, combo }) => {
    behaviour(combo);
    await prepare({ signedIn: true, modules: ['purchasing'] });
    await page.goto('/purchasing/rfqs/q1/compare');
    await expect(page.locator('.vendor.winner')).toBeVisible({ timeout: 30_000 });
    const award = page.waitForRequest((r) => r.url().endsWith('/api/purchasing/rfqs/q1/award') && r.method() === 'POST');
    await page.getByRole('button', { name: T.awardChosen[combo.locale] }).click();
    const body = (await award).postDataJSON() as { lines: { rfqLineId: string; vendorId: string }[] };
    expect(body.lines).toEqual([
      { rfqLineId: 'ql1', vendorId: 'p3', quantity: null },
      { rfqLineId: 'ql2', vendorId: 'p4', quantity: null },
    ]);
    await expect(page.getByText(T.created[combo.locale])).toBeVisible();
  });
});
