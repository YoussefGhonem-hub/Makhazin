import { test as base, expect, type Page } from '@playwright/test';
import { mockApi, type MockOptions } from './mock-api';

export interface Combo {
  locale: 'ar' | 'en';
  theme: 'light' | 'dark';
  density: 'touch' | 'desktop';
}

/** The fixed moment every test runs at (greetings, relative dates). */
export const NOW = new Date('2026-11-22T09:30:00+02:00');

interface Fixtures {
  combo: Combo;
  /** Mocks the API, pins the clock and sets language and theme before the app starts. */
  prepare: (options?: MockOptions & { signedIn?: boolean }) => Promise<{ calls: string[] }>;
}

export const test = base.extend<Fixtures>({
  combo: async ({}, use, info) => {
    await use(info.project.metadata as Combo);
  },
  prepare: async ({ page, combo }, use) => {
    await use(async (options = {}) => {
      await page.clock.setFixedTime(NOW);
      const result = await mockApi(page, {
        profile: { locale: combo.locale, themeMode: combo.theme === 'dark' ? 'Dark' : 'Light' },
        ...options,
      });
      await page.addInitScript(
        ({ locale, theme, signedIn }) => {
          localStorage.setItem('mk.locale', locale);
          localStorage.setItem('mk.theme', theme === 'dark' ? 'Dark' : 'Light');
          localStorage.setItem('mk.device', 'e2e-device');
          if (signedIn) localStorage.setItem('mk.refresh', 'test-refresh-0');
          else localStorage.removeItem('mk.refresh');
        },
        { locale: combo.locale, theme: combo.theme, signedIn: options.signedIn ?? false },
      );
      return result;
    });
  },
});

export { expect };
export type { Page };

/** Waits until the page has settled: fonts loaded, no skeletons, entrance animations over. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('mk-skeleton, mk-skeleton-list')).toHaveCount(0);
  await page.waitForTimeout(700);
}

/** Screenshots of the viewport (the page scrolls inside the shell). */
export const screenshotOptions = (_page: Page) => ({
  fullPage: false,
});
