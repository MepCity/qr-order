import { defineConfig } from '@playwright/test';

// The lab runner owns the web server, API and disposable PostgreSQL database.
// `pnpm verify:e2e` passes QR_WEB_ORIGIN; against `pnpm demo` QR_WEB_PORT (default 3181) applies.
const baseURL =
  process.env.QR_WEB_ORIGIN || 'http://localhost:' + (process.env.QR_WEB_PORT || '3181');

export default defineConfig({
  testDir: './e2e',
  outputDir: './.local/playwright',
  workers: 2,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL,
    channel: 'chrome',
    locale: 'tr-TR',
    reducedMotion: 'reduce',
  },
  projects: [
    {
      name: 'mobile',
      use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    },
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
  ],
});
