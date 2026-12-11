import { expect, test } from "@playwright/test";

for (const width of [360, 1000]) {
  test(`message tables wrap and contain wide tables at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/e2e/support/chat-table.html");
    for (const view of ["session", "embedded", "side", "actor"]) {
      const container = page.locator(`[data-view="${view}"]`);
      const table = container.locator("table").first();
      await expect(table.locator("th")).toHaveCount(2);
      await expect(table.locator("td a")).toHaveAttribute("href", /example\.com/);
      const dimensions = await container.evaluate(element => {
        const table = element.querySelector("table")!;
        const cell = table.querySelectorAll("td")[1];
        const wide = element.querySelectorAll("table")[1];
        return { container: element.clientWidth, scroll: element.scrollWidth, cellHeight: cell.getBoundingClientRect().height, whiteSpace: getComputedStyle(cell).whiteSpace, wideWidth: wide.clientWidth, wideScroll: wide.scrollWidth };
      });
      expect(dimensions.whiteSpace).toBe("normal");
      expect(dimensions.cellHeight).toBeGreaterThan(40);
      expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.container + 1);
      if (width === 360) expect(dimensions.wideScroll).toBeGreaterThan(dimensions.wideWidth);
    }
    await expect(page.locator('[data-view="non-chat"] td').first()).toHaveCSS("white-space", "nowrap");
  });
}
