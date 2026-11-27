import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end and visual tests (PHASES P0 exit criterion: screenshots in Arabic/English ×
 * light/dark × touch/desktop). The API is mocked with page.route (e2e/mock-api.ts), so the runs are
 * deterministic and need no backend. The dev server is started on its own port.
 *
 *   npm run e2e            run everything
 *   npm run e2e:update     re-record the screenshots after an intended design change
 *
 * Screenshots differ between operating systems (font rasterising, and the desktop density uses the
 * system UI font), so each OS keeps its own baselines: e2e/baselines/<platform>/<project>/.
 * The win32 set is committed. In CI (Linux) a missing baseline is written instead of failing, and
 * the run uploads the new set as an artifact so it can be committed later.
 */
// PW_PORT lets parallel worktrees each run their own dev server (reuseExistingServer would otherwise share one).
const PORT = Number(process.env['PW_PORT'] ?? 4377);
const CI = !!process.env['CI'];

// The same clock zone and language everywhere: the test runner, the dev server it starts and the
// browser (each project also sets locale and timezoneId on the page).
process.env['TZ'] = 'Africa/Cairo';
process.env['LANG'] = 'en_US.UTF-8';
process.env['LC_ALL'] = 'en_US.UTF-8';

const touch = { ...devices['Pixel 7'], viewport: { width: 412, height: 915 } };
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } };

const combos = (['ar', 'en'] as const).flatMap((locale) =>
  (['light', 'dark'] as const).flatMap((theme) =>
    (['touch', 'desktop'] as const).map((density) => ({ locale, theme, density })),
  ),
);

export default defineConfig({
  testDir: './e2e',
  snapshotPathTemplate: '{testDir}/baselines/{platform}/{projectName}/{arg}{ext}',
  // In CI a missing screenshot is recorded and passes (the first run on a new OS); a different one
  // still fails. Locally Playwright's default applies (a missing one is written, and the test fails).
  ...(CI ? { updateSnapshots: 'missing' as const } : {}),
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  workers: CI ? 2 : undefined,
  reporter: CI ? [['list'], ['html', { open: 'never' }], ['github']] : [['list'], ['html', { open: 'never' }]],
  expect: {
    // Shared CI runners are slower than a developer machine: give pages and screenshots longer to settle.
    timeout: CI ? 15_000 : 5_000,
    toHaveScreenshot: { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.01 },
  },
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    timezoneId: 'Africa/Cairo',
    locale: 'en-US',
  },
  projects: combos.map(({ locale, theme, density }) => ({
    name: `${locale}-${theme}-${density}`,
    use: {
      ...(density === 'touch' ? touch : desktop),
      colorScheme: theme,
      locale: locale === 'ar' ? 'ar-EG' : 'en-US',
      timezoneId: 'Africa/Cairo',
    },
    metadata: { locale, theme, density },
  })),
  webServer: {
    command: `npx ng serve --port ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !CI,
    timeout: 180_000,
  },
});
