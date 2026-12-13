import { defineConfig } from '@playwright/test';

// The demo runner owns the web server, API and disposable PostgreSQL database.
export default defineConfig({
  testDir: './e2e',
  outputDir: './.local/playwright',
  workers: 2,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:3181',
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
