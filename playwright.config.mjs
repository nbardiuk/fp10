import { defineConfig } from '@playwright/test';

const port = 4173;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/browser',
  testMatch: '**/*.pw.mjs',
  forbidOnly: true,
  timeout: 15_000,
  workers: 2,
  use: {
    baseURL,
    browserName: 'chromium',
    headless: true,
    launchOptions: { executablePath: process.env.FP10_CHROMIUM_EXECUTABLE },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `node server.mjs ${port}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 10_000,
  },
});
