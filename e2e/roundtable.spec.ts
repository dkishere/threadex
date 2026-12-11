import { expect, test } from "./support/authenticated-test";
import type { APIRequestContext, Page } from "@playwright/test";
import { apiBaseUrl, selectSession } from "./support/mock-runner";
import { scenarioSessions } from "./support/scenarios";
import { DEFAULT_MODEL, MODEL_CATALOG, normalizeModelId } from "../src/modelCatalog";
import type { RoundtableRound } from "../src/roundtable";
import exampleReviewReport from "../skills/threadex-code-review/example.json" with { type: "json" };
test.beforeEach(async ({ page }) => {
  await page.route("https://api.dicebear.com/**", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#c4b5fd"/><circle cx="32" cy="32" r="18" fill="#7c3aed"/></svg>' }));
});

test("legacy selected actors use the saved preset avatar after loading and reopening", async ({ page, request }) => {
  const sessionId = scenarioSessions.switchAlpha.id;
  const avatar = "https://api.dicebear.com/10.x/pixel-art/svg?seed=saved-avatar";
  await page.route("**/api/settings/roundtable-actors", route => route.fulfill({ json: { revision: 2, actors: [
    { id: "astra-preset", name: "AstraXH", model: MODEL_CATALOG.astra.id, effort: "xhigh", rolePrompt: "", isDefault: true, avatar }
  ] } }));
  await page.addInitScript(({ sessionId, model }) => {
    const key = `threadex.roundtable:default:${sessionId}`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ enabled: true, actors: [
      { id: "legacy-astra", name: "AstraXH", model, effort: "xhigh", systemPrompt: "" },
      { id: "other", name: "Other", model, effort: "high", systemPrompt: "" }
    ] }));
  }, { sessionId, model: MODEL_CATALOG.astra.id });
  await selectSession(request, sessionId);
  await page.goto(`/?workspaceId=default&sessionId=${sessionId}`);
  const toggle = page.getByRole("button", { name: "Round table mode", exact: true });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  const dialog = page.getByRole("dialog", { name: "Round table settings" });
  await dialog.getByText("Customise selected actors", { exact: true }).click();
  const image = dialog.getByRole("img", { name: "AstraXH avatar" });
  await expect(image).toHaveAttribute("src", avatar);
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await dialog.getByText("Customise selected actors", { exact: true }).click();
  await expect(image).toHaveAttribute("src", avatar);
});

test("saved actors can be edited in Settings, selected as defaults and reused in round tables", async ({ page, request }) => {
  let library: any = { revision: 0, actors: [] };
  await page.route("**/api/settings/roundtable-actors", async route => {
    if (route.request().method() === "PUT") library = { ...route.request().postDataJSON(), revision: library.revision + 1 };
    await route.fulfill({ json: library });
  });
  await selectSession(request, scenarioSessions.switchAlpha.id);
  await page.goto(`/?workspaceId=default&sessionId=${scenarioSessions.switchAlpha.id}`);
  await expect(page.getByRole("button", { name: "Round table mode", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: /^Toggle workspace menu/ }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Agent actors" }).click();
  const panel = page.getByRole("tabpanel", { name: "Agent actors" });
  await panel.getByRole("button", { name: "Add saved actor" }).click();
  const first = panel.getByRole("region", { name: "Saved actor 1" });
  await first.getByLabel("Name", { exact: true }).fill("Sceptic");
  await first.getByLabel("Model", { exact: true }).selectOption(MODEL_CATALOG.claudeSonnet.id);
  await first.getByLabel("Role prompt").fill("Challenge the assumptions");
  await expect(first.getByLabel("Effort", { exact: true }).locator('option[value="ultra"]')).toHaveCount(0);
  await first.getByLabel("Effort", { exact: true }).selectOption("max");
  await first.getByLabel("Default actor").check();
  const avatarPng = await first.locator(".actor-avatar").screenshot();
  await first.getByLabel("Upload avatar").setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: avatarPng });
  await expect(first.locator(".actor-avatar img")).toHaveAttribute("src", /^data:image\/webp;base64,/);
  await panel.getByRole("button", { name: "Add saved actor" }).click();
  const second = panel.getByRole("region", { name: "Saved actor 2" });
  await second.getByLabel("Name", { exact: true }).fill("Builder");
  await second.getByLabel("Role prompt").fill("Consider feasibility");
  await panel.getByRole("button", { name: "Save actors", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText("Saved.");
  await panel.screenshot({ path: "/private/tmp/threadex-roundtable-library.png" });
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await page.getByRole("button", { name: "Close navigation", exact: true }).click();
  await page.getByRole("button", { name: "Round table mode", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Round table settings" });
  await dialog.getByText("Customise selected actors", { exact: true }).click();
  await expect(dialog.locator(".roundtable-actor-grid .actor-avatar img").first()).toHaveAttribute("src", /^data:image\/webp;base64,/);
  await dialog.getByRole("button", { name: "Edit actor 1", exact: true }).click();
  await expect(dialog.getByLabel("Actor 1 name")).toHaveValue("Sceptic");
  await expect(dialog.getByLabel("Actor 1 effort")).toHaveValue("max");
  await expect(dialog.getByLabel("Actor 1 model")).toHaveValue(MODEL_CATALOG.claudeSonnet.id);
  await expect(dialog.getByLabel("Actor 1 system prompt")).toHaveValue("Challenge the assumptions");
  const removedName = await dialog.locator(".roundtable-actor-tile").nth(1).locator("strong").innerText();
  await dialog.getByRole("button", { name: "Select actors", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "Builder", exact: true }).check();
  await expect(dialog.locator(".roundtable-actor-tile")).toHaveCount(3);
  // A temporary actor disappears from the options when removed; check that outcome directly.
  await dialog.getByRole("checkbox", { name: removedName, exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name: removedName, exact: true })).toHaveCount(0);
  await expect(dialog.locator(".roundtable-actor-tile")).toHaveCount(2);
  // The removed checkbox no longer owns keyboard focus; close the picker explicitly.
  await dialog.getByRole("button", { name: "Select actors", exact: true }).click();
  await dialog.getByRole("button", { name: "Edit actor 2", exact: true }).click();
  await expect(dialog.getByLabel("Actor 2 system prompt")).toHaveValue("Consider feasibility");
  await dialog.getByRole("button", { name: "Select actors", exact: true }).click();
  await dialog.getByRole("button", { name: "Manage actors", exact: true }).click();
  const popup = page.getByRole("dialog", { name: "Agent actor settings", exact: true });
  await expect(popup).toBeVisible();
  const added = popup.getByRole("region", { name: "Saved actor 3" });
  await added.getByLabel("Name", { exact: true }).fill("Designer");
  await added.getByLabel("DiceBear style").selectOption("lorelei");
  await added.getByRole("button", { name: "Shuffle DiceBear" }).click();
  await popup.getByRole("button", { name: "Save actors", exact: true }).click();
  await expect(popup.getByRole("status")).toContainText("Saved.");
  await popup.getByRole("button", { name: "Close actor settings" }).click();
  await dialog.getByRole("button", { name: "Select actors", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "Designer", exact: true }).check();
  await page.keyboard.press("Escape");
  await expect(dialog.locator(".roundtable-actor-tile").last().locator("img")).toHaveAttribute("src", /lorelei/);
  await dialog.getByRole("button", { name: "Edit actor 2", exact: true }).click();
  await dialog.screenshot({ path: "/private/tmp/threadex-roundtable-avatar-grid.png" });
  await page.reload();
  await page.getByRole("button", { name: "Round table mode", exact: true }).click();
  await dialog.getByText("Customise selected actors", { exact: true }).click();
  await expect(dialog.locator(".roundtable-actor-tile").nth(1)).toContainText("Builder");
  await expect(dialog.locator(".roundtable-actor-tile")).toHaveCount(3);
});

async function mockRoundtableSession(page: Page, request: APIRequestContext) {
  const session = scenarioSessions.switchAlpha;
  await selectSession(request, session.id);
  const baseline = await (await request.get(`${apiBaseUrl}/api/sessions/${session.id}/snapshot`)).json();
  const rounds: RoundtableRound[] = [];
  const submissions: any[] = [];
  await page.route("**/api/roundtable/sessions/*", route => route.fulfill({ json: { rounds } }));
  const sessionSnapshot = () => ({ ...baseline,
    turns: [...baseline.turns, ...rounds.map(round => ({ id: round.turnId, sessionId: session.id, userInput: round.prompt,
      agentResponse: round.status === "done" ? round.summary : "Round table in progress", status: round.status === "done" ? "done" : ["queued", "actors"].includes(round.status) ? "todo" : "running",
      created: round.created, tokenIn: 0, tokenOut: 0, runnerPid: null, runnerLogPath: null, pendingReason: round.status === "actors" ? "stopped" : round.status === "queued" ? "queued" : null,
      requestMetadata: { roundtable: true }, liveItems: [], developerInstructions: [], steerMessages: [] }))] });
  await page.route(`**/api/sessions/${session.id}/snapshot`, route => route.fulfill({ json: sessionSnapshot() }));
  await page.route("**/api/workspace/snapshot*", async route => {
    const response = await route.fetch();
    const payload = await response.json();
    if (payload.activeSessionId === session.id && payload.activeSession) payload.activeSession = sessionSnapshot();
    await route.fulfill({ response, json: payload });
  });
  await page.route("**/api/roundtable/turns", async route => {
    const body = route.request().postDataJSON(); submissions.push(body);
    const round: RoundtableRound = { turnId: body.turnId, sessionId: session.id, prompt: body.message, revision: 1,
      created: new Date(Date.now() + rounds.length * 1000).toISOString(), status: rounds.length ? "queued" : "actors",
      context: "Host constraints", summarizerModel: DEFAULT_MODEL, hostModel: DEFAULT_MODEL, hostEffort: "high",
      answers: body.actors.map((actor: any) => ({ actor, text: "", status: "running", error: null })), summary: "", error: null, tokenIn: 0, tokenOut: 0 };
    rounds.push(round);
    await route.fulfill({ status: 202, json: { sessionId: session.id, round } });
  });
  return { session, baseline, rounds, submissions };
}

test("Round table Steer targets the current round and keeps a rejected draft", async ({ page, request }) => {
  const { session, rounds, submissions } = await mockRoundtableSession(page, request);
  const round: RoundtableRound = { turnId: "rt_steer_fixture", sessionId: session.id, prompt: "Discuss migration", revision: 1,
    created: new Date().toISOString(), status: "actors", context: "Host constraints", summarizerModel: DEFAULT_MODEL,
    hostModel: DEFAULT_MODEL, hostEffort: "high", answers: [], summary: "", error: null, tokenIn: 0, tokenOut: 0 };
  rounds.push(round);
  const steerRequests: Array<Record<string, unknown>> = [];
  await page.route("**/api/runner/steer", async route => {
    const body = route.request().postDataJSON();
    steerRequests.push(body);
    if (steerRequests.length === 1) {
      await route.fulfill({ status: 409, json: { error: "This round has moved on. If the host is still running, try Steer again." } });
      return;
    }
    await route.fulfill({ json: { ok: true, commandId: body.commandId, attachments: [] } });
  });
  await page.goto(`/?workspaceId=default&sessionId=${session.id}`);
  const progress = page.locator(".messages .roundtable-turn").first();
  await expect(progress).toContainText("Actors thinking");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  const steer = page.getByRole("button", { name: "Steer", exact: true });
  await expect(steer).toBeDisabled();
  await expect(steer).toHaveAttribute("title", /Enter a message/);
  await composer.fill("Prioritise downtime in the conclusion");
  await expect(steer).toHaveAttribute("title", /host for this round/);
  await steer.click();
  await expect(page.getByText(/Steer failed: This round has moved on/).first()).toBeVisible();
  await expect(composer).toHaveText("Prioritise downtime in the conclusion");
  await composer.press("Control+Enter");
  await expect(composer).not.toContainText("Prioritise downtime in the conclusion");
  expect(steerRequests).toHaveLength(2);
  for (const body of steerRequests) expect(body).toMatchObject({ sessionId: session.id, turnId: round.turnId,
    roundtableHostGuidance: true, message: "Prioritise downtime in the conclusion" });
  round.status = "host"; round.revision++;
  await expect(progress).toContainText("Concluding");
  await composer.fill("Keep the conclusion brief");
  await expect(steer).toHaveAttribute("title", "Steer the round table host");
  await steer.click();
  await expect(composer).not.toContainText("Keep the conclusion brief");
  expect(steerRequests).toHaveLength(3);
  expect(steerRequests[2]).toMatchObject({ sessionId: session.id, turnId: round.turnId, message: "Keep the conclusion brief" });
  expect(steerRequests[2]).not.toHaveProperty("roundtableHostGuidance");
  round.status = "done"; round.revision++;
  await expect(progress).toContainText("Complete");
  await expect(steer).toHaveCount(0);
  expect(submissions).toHaveLength(0);
});

test("composer round table highlights the input and requires re-enabling for each prompt", async ({ page, request }) => {
  const { session, baseline, rounds, submissions } = await mockRoundtableSession(page, request);
  let nativeChatRequests = 0;
  page.on("request", req => { if (req.url().endsWith("/api/chat") && req.method() === "POST") nativeChatRequests++; });
  await page.goto(`/?workspaceId=default&sessionId=${session.id}`);
  const toggle = page.getByRole("button", { name: "Round table mode", exact: true });
  const surface = page.locator(".composer .composer-shell");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(surface).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await toggle.click();
  await page.mouse.move(0, 0);
  await expect(toggle).toContainText("Next prompt only");
  await expect(surface).toHaveCSS("background-color", "rgb(245, 243, 255)");
  await expect(toggle).toHaveCSS("background-color", "rgb(124, 58, 237)");
  const settings = page.getByRole("dialog", { name: "Round table settings" });
  await expect(settings).toBeVisible();
  await settings.getByText("Customise selected actors", { exact: true }).click();
  await expect(settings.locator(".roundtable-actor-tile")).toHaveCount(2);
  await settings.getByRole("button", { name: "Edit actor 1", exact: true }).click();
  await expect(settings.getByLabel("Actor 1 model")).toHaveValue(normalizeModelId(baseline.modelPreferences.gearProfiles[0].model));
  await expect(settings.getByLabel("Actor 1 system prompt")).toHaveValue("");
  const firstName = await settings.getByLabel("Actor 1 name").inputValue();
  await settings.getByRole("button", { name: "Edit actor 2", exact: true }).click();
  await expect(settings.getByLabel("Actor 2 model")).toHaveValue(normalizeModelId(baseline.modelPreferences.gearProfiles[1].model));
  await expect(settings.getByLabel("Actor 2 system prompt")).toHaveValue("");
  expect(firstName).not.toBe(await settings.getByLabel("Actor 2 name").inputValue());
  await settings.getByLabel("Actor 2 model").selectOption(MODEL_CATALOG.claudeSonnet.id);
  await settings.getByLabel("Actor 2 system prompt").fill("Focus on risks");
  await settings.screenshot({ path: "/private/tmp/threadex-roundtable-settings.png" });
  await expect(page.locator(".content-header-actions .concurrent-widget")).toBeVisible();
  await expect(page.locator(".content-header-actions .roundtable-widget")).toBeVisible();
  await settings.getByRole("button", { name: "Close round table settings" }).click();
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Discuss the migration options");
  await surface.screenshot({ path: "/private/tmp/threadex-roundtable-composer-active.png" });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const progress = page.locator(".messages .roundtable-turn").first();
  await expect(progress).toContainText("Actors thinking");
  await expect(page.locator(".messages .turn-status").filter({ hasText: "Stopped" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit queued prompt", exact: true })).toHaveCount(0);
  await expect(progress.locator(".roundtable-answer")).toHaveCount(2);
  await expect(progress.locator(".actor-avatar img")).toHaveCount(2);
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(surface).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(composer).not.toContainText("Discuss the migration options");
  await expect(page.getByRole("button", { name: "Steer", exact: true })).toBeDisabled();
  await toggle.click();
  await expect(settings.locator(".roundtable-actor-tile")).toHaveCount(2);
  await settings.getByRole("button", { name: "Close round table settings" }).click();
  await composer.fill("Also consider rollout cost");
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect(submissions).toHaveLength(2);
  expect(submissions.map(body => body.sessionId)).toEqual([session.id, session.id]);
  expect(submissions[1].actors).toEqual(submissions[0].actors);
  expect(submissions[0].actors[1].model).toBe(MODEL_CATALOG.claudeSonnet.id);
  expect(nativeChatRequests).toBe(0);
  rounds[0].answers.forEach(answer => { answer.status = "done"; answer.text = `- ${answer.actor.name}'s proposal`; });
  rounds[0].answers[0].attempts = [{ id: "activity-attempt", logPath: "/fixture/actor.jsonl", status: "done",
    startedAt: "2026-10-14T00:00:00.000Z", lastActivityAt: "2026-10-14T00:02:00.000Z", finishedAt: "2026-10-14T00:02:00.000Z",
    eventCount: 12, lastEvent: "run.done" }];
  rounds[0].status = "done"; rounds[0].summary = "Host conclusion: stage the migration and compare costs."; rounds[0].revision++;
  await expect(progress).toContainText("Complete");
  await expect(page.locator(".messages-pane > .messages")).toContainText("Host conclusion: stage the migration");
  await progress.locator("summary").first().click();
  await expect(progress).toContainText("proposal");
  await progress.screenshot({ path: "/private/tmp/threadex-roundtable-progress.png" });
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".messages-pane > .messages")).toContainText("Host conclusion: stage the migration");
  const [firstActor, secondActor] = rounds[0].answers.map(answer => answer.actor.name);
  rounds[0].synthesis = { issues: [
    { topic: "[Rollout](https://example.com/rollout)", positions: [{ view: "Stage the migration. See [plan](https://example.com/plan)", actors: [firstActor, secondActor],
      details: [{ actors: [firstActor], detail: "Start with [a pilot](https://example.com/pilot)" }] }] },
    { topic: "Monitoring", positions: [{ view: "Monitor errors", actors: [secondActor, firstActor] }] },
    { topic: "Timing", positions: [{ view: "Migrate now", actors: [secondActor] }, { view: "Defer migration", actors: [firstActor] }] },
    { topic: "Follow-up", positions: [{ view: "Review [the earlier decision](threadex://default/example#1)", actors: [secondActor],
      details: [{ actors: [secondActor], detail: "Confirm the worker version pins." }] }] }],
    openQuestions: [{ actors: [firstActor, secondActor], text: "Where is the ingestion worker deployed?" }],
    scope: [{ actors: [secondActor], text: "Read-only inspection; deployed state was not verified." }] };
  rounds[0].revision++;
  const card = page.getByRole("region", { name: "Round table synthesis" });
  await card.getByRole("button", { name: "Context", exact: true }).click();
  const contextPopup = page.getByRole("dialog", { name: "Round table context", exact: true });
  await expect(contextPopup).toContainText("Host constraints");
  await page.keyboard.press("Escape");
  await expect(contextPopup).toHaveCount(0);
  await card.getByRole("button", { name: "Context", exact: true }).click();
  await contextPopup.getByRole("button", { name: "Close round table context" }).click();
  await expect(contextPopup).toHaveCount(0);
  await expect(card.getByRole("region", { name: "Consensus" })).toContainText("Stage the migration");
  const consensus = card.getByRole("region", { name: "Consensus" });
  await expect(consensus.getByRole("link", { name: "Rollout", exact: true })).toHaveAttribute("href", "https://example.com/rollout");
  await expect(consensus.getByRole("link", { name: "plan", exact: true })).toHaveAttribute("href", "https://example.com/plan");
  // The shared view stays visible once, with every supporter, even when an actor adds a detail below it.
  const rollout = consensus.locator(".roundtable-issue").first();
  await expect(rollout.locator(".roundtable-view")).toHaveText(`${firstActor}${secondActor}：Stage the migration. See plan`);
  await expect(rollout.locator(".roundtable-view .roundtable-supporter")).toHaveText([firstActor, secondActor]);
  await expect(rollout.locator(".roundtable-detail")).toHaveText(`${firstActor}：Start with a pilot`);
  await expect(consensus).toContainText("Monitor errors");
  await expect(consensus.getByRole("link", { name: "a pilot" })).toHaveAttribute("href", "https://example.com/pilot");
  await expect(consensus.locator(".roundtable-issue").nth(1).locator(".roundtable-supporter")).toHaveText([firstActor, secondActor]);
  await expect(consensus.locator(".roundtable-issue").nth(1).locator(".roundtable-view")).toHaveText(`${firstActor}${secondActor}：Monitor errors`);
  await expect(consensus.locator(".roundtable-issue").nth(1).locator(".roundtable-detail")).toHaveCount(0);
  const disagreements = card.getByRole("region", { name: "Disagreements" });
  await expect(disagreements.locator(".roundtable-position")).toHaveCount(2);
  await expect(disagreements.locator(".roundtable-supporter")).toHaveText([firstActor, secondActor]);
  await expect(disagreements.locator(".roundtable-view")).toHaveText([`${firstActor}：Defer migration`, `${secondActor}：Migrate now`]);
  const questions = card.getByRole("region", { name: "Open questions", exact: true });
  await expect(questions).toContainText("Where is the ingestion worker deployed?");
  await expect(questions.locator('[aria-label="Raised by"]')).toHaveCount(1);
  await expect(questions.locator('[aria-label="Supported by"]')).toHaveCount(0);
  const scope = card.getByRole("region", { name: "Verification scope", exact: true });
  await expect(scope.locator(".roundtable-detail")).toHaveText(`${secondActor}：Read-only inspection; deployed state was not verified.`);
  await expect(scope.locator(".roundtable-supporter")).toHaveText([secondActor]);
  await expect(scope.locator('[aria-label="Reported by"]')).toHaveCount(1);
  const other = card.getByRole("region", { name: "Other points" });
  await expect(other.locator(".roundtable-view")).toContainText("Review the earlier decision");
  await expect(other.locator(".roundtable-detail")).toContainText("Confirm the worker version pins.");
  await expect(other).toContainText(`No position recorded: ${firstActor}`);
  await expect(other.getByRole("link", { name: "the earlier decision" })).toHaveAttribute("href", "?threadId=example&workspaceId=default&turnNumbers=1");
  await expect(page.locator(".messages-pane > .messages")).not.toContainText("Host conclusion: stage the migration");
  await card.screenshot({ path: "/private/tmp/threadex-roundtable-synthesis.png" });
  await card.locator(".roundtable-responses > summary").click();
  await card.locator(".roundtable-answer > summary").first().click();
  await expect(card.locator(".roundtable-answer").first().getByText(`${firstActor}'s proposal`, { exact: true })).toBeVisible();
  await expect(card.getByRole("link", { name: "Activity log · Attempt 1" })).toHaveAttribute("href",
    `/api/roundtable/sessions/${session.id}/turns/${rounds[0].turnId}/attempts/activity-attempt/log`);
  await expect(card.locator(".roundtable-activity")).toContainText("12 events");
  await card.locator(".roundtable-responses > summary").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: "Turns", exact: true }).click();
  await page.locator(`.prompt-turn-card[data-turn-id="${rounds[0].turnId}"]`).click();
  await expect(page.locator(`.prompt-turn-card[data-turn-id="${rounds[0].turnId}"] .prompt-turn-roundtable`)).toHaveText("Round table(2)");
  await expect(card).toBeVisible();
  await expect.poll(() => card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await card.screenshot({ path: "/private/tmp/threadex-roundtable-synthesis-mobile.png" });
  await page.evaluate(sessionId => localStorage.removeItem(`threadex.roundtable:default:${sessionId}`), session.id);
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(card.getByRole("region", { name: "Consensus" })).toContainText("Start with");
  await expect(card.getByRole("region", { name: "Consensus" })).toContainText("Stage the migration");
  await page.getByRole("button", { name: "Round table settings", exact: true }).click();
  await expect(settings).toBeVisible();
  await expect.poll(() => settings.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await settings.screenshot({ path: "/private/tmp/threadex-roundtable-mobile.png" });
  await settings.getByRole("button", { name: "Close round table settings" }).click();
  await toggle.click();
  await settings.getByRole("button", { name: "Close round table settings" }).click();
  await expect(surface).toHaveCSS("background-color", "rgb(245, 243, 255)");
  await expect(toggle.locator(".roundtable-toggle-count")).toBeVisible();
  await expect.poll(() => surface.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await surface.screenshot({ path: "/private/tmp/threadex-roundtable-composer-mobile-active.png" });

  // The host classifies the queued prompt independently of the prior decision.
  rounds[1].status = "done";
  rounds[1].answers.forEach(answer => { answer.status = "done"; answer.text = `${answer.actor.name}'s review evidence`; });
  rounds[1].synthesis = { taskType: "code_review", template: "summary", overview: "One retry bug and a test gap need attention.", sections: [
    { title: "Findings", items: [
      { title: "P1: Retry can duplicate writes", text: "See [retry code](https://example.com/retry).", actors: [firstActor, secondActor] },
      { text: "No test covers reconnection after a partial write.", actors: [firstActor] }
    ] },
    { title: "Open questions", kind: "questions", items: [{ text: "The server's retry guarantee remains unverified.", actors: [secondActor] }] },
    { title: "Verification scope", kind: "scope", items: [{ text: "Retry tests were not run.", actors: [firstActor] }] }
  ] };
  rounds[1].summary = "One retry bug and a test gap need attention.\n\n**Findings**\n\n- Retry can duplicate writes.";
  rounds[1].revision++;
  const summaryCard = page.locator('.messages .roundtable-synthesis[data-template="summary"]');
  await expect(summaryCard).toBeVisible();
  await expect(summaryCard.locator(".roundtable-template")).toHaveText("Code review · Summary");
  await expect(summaryCard).toContainText("One retry bug and a test gap");
  await expect(summaryCard.locator("header small")).toHaveText("2 actors · 2 points · 1 question");
  await expect(summaryCard.getByRole("region", { name: "Findings", exact: true }).locator(".roundtable-summary-item")).toHaveCount(2);
  // A titled finding shows its conclusion and contributors; its evidence opens on demand.
  const retryFinding = summaryCard.locator(".roundtable-summary-detail").first();
  await expect(retryFinding.locator("summary")).toContainText("P1: Retry can duplicate writes");
  await expect(retryFinding.locator("summary .roundtable-supporter")).toHaveText([firstActor, secondActor]);
  await expect(summaryCard.getByRole("link", { name: "retry code", exact: true })).toHaveCount(0);
  await retryFinding.locator("summary").click();
  await expect(summaryCard.getByRole("link", { name: "retry code", exact: true })).toHaveAttribute("href", "https://example.com/retry");
  await expect(summaryCard.locator('[aria-label="Contributors"]')).toHaveCount(4);
  await expect(summaryCard.getByRole("region", { name: "Open questions", exact: true })).toContainText("unverified");
  await expect(summaryCard).not.toContainText("No position recorded");
  await expect(summaryCard.getByRole("region", { name: "Consensus", exact: true })).toHaveCount(0);
  await expect(summaryCard.getByRole("region", { name: "Disagreements", exact: true })).toHaveCount(0);
  // Verification scope starts collapsed and opens with the rest of the card.
  const summaryScope = summaryCard.getByRole("group", { name: "Verification scope", exact: true });
  await expect(summaryScope).toHaveJSProperty("open", false);
  await summaryCard.getByRole("button", { name: "Expand all", exact: true }).click();
  await expect(summaryScope).toHaveJSProperty("open", true);
  await expect(summaryScope).toContainText("Retry tests were not run.");
  await summaryCard.screenshot({ path: "/private/tmp/threadex-roundtable-summary-expanded.png" });
  await summaryCard.getByRole("button", { name: "Collapse all", exact: true }).click();
  await expect(summaryScope).toHaveJSProperty("open", false);
  await expect(retryFinding).toHaveJSProperty("open", false);
  await expect(summaryCard.getByRole("button", { name: "Next round", exact: true })).toBeEnabled();
  await expect.poll(() => summaryCard.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await summaryCard.screenshot({ path: "/private/tmp/threadex-roundtable-summary-mobile.png" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await summaryCard.screenshot({ path: "/private/tmp/threadex-roundtable-summary.png" });
  await summaryCard.locator(".roundtable-responses > summary").click();
  await summaryCard.locator(".roundtable-answer > summary").first().click();
  await expect(summaryCard).toContainText(`${firstActor}'s review evidence`);
  await page.reload();
  await expect(summaryCard.locator(".roundtable-template")).toHaveText("Code review · Summary");
  await expect(page.locator('.messages .roundtable-synthesis[data-template="decision"] .roundtable-template')).toHaveText("Decision");
  expect(await page.locator('.messages [data-copy-markdown]').evaluateAll(elements => elements.map(element => element.getAttribute("data-copy-markdown")))).toContain(rounds[1].summary);
});

test("round table mode works before the first host session exists", async ({ page, request }) => {
  await selectSession(request, scenarioSessions.switchBeta.id);
  await page.goto(`/?workspaceId=default&sessionId=${scenarioSessions.switchBeta.id}`);
  await expect(page.getByRole("button", { name: "Round table mode", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: /^New thread(?: in .+)?$/ }).first().click();
  await expect(page.locator(".content-header h1")).toHaveText("New thread");
  await expect(page.getByRole("button", { name: "Round table mode", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Round table mode", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Round table settings" }).locator(".roundtable-actor-tile")).toHaveCount(2);
  await page.getByRole("button", { name: "Close round table settings" }).click();
  let body: any;
  await page.route("**/api/roundtable/turns", route => {
    body = route.request().postDataJSON();
    return route.fulfill({ status: 400, json: { error: "Deliberate fixture rejection; keep the draft" } });
  });
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("A new round table topic");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => body?.sessionId).toMatch(/^tx_/);
  expect(body.turnId).toMatch(/^rt_/);
  expect(body.actors).toHaveLength(2);
  await expect(composer).toHaveText("A new round table topic");
  await expect(page.getByRole("button", { name: "Round table mode", exact: true })).toHaveAttribute("aria-pressed", "true");
  const firstId = body.turnId;
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => body.turnId).toBe(firstId);
  await page.getByRole("button", { name: /^New thread(?: in .+)?$/ }).first().click();
  await expect(page.getByRole("button", { name: "Round table mode", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await expect(page.getByRole("button", { name: "Round table mode", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Round table mode", exact: true }).click();
  await page.getByRole("button", { name: "Close round table settings" }).click();
  const adoptedSessionId = scenarioSessions.switchBeta.id;
  await page.route("**/api/roundtable/turns", route => {
    body = route.request().postDataJSON();
    const round: RoundtableRound = { turnId: body.turnId, sessionId: adoptedSessionId, prompt: body.message, revision: 1,
      created: new Date().toISOString(), status: "actors", context: "", summarizerModel: DEFAULT_MODEL,
      hostModel: DEFAULT_MODEL, hostEffort: "high", answers: body.actors.map((actor: any) => ({ actor, text: "", status: "running", error: null })),
      summary: "", error: null, tokenIn: 0, tokenOut: 0 };
    return route.fulfill({ status: 202, json: { sessionId: adoptedSessionId, round } });
  });
  await composer.fill("A successful new round table topic");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`sessionId=${adoptedSessionId}`));
  const toggle = page.getByRole("button", { name: "Round table mode", exact: true });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(composer).not.toContainText("A successful new round table topic");
  await toggle.click();
  await expect(page.getByRole("dialog", { name: "Round table settings" }).locator(".roundtable-actor-tile strong")).toHaveText(body.actors.map((actor: any) => actor.name));
});

test("saved summary and review conclusions open as cards while an unreadable reply stays visible", async ({ page, request }) => {
  const session = scenarioSessions.switchAlpha;
  await selectSession(request, session.id);
  const baseline = await (await request.get(`${apiBaseUrl}/api/sessions/${session.id}/snapshot`)).json();
  const actors = ["AstraXH", "OpusXH"].map(name => ({ id: name, name, model: DEFAULT_MODEL, effort: "high", systemPrompt: "" }));
  const reply = { taskType: "research", template: "summary", overview: "Both actors support a schedule first. ".repeat(6),
    sections: [
      { title: "Proposals", items: Array.from({ length: 8 }, (_, index) => ({ title: `Proposal ${index + 1}: ship ${"a deliberately long unbroken heading ".repeat(2)}`,
        text: `Evidence ${index + 1}: ${"long evidence ".repeat(30)}https://example.com/${"segment/".repeat(12)}`, actors: ["AstraXH", "OpusXH"] })) },
      // The real host left the text of a question empty; that used to reject the whole reply.
      { title: "Open questions", kind: "questions", items: [{ title: "Is waking per actor or per project?", text: "", actors: ["OpusXH"] }] }
    ] };
  const fenced = "```json\n" + JSON.stringify(reply) + "\n```";
  const broken = "```json\n" + JSON.stringify(reply).slice(0, 200);
  const makeRound = (turnId: string, summary: string): RoundtableRound => ({ turnId, sessionId: session.id, prompt: `Topic ${turnId}`, revision: 5,
    created: new Date().toISOString(), status: "done", context: "", summarizerModel: DEFAULT_MODEL, hostModel: DEFAULT_MODEL, hostEffort: "high",
    answers: actors.map(actor => ({ actor, text: `${actor.name} answer`, status: "done", error: null })), summary, synthesis: null, error: null, tokenIn: 0, tokenOut: 0 });
  const exampleFinding = exampleReviewReport.findings[0];
  const reviewReply = { taskType: "code_review", template: "review", report: {
    ...exampleReviewReport, counts: { ...exampleReviewReport.counts, shouldFix: 3, track: 1 },
    findings: [
      { ...exampleFinding, id: "F10", title: "Both reviewers reproduced a draft loss" },
      { ...exampleFinding, id: "F2", title: "Reviewers disagree about saved drafts", disagreements: [
        { reviewer: "AstraXH", dimension: "actionDetail", level: null, reason: "Verify the restored draft before changing storage." },
        { reviewer: "OpusXH", dimension: "actionDetail", level: "block", reason: "Fix storage before release." },
        { reviewer: "AstraXH", dimension: "scenario.reach", level: "general", reason: "A normal session switch." },
        { reviewer: "OpusXH", dimension: "scenario.reach", level: "edge", reason: "Only after a reload." },
        { reviewer: "OpusXH", dimension: "scenario.function", level: "core", reason: "Restoring a draft is essential." }
      ] },
      { ...exampleFinding, id: "F3", title: "One reviewer found a stale draft" },
      { ...exampleFinding, id: "F4", title: "One reviewer recommends monitoring", priority: "track", action: "track" }
    ]
  }, issues: [
    { topic: "F10", positions: [{ view: "Draft loss is reproducible.", actors: ["AstraXH", "OpusXH"],
      details: [{ actors: ["OpusXH"], detail: "Confirmed when returning to the first session." }] }] },
    { topic: "F2", positions: [
      { view: "The draft restores after a reload.", actors: ["AstraXH"] },
      { view: "The draft is gone after a reload.", actors: ["OpusXH"] }
    ] },
    { topic: "F3", positions: [{ view: "The composer shows a stale draft.", actors: ["AstraXH"] }] },
    { topic: "F4", positions: [{ view: "Monitor how often users hit the issue.", actors: ["OpusXH"] }] }
  ] };
  const reviewRound = makeRound("rt_review", ["```json", JSON.stringify(reviewReply), "```"].join("\n"));
  reviewRound.context = "Review scope includes local session storage.";
  reviewRound.answers.push({ actor: { ...actors[0], id: "skipped", name: "Skipped actor" }, text: "", status: "skipped", error: null });
  const rounds = [makeRound("rt_fenced", fenced), makeRound("rt_broken", broken), reviewRound];
  await page.route("**/api/roundtable/sessions/*", route => route.fulfill({ json: { rounds } }));
  const sessionSnapshot = () => ({ ...baseline,
    turns: [...baseline.turns, ...rounds.map((round, index) => ({ id: round.turnId, sessionId: session.id, userInput: round.prompt, agentResponse: round.summary, status: "done",
      created: new Date(Date.now() + index * 1000).toISOString(), tokenIn: 0, tokenOut: 0, runnerPid: null, runnerLogPath: null, pendingReason: null,
      requestMetadata: { roundtable: true }, liveItems: [], developerInstructions: [], steerMessages: [] }))] });
  await page.route(`**/api/sessions/${session.id}/snapshot`, route => route.fulfill({ json: sessionSnapshot() }));
  await page.route("**/api/workspace/snapshot*", async route => {
    const response = await route.fetch();
    const payload = await response.json();
    if (payload.activeSessionId === session.id && payload.activeSession) payload.activeSession = sessionSnapshot();
    await route.fulfill({ response, json: payload });
  });
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 800 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`/?workspaceId=default&sessionId=${session.id}`);
    const card = page.locator('.messages .roundtable-synthesis[data-template="summary"]');
    await expect(card).toHaveCount(1);
    await expect(card.locator(".roundtable-template")).toHaveText("Research · Summary");
    await expect(card.locator("header small")).toHaveText("2 actors · 8 points · 1 question");
    // The question has no text, so it is a plain row rather than an empty expander.
    await expect(card.locator(".roundtable-summary-static")).toContainText("Is waking per actor or per project?");
    await expect(card.locator("details.roundtable-summary-detail")).toHaveCount(8);
    // The plain row's title lines up with the titles of the expandable rows (after their chevron).
    const titleLeft = async (selector: string) => (await card.locator(selector).first().boundingBox())!.x;
    expect(Math.abs(await titleLeft(".roundtable-summary-static .roundtable-summary-title") - await titleLeft("summary .roundtable-summary-title"))).toBeLessThan(1.5);
    await expect.poll(() => card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    // Only the unreadable reply leaves its raw fenced JSON in the list; the recovered one is shown as the card.
    await expect(page.locator(".messages code.language-json")).toHaveCount(1);
    const progress = page.locator('.messages .roundtable-turn[aria-label="Round table progress"]');
    await expect(progress).toHaveCount(1);
    await expect(progress.locator(".roundtable-note")).toHaveText("The host's conclusion could not be formatted, so its raw response is shown below.");
    const reviewCard = page.locator('.messages .roundtable-synthesis[data-template="review"]');
    const findings = reviewCard.locator(".review-finding");
    await expect(reviewCard.getByRole("region", { name: "Code review report" })).toHaveCount(1);
    await expect(reviewCard.getByRole("heading", { name: "Code review", exact: true })).toBeVisible();
    await expect(reviewCard.locator(".review-agreement")).toHaveText(["Consensus", "Disagreement", "Partial", "Partial"]);
    await expect(findings.locator("summary .review-reporter-count")).toHaveText(["2/2 reported", "2/2 reported", "1/2 reported", "1/2 reported"]);
    await expect(findings.nth(1).locator("summary .review-reporter-tag")).toHaveText(["AstraXH", "OpusXH"]);
    await expect(findings.nth(2).locator("summary .review-reporter-tag")).toHaveText(["AstraXH"]);
    await reviewCard.getByRole("combobox", { name: "Sort by" }).selectOption("id");
    await expect(reviewCard.locator(".review-finding-id")).toHaveText(["F2", "F3", "F4", "F10"]);
    await reviewCard.getByRole("combobox", { name: "Agreement" }).selectOption("disagreement");
    await expect(findings).toHaveCount(1);
    await findings.locator("summary").press("Enter");
    const comparison = findings.getByRole("table", { name: "Reviewer positions" });
    await expect(comparison.getByRole("columnheader")).toHaveText(["Assessment", "AstraXH", "OpusXH"]);
    const proposedAction = comparison.getByRole("row", { name: /Proposed action.*Recorded dissent/ });
    await expect(proposedAction.getByRole("cell").first()).toContainText("Not rated");
    await expect(proposedAction.getByRole("cell").first()).toContainText("Verify the restored draft");
    await expect(comparison.getByRole("row", { name: /Scenario reach.*Ratings differ/ }).locator("strong")).toHaveText(["General use", "Edge case"]);
    await expect(comparison.getByRole("row", { name: /Workflow/ }).getByRole("cell").first()).toHaveText("Not recorded");
    await expect(comparison.getByRole("row", { name: /Position.*Views differ/ }).getByRole("cell")).toHaveText(["The draft restores after a reload.", "The draft is gone after a reload."]);
    await reviewCard.getByRole("combobox", { name: "Agreement" }).selectOption("partial");
    await expect(findings).toHaveCount(2);
    await findings.first().locator("summary").click();
    await expect(findings.first().getByText("No position recorded for OpusXH.")).toBeVisible();
    await reviewCard.getByRole("combobox", { name: "Action", exact: true }).selectOption("track");
    await expect(findings).toHaveCount(1);
    await findings.locator("summary").click();
    await expect(findings.getByText("No position recorded for AstraXH.")).toBeVisible();
    await reviewCard.getByRole("combobox", { name: "Action", exact: true }).selectOption("");
    await reviewCard.getByRole("combobox", { name: "Agreement" }).selectOption("consensus");
    await expect(findings).toHaveCount(1);
    await findings.locator("summary").click();
    await expect(findings.getByText("Confirmed when returning to the first session.")).toBeVisible();
    await expect(findings.locator(".review-missing-reviewers")).toHaveCount(0);
    await reviewCard.getByRole("button", { name: "Clear filters" }).click();
    await expect(findings).toHaveCount(4);
    await expect(reviewCard.getByRole("button", { name: "All 4" })).toBeFocused();
    await reviewCard.getByRole("button", { name: "Context", exact: true }).click();
    const context = page.getByRole("dialog", { name: "Round table context" });
    await expect(context).toContainText("Review scope includes local session storage.");
    await page.keyboard.press("Escape");
    await expect(context).toHaveCount(0);
    await reviewCard.getByText("Actor responses (3)", { exact: true }).click();
    await reviewCard.locator(".roundtable-answer > summary").first().click();
    await expect(reviewCard.getByText("AstraXH answer", { exact: true })).toBeVisible();
    await expect(reviewCard.getByRole("button", { name: "Next round", exact: true })).toBeEnabled();
    await expect.poll(() => reviewCard.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect.poll(() => page.locator(".messages-pane > .messages").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await card.screenshot({ path: `/private/tmp/threadex-roundtable-recovered-${viewport.width}.png` });
  }
});

test("workspace-chat renders a recovered round table in both the group chat card and right session panel while keeping ordinary JSON blocks", async ({ page, request }) => {
  const session = scenarioSessions.switchAlpha;
  await selectSession(request, session.id);
  const baseline = await (await request.get(`${apiBaseUrl}/api/sessions/${session.id}/snapshot`)).json();
  const actors = ["AstraXH", "OpusXH", "NeonXH"].map(name => ({ id: name, name, model: DEFAULT_MODEL, effort: "high", systemPrompt: "" }));
  const reply = {
    taskType: "research", template: "summary",
    overview: "三位 actor 都支持將 actor 自主化拆成顯式 Schedule 同自主 Wake 兩條線。",
    sections: [
      { title: "整體架構同授權邊界", items: Array.from({ length: 6 }, (_, index) => ({
        title: `建議 ${index + 1}：分開授權邊界與 \`src/server/domainActorModelSelection.ts\``,
        text: `- 細節 ${index + 1}：\`schedule:<id>:<occurrenceAt>\` 避免重啟重複派工。${"長內容捲動檢查 ".repeat(24)}`,
        actors: ["AstraXH", "OpusXH", "NeonXH"]
      })) },
      { title: "未決問題", kind: "questions", items: [
        { title: "喚醒粒度係 per-actor 定 per-project？", text: "", actors: ["NeonXH"] },
        { title: "Budget 用咩單位計？", text: "候選有 token、金額、quota 百分比。", actors: ["OpusXH", "NeonXH"] }
      ] },
      { title: "核實範圍", kind: "scope", items: [
        { title: "AstraXH 只讀咗少量檔案，冇改 code，冇跑測試。", text: "讀過 `src/server/workspaceManager.ts`。", actors: ["AstraXH"] }
      ] }
    ]
  };
  const fenced = "```json\n" + JSON.stringify(reply) + "\n```";
  const ordinaryJson = "普通設定範例：\n```json\n{\"mode\":\"schedule\",\"limit\":3}\n```";
  const round: RoundtableRound = {
    turnId: "rt_workspace_chat", sessionId: session.id, prompt: "討論 actor 自主化", revision: 5,
    created: new Date().toISOString(), status: "done", context: "", summarizerModel: DEFAULT_MODEL,
    hostModel: DEFAULT_MODEL, hostEffort: "high",
    answers: actors.map(actor => ({ actor, text: `${actor.name} answer`, status: "done", error: null })),
    summary: fenced, synthesis: null, error: null, tokenIn: 0, tokenOut: 0
  };
  const sessionSnapshot = () => ({
    ...baseline,
    turns: [
      ...baseline.turns,
      { id: round.turnId, sessionId: session.id, userInput: round.prompt, agentResponse: round.summary, status: "done",
        created: new Date().toISOString(), tokenIn: 0, tokenOut: 0, runnerPid: null, runnerLogPath: null, pendingReason: null,
        requestMetadata: { roundtable: true }, liveItems: [], developerInstructions: [], steerMessages: [] },
      { id: "turn_plain_json", sessionId: session.id, userInput: "顯示普通 JSON", agentResponse: ordinaryJson, status: "done",
        created: new Date(Date.now() + 1000).toISOString(), tokenIn: 0, tokenOut: 0, runnerPid: null, runnerLogPath: null, pendingReason: null,
        liveItems: [], developerInstructions: [], steerMessages: [] }
    ]
  });
  const roomLink = {
    requestId: "req_ws_rt", workspaceId: "default", sessionId: session.id, turnId: round.turnId,
    title: "討論 actor 自主化", prompt: round.prompt, contextSummary: "", actorNames: actors.map(actor => actor.name),
    sourceRoundId: null, created: new Date().toISOString()
  };
  await page.route("**/api/roundtable/sessions/*", route => route.fulfill({ json: { rounds: [round] } }));
  await page.route(`**/api/sessions/${session.id}/snapshot*`, route => route.fulfill({ json: sessionSnapshot() }));
  await page.route("**/api/workspace/snapshot*", async route => {
    const response = await route.fetch();
    const payload = await response.json();
    if (payload.activeSessionId === session.id && payload.activeSession) payload.activeSession = sessionSnapshot();
    await route.fulfill({ response, json: payload });
  });
  await page.route("**/api/sessions/switch", route => route.fulfill({ json: sessionSnapshot() }));
  await page.route("**/api/domain-actors/default/room*", route => route.fulfill({ json: {
    workspaceId: "default", revision: 1, actors: [], rounds: [], workItems: [], events: [], memoryErrors: [], blockers: [],
    roundtables: [roomLink]
  } }));
  await page.route("**/api/domain-actors/default/roundtables*", route => route.fulfill({ json: {
    roundtables: [{ ...roomLink, state: "done", rounds: 1, conclusion: reply.overview, error: null }]
  } }));

  for (const [index, viewport] of [{ width: 1280, height: 860 }, { width: 900, height: 800 }, { width: 390, height: 800 }].entries()) {
    await page.setViewportSize(viewport);
    if (index === 0) await page.goto(`/?workspaceId=default&sessionId=${session.id}#view=workspace-chat`);
    else await page.reload();
    if (viewport.width >= 768) {
      const linkCard = page.locator("#manager-conversation button.actor-roundtable-card");
      await expect(linkCard).toContainText("三位 actor 都支持將 actor 自主化拆成顯式 Schedule 同自主 Wake 兩條線。");
      await expect(linkCard).not.toContainText("taskType");
    }
    const rightPanel = page.locator("#manager-details");
    const card = rightPanel.locator('.messages .roundtable-synthesis[data-template="summary"]');
    await expect(card).toHaveCount(1);
    await expect(card.locator(".roundtable-template")).toHaveText("Research · Summary");
    await expect(card.locator("header small")).toHaveText("3 actors · 6 points · 2 questions");
    await expect(card.locator(".roundtable-summary-static")).toContainText("喚醒粒度係 per-actor 定 per-project？");
    // Expand all and verify vertical scrollability plus zero horizontal overflow in narrow right panels.
    const expandButton = card.getByRole("button", { name: "Expand all", exact: true });
    if (await expandButton.count()) await expandButton.click();
    await expect(card.locator(".roundtable-summary-detail").first()).toHaveJSProperty("open", true);
    await expect.poll(() => card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    const messagesPane = rightPanel.locator(".messages-pane > .messages");
    await expect.poll(() => messagesPane.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect.poll(() => messagesPane.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    // Ordinary non-roundtable JSON code blocks remain untouched.
    await expect(rightPanel.locator(".messages code.language-json")).toHaveCount(1);
    await expect(rightPanel.locator(".messages code.language-json")).toContainText('"mode":"schedule"');
    await card.getByRole("button", { name: "Collapse all", exact: true }).click();
    await expect(card.locator(".roundtable-summary-detail").first()).toHaveJSProperty("open", false);
  }
});
