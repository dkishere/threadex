import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "chat-table.spec.ts",
  use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:5192" },
  webServer: {
    command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5192",
    cwd: "..",
    url: "http://127.0.0.1:5192",
    reuseExistingServer: false
  }
});
