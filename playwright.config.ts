import { defineConfig } from '@playwright/test';

// CI installs Playwright's Chromium. Locally, use the browser that is already there.
const installed = process.platform === 'win32' ? 'msedge' : 'chrome';
const channel = process.env.ESPICHA_CHANNEL ?? (process.env.CI ? undefined : installed);

export default defineConfig({
  testDir: 'test',
  testIgnore: '**/fixtures/**',
  outputDir: 'test-results',
  workers: 2,
  forbidOnly: !!process.env.CI,
  use: { ...(channel ? { channel } : {}), viewport: { width: 1280, height: 720 } },
});
