import { expect, moduleShot, settle, test, type Page } from './fixtures';
import { posRequests, resetPos, till, tillRequests } from './mocks/pos';

/**
 * Point of sale (P13) in the browser, with the API mocked (e2e/mocks/pos.ts and the shared lookups).
 * The back office's main screens as screenshots in every language × theme × density
 * (e2e/baselines/<platform>/<project>/pos/: home, terminal, shift, receipt, e-receipts, negative-stock),
 * and its behaviours once per language: the menu and the home, the module switched off, a cashier who
 * sees only the till, a terminal's tenders saved, a device blocked, a shift force-closed, the settings
 * saved and a supervisor's PIN set. The till itself is the `pos till` block below.
 */
const TITLE = { ar: 'نقاط البيع', en: 'Point of sale' };
const L = {
  ar: {
    terminals: 'نقاط البيع والأجهزة',
    openTill: 'فتح شاشة البيع',
    addOther: 'إضافة وسيلة أخرى',
    save: 'حفظ',
    block: 'حظر الجهاز',
    forceClose: 'إغلاق إجباري',
    closed: 'مغلقة',
    perShift: 'ملخص لكل وردية',
    setPin: 'تعيين الرمز',
    pinSaved: 'عُيّن رمز PIN الخاص بك.',
    mismatch: 'الرمزان مختلفان.',
    tooLong: 'مفتوحة مدة طويلة',
  },
  en: {
    terminals: 'Terminals and devices',
    openTill: 'Open the till',
    addOther: 'Add another tender',
    save: 'Save',
    block: 'Block the device',
    forceClose: 'Force-close',
    closed: 'Closed',
    perShift: 'Summarized per shift',
    setPin: 'Set the PIN',
    pinSaved: 'Your POS PIN is set.',
    mismatch: 'The two PINs differ.',
    tooLong: 'Open too long',
  },
};
const FIRST_LOAD = { timeout: 30_000 };
const ACTIONS = ['view', 'create', 'edit', 'approve', 'post', 'cancel', 'print', 'export'];
/** Everything of the module but selling at the till (a cashier with only `pos.sales.create`). */
const NOT_CASHIER = [
  ...['pos.terminals', 'pos.shifts', 'pos.returns', 'pos.cashMovements', 'pos.setup', 'pos.reports'].flatMap((r) => ACTIONS.map((a) => `${r}.${a}`)),
  ...ACTIONS.filter((a) => a !== 'create').map((a) => `pos.sales.${a}`),
  'sensitive.posOverride',
  'sensitive.posAllShifts',
];

test.beforeEach(() => {
  resetPos();
});

test.describe('pos', () => {
  test.describe('screens', () => {
    test.describe.configure({ timeout: 90_000 });

    test('home', async ({ page, prepare, combo }) => {
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos');
      await expect(page.locator('[data-panel="shifts"] .item')).toHaveCount(2, FIRST_LOAD);
      await expect(page.locator('[data-panel="shifts"]').getByText(L[combo.locale].tooLong)).toBeVisible();
      await expect(page.locator('[data-panel="devices"]').getByText('T01-02').first()).toBeVisible();
      await expect(page.locator('[data-panel="eReceipts"] .counter').first()).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(moduleShot('pos', 'home'));
    });

    test('terminal', async ({ page, prepare }) => {
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos/terminals/tm1');
      await expect(page.locator('#t-code')).toHaveValue('T01', FIRST_LOAD);
      await expect(page.locator('li.method')).toHaveCount(2);
      await settle(page);
      await expect(page).toHaveScreenshot(moduleShot('pos', 'terminal'));
    });

    test('shift report', async ({ page, prepare }) => {
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos/shifts/sh1');
      await expect(page.getByText('RICE-5').first()).toBeVisible(FIRST_LOAD);
      await settle(page);
      await expect(page).toHaveScreenshot(moduleShot('pos', 'shift'));
    });

    test('receipt', async ({ page, prepare }) => {
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos/receipts/r1');
      await expect(page.getByText('RICE-5').first()).toBeVisible(FIRST_LOAD);
      await settle(page);
      await expect(page).toHaveScreenshot(moduleShot('pos', 'receipt'));
    });

    test('e-receipts', async ({ page, prepare }) => {
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos/e-receipts');
      await expect(page.getByText('T01-02-000118').first()).toBeVisible(FIRST_LOAD);
      await settle(page);
      await expect(page).toHaveScreenshot(moduleShot('pos', 'e-receipts'));
    });

    test('negative stock', async ({ page, prepare }) => {
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos/reports/negative-stock');
      await expect(page.getByText('T01-02-000121').first()).toBeVisible(FIRST_LOAD);
      await expect(page.locator('.summary table tbody tr')).toHaveCount(3);
      await settle(page);
      await expect(page).toHaveScreenshot(moduleShot('pos', 'negative-stock'));
    });
  });

  test.describe('behaviour', () => {
    test.describe.configure({ timeout: 90_000 });
    test.beforeEach(({ combo }) => {
      test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    });

    test('the menu opens the home, whose panels and links lead to the screens', async ({ page, prepare, combo }) => {
      const t = L[combo.locale];
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/');
      const entry = page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true });
      await expect(entry).toBeVisible(FIRST_LOAD);
      await entry.click();
      await expect(page).toHaveURL(/\/pos$/);
      await expect(page.locator('[data-panel="shifts"] .item')).toHaveCount(2, FIRST_LOAD);
      await page.locator('[data-panel="shifts"] .item a', { hasText: 'T01-02-S0017' }).click();
      await expect(page).toHaveURL(/\/pos\/shifts\/sh3$/);
      await page.goBack();
      await page.locator('[data-panel="devices"] a', { hasText: 'T01-02' }).first().click();
      await expect(page).toHaveURL(/\/pos\/devices\/d2$/);
      await page.goBack();
      await page.locator('.tile', { hasText: t.terminals }).first().click();
      await expect(page).toHaveURL(/\/pos\/terminals$/);
      await expect(page.getByText('T02').first()).toBeVisible(FIRST_LOAD);
    });

    test('is closed when the module is off for the tenant', async ({ page, prepare, combo }) => {
      await prepare({ signedIn: true });
      await page.goto('/pos');
      await expect(page).toHaveURL(/\/status\/module-disabled$/, FIRST_LOAD);
      await expect(page.locator('mk-side-menu').getByRole('link', { name: TITLE[combo.locale], exact: true })).toHaveCount(0);
    });

    test('a cashier with only the till sees the till and nothing else', async ({ page, prepare, combo }) => {
      await prepare({ signedIn: true, modules: ['pos'], revoke: NOT_CASHIER });
      await page.goto('/pos');
      await expect(page.locator('section.till')).toBeVisible(FIRST_LOAD);
      await expect(page.locator('[data-panel]')).toHaveCount(0);
      await expect(page.locator('.tile')).toHaveCount(1);
      await expect(page.locator('section.till').getByRole('link', { name: L[combo.locale].openTill })).toHaveAttribute('href', '/pos/till');
    });

    test("a terminal's tenders are saved with a new one", async ({ page, prepare, combo }) => {
      const t = L[combo.locale];
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos/terminals/tm1');
      await expect(page.locator('li.method')).toHaveCount(2, FIRST_LOAD);
      await page.getByRole('button', { name: t.addOther }).click();
      await expect(page.locator('li.method')).toHaveCount(3);
      await page.locator('#m-ar-2').fill('محفظة إلكترونية');
      await page.locator('#m-en-2').fill('E-wallet');
      await page.locator('#m-key-2').fill('wallet');
      await page.locator('#m-acc-2').click();
      await page.getByRole('option').filter({ hasText: 'NBE-01' }).click();
      await page.locator('mk-save-bar').getByRole('button', { name: t.save }).click();
      await expect.poll(() => posRequests.some((r) => r.method === 'PUT' && r.path === '/api/pos/terminals/tm1')).toBe(true);
      const put = posRequests.find((r) => r.method === 'PUT' && r.path === '/api/pos/terminals/tm1');
      expect(put?.body).toMatchObject({
        code: 'T01',
        cashBoxId: 't1',
        rowVersion: 'AAAAAAAAD1A=',
        paymentMethods: [
          { key: 'cash', kind: 'Cash', treasuryAccountId: 't1', sortOrder: 10, isActive: true },
          { key: 'card', kind: 'Card', treasuryAccountId: 't2', sortOrder: 20 },
          { key: 'wallet', kind: 'Other', nameAr: 'محفظة إلكترونية', nameEn: 'E-wallet', treasuryAccountId: 't2', sortOrder: 30, isActive: true },
        ],
      });
      await expect(page.locator('li.method')).toHaveCount(3);
    });

    test('a device is blocked with its reason', async ({ page, prepare, combo }) => {
      const t = L[combo.locale];
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos/devices/d2');
      await expect(page.getByText('T01-02-000123').first()).toBeVisible(FIRST_LOAD);
      await page.getByRole('button', { name: t.block }).first().click();
      const dialog = page.getByRole('alertdialog').filter({ has: page.locator('#revoke-reason') });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: t.block }).click();
      await expect(dialog.locator('#revoke-reason')).toHaveAttribute('aria-invalid', 'true');
      expect(posRequests).toHaveLength(0);
      await dialog.locator('#revoke-reason').fill('فُقد التابلت');
      await dialog.getByRole('button', { name: t.block }).click();
      await expect(page.locator('#revoke-reason')).toBeHidden();
      await expect(page.locator('.banner.danger')).toBeVisible();
      const revoke = posRequests.find((r) => r.method === 'POST' && r.path === '/api/pos/devices/d2/revoke');
      expect(revoke?.body).toMatchObject({ reason: 'فُقد التابلت', acceptUntil: null });
    });

    test('a shift that cannot finish is force-closed with a count', async ({ page, prepare, combo }) => {
      const t = L[combo.locale];
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos/shifts/sh3');
      await expect(page.getByText('RICE-5').first()).toBeVisible(FIRST_LOAD);
      await page.getByRole('button', { name: t.forceClose }).first().click();
      const dialog = page.getByRole('alertdialog').filter({ has: page.locator('#force-reason') });
      await expect(dialog).toBeVisible();
      await dialog.locator('#force-reason').fill('التابلت لا يعمل');
      await dialog.locator('#force-cash').fill('4300');
      await dialog.locator('#force-cash').blur();
      await dialog.getByRole('button', { name: t.forceClose }).click();
      await expect(page.locator('#force-reason')).toBeHidden();
      const force = posRequests.find((r) => r.method === 'POST' && r.path === '/api/pos/shifts/sh3/force-close');
      expect(force?.body).toMatchObject({ reason: 'التابلت لا يعمل', counts: [{ methodKey: 'cash', counted: 4300 }] });
      await expect(page.locator('mk-pos-shift-status').first()).toContainText(t.closed);
    });

    test('the settings are saved', async ({ page, prepare, combo }) => {
      const t = L[combo.locale];
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos/settings');
      await expect(page.locator('#ps-hours')).toHaveValue(/12|١٢/, FIRST_LOAD);
      await page.getByRole('radio', { name: t.perShift }).click();
      await page.locator('#ps-hours').fill('8');
      await page.locator('#ps-hours').blur();
      await page.locator('#ps-footer-en').fill('See you soon.');
      await page.locator('mk-save-bar').getByRole('button', { name: t.save }).click();
      await expect.poll(() => posRequests.some((r) => r.method === 'PUT' && r.path === '/api/pos/settings')).toBe(true);
      const put = posRequests.find((r) => r.method === 'PUT' && r.path === '/api/pos/settings');
      expect(put?.url.searchParams.get('companyId')).toBe('c1');
      expect(put?.body).toMatchObject({ glMode: 'PerShift', allowOffline: true, shiftAlertHours: 8, varianceAlertAmount: 50, receiptFooterEn: 'See you soon.' });
    });

    test('a supervisor sets their PIN, typed twice and never shown back', async ({ page, prepare, combo }) => {
      const t = L[combo.locale];
      await prepare({ signedIn: true, modules: ['pos'] });
      await page.goto('/pos/settings/pin');
      await expect(page.locator('#pin-new')).toBeVisible(FIRST_LOAD);
      await expect(page.locator('#pin-new')).toHaveAttribute('type', 'password');
      await page.locator('#pin-new').fill('2468');
      await page.locator('#pin-repeat').fill('2486');
      await page.getByRole('button', { name: t.setPin }).click();
      await expect(page.getByText(t.mismatch).first()).toBeVisible();
      expect(posRequests).toHaveLength(0);
      await page.locator('#pin-repeat').fill('2468');
      await page.getByRole('button', { name: t.setPin }).click();
      await expect(page.locator('.form-ok')).toContainText(t.pinSaved);
      expect(posRequests.find((r) => r.method === 'PUT' && r.path === '/api/pos/pin')?.body).toEqual({ pin: '2468' });
      await expect(page.locator('#pin-new')).toHaveValue('');
      await expect(page.locator('#pin-repeat')).toHaveValue('');
    });
  });
});


/**
 * The cashier's till (/pos/till, full screen): this browser registers as device T01-01 (e2e/mocks/pos.ts, the till section), opens a
 * shift with a float, scans a barcode and a scale label, takes cash with change, prints, closes the shift with a count by notes and
 * coins; a sale made offline waits in the queue and is sent when the connection is back; a sale the server rejects shows its reason in
 * the queue panel. Its screens in every language × theme × density (baselines …/pos/till-*.png).
 */
test.describe('pos till', () => {
  test.describe.configure({ timeout: 120_000 });

  const TILL = {
    ar: { register: 'تسجيل هذا الجهاز نقطةَ بيع', action: 'تسجيل', openQueue: 'فتح الطابور', newSale: 'بيع جديد', offline: 'غير متصل', oneWaiting: 'عنصر واحد ينتظر', closed: 'أُغلقت الوردية T01-01-S0043' },
    en: { register: 'Register this device as a till', action: 'Register', openQueue: 'Open the queue', newSale: 'New sale', offline: 'Offline', oneWaiting: '1 waiting', closed: 'Shift T01-01-S0043 closed' },
  };
  const NUMBER_INVALID = { ar: 'الرقم ليس من سلسلة ترقيم الجهاز.', en: "The number is not of the device's series." };
  const RICE = '6221234500011';
  /** A scale label: prefix 20, scale code 00123 (the cheese), 500 g, its check digit. */
  const CHEESE_500G = '2000123005003';

  type Sent = { kind: string; clientId: string; offline: boolean; sale?: Record<string, unknown> | null; shiftClose?: Record<string, unknown> | null };
  const synced = (): Sent[] => tillRequests.filter((r) => r.path === '/api/pos/device/sync').flatMap((r) => (r.body?.['items'] as Sent[] | undefined) ?? []);

  /** Opens the till on a new browser (no device yet), registers it on T01 and opens a shift with a float. */
  async function startTill(page: Page, prepare: (o?: object) => Promise<unknown>, locale: 'ar' | 'en', shot?: (name: string) => Promise<void>): Promise<void> {
    await prepare({ signedIn: true, modules: ['pos'] });
    await page.addInitScript(() => {
      (window as unknown as { __printed: number }).__printed = 0;
      window.print = () => {
        (window as unknown as { __printed: number }).__printed++;
      };
    });
    await page.goto('/pos/till');
    await expect(page.getByRole('heading', { name: TILL[locale].register })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('mk-side-menu, mk-bottom-bar, mk-nav-rail')).toHaveCount(0);
    await page.getByRole('radio', { name: /T01/ }).click();
    await shot?.('till-register');
    await page.getByRole('button', { name: TILL[locale].action, exact: true }).click();
    await expect(page.getByTestId('till-open-shift')).toBeVisible({ timeout: 15_000 });
    await page.locator('#till-float').fill('500');
    await page.locator('#till-float').blur();
    await shot?.('till-open-shift');
    await page.getByTestId('till-open-shift').click();
    await expect(page.getByTestId('till-barcode')).toBeVisible();
    await expect(page.getByTestId('till-shift-status')).toContainText('T01-01-S0043');
  }

  async function scan(page: Page, code: string): Promise<void> {
    const box = page.getByTestId('till-barcode');
    await box.fill(code);
    await box.press('Enter');
  }

  test('sells online: open a shift, scan, pay cash with change, print, close with a count, Z report', async ({ page, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await startTill(page, prepare, combo.locale);

    await scan(page, RICE);
    await scan(page, CHEESE_500G);
    await expect(page.getByTestId('till-cart-lines').locator('li')).toHaveCount(2);
    // 85.50 + 0.5 kg × 240.00
    await expect(page.getByTestId('till-total')).toContainText('205.50');

    await page.getByTestId('till-pay').click();
    await expect(page.getByTestId('till-pay-due')).toContainText('205.50');
    await page.locator('#till-tender-cash').fill('300');
    await page.locator('#till-tender-cash').blur();
    await expect(page.getByTestId('till-change')).toContainText('94.50');
    await page.getByTestId('till-pay-confirm').click();

    await expect(page.locator('mk-till-receipt').first()).toContainText('T01-01-000132');
    await expect(page.locator('mk-till-receipt mk-qr-code').first()).toBeVisible();
    await page.getByTestId('till-print').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);

    const sale = synced().find((i) => i.kind === 'Sale');
    expect(sale?.offline).toBe(false);
    expect(sale?.sale).toMatchObject({ number: 'T01-01-000132', total: 205.5, pricesIncludeTax: true, tenders: [{ methodKey: 'cash', amount: 300, reference: null }] });
    expect((sale?.sale?.['lines'] as { barcode: string | null; scaleWeight: number | null }[])[1]).toMatchObject({ barcode: CHEESE_500G, scaleWeight: 0.5 });
    expect((sale?.sale?.['eReceipt'] as { uuid: string }).uuid).toMatch(/^[0-9a-f]{64}$/);
    expect(synced().find((i) => i.kind === 'ShiftOpen')).toMatchObject({ offline: false, shiftOpen: { number: 'T01-01-S0043', openingFloat: 500 } });

    await page.getByRole('button', { name: TILL[combo.locale].newSale }).click();
    await page.locator('nav button[data-action="close"]').click();
    // 500 float + 205.50 cash sales, counted by notes and coins.
    await page.locator('#till-den-200').fill('3');
    await page.locator('#till-den-100').fill('1');
    await page.locator('#till-den-5').fill('1');
    await page.locator('[id="till-den-0.5"]').fill('1');
    await page.locator('[id="till-den-0.5"]').blur();
    await expect(page.getByTestId('till-counted')).toContainText('705.50');
    await page.getByTestId('till-close-confirm').click();

    await expect(page.getByRole('heading', { name: TILL[combo.locale].closed })).toBeVisible();
    await expect(page.locator('mk-till-open-shift mk-till-shift-report')).toBeVisible();
    const close = synced().find((i) => i.kind === 'ShiftClose');
    expect(close?.shiftClose).toMatchObject({ counts: [{ methodKey: 'cash', counted: 705.5 }], receiptIds: [sale?.clientId], cashMovementIds: [] });
  });

  test('sells offline: the sale waits in the queue and is sent when the connection is back', async ({ page, context, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await startTill(page, prepare, combo.locale);

    await context.setOffline(true);
    await expect(page.getByTestId('till-connection')).toContainText(TILL[combo.locale].offline);
    await scan(page, RICE);
    await page.getByTestId('till-pay').click();
    await page.getByTestId('till-pay-confirm').click();
    await expect(page.locator('mk-till-receipt').first()).toContainText('T01-01-000132');
    await page.getByRole('button', { name: TILL[combo.locale].newSale }).click();
    await expect(page.getByTestId('till-queue-count')).toContainText(TILL[combo.locale].oneWaiting);
    expect(synced().some((i) => i.kind === 'Sale')).toBe(false);

    await context.setOffline(false);
    await expect.poll(() => synced().find((i) => i.kind === 'Sale')?.sale?.['number'], { timeout: 20_000 }).toBe('T01-01-000132');
    expect(synced().find((i) => i.kind === 'Sale')).toMatchObject({ kind: 'Sale', offline: true });
    await expect(page.getByTestId('till-queue-count')).toHaveCount(0, { timeout: 20_000 });
  });

  test('a sale the server rejects shows its reason in the queue panel', async ({ page, context, prepare, combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
    await startTill(page, prepare, combo.locale);
    till.answer = (item) => (item.kind === 'Sale' ? { status: 'Rejected', code: 'POS_NUMBER_INVALID' } : null);

    await context.setOffline(true);
    await scan(page, RICE);
    await page.getByTestId('till-pay').click();
    await page.getByTestId('till-pay-confirm').click();
    await page.getByRole('button', { name: TILL[combo.locale].newSale }).click();
    await context.setOffline(false);

    await page.getByRole('button', { name: TILL[combo.locale].openQueue }).first().click({ timeout: 20_000 });
    const row = page.locator('[data-testid="till-queue-row"][data-state="rejected"]');
    await expect(row).toContainText('T01-01-000132');
    await expect(row).toContainText(NUMBER_INVALID[combo.locale]);
  });

  test('screens', async ({ page, prepare, combo }) => {
    const shot = async (name: string) => {
      await settle(page);
      await expect(page).toHaveScreenshot(moduleShot('pos', name));
    };
    await startTill(page, prepare, combo.locale, shot);

    await scan(page, RICE);
    await scan(page, CHEESE_500G);
    await scan(page, '2*6221234500035');
    await expect(page.getByTestId('till-cart-lines').locator('li')).toHaveCount(3);
    await shot('till-selling');

    await page.getByTestId('till-pay').click();
    await page.locator('#till-tender-cash').fill('600');
    await page.locator('#till-tender-cash').blur();
    await shot('till-payment');
    await page.getByTestId('till-pay-confirm').click();
    await expect(page.locator('mk-till-receipt').first()).toContainText('T01-01-000132');
    await shot('till-receipt');
    await page.getByRole('button', { name: TILL[combo.locale].newSale }).click();

    await page.getByTestId('till-connection').click();
    await expect(page.locator('[data-testid="till-queue-row"]').first()).toBeVisible();
    await shot('till-queue');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.locator('nav button[data-action="close"]').click();
    await page.locator('#till-den-200').fill('5');
    await page.locator('#till-den-50').fill('1');
    await page.locator('#till-den-50').blur();
    await shot('till-close');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.keyboard.press('F1');
    await expect(page.getByRole('dialog')).toBeVisible();
    await shot('till-help');
  });
});
