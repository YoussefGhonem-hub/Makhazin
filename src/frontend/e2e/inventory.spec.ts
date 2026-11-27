import { expect, moduleShot, settle, test, type Page } from './fixtures';
import { INVENTORY_DOCUMENT_TYPES, inventoryRequests } from './mocks/inventory';

/**
 * Inventory (P9–P10) in the browser, with the API mocked (e2e/mocks/inventory.ts and the shared lookups). The main screens as
 * screenshots in every language × theme × density (e2e/baselines/<platform>/<project>/inventory/), and the behaviours once per language:
 * the hub, the module switched off, a hardware scanner counting stock, the cost hidden from a storekeeper, and an opening-stock draft saved.
 */
const L = {
  ar: { title: 'المخزون', receipts: 'استلامات تنتظر', items: 'الأصناف', averageCost: 'متوسط التكلفة', stockValue: 'قيمة الرصيد', unitCost: 'تكلفة الوحدة', valuation: 'تقييم المخزون', save: 'حفظ', reconciled: 'مطابق', badDigit: 'رقم التحقق في هذا الباركود غير صحيح' },
  en: { title: 'Inventory', receipts: 'Receipts waiting', items: 'Items', averageCost: 'Average cost', stockValue: 'Stock value', unitCost: 'Unit cost', valuation: 'Inventory valuation', save: 'Save', reconciled: 'Reconciled', badDigit: "This barcode's check digit is wrong" },
};
const FIRST_LOAD = { timeout: 30_000 };

/** The inventory document types join the shared ones for this page only (the documents fixtures stay as they are). */
async function withDocumentTypes(page: Page): Promise<void> {
  await page.route('**/api/document-types', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(INVENTORY_DOCUMENT_TYPES) }));
}

test.beforeEach(() => {
  inventoryRequests.length = 0;
});

test.describe('inventory screens', () => {
  test.describe.configure({ timeout: 90_000 });

  test('home', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['inventory'] });
    await page.goto('/inventory');
    await expect(page.locator('.counter').first().locator('bdi')).toHaveText(/\d/, FIRST_LOAD);
    await expect(page.locator('.counter', { hasText: L[combo.locale].receipts }).locator('bdi')).toHaveText(/3|٣/);
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('inventory', 'home'));
  });

  test('items', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['inventory'] });
    await page.goto('/inventory/items');
    await expect(page.getByText('MLK-1').first()).toBeVisible(FIRST_LOAD);
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('inventory', 'items'));
  });

  test('item', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['inventory'] });
    await page.goto('/inventory/items/i7');
    await expect(page.getByText(L[combo.locale].averageCost).first()).toBeVisible(FIRST_LOAD);
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('inventory', 'item'));
  });

  test('opening stock', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['inventory'] });
    await withDocumentTypes(page);
    await page.goto('/inventory/openings/o1');
    await expect(page.getByText('D-OPN-3').first()).toBeVisible(FIRST_LOAD);
    await expect(page.getByText('B2611').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('inventory', 'opening'));
  });

  test('count sheet', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['inventory'] });
    await page.goto('/inventory/counts/c1/count');
    await expect(page.locator('#sheet-scan')).toBeVisible(FIRST_LOAD);
    await expect(page.getByText('RICE-5').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('inventory', 'count-sheet'));
  });

  test('valuation', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['inventory'] });
    await page.goto('/inventory/reports/valuation');
    await expect(page.getByText(L[combo.locale].reconciled).first()).toBeVisible(FIRST_LOAD);
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('inventory', 'valuation'));
  });
});

test.describe('inventory', () => {
  test.describe.configure({ timeout: 90_000 });
  test.beforeEach(({ combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
  });

  test('the menu opens the hub, whose counters and links lead to the screens', async ({ page, prepare, combo }) => {
    const t = L[combo.locale];
    await prepare({ signedIn: true, modules: ['inventory'] });
    await page.goto('/');
    const entry = page.locator('mk-side-menu').getByRole('link', { name: t.title, exact: true });
    await expect(entry).toBeVisible(FIRST_LOAD);
    await entry.click();
    await expect(page).toHaveURL(/\/inventory$/);
    await page.locator('.counter', { hasText: t.receipts }).click();
    await expect(page).toHaveURL(/\/inventory\/flows$/);
    await expect(page.getByText('WR-000012').first()).toBeVisible(FIRST_LOAD);
    await page.goBack();
    await page.locator('.tile', { hasText: t.items }).first().click();
    await expect(page).toHaveURL(/\/inventory\/items$/);
  });

  test('is closed when the module is off for the tenant', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true });
    await page.goto('/inventory');
    await expect(page).toHaveURL(/\/status\/module-disabled$/, FIRST_LOAD);
    await expect(page.locator('mk-side-menu').getByRole('link', { name: L[combo.locale].title, exact: true })).toHaveCount(0);
  });

  test('a hardware scanner counts stock on the count sheet', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['inventory'] });
    await page.goto('/inventory/counts/c1/count');
    await expect(page.locator('#sheet-scan')).toBeVisible(FIRST_LOAD);
    // A scanner types the whole code within milliseconds and ends with Enter, wherever the focus is.
    await page.locator('mk-page h1').first().click();
    await page.keyboard.type('6221234500028', { delay: 5 });
    await page.keyboard.press('Enter');
    await expect(page.locator('.last')).toContainText('RICE-5');
    await expect(page.locator('.last .big')).toHaveText(/239|٢٣٩/);
    const scan = inventoryRequests.find((r) => r.method === 'POST' && r.path === '/api/inventory/counts/c1/scan');
    expect(scan?.body).toMatchObject({ code: '6221234500028', mode: 'Add' });
    // Typed slowly in the box, the same code is sent when Enter is pressed.
    await page.locator('#sheet-scan').fill('6221234500035');
    await page.locator('#sheet-scan').press('Enter');
    await expect(page.locator('.last')).toContainText('OIL-15');
  });

  test('a storekeeper never sees cost', async ({ page, prepare, combo }) => {
    const t = L[combo.locale];
    await prepare({ signedIn: true, modules: ['inventory'], revoke: ['sensitive.viewCost'] });
    await withDocumentTypes(page);
    await page.goto('/inventory/items/i7');
    await expect(page.getByText('MLK-1').first()).toBeVisible(FIRST_LOAD);
    await expect(page.getByText(t.averageCost)).toHaveCount(0);
    await expect(page.getByText(t.stockValue)).toHaveCount(0);

    await page.goto('/inventory/reports');
    await expect(page.locator('.tile').first()).toBeVisible(FIRST_LOAD);
    await expect(page.locator('.tile', { hasText: t.valuation })).toHaveCount(0);

    await page.goto('/inventory/openings/o1');
    await expect(page.getByText('D-OPN-3').first()).toBeVisible(FIRST_LOAD);
    await expect(page.getByRole('columnheader', { name: t.unitCost })).toHaveCount(0);
  });

  test('an opening-stock draft is saved with its lines, costs and row version', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['inventory'] });
    await withDocumentTypes(page);
    await page.goto('/inventory/openings/o1');
    await expect(page.locator('#description')).toHaveValue('أرصدة افتتاح المخزن الرئيسي', FIRST_LOAD);
    await expect(page.getByRole('columnheader', { name: L[combo.locale].unitCost })).toHaveCount(1);
    await page.locator('#description').fill('أرصدة افتتاح المخزن الرئيسي — نوفمبر');
    await page.locator('mk-save-bar').getByRole('button', { name: L[combo.locale].save, exact: true }).click();
    await expect.poll(() => inventoryRequests.some((r) => r.method === 'PUT' && r.path === '/api/inventory/openings/o1')).toBe(true);
    const put = inventoryRequests.find((r) => r.method === 'PUT' && r.path === '/api/inventory/openings/o1');
    expect(put?.body).toMatchObject({ description: 'أرصدة افتتاح المخزن الرئيسي — نوفمبر', warehouseId: 'w1', rowVersion: 'AAAAAAAAC1E=' });
    expect(put?.body?.['lines']).toEqual([
      expect.objectContaining({ id: 'ol1', itemId: 'i1', quantity: 120, unitCost: 24.5 }),
      expect.objectContaining({ id: 'ol2', itemId: 'i2', quantity: 5, unitId: 'u-ctn12', unitCost: 61 }),
      expect.objectContaining({ id: 'ol3', itemId: 'i7', batchNumber: 'B2611', expiryDate: '2026-12-10', unitCost: 28 }),
    ]);
  });

  test('a new item warns about a barcode with a wrong check digit', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['inventory'] });
    await page.goto('/inventory/items/new');
    await expect(page.locator('#nameAr')).toBeVisible(FIRST_LOAD);
    await page.getByRole('button', { name: combo.locale === 'ar' ? 'إضافة باركود' : 'Add a barcode' }).click();
    const barcode = page.locator('input[id^="barcode-"]').first();
    await barcode.fill('6221234500011');
    await barcode.blur();
    await expect(page.getByText(L[combo.locale].badDigit).first()).toBeVisible();
    await barcode.fill('6221234500010');
    await barcode.blur();
    await expect(page.getByText(L[combo.locale].badDigit)).toHaveCount(0);
  });
});
