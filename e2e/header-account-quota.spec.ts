import { expect, test } from "./support/authenticated-test";
import { selectSession } from "./support/mock-runner.js";
import { scenarioSessions } from "./support/scenarios.js";

test("refreshes still-valid CC and AGY snapshots for the current session with the popover closed", async ({ page }) => {
  const firstSession = scenarioSessions.switchAlpha;
  const secondSession = scenarioSessions.switchBeta;
  await selectSession(page.request, firstSession.id);

  const initialTime = Date.now();
  const resetAt = initialTime + 3_600_000;
  const refreshedUsage = new Map<string, number>();
  const refreshedAccounts: string[] = [];

  await page.clock.install({ time: initialTime });
  await page.route(/\/api\/(agy|claude)-accounts\?/, async (route) => {
    const url = new URL(route.request().url());
    const provider = url.pathname.includes("agy") ? "agy" : "claude";
    const isSecondSession = url.searchParams.get("sessionId") === secondSession.id;
    const accountId = `${isSecondSession ? "second" : "first"}-${provider}`;
    await route.fulfill({ json: {
      workspaceId: "default",
      effectiveAccountId: accountId,
      accounts: [{
        id: accountId,
        name: accountId,
        loggedIn: true,
        quotaUpdatedAt: new Date(initialTime + (refreshedUsage.has(accountId) ? 11 * 60_000 : 0)).toISOString(),
        quotaSnapshot: {
          fiveHour: { usedPercent: refreshedUsage.get(accountId) ?? (isSecondSession ? 10 : 0), resetsAt: resetAt },
          weekly: { usedPercent: 14, resetsAt: resetAt },
          thirdParty: { fiveHour: { usedPercent: 99, resetsAt: resetAt } }
        }
      }]
    } });
  });
  await page.route(/\/api\/(agy|claude)-accounts\/[^/]+\/usage$/, async (route) => {
    const accountId = new URL(route.request().url()).pathname.split("/")[3];
    refreshedAccounts.push(accountId);
    refreshedUsage.set(accountId, accountId.endsWith("agy") ? 35 : 58);
    await route.fulfill({ json: {} });
  });

  await page.goto(`/?workspaceId=default&sessionId=${firstSession.id}`);
  const agyQuota = page.locator('.header-account-quota-group[data-group="agy"]');
  const claudeQuota = page.locator('.header-account-quota-group[data-group="cc"]');
  await expect(agyQuota).toHaveText("AGY 5h 100% W 86%");
  await expect(claudeQuota).toHaveText("CC 5h 100% W 86%");
  await page.locator(".session-row", { hasText: secondSession.title }).dispatchEvent("click");
  await expect(agyQuota).toHaveText("AGY 5h 90% W 86%");
  await expect(claudeQuota).toHaveText("CC 5h 90% W 86%");
  expect(refreshedAccounts).toEqual([]);

  await page.clock.fastForward(11 * 60_000);
  await expect(agyQuota).toHaveText("AGY 5h 65% W 86%");
  await expect(claudeQuota).toHaveText("CC 5h 42% W 86%");
  expect(refreshedAccounts.sort()).toEqual(["second-agy", "second-claude"]);
  await expect(page.locator("button.header-account-control")).toHaveAttribute("aria-expanded", "false");
});
