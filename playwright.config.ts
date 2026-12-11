import { defineConfig, devices } from "@playwright/test";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname);
const dataDir = resolve(process.env.THREADEX_E2E_DATA_DIR ?? resolve(root, ".e2e-data"));
const apiPort = process.env.THREADEX_E2E_API_PORT ?? "8791";
const clientPort = process.env.THREADEX_E2E_CLIENT_PORT ?? "5191";
const apiUrl = `http://127.0.0.1:${apiPort}`;
const clientUrl = `http://127.0.0.1:${clientPort}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: {
    timeout: 8_000
  },
  outputDir: "test-results",
  reporter: [
    ["list"],
    ["html", { outputFolder: "playwright-report", open: "never" }]
  ],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: clientUrl,
    screenshot: "only-on-failure",
    trace: "retain-on-failure"
  },
  webServer: [
    {
      command: "npm run e2e:server",
      url: `${apiUrl}/api/health`,
      timeout: 120_000,
      reuseExistingServer: false,
      env: {
        PORT: apiPort,
        RUNNER_SERVER_URL: apiUrl,
        SESSION_DATA_DIR: dataDir,
        SESSION_DB_PATH: resolve(dataDir, "session-manager.duckdb"),
        CODEX_HOME: resolve(dataDir, "codex-home"),
        // Keep the default workspace (and its injected skills and rules) out of the real ~/.codex.
        THREADEX_DEFAULT_WORKSPACE_CODEX_HOME: resolve(dataDir, "codex-home"),
        CODEX_WORKDIR: root,
        CODEX_ACC_STORE_DIR: resolve(dataDir, "codex-acc"),
        DUCKDB_HOME_DIRECTORY: resolve(dataDir, "duckdb-home"),
        DUCKDB_EXTENSION_DIRECTORY: resolve(root, ".duckdb/extensions"),
        EVENT_RING_CAPACITY: "8",
        WEB_VSCODE_AUTOSTART: "false",
        ACCOUNT_QUOTA_REFRESH_INTERVAL_MS: "0",
        SESSION_SUMMARIZER_ENABLED: "false",
        SESSION_SUMMARIZER_IDLE_MS: "3600000",
        SESSION_SUMMARIZER_SWEEP_MS: "3600000",
        SESSION_SUMMARIZER_PROVIDER: "mock",
        SESSION_SUMMARIZER_MOCK_RESPONSE: "E2E summary",
        SESSION_QUESTION_MOCK_RESPONSE: "E2E side chat answer"
      }
    },
    {
      command: `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${clientPort}`,
      url: clientUrl,
      timeout: 120_000,
      reuseExistingServer: false,
      env: {
        SESSION_DATA_DIR: dataDir,
        VITE_API_TARGET: apiUrl
      }
    }
  ]
});
