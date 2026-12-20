import { defineConfig } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 4175);
export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,                       // the tests share one database and one queue of dice
  timeout: 60_000,
  expect: { timeout: 12_000 },
  use: { baseURL: `http://127.0.0.1:${port}`, channel: process.env.E2E_CHANNEL ?? 'chrome', trace: 'retain-on-failure' },
  webServer: { command: 'node scripts/dev-server.mjs', url: `http://127.0.0.1:${port}/`, env: { PORT: String(port), LUDO_TEST: '1' } },
});
