import { expect, test } from "./support/authenticated-test";
import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import example from "../skills/threadex-code-review/example.json" with { type: "json" };

test("review fences render in place between paragraphs, including saved dropped entries with IDs", async ({ page }) => {
  const report = { ...example, counts: { ...example.counts, dropped: 1 },
    dropped: [{ id: "D1", reason: "Disproved", detail: "The existing test covers this case." }] };
  await page.goto("/e2e/support/timeline-rendering.html");
  await page.evaluate(source => {
    const fixture = (window as unknown as { timelineFixture: { append(text: string): void; finish(): void } }).timelineFixture;
    fixture.append(source);
    fixture.finish();
  }, "\n\nBefore the review.\n\n```json\n" + JSON.stringify(report) + "\n```\n\nAfter the review.");
  const conclusion = page.locator(".turn-conclusion");
  await expect(conclusion).toContainText(/Before the review\.[\s\S]*Code review[\s\S]*After the review\./);
  const panel = conclusion.getByRole("region", { name: "Code review report", exact: true });
  await panel.getByText("Dropped findings", { exact: true }).click();
  await expect(panel.getByText("D1", { exact: true })).toBeVisible();
  await expect(conclusion.locator("pre:visible")).toHaveCount(0);
});

test("review locations open the reviewed revision at each cited range", async ({ page }) => {
  const repository = basename(process.cwd());
  const revision = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  const citation = `${repository}#88:README.md:30-32,54-55`;
  const report = {
    ...example, target: `Review [PR #88](https://github.com/example/${repository}/pull/88) at ${revision}.`,
    findings: [{ ...example.findings[0], locations: [citation, "Companion drafts in PR descriptions"] }]
  };
  await page.goto("/e2e/support/timeline-rendering.html?workspaceId=default");
  for (const stylesheet of ["styles/app-08.css", "styles/app-09.css", "ReviewFindingsPanel.css"]) {
    await page.addStyleTag({ url: `/src/client/${stylesheet}?direct` });
  }
  await page.evaluate(source => {
    const fixture = (window as unknown as { timelineFixture: { append(text: string): void; finish(): void } }).timelineFixture;
    fixture.append(source);
    fixture.finish();
  }, ["", "", "```json", JSON.stringify(report), "```"].join("\n"));
  const finding = page.locator(".turn-conclusion .review-finding");
  await finding.locator("summary").click();
  await expect(finding.locator(".review-locations button")).toHaveCount(2);
  for (const [label, range] of [[citation.split(",")[0], "30-32"], ["54-55", "54-55"]]) {
    await finding.getByRole("button", { name: label, exact: true }).click();
    const popup = page.getByRole("dialog", { name: "File preview for README.md" });
    await expect(popup.locator("header code")).toContainText(`${revision} · README.md:${range}`);
    await expect(popup.locator(".review-cited-line").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popup).toHaveCount(0);
  }
});

test("a completed review keeps independent controls for each report at narrow widths", async ({ page }) => {
  const first = example.findings[0];
  const report = {
    ...example, counts: { ...example.counts, track: 1 },
    findings: [{ ...first, id: "F10" }, {
      ...first, id: "F2", title: "Secondary display issue", priority: "track", action: "track",
      levels: { ...first.levels, exposure: { ...first.levels.exposure, level: 1 } }
    }]
  };
  const fence = (value: unknown) => ["```json", JSON.stringify(value), "```"].join("\n");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/e2e/support/timeline-rendering.html");
  await page.addStyleTag({ url: "/src/client/ReviewFindingsPanel.css?direct" });
  await page.evaluate(markdown => {
    const fixture = (window as unknown as { timelineFixture: { append(text: string): void; finish(): void } }).timelineFixture;
    fixture.append(markdown);
    fixture.finish();
  }, "\n\n" + [fence(report), fence(example), fence({ unrelated: true })].join("\n\n"));

  const panels = page.locator(".turn-conclusion").getByRole("region", { name: "Code review report", exact: true });
  await expect(panels).toHaveCount(2);
  const primary = panels.first();
  const rows = primary.locator(".review-finding");
  const exposure = primary.getByRole("region", { name: "Risk profile" }).locator(".review-risk-chart").filter({ hasText: "Exposure" });
  await expect(exposure.locator(".review-risk-legend span")).toHaveText(["L1 · 1", "L2 · 1", "L3 · 0"]);
  await expect(rows).toHaveCount(2);
  const riskSummary = rows.first().locator("summary .review-risk-summary");
  await expect(riskSummary.locator(":scope > span > span:first-child")).toHaveText(["Affected scenario", "Exposure risk", "Long-term impact"]);
  await expect(riskSummary.locator("strong")).toHaveText(["Specific group", "Data destruction", "None"]);
  const summaryMeters = riskSummary.locator(".review-score-meter");
  await expect(summaryMeters).toHaveText(["2/3", "2/3", "1/3"]);
  for (const [index, level] of [2, 2, 1].entries()) {
    const ticks = summaryMeters.nth(index).locator(".review-meter-ticks");
    await expect(ticks).toBeVisible();
    await expect(ticks.locator("i")).toHaveCount(3);
    await expect(ticks.locator('[data-filled="true"]')).toHaveCount(level);
  }
  await primary.getByLabel("Sort by").selectOption("id");
  await expect(rows.first().locator("summary")).toContainText("F2");
  await primary.getByLabel("Sort by").selectOption("exposure");
  await expect(rows.first().locator("summary")).toContainText("F10");
  await primary.getByRole("button", { name: /^Track/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator("summary")).toContainText("F2");
  await primary.getByRole("combobox", { name: "Action", exact: true }).selectOption("verify");
  await expect(exposure).toHaveCount(0);
  await expect(primary.getByText("No findings match these filters.")).toBeVisible();
  const singleFinding = panels.last().locator(".review-finding");
  await expect(singleFinding.getByText(first.actionDetail)).toBeHidden();
  await singleFinding.locator("summary").press("Enter");
  await expect(singleFinding.getByText(first.actionDetail)).toBeVisible();
  const counterexample = singleFinding.locator("section").filter({ has: page.getByRole("heading", { name: "Counterexample" }) });
  await expect(counterexample.locator("dt")).toHaveText(["Expected", "Actual"]);
  await expect(counterexample.locator("dd")).toHaveText([first.counterexample.expected, first.counterexample.actual]);
  const dimensions = singleFinding.locator(".review-risk-dimension");
  await expect(dimensions.locator(".review-score-meter")).toHaveText(["2/3", "2/3", "1/3"]);
  await expect(dimensions.locator(".review-risk-scope")).toHaveText(["group reach · core function", "pending draft", "None"]);
  for (const dimension of Object.values(first.levels)) {
    await expect(dimensions.getByText(dimension.reason, { exact: false })).toBeVisible();
  }
  await primary.getByRole("button", { name: "Clear filters" }).click();
  await rows.first().locator("summary").press("Enter");
  await expect(rows.first().getByText(first.disprovedIf)).toBeVisible();
  expect(await primary.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(page.locator(".turn-conclusion pre:visible")).toHaveText('{"unrelated":true}\n');
});

test("nested review summaries align with their disclosure arrows inside an actor response", async ({ page }) => {
  await page.goto("/e2e/support/timeline-rendering.html");
  await page.addStyleTag({ url: "/src/client/Roundtable.css?direct" });
  await page.addStyleTag({ url: "/src/client/ReviewFindingsPanel.css?direct" });
  await page.evaluate(report => {
    const fixture = (window as unknown as { timelineFixture: { append(text: string): void; finish(): void } }).timelineFixture;
    fixture.append(["", "", "```json", JSON.stringify(report), "```"].join("\n"));
    fixture.finish();
    const panel = document.querySelector(".turn-conclusion .review-findings-panel")!;
    const answer = document.createElement("details");
    answer.className = "roundtable-answer";
    answer.open = true;
    panel.before(answer);
    answer.append(document.createElement("summary"), panel);
  }, example);
  const summary = page.locator(".roundtable-answer .review-finding > summary");
  for (const width of [1800, 360]) {
    await page.setViewportSize({ width, height: 900 });
    const gap = await summary.evaluate(element => {
      const heading = element.querySelector(".review-finding-heading")!.getBoundingClientRect();
      const arrow = element.querySelector("svg")!.getBoundingClientRect();
      return heading.left - arrow.right;
    });
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(8);
    const values = await summary.locator(".review-risk-summary strong").evaluateAll(elements =>
      elements.map(element => { const { x, y } = element.getBoundingClientRect(); return { x, y }; }));
    expect(values).toHaveLength(3);
    expect(values[0].x).toBeLessThan(values[1].x);
    expect(values[1].x).toBeLessThan(values[2].x);
    expect(values.map(value => value.y)).toEqual([values[0].y, values[0].y, values[0].y]);
  }
});
