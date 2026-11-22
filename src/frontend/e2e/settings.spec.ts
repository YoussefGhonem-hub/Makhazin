import { expect, test } from './fixtures';
import { settingsRequests } from './mocks/settings';

// Behaviour of the settings screens (P3/P4), with the API mocked (e2e/mocks/settings.ts). They run
// in two projects (Arabic desktop and English touch) rather than in every combination.
test.beforeEach(({}, info) => {
  test.skip(info.project.name !== 'ar-light-desktop' && info.project.name !== 'en-light-touch', 'settings flows run in two projects only');
  // Lazy settings bundles on a cold dev server can take a while to arrive.
  test.setTimeout(90_000);
  settingsRequests.length = 0;
});

const FIRST_LOAD = { timeout: 20_000 };

test('number series: tokens build the pattern and the next number is previewed', async ({ page, prepare, combo }) => {
  await prepare({ signedIn: true });
  await page.goto('/settings/number-series');
  await expect(page.getByText('SR-2026-00128').first()).toBeVisible(FIRST_LOAD);
  await page.getByText('SR-2026-00128').first().click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(page.locator('#pattern')).toHaveValue('{PREFIX}-{YYYY}-{SEQ}');
  // The document type of a saved series cannot change.
  await expect(page.locator('#documentTypeKey')).toBeDisabled();
  const preview = page.getByTestId('series-preview');
  await expect(preview).toHaveText('SR-2026-00001');

  // An unknown token is pointed out; {SEQ} is required.
  await page.locator('#pattern').fill('SR-{DAY}');
  await expect(dialog.getByRole('alert')).toHaveCount(2);

  await page.locator('#pattern').fill('');
  for (const token of ['{PREFIX}', '{YY}', '{MM}', '{SEQ}']) {
    await dialog.locator('.token', { hasText: token }).click();
  }
  await expect(page.locator('#pattern')).toHaveValue('{PREFIX}{YY}{MM}{SEQ}');
  await expect(preview).toHaveText('SR261100001');
  await expect(dialog.getByRole('alert')).toHaveCount(0);

  await dialog.getByRole('button', { name: combo.locale === 'ar' ? 'حفظ' : 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  const put = settingsRequests.find((r) => r.method === 'PUT' && r.path === '/api/number-series/s1');
  expect(put?.body).toMatchObject({ documentTypeKey: 'samples.request', pattern: '{PREFIX}{YY}{MM}{SEQ}', prefix: 'SR', padding: 5, rowVersion: 'AAAAAAAAB9o=' });
});

test('approval rule editor: conditions, ordered steps of roles and people', async ({ page, prepare, combo }) => {
  const ar = combo.locale === 'ar';
  await prepare({ signedIn: true });
  await page.goto('/settings/approval-rules/new');
  await expect(page.locator('#nameAr')).toBeVisible(FIRST_LOAD);

  // Nothing filled in: the save bar does not send, the names say they are required.
  const saveBar = page.locator('mk-save-bar');
  await saveBar.getByRole('button', { name: ar ? 'إنشاء' : 'Create' }).click();
  await expect(page.locator('#nameAr')).toHaveAttribute('aria-invalid', 'true');
  expect(settingsRequests).toHaveLength(0);

  await page.locator('#nameAr').fill('المبالغ الكبيرة');
  await page.locator('#nameEn').fill('Large amounts');
  await page.getByRole('button', { name: ar ? 'إضافة شرط' : 'Add a condition' }).click();
  await page.locator('#value-0').fill('5000');
  await page.locator('#value-0').blur();

  // Step 1: anyone with the Accountant role.
  await page.locator('#approver-0').click();
  await page.getByRole('option', { name: ar ? 'المحاسب' : 'Accountant' }).click();

  // Step 2: a person; then moved up to come first.
  await page.getByRole('button', { name: ar ? 'إضافة خطوة' : 'Add a step' }).click();
  const second = page.locator('li.step').nth(1);
  await second.getByRole('radio', { name: ar ? 'شخص' : 'Person' }).click();
  // The people come from /api/users/lookup (shared with the documents fixtures): take the first.
  await page.locator('#approver-1').click();
  const person = page.getByRole('option').first();
  const personName = (await person.locator('.option-label').innerText()).trim();
  await person.click();
  await second.getByRole('button', { name: ar ? 'نقل لأعلى' : 'Move up' }).click();
  await expect(page.locator('li.step').first()).toContainText(personName);

  await saveBar.getByRole('button', { name: ar ? 'إنشاء' : 'Create' }).click();
  await expect(page).toHaveURL(/\/settings\/approval-rules\/ar9$/);
  const post = settingsRequests.find((r) => r.method === 'POST' && r.path === '/api/approval-rules');
  expect(post?.body).toMatchObject({
    documentTypeKey: 'samples.request',
    nameAr: 'المبالغ الكبيرة',
    nameEn: 'Large amounts',
    conditions: [{ fact: 'amount', operator: 'GreaterOrEqual', value: 5000 }],
    steps: [
      { order: 1, approverRoleId: null },
      { order: 2, approverUserId: null, approverRoleId: 'r2' },
    ],
  });
  expect((post?.body as { steps: { approverUserId: string | null }[] }).steps[0].approverUserId).toBeTruthy();
});

test('audit log: a change opens with its fields before and after', async ({ page, prepare, combo }) => {
  await prepare({ signedIn: true });
  await page.goto('/settings/audit');
  await expect(page.getByText('PrintTemplate').first()).toBeVisible(FIRST_LOAD);
  await expect(page.getByText('CustomFieldDefinition').first()).toBeVisible();

  await page.getByText('PrintTemplate').first().click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  const diff = drawer.getByTestId('audit-diff');
  await expect(diff).toContainText('A4 — with bank details');
  const nameRow = diff.locator('tr', { hasText: 'Name' });
  await expect(nameRow.locator('.before')).toHaveText('A4');
  await expect(nameRow.locator('.after')).toHaveText('A4 — with bank details');
  await expect(drawer).toContainText(combo.locale === 'ar' ? 'سارة أحمد' : 'سارة أحمد');

  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
});
