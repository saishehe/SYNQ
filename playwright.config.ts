import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

/**
 * Browser tests run the built app on its own port against the test database,
 * which is rebuilt first. Your development data is never touched.
 */
if (existsSync('.env')) process.loadEnvFile('.env');
const url = 'http://localhost:4300';

/** Uses the installed Google Chrome, so no browser download is needed. */
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  workers: 2, // more Chrome sessions than this time out on a busy laptop
  use: { baseURL: url, channel: 'chrome' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 }, hasTouch: true } },
  ],
  webServer: {
    command: 'node tests/e2e/prepare.ts && npm run build && npm start',
    url: `${url}/api/v1/system/status`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      STUDENT_EMAIL_DOMAIN: 'students.atmos.example', // made up: tests never use real BITS addresses
      NODE_ENV: 'production', PORT: '4300', WEB_ORIGIN: url, DATABASE_URL: process.env.TEST_DATABASE_URL ?? '',
      RATE_LIMIT_PER_MINUTE: '100000', UPLOAD_DIR: 'test-results/uploads', LOG_LEVEL: 'warn',
    },
  },
});
