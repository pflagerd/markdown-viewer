// Playwright Test configuration. Run with `npm test` (or `npx playwright test`).
// The app has no build step and no server: tests/helpers.js serves it to
// each page with launch's own serve(), as window mode does.
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.js',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  use: {
    browserName: 'chromium',
    colorScheme: 'light',
    viewport: { width: 1000, height: 700 },
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
