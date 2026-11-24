import { expect, test } from './fixtures';

/**
 * The UI kit gallery (/dev/ui, development builds only) in every combination of language, theme
 * and density: each section of components in its states, then an open dialog and an open select.
 * One page load per project (the page is long and has every component on it).
 */
const shot = { animations: 'disabled' as const, caret: 'hide' as const, timeout: 20_000 };

test('ui kit gallery', async ({ page, prepare }) => {
  test.setTimeout(180_000);
  await prepare();
  await page.goto('/dev/ui');
  await expect(page.locator('#grid table, #grid .cards')).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);

  for (const section of ['buttons', 'fields', 'choices', 'pickers', 'overlays', 'layout', 'grid']) {
    const element = page.locator(`#${section}`);
    await element.scrollIntoViewIfNeeded();
    await expect(element, section).toHaveScreenshot(`gallery-${section}.png`, shot);
  }

  // A dialog: focus goes to its first field, Escape closes it and focus returns to the button.
  const opener = page.locator('#open-dialog');
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#d-email')).toBeFocused();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot('gallery-dialog.png', shot);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();

  // A select opened from the keyboard; Down + Enter picks the next branch.
  const trigger = page.locator('#g-branch');
  await trigger.scrollIntoViewIfNeeded();
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot('gallery-select.png', shot);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toContainText(/Alexandria|الإسكندرية/);

  // The Stage 2 building blocks, once their reference data (e2e/mocks/lookups.ts) has arrived:
  // pickers, the line editor, the totals panel and the report frame.
  const pickers = page.locator('#erp-pickers');
  await pickers.scrollIntoViewIfNeeded();
  await expect(pickers).toContainText('C-0001', { timeout: 15_000 });
  await expect(pickers).toContainText('1101');
  await expect(pickers.locator('#e-item')).not.toHaveValue('');
  await expect(pickers.locator('#e-rate')).toHaveValue('48.75');
  await expect(page.locator('#erp-lines')).toContainText('5101');
  await expect(page.locator('#erp-report')).toContainText('C-0004', { timeout: 15_000 });
  await page.waitForTimeout(400);
  for (const section of ['erp-pickers', 'erp-lines', 'erp-totals', 'erp-report']) {
    const element = page.locator(`#${section}`);
    await element.scrollIntoViewIfNeeded();
    await expect(element, section).toHaveScreenshot(`gallery-${section}.png`, shot);
  }
});

test('line editor keyboard: Enter moves along the row and adds a line at the end', async ({ page, prepare, combo }) => {
  test.skip(combo.density !== 'desktop' || combo.theme !== 'light', 'Behaviour: once per language');
  await prepare();
  await page.goto('/dev/ui');
  const lines = page.locator('#erp-lines mk-line-editor').first();
  await expect(lines.locator('tbody tr[data-line]')).toHaveCount(2, { timeout: 30_000 });
  const lastPrice = lines.locator('tbody tr[data-line="1"] [data-edit="unitPrice"] input');
  await lastPrice.scrollIntoViewIfNeeded();
  await lastPrice.click();
  // Price → discount → taxes (a picker, Enter opens it; Escape closes) → … → a new line.
  await page.keyboard.press('Enter');
  await expect(lines.locator('tbody tr[data-line="1"] [data-edit="discountPercent"] input')).toBeFocused();
  await page.keyboard.press('Control+Enter');
  await expect(lines.locator('tbody tr[data-line]')).toHaveCount(3);
  await expect(lines.locator('tbody tr[data-line="2"] [data-edit="itemId"] input')).toBeFocused();
  // A scanned barcode fills the new line's item.
  await page.keyboard.type('6221234500035', { delay: 5 });
  await page.keyboard.press('Enter');
  await expect(lines.locator('tbody tr[data-line="2"] [data-edit="itemId"] input')).toHaveValue(/زيت|Sunflower/);
  await page.keyboard.press('Control+Delete');
  await expect(lines.locator('tbody tr[data-line]')).toHaveCount(2);
});
