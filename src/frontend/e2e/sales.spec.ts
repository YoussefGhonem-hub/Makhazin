import { expect, moduleShot, settle, test, type Page } from './fixtures';
import { SALES_DOCUMENT_TYPES, salesRequests } from './mocks/sales';

/**
 * Sales (P12) in the browser, with the API mocked (e2e/mocks/sales.ts and the shared lookups). The main screens as screenshots in every
 * language × theme × density (e2e/baselines/<platform>/<project>/sales/), and the behaviours once per language: the hub, the module
 * switched off, a quotation the customer accepted copied into an order, the credit limit stopping a submit, an order's delivery made and
 * filled by a barcode scanner, a posted invoice's Collect link, a price below the minimum sent for approval, cost and margin hidden from a
 * rep, the settings saved, the price check, and an expired quotation answered from its public link.
 */
const L = {
  ar: {
    title: 'المبيعات',
    today: 'مبيعات اليوم',
    acceptedBy: 'قبله د. نور الدين سالم',
    toOrder: 'إنشاء أمر بيع',
    createOrder: 'إنشاء الأمر',
    submit: 'إرسال للاعتماد',
    blocked: 'حد الائتمان يمنع هذا المستند',
    deliver: 'تسليم',
    createDelivery: 'إنشاء الإذن',
    collect: 'تحصيل',
    remaining: 'المتبقي',
    needsApproval: 'يحتاج اعتمادًا قبل الترحيل بسبب',
    belowMinimum: 'تحت الحد الأدنى',
    cost: 'التكلفة',
    margin: 'هامش الربح',
    margins: 'هامش الربح لكل فاتورة',
    netSales: 'صافي المبيعات',
    save: 'حفظ',
    expired: 'انتهت صلاحية عرض السعر',
    accept: 'قبول',
    netPrice: 'صافي سعر الوحدة',
    attention: 'يحتاج إلى انتباه',
  },
  en: {
    title: 'Sales',
    today: "Today's sales",
    acceptedBy: 'Accepted by د. نور الدين سالم',
    toOrder: 'Create order',
    createOrder: 'Create the order',
    submit: 'Submit for approval',
    blocked: 'The credit limit blocks this document',
    deliver: 'Deliver',
    createDelivery: 'Create the delivery',
    collect: 'Collect',
    remaining: 'Remaining',
    needsApproval: 'Needs approval before it can be posted, because of',
    belowMinimum: 'Below minimum',
    cost: 'Cost',
    margin: 'Margin',
    margins: 'Margin per invoice',
    netSales: 'Net sales',
    save: 'Save',
    expired: 'This quotation expired on',
    accept: 'Accept',
    netPrice: 'Net unit price',
    attention: 'Needs attention',
  },
};
const FIRST_LOAD = { timeout: 30_000 };

/** The sales document types for this page only (the documents fixtures stay as they are). */
async function withDocumentTypes(page: Page): Promise<void> {
  await page.route('**/api/document-types', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SALES_DOCUMENT_TYPES) }));
}

/** The invoice's journal entries (the accounting module's endpoint, answered for this page only). */
async function withJournal(page: Page): Promise<void> {
  const entry = {
    id: 'je1', entryNumber: 1042, companyId: 'c1', date: '2026-11-19', kind: 'Standard', origin: 'Document', sourceType: 'sa.invoice', sourceId: 'inv2', sourceNumber: 'INV-2026-000233',
    step: 'main', description: null, reference: null, currencyCode: 'EGP', exchangeRate: 1, totalDebitBase: 6_982.5, totalCreditBase: 6_982.5, reversalOfEntryId: null,
    postedAt: '2026-11-19T10:00:00Z', postedBy: null,
    lines: [
      { lineNo: 1, accountId: 'a1103', accountCode: '1103', accountNameAr: 'العملاء', accountNameEn: 'Accounts receivable', branchId: 'b1', costCenterId: null, projectId: null, salesRepId: 'r1', partnerId: 'p1', currencyCode: 'EGP', exchangeRate: 1, debit: 6_982.5, credit: 0, debitBase: 6_982.5, creditBase: 0, description: null, reference: null },
      { lineNo: 2, accountId: 'a4101', accountCode: '4101', accountNameAr: 'إيرادات المبيعات', accountNameEn: 'Sales revenue', branchId: 'b1', costCenterId: null, projectId: null, salesRepId: 'r1', partnerId: null, currencyCode: 'EGP', exchangeRate: 1, debit: 0, credit: 6_125, debitBase: 0, creditBase: 6_125, description: null, reference: null },
      { lineNo: 3, accountId: 'a2102', accountCode: '2102', accountNameAr: 'ضريبة القيمة المضافة المستحقة', accountNameEn: 'Output VAT payable', branchId: 'b1', costCenterId: null, projectId: null, salesRepId: null, partnerId: null, currencyCode: 'EGP', exchangeRate: 1, debit: 0, credit: 857.5, debitBase: 0, creditBase: 857.5, description: null, reference: null },
    ],
  };
  await page.route((url) => url.pathname === '/api/accounting/entries', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([entry]) }));
}

const requested = (method: string, path: string) => salesRequests.filter((r) => r.method === method && r.path === path);

test.beforeEach(() => {
  salesRequests.length = 0;
});

test.describe('sales screens', () => {
  test.describe.configure({ timeout: 90_000 });

  test('home', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'], grant: ['tr.receipts.create'] });
    await page.goto('/sales');
    await expect(page.locator('.kpi', { hasText: L[combo.locale].today }).locator('strong bdi')).toHaveText(/\d/, FIRST_LOAD);
    await expect(page.getByText('INV-2026-000198').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('sales', 'home'));
  });

  test('quotation', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await withDocumentTypes(page);
    await page.goto('/sales/quotations/q2');
    await expect(page.getByText(L[combo.locale].acceptedBy)).toBeVisible(FIRST_LOAD);
    await expect(page.getByText('QT-2026-000041').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('sales', 'quotation'));
  });

  test('order', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await withDocumentTypes(page);
    await page.goto('/sales/orders/o2');
    await expect(page.getByText('SO-2026-000118').first()).toBeVisible(FIRST_LOAD);
    await expect(page.getByText('QT-2026-000041').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('sales', 'order'));
  });

  test('invoice', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'], grant: ['tr.receipts.create'] });
    await withDocumentTypes(page);
    await page.goto('/sales/invoices/inv2');
    await expect(page.locator('mk-invoice-settlement').getByText(L[combo.locale].remaining)).toBeVisible(FIRST_LOAD);
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('sales', 'invoice'));
  });

  test('delivery', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await withDocumentTypes(page);
    await page.goto('/sales/deliveries/d1');
    await expect(page.getByText('DLV-D-0004').first()).toBeVisible(FIRST_LOAD);
    await expect(page.getByText('RICE-5').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('sales', 'delivery'));
  });

  test('settings', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await page.goto('/sales/settings');
    await expect(page.locator('#s-validity')).toBeVisible(FIRST_LOAD);
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('sales', 'settings'));
  });

  test('sales report', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await page.goto('/sales/reports/sales?groupBy=customer');
    await expect(page.getByText('C-0001').first()).toBeVisible(FIRST_LOAD);
    await settle(page);
    await expect(page).toHaveScreenshot(moduleShot('sales', 'report'));
  });
});

test.describe('sales', () => {
  test.beforeEach(({ combo }) => {
    test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
  });

  test('the menu opens the module', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await page.goto('/');
    const entry = page.locator('mk-side-menu').getByRole('link', { name: L[combo.locale].title, exact: true });
    await expect(entry).toBeVisible(FIRST_LOAD);
    await entry.click();
    await expect(page).toHaveURL(/\/sales$/);
    await expect(page.getByText(L[combo.locale].attention)).toBeVisible();
  });

  test('is closed when the module is off for the tenant', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true });
    await page.goto('/sales');
    await expect(page).toHaveURL(/\/status\/module-disabled$/, FIRST_LOAD);
    await expect(page.locator('mk-side-menu').getByRole('link', { name: L[combo.locale].title, exact: true })).toHaveCount(0);
  });

  test('an accepted quotation becomes an order (Copy From)', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await withDocumentTypes(page);
    await page.goto('/sales/quotations/q2');
    await page.getByRole('button', { name: L[combo.locale].toOrder }).click(FIRST_LOAD);
    await page.getByRole('button', { name: L[combo.locale].createOrder }).click();
    await expect(page).toHaveURL(/\/sales\/orders\/o2$/);
    const copy = requested('POST', '/api/sales/quotations/q2/order');
    expect(copy).toHaveLength(1);
    // Every line with all that remains: the server copies them all.
    expect(copy[0].body).toMatchObject({ documentDate: '2026-11-22', warehouseId: 'w1', lines: null });
  });

  test('the credit limit stops a submit with its figures', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'], revoke: ['sensitive.exceedCreditLimit'] });
    await withDocumentTypes(page);
    await page.goto('/sales/orders/o1');
    await expect(page.locator('mk-sales-credit-panel')).toBeVisible(FIRST_LOAD);
    await page.getByRole('button', { name: L[combo.locale].submit }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText(L[combo.locale].blocked)).toBeVisible();
    await expect(dialog.locator('.over').first()).toBeVisible();
    expect(salesRequests.filter((r) => r.path.endsWith('/submit'))).toHaveLength(0);
  });

  test('an order is delivered in part and a scanner fills the delivery', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await withDocumentTypes(page);
    await page.goto('/sales/orders/o2');
    await page.getByRole('button', { name: L[combo.locale].deliver, exact: true }).click(FIRST_LOAD);
    await page.getByRole('button', { name: L[combo.locale].createDelivery }).click();
    await expect(page).toHaveURL(/\/sales\/deliveries\/d1$/);
    expect(requested('POST', '/api/sales/orders/o2/delivery')[0].body).toMatchObject({ warehouseId: 'w1', lines: null });
    // A hardware scanner types the whole code within milliseconds and ends with Enter (sent in one burst, so a busy machine cannot slow it).
    await expect(page.getByText('RICE-5').first()).toBeVisible(FIRST_LOAD);
    await page.evaluate((code) => {
      for (const key of [...code, 'Enter']) document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }, '6221234500011');
    await expect(page.locator('.feedback')).toBeVisible();
    await expect(page.locator('tbody tr').first().locator('mk-number-input input')).toHaveValue(/14|١٤/);
  });

  test('a posted invoice collects through the receipt voucher of its open item', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'], grant: ['tr.receipts.create'] });
    await withDocumentTypes(page);
    await page.goto('/sales/invoices/inv2');
    const collect = page.locator('mk-invoice-settlement').getByRole('link', { name: L[combo.locale].collect });
    await expect(collect).toBeVisible(FIRST_LOAD);
    const href = (await collect.getAttribute('href')) ?? '';
    expect(href).toContain('/treasury/receipts/new');
    expect(href).toContain('partner=p1');
    expect(href).toContain('sourceType=sa.invoice');
    expect(href).toContain('sourceId=inv2');
  });

  test('the journal entry number opens the entry in Accounting, plain text without it', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['sales', 'accounting'], grant: ['gl.reports.view'] });
    await withDocumentTypes(page);
    await withJournal(page);
    await page.goto('/sales/invoices/inv2');
    const journal = page.locator('mk-sales-journal');
    await expect(journal.getByRole('link', { name: /1042|١٠٤٢/ })).toHaveAttribute('href', '/accounting/entries/je1', FIRST_LOAD);
    await expect(journal.getByText('1103')).toBeVisible();
  });

  test('the journal entry number is plain text when the accounting module is off', async ({ page, prepare }) => {
    await prepare({ signedIn: true, modules: ['sales'], grant: ['gl.reports.view'] });
    await withDocumentTypes(page);
    await withJournal(page);
    await page.goto('/sales/invoices/inv2');
    const journal = page.locator('mk-sales-journal');
    await expect(journal.getByText(/1042|١٠٤٢/)).toBeVisible(FIRST_LOAD);
    await expect(journal.getByRole('link')).toHaveCount(0);
  });

  test('a price below the minimum is flagged and sends the quotation for approval', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await withDocumentTypes(page);
    await page.goto('/sales/quotations/q1');
    await expect(page.getByText(L[combo.locale].needsApproval)).toBeVisible(FIRST_LOAD);
    await expect(page.locator('mk-sales-lines').getByText(L[combo.locale].belowMinimum)).toBeVisible();
  });

  test('a rep never sees cost or margin, in documents, lists or reports', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'], grant: ['gl.reports.view'], revoke: ['sensitive.viewCost', 'sensitive.viewMargin'] });
    await withDocumentTypes(page);
    await withJournal(page);
    await page.goto('/sales/invoices/inv2');
    await expect(page.getByText('INV-2026-000233').first()).toBeVisible(FIRST_LOAD);
    // Nor the journal, whose entries carry the cost of goods.
    await expect(page.locator('mk-sales-journal section')).toHaveCount(0);
    const lines = page.locator('mk-sales-lines');
    await expect(lines.getByText(L[combo.locale].cost, { exact: true })).toHaveCount(0);
    await expect(lines.getByText(L[combo.locale].margin, { exact: true })).toHaveCount(0);
    await page.goto('/sales/invoices');
    await expect(page.getByText('INV-2026-000233').first()).toBeVisible(FIRST_LOAD);
    await expect(page.getByRole('columnheader', { name: L[combo.locale].cost })).toHaveCount(0);
    await page.goto('/sales/reports');
    await expect(page.getByRole('link', { name: L[combo.locale].margins })).toHaveCount(0);
    await page.goto('/sales/reports/sales');
    await expect(page.getByText('C-0001').first()).toBeVisible(FIRST_LOAD);
    await expect(page.getByRole('columnheader', { name: L[combo.locale].cost })).toHaveCount(0);
    await expect(page.getByRole('columnheader', { name: L[combo.locale].margin, exact: true })).toHaveCount(0);
  });

  test('the settings are saved for the company', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await page.goto('/sales/settings');
    const validity = page.locator('#s-validity');
    await expect(validity).toBeVisible(FIRST_LOAD);
    await validity.fill('21');
    await page.getByRole('button', { name: L[combo.locale].save, exact: true }).click();
    await expect.poll(() => requested('PUT', '/api/sales/settings').length).toBe(1);
    expect(requested('PUT', '/api/sales/settings')[0].body).toMatchObject({ quotationValidityDays: 21, belowMinimumAction: 'Approval', creditControl: 'Block' });
  });

  test('the price check answers what a line would get', async ({ page, prepare, combo }) => {
    await prepare({ signedIn: true, modules: ['sales'] });
    await page.goto('/sales/price-check');
    const item = page.locator('#pc-item');
    await expect(item).toBeVisible(FIRST_LOAD);
    await item.click();
    // A scanned barcode picks the item.
    await page.keyboard.type('6221234500011', { delay: 5 });
    await page.keyboard.press('Enter');
    await expect(page.getByText(L[combo.locale].netPrice)).toBeVisible();
    await expect(page.locator('.facts .hero bdi')).toHaveText(/245|٢٤٥/);
  });

  test('every sales screen opens without an error', async ({ page, prepare }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(`${page.url()}: ${error.message}`));
    await prepare({ signedIn: true, modules: ['sales'] });
    await withDocumentTypes(page);
    const screens = [
      '/sales/quotations',
      '/sales/quotations/new',
      '/sales/orders',
      '/sales/orders/new?customer=p1',
      '/sales/deliveries',
      '/sales/deliveries/pending',
      '/sales/invoices',
      '/sales/invoices/new?direct=1',
      '/sales/returns',
      '/sales/credit-notes',
      '/sales/credit-notes/new?invoice=inv2',
      '/sales/price-lists',
      '/sales/price-lists/new',
      '/sales/item-prices?item=i1',
      '/sales/discounts',
      '/sales/discounts/new',
      '/sales/reps',
      '/sales/reps/new',
      '/sales/customers',
      '/sales/customers/p1',
      '/sales/reports',
      '/sales/reports/open-orders',
      '/sales/reports/commissions',
      '/sales/reports/invoice-margins',
    ];
    for (const url of screens) {
      await page.goto(url);
      await expect(page.locator('mk-page h1, mk-document-page h1').first(), url).toBeVisible(FIRST_LOAD);
      await expect(page.locator('mk-skeleton, mk-skeleton-list'), url).toHaveCount(0, FIRST_LOAD);
    }
    expect(errors).toEqual([]);
  });

  test('an expired quotation can no longer be accepted from its link', async ({ page, prepare, combo }) => {
    await prepare();
    await page.goto('/s/tok-quote');
    await expect(page.getByText('QT-2026-000039')).toBeVisible(FIRST_LOAD);
    await page.locator('#responder-name').fill('Nour');
    await page.getByRole('button', { name: L[combo.locale].accept, exact: true }).click();
    await expect(page.getByText(L[combo.locale].expired)).toBeVisible();
    await expect(page.getByRole('button', { name: L[combo.locale].accept, exact: true })).toHaveCount(0);
  });
});
