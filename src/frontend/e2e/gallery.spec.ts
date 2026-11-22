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
});
