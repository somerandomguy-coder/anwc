import { defineConfig, devices } from '@playwright/test';
import { ANWC_PORTS, shopOrigin } from './tests/browser/ports.ts';

const tsxLoader = import.meta.resolve('tsx');

const host = '127.0.0.1';

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: true,
  reporter: 'list',
  // Node >= 24 links ESM imports synchronously on the main thread. Playwright 1.51's off-thread
  // loader then deadlocks when it transpiles a plain .js file inside the repo (it awaits a reply
  // from the blocked main thread). Workspace packages resolve to their built dist/*.js, which need
  // no transpiling, so keep them out of Playwright's transform. .ts files are unaffected.
  build: { external: ['**/packages/*/dist/**'] },
  use: {
    baseURL: shopOrigin(),
    trace: 'retain-on-failure'
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } }
  ],
  webServer: [
    {
      command: `npm run dev --workspace=@anwc/shop -- --host ${host} --port ${ANWC_PORTS.shop}`,
      url: shopOrigin(),
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: { NODE_OPTIONS: `--import ${tsxLoader}` }
    },
    {
      command: `npm run dev --workspace=@anwc/landing -- --host ${host} --port ${ANWC_PORTS.landing}`,
      url: `http://${host}:${ANWC_PORTS.landing}`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: { NODE_OPTIONS: `--import ${tsxLoader}` }
    },
    {
      command: `npm run dev --workspace=@anwc/dashboard -- --host ${host} --port ${ANWC_PORTS.dashboard}`,
      url: `http://${host}:${ANWC_PORTS.dashboard}`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: { NODE_OPTIONS: `--import ${tsxLoader}` }
    },
    {
      command: `npm run dev --workspace=@anwc/tools-lab -- --host ${host} --port ${ANWC_PORTS.lab}`,
      url: `http://${host}:${ANWC_PORTS.lab}`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: { NODE_OPTIONS: `--import ${tsxLoader}` }
    }
  ]
});