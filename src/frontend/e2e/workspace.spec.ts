import { expect, settle, test, type Page } from './fixtures';

/**
 * Workspace services (P4) with the API mocked (e2e/mocks/workspace.ts): the notifications panel,
 * the import wizard with problems, the command palette and the recycle bin, in every combination
 * of language, theme and density.
 */
const shot = { animations: 'disabled' as const, caret: 'hide' as const };

/** No live connection in tests: the hub is refused, the bell keeps the loaded list. */
async function noHub(page: Page): Promise<void> {
  await page.route('**/hubs/**', (route) => route.abort());
}

test('notifications: the bell shows the unread count and the panel lists them', async ({ page, prepare, combo }) => {
  await noHub(page);
  await prepare({ signedIn: true });
  await page.goto('/');
  await expect(page.locator('mk-ticket-card').first()).toBeVisible();
  const bell = page.locator('mk-notification-bell button').first();
  await expect(bell).toHaveAttribute('aria-label', combo.locale === 'ar' ? /إشعار/ : /2 new/);
  await expect(page.locator('mk-notification-bell mk-nav-badge')).toContainText(/2|٢/);
  await settle(page);
  await bell.click();
  const items = page.locator('.cdk-overlay-container .item');
  await expect(items).toHaveCount(4);
  await expect(items.first()).toContainText(combo.locale === 'ar' ? 'ينتظر موافقتك' : 'is waiting for your approval');
  await expect(items.nth(1)).toContainText(combo.locale === 'ar' ? 'أشار إليك' : 'mentioned you');
  await page.waitForTimeout(500);
  await expect(page).toHaveScreenshot('notifications-panel.png', shot);

  // Mark all as read: the count goes away.
  await page.locator('.cdk-overlay-container').getByRole('button', { name: combo.locale === 'ar' ? 'تعليم الكل كمقروء' : 'Mark all as read' }).click();
  await expect(page.locator('mk-notification-bell mk-nav-badge .badge')).toHaveCount(0);
});

test('import with problems: upload, match columns, the check lists the problems and the import is refused', async ({ page, prepare, combo }) => {
  await noHub(page);
  const { calls } = await prepare({ signedIn: true });
  await page.goto('/imports');
  await page.locator('a[href="/imports/org.branches"]').click();
  await expect(page.locator('mk-file-drop')).toBeVisible();

  await page.locator('mk-file-drop input[type=file]').setInputFiles({ name: 'branches.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('PK fake') });
  // Columns: suggested from the headers; the phone column is not in the file's mapping.
  await expect(page.locator('#map-companyCode')).toContainText('Company');
  await expect(page.locator('#map-phone')).toContainText(combo.locale === 'ar' ? 'لا يُستورد' : "Don't import");

  await page.locator('#import-check').click();
  await expect(page.locator('#h-validate')).toBeVisible();
  const problems = page.locator('mk-data-grid.problems');
  await expect(problems).toContainText(combo.locale === 'ar' ? 'لا توجد شركة بهذا الكود' : 'No company has this code');
  await expect(page.locator('table.preview td.bad')).toHaveCount(3);
  expect(calls).toContain('PUT /api/imports/jobs/job-1/mapping');
  await settle(page);
  // The check step starts at the top (the click above may have scrolled the page).
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    for (const element of [document.scrollingElement, ...document.querySelectorAll('main, .content, mk-page')]) element?.scrollTo?.(0, 0);
  });
  await page.locator('#h-validate').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await expect(page).toHaveScreenshot('import-problems.png', shot);

  await page.locator('#import-commit').click();
  await expect(page.getByRole('alert')).toContainText(combo.locale === 'ar' ? 'لم يتم الاستيراد' : 'Not imported');
  expect(calls).toContain('POST /api/imports/jobs/job-1/commit');
});

test('command palette: Ctrl+K, type, arrows and Enter open a record', async ({ page, prepare, combo }) => {
  test.skip(combo.density === 'touch', 'a keyboard shortcut; touch uses the search button');
  await noHub(page);
  await prepare({ signedIn: true });
  await page.goto('/');
  await expect(page.locator('mk-ticket-card').first()).toBeVisible();
  await page.keyboard.press('Control+k');
  const box = page.getByRole('combobox', { name: combo.locale === 'ar' ? 'بحث' : 'Search' });
  await expect(box).toBeFocused();
  await box.fill('sara');
  const option = page.getByRole('option').filter({ hasText: 'sara@alnoor.example' });
  await expect(option).toBeVisible();
  // The branch comes first; Down moves to the person.
  await expect(box).toHaveAttribute('aria-activedescendant', /-0$/);
  await page.keyboard.press('ArrowDown');
  await expect(option).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/settings\/users\/u2$/);
});

test('recycle bin: restore puts a record back', async ({ page, prepare, combo }) => {
  await noHub(page);
  const { calls } = await prepare({ signedIn: true });
  await page.goto('/recycle-bin');
  const row = combo.density === 'touch' ? page.locator('.cards li').filter({ hasText: 'Delta Foods' }) : page.locator('tr[data-row=data]').filter({ hasText: 'Delta Foods' });
  await expect(row).toBeVisible();
  await row.locator(`button[aria-label="${combo.locale === 'ar' ? 'إجراءات الصف' : 'Row actions'}"]`).click();
  await page.getByRole('menuitem', { name: combo.locale === 'ar' ? 'استعادة' : 'Restore' }).click();
  await expect(row).toHaveCount(0);
  expect(calls).toContain('POST /api/recycle-bin/samples.request/d1/restore');
});
