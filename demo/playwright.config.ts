import { defineConfig } from '@playwright/test';

// BASE_URL=https://… runs the same tests against the public site
const baseURL = process.env.BASE_URL ?? 'http://localhost:4310';

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  workers: 4,
  reporter: 'list',
  use: { baseURL, viewport: { width: 1366, height: 680 }, trace: 'retain-on-failure' },
  outputDir: 'tmp/browser-tests',
  webServer: process.env.BASE_URL ? undefined : { command: 'node serve.mjs', url: baseURL, env: { PORT: '4310' } },
});
