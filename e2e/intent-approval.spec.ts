import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 320, height: 700 } });

for (const context of ["standalone", "embedded"]) {
test(`${context} timeline approval handles failure, success, focus, and disclosure`, async ({ page }) => {
  let succeeds = false;
  await page.route("**/api/approvals/fixture/decision", async route => {
    await route.fulfill(succeeds ? { status: 200, json: {} } : { status: 500, json: { error: "Fixture failure" } });
  });
  await page.goto(`/e2e/support/intent-approval.html?${context}`);
  const card = page.getByRole("region", { name: "Intent approval" });
  await expect(card.getByText("Fixture scope")).toBeVisible();
  const approve = card.getByRole("button", { name: "Approve selected scope" });
  await approve.click();
  await expect(card.getByRole("alert")).toHaveText("Fixture failure");
  await expect(card.getByText("Fixture scope")).toBeVisible();
  succeeds = true;
  await approve.focus();
  await page.keyboard.press("Enter");
  const summary = card.getByRole("button", { name: "Intent approval: Deploy the isolated fixture, Approved" });
  await expect(summary).toContainText("Deploy the isolated fixture");
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(summary).toBeFocused();
  await expect(card.getByText("Fixture scope")).toHaveCount(0);
  await page.keyboard.press("Space");
  await expect(card.getByText("Fixture scope")).toBeVisible();
  await expect(card.getByRole("heading", { name: "Deploy the isolated fixture" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(summary).toBeFocused();
  const dimensions = await summary.evaluate(element => ({ height: element.getBoundingClientRect().height, centers: Array.from(element.children, child => { const rect = child.getBoundingClientRect(); return rect.top + rect.height / 2; }), overflow: element.scrollWidth > element.clientWidth }));
  expect(dimensions.height).toBeLessThanOrEqual(32);
  expect(Math.max(...dimensions.centers) - Math.min(...dimensions.centers)).toBeLessThan(2);
  expect(dimensions.overflow).toBe(false);
});

test(`${context} reopened approved timeline starts collapsed and opens with a mouse`, async ({ page }) => {
  await page.goto(`/e2e/support/intent-approval.html?approved&${context}`);
  const card = page.getByRole("region", { name: "Intent approval" });
  const summary = card.getByRole("button", { name: "Intent approval: Deploy the isolated fixture, Approved" });
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await summary.click();
  await expect(card.getByText("Fixture scope")).toBeVisible();
  await summary.click();
  await expect(card.getByText("Fixture scope")).toHaveCount(0);
});
}
