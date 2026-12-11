import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: ".", testMatch: "concurrent-indicator.spec.ts",
  use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:5193" },
  webServer: { command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5193", cwd: "..", url: "http://127.0.0.1:5193", reuseExistingServer: false }
});
