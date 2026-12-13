import { defineConfig, devices } from '@playwright/test'

const port = Number(process.env.NORMALIZED_E2E_PORT ?? 18_789)

export default defineConfig({
  testDir: './tests/normalized-e2e',
  outputDir: './artifacts/normalized-browser/results',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 12_000 },
  reporter: process.env.CI
    ? [['json', { outputFile: './artifacts/normalized-browser/report.json' }], ['line'], ['html', { outputFolder: './artifacts/normalized-browser/report', open: 'never' }]]
    : [['json', { outputFile: './artifacts/normalized-browser/report.json' }], ['list'], ['html', { outputFolder: './artifacts/normalized-browser/report', open: 'never' }]],
  use: {
    ...devices['iPhone 14 Pro Max'],
    browserName: 'chromium',
    // Chromium treats localhost as a secure development origin, allowing the
    // production Secure reservation cookie to be exercised without weakening it.
    baseURL: `http://localhost:${port}`,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: {
    // The fixture job builds once on a clean runner. Each invocation still
    // starts its own server and database. Local runs always build by default.
    command: process.env.CI && process.env.GITHUB_SHA && process.env.NORMALIZED_E2E_BUILT_SHA === process.env.GITHUB_SHA
      ? 'tsx scripts/start-normalized-browser-e2e.ts'
      : 'npm run build:normalized && tsx scripts/start-normalized-browser-e2e.ts',
    env: {
      ...process.env,
      TEST_NORMALIZED_ADMIN_URL: process.env.TEST_NORMALIZED_ADMIN_URL
        ?? 'postgresql://postgres:mbox_test_only@127.0.0.1:55441/postgres',
      NORMALIZED_E2E_PORT: String(port),
      NORMALIZED_E2E_FIXTURE_FILE: 'artifacts/normalized-browser/fixture.json',
      MBOX_STATIC_DIR: 'dist',
    },
    url: `http://127.0.0.1:${port}/api/live`,
    timeout: 120_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
    reuseExistingServer: false,
  },
})
