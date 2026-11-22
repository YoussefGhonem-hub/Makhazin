// Renders the PWA icons (public/icons) from the text wordmark until the Makhazin mark exists
// (DESIGN §12: app icon background #104D47, the letter in white with the accent in mint).
// Usage: node scripts/app-icons.mjs   (needs the Playwright browser: npx playwright install chromium)
import { chromium } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const font = (await readFile(new URL('public/fonts/Alexandria-Bold.ttf', root))).toString('base64');

function html(size, maskable) {
  const glyph = Math.round(size * (maskable ? 0.42 : 0.56));
  const radius = maskable ? 0 : Math.round(size * 0.22);
  return `<!doctype html><html><head><style>
    @font-face { font-family: A; src: url(data:font/ttf;base64,${font}); }
    html, body { margin: 0; background: transparent; }
    .icon { width: ${size}px; height: ${size}px; border-radius: ${radius}px; background: #104D47;
      display: grid; place-items: center; font: 700 ${glyph}px/1 A; color: #FFFFFF; }
    .mark { display: inline-flex; align-items: baseline; gap: ${Math.round(glyph * 0.08)}px; }
    .dot { width: ${Math.round(glyph * 0.24)}px; height: ${Math.round(glyph * 0.24)}px; border-radius: ${Math.round(glyph * 0.06)}px;
      background: #7CE0C3; transform: rotate(45deg); }
  </style></head><body><div class="icon"><span class="mark"><span>م</span><span class="dot"></span></span></div></body></html>`;
}

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [size, maskable, name] of [
  [192, false, 'icon-192x192.png'],
  [512, false, 'icon-512x512.png'],
  [512, true, 'icon-maskable-512x512.png'],
]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(html(size, maskable));
  await page.evaluate(() => document.fonts.ready);
  await page.locator('.icon').screenshot({ path: fileURLToPath(new URL(`public/icons/${name}`, root)), omitBackground: true });
}
await browser.close();
console.log('Wrote public/icons');
