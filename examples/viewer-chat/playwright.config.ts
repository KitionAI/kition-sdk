import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'

// The viewer example's end-to-end tests (`pnpm test:viewer:e2e`). serve.mjs runs the page and the
// kit packages (KITION_KITS_DIR) on two origins; the assistant is the Mock AI, never a model.
// Results go under VIEWER_E2E_CACHE (~/.cache/kition-viewer-e2e).
const here = path.dirname(fileURLToPath(import.meta.url))
const appPort = Number(process.env.VIEWER_E2E_APP_PORT || 5350)
const kitsPort = Number(process.env.VIEWER_E2E_KITS_PORT || 5351)

export default defineConfig({
  testDir: path.join(here, 'e2e'),
  testMatch: /\.e2e\.ts$/,
  outputDir: path.join(process.env.VIEWER_E2E_CACHE || path.join(os.homedir(), '.cache', 'kition-viewer-e2e'), 'results'),
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${appPort}`,
    viewport: { width: 1600, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `node ${JSON.stringify(path.join(here, 'serve.mjs'))}`,
    url: `http://127.0.0.1:${appPort}/`,
    // No model, whatever the environment says: the tests talk to the Mock AI.
    env: { VIEWER_APP_PORT: String(appPort), VIEWER_KITS_PORT: String(kitsPort), VIEWER_AI_URL: '', VIEWER_AI_KEY: '', VIEWER_AI_MODEL: '' },
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
  },
})
