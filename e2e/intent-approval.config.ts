import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: ".", testMatch: "intent-approval.spec.ts", workers: 1,
  use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:5198" },
  webServer: { command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5198", cwd: "..", url: "http://127.0.0.1:5198", reuseExistingServer: false }
});
