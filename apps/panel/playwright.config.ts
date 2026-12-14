import { defineConfig } from '@playwright/test';

// The lab runner owns the panel server, storefront, API and disposable PostgreSQL database.
// `pnpm verify:e2e` passes QR_PANEL_ORIGIN; against `pnpm demo` QR_PANEL_PORT (default 3182) applies.
const baseURL =
  process.env.QR_PANEL_ORIGIN || 'http://127.0.0.1:' + (process.env.QR_PANEL_PORT || '3182');

export default defineConfig({
  testDir: './e2e',
  outputDir: './.local/playwright',
  // Deletes the cached owner session (fixtures.ts) after the run.
  globalTeardown: './e2e/global-teardown.ts',
  workers: 1,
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
      use: { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true },
    },
    { name: 'desktop', use: { viewport: { width: 1280, height: 860 } } },
  ],
});
