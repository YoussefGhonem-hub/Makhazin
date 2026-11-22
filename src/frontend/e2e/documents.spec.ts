import { expect, settle, test } from './fixtures';

/**
 * The documents (P3) in every language × theme × density: the document page and the approvals
 * inbox as screenshots, and two behaviours — a request through submit → approve → post → cancel,
 * and a customer accepting a shared document through its public link.
 */
const LABELS = {
  ar: { submit: 'إرسال للاعتماد', approve: 'اعتماد', post: 'ترحيل', reverse: 'إلغاء بقيد عكسي', accept: 'قبول' },
  en: { submit: 'Submit for approval', approve: 'Approve', post: 'Post', reverse: 'Cancel with a reversal', accept: 'Accept' },
};

test.describe('documents', () => {
  test.describe.configure({ timeout: 90_000 });
  test('document page', async ({ page, prepare }) => {
    await prepare({ signedIn: true });
    await page.goto('/samples/requests/r2');
    await expect(page.locator('mk-document-page h1')).toContainText('SR-2026-00128', { timeout: 30_000 });
    await expect(page.locator('mk-approval-history')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('document.png', { animations: 'disabled', caret: 'hide' });
  });

  test('approvals inbox', async ({ page, prepare }) => {
    await prepare({ signedIn: true });
    await page.goto('/approvals');
    await expect(page.getByText('SR-D000015').first()).toBeVisible({ timeout: 30_000 });
    await settle(page);
    await expect(page).toHaveScreenshot('approvals.png', { animations: 'disabled', caret: 'hide' });
  });

  test('a request goes through submit → approve → post → cancel', async ({ page, prepare, combo }) => {
    const L = LABELS[combo.locale];
    const { calls } = await prepare({ signedIn: true });
    await page.goto('/samples/requests/r1');
    const chip = page.locator('mk-document-page mk-status-chip').first();
    const actions = page.locator('mk-document-actions');
    await expect(chip).toHaveAttribute('data-tone', 'outline', { timeout: 30_000 });

    await actions.getByRole('button', { name: L.submit, exact: true }).click();
    await expect(chip).toHaveAttribute('data-tone', 'tertiary');

    await actions.getByRole('button', { name: L.approve, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('textarea').fill('OK');
    await dialog.getByRole('button', { name: L.approve, exact: true }).click();
    await expect(chip).toHaveAttribute('data-tone', 'secondary');

    await actions.getByRole('button', { name: L.post, exact: true }).click();
    await expect(chip).toHaveAttribute('data-tone', 'primary');
    await expect(page.locator('mk-document-page h1')).toContainText('SR-2026-00129');

    await actions.getByRole('button', { name: L.reverse, exact: true }).click();
    await expect(dialog).toBeVisible();
    // A reason is required.
    await dialog.getByRole('button', { name: L.reverse, exact: true }).click();
    await expect(dialog.locator('.mk-field__error')).toBeVisible();
    await dialog.locator('textarea').fill('Wrong customer');
    await dialog.getByRole('button', { name: L.reverse, exact: true }).click();
    await expect(chip).toHaveAttribute('data-tone', 'error');
    await expect(page.locator('mk-document-links')).toContainText('SR-2026-00130');

    expect(calls).toEqual(
      expect.arrayContaining([
        'POST /api/documents/samples.request/r1/submit',
        'POST /api/documents/samples.request/r1/approve',
        'POST /api/documents/samples.request/r1/post',
        'POST /api/documents/samples.request/r1/cancel',
      ]),
    );
  });

  test('a customer accepts a shared document', async ({ page, prepare, combo }) => {
    const { calls } = await prepare();
    await page.goto('/s/tok-approval');
    await expect(page.locator('.facts')).toContainText('SR-2026-00128', { timeout: 30_000 });
    await page.locator('#responder-name').fill('Mona');
    await page.locator('#responder-comment').fill('Quantities confirmed');
    await page.getByRole('button', { name: LABELS[combo.locale].accept, exact: true }).click();
    await expect(page.locator('.message.success')).toBeVisible();
    expect(calls).toContain('POST /api/public/share/tok-approval/respond');
  });

  test('an expired link says so', async ({ page, prepare }) => {
    await prepare();
    await page.goto('/s/tok-expired');
    await expect(page.getByRole('alert')).toContainText(/انتهت|expired/, { timeout: 30_000 });
  });
});
