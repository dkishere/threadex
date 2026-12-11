import { expect, test, type Page } from "@playwright/test";

test.use({ serviceWorkers: "block" });

const workspace = { id: "diff-workspace", name: "Diff workspace", cwd: "/tmp/diff-workspace", accountIds: [] };
const timestamp = "2026-12-03T14:00:00.000Z";
const session = { id: "diff-session", workspaceId: workspace.id, cwd: workspace.cwd, title: "File diff session", threadId: null, created: timestamp, updated: timestamp };
const change = {
  path: "docs/README.md",
  kind: "update",
  before: "# Original instructions\n",
  after: "# Updated instructions\n\n```mermaid\nflowchart TD\n  draft[\"Draft patch + use case contracts\"] --> user{\"User approves this version?\"}\n```\n"
};
const turn = {
  id: "diff-turn",
  sessionId: session.id,
  userInput: "Update the instructions",
  agentResponse: "Updated README.md.",
  status: "done",
  created: timestamp,
  liveItems: [{ id: "diff-event", eventType: "item.completed", itemType: "file_change", changes: [change] }]
};

async function openSession(page: Page, selectedChange = change) {
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    switch (path) {
      case "/api/security/status":
        return route.fulfill({ json: { configured: true, authenticated: true, canSetup: false } });
      case "/api/workspace/snapshot":
        return route.fulfill({
          json: {
            activeWorkspace: workspace, workspaces: [workspace], activeSessionId: session.id, activeSession: session,
            sessions: [session], accounts: [], workspaceAccounts: [], sessionExecutionStatuses: {},
            approvals: [], processMonitors: [], statusMonitor: [], waitEvents: [], waitSubscriptions: [], eventCursor: 0
          }
        });
      case `/api/sessions/${session.id}/snapshot`:
      case "/api/sessions/switch":
        return route.fulfill({ json: { session, turns: [{ ...turn, liveItems: [{ ...turn.liveItems[0], changes: [selectedChange] }] }] } });
      case `/api/sessions/${session.id}/file-change`:
        return route.fulfill({ json: { change: selectedChange } });
      default:
        return route.fulfill({ json: { sessions: [session], events: [], fileChanges: [], accounts: [], groups: [], suggestions: [], skills: [], projects: [], sideChats: [], jobs: [], actors: [] } });
    }
  });
  await page.goto(`/?workspaceId=${workspace.id}&sessionId=${session.id}`);
  const changeButton = page.getByRole("region", { name: "Changes made" }).locator(".file-change-trigger").filter({ hasText: selectedChange.path });
  await expect(changeButton).toBeVisible();
  return changeButton;
}

test("Markdown diff switches between code and separate rendered versions", async ({ page }) => {
  const changeButton = await openSession(page);
  const originalDocument = await page.evaluate(() => performance.timeOrigin);
  await changeButton.click();
  const dialog = page.getByRole("dialog", { name: "Diff for README.md" });
  await expect(dialog.getByRole("button", { name: "Code", exact: true })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Rendered" }).click();
  await expect(dialog.getByRole("region", { name: "Before" }).getByRole("heading", { name: "Original instructions" })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "After" }).getByRole("heading", { name: "Updated instructions" })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "After" }).getByRole("img", { name: "Mermaid diagram" }).locator("svg")).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Before" })).not.toContainText("Updated instructions");
  await dialog.getByRole("button", { name: "Code", exact: true }).click();
  await expect(dialog.locator(".view-lines").last()).toContainText("Updated instructions");
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(originalDocument);
});

test("non-Markdown diffs do not show a view toggle", async ({ page }) => {
  const changeButton = await openSession(page, { ...change, path: "src/example.ts" });
  await changeButton.click();
  const dialog = page.getByRole("dialog", { name: "Diff for example.ts" });
  await expect(dialog.locator(".view-lines").last()).toContainText("Updated instructions");
  await expect(dialog.getByRole("group", { name: "Markdown view" })).toHaveCount(0);
});

test("opening and reopening a turn file diff keeps the current document and session", async ({ page }) => {
  const changeButton = await openSession(page);
  const originalDocument = await page.evaluate(() => performance.timeOrigin);
  const sessionUrl = page.url();
  const dialog = page.getByRole("dialog", { name: "Diff for README.md" });

  for (let openCount = 0; openCount < 2; openCount++) {
    await changeButton.click();
    await expect(dialog.locator(".view-lines").last()).toContainText("Updated instructions");
    await dialog.getByRole("button", { name: "Close diff" }).click();
    await expect(dialog).toBeHidden();
    expect(page.url()).toBe(sessionUrl);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(originalDocument);
  }
});

test("an editor chunk failure leaves the turn diff readable and the session mounted", async ({ page }) => {
  await page.addInitScript(() => {
    window.addEventListener("vite:preloadError", () => {
      document.documentElement.dataset.editorPreloadFailed = "true";
    });
  });
  await page.route(url => /\/editor\.api(?:\d+)?(?:-[\w-]+)?\.js$/.test(url.pathname) || url.pathname.includes("monaco-editor_esm_vs_editor_editor__api"), async route => {
    if (!new URL(route.request().url()).pathname.startsWith("/assets/")) {
      // Vite emits this event for a failed dynamic import in a production build.
      await page.evaluate(() => window.dispatchEvent(new Event("vite:preloadError", { cancelable: true })));
    }
    await route.abort();
  });
  const changeButton = await openSession(page);
  const originalDocument = await page.evaluate(() => performance.timeOrigin);
  const sessionUrl = page.url();
  const mountedChangeButton = await changeButton.elementHandle();

  await changeButton.click();
  const dialog = page.getByRole("dialog", { name: "Diff for README.md" });
  await expect(page.locator("html")).toHaveAttribute("data-editor-preload-failed", "true");
  await expect(dialog.getByRole("status")).toHaveText("The diff editor could not load. Showing plain text.");
  await expect(dialog.getByRole("region", { name: "Before" })).toContainText("Original instructions");
  await expect(dialog.getByRole("region", { name: "After" })).toContainText("Updated instructions");
  await dialog.getByRole("button", { name: "Close diff" }).click();
  expect(page.url()).toBe(sessionUrl);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(originalDocument);
  expect(await mountedChangeButton.evaluate(button => button.isConnected)).toBe(true);
});
