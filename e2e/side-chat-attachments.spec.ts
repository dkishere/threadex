import { expect, test } from "./support/authenticated-test";
import { apiBaseUrl } from "./support/mock-runner";
import { scenarioSessions } from "./support/scenarios";
import { MAX_INLINE_ATTACHMENT_BYTES } from "../src/attachmentLimits";

const inlineText = (name: string, contents: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(contents) });
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WZfcAAAAASUVORK5CYII=", "base64");

test("Side Chat previews and removes drafts, then persists the attached image and streamed file", async ({ page }) => {
  const session = scenarioSessions.switchAlpha;
  const otherSession = scenarioSessions.switchBeta;
  await page.goto(`/?workspaceId=default&sessionId=${session.id}`);
  await page.getByRole("tab", { name: "Side chat", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Read-only side chat" });
  const composer = panel.locator(".side-chat-composer");
  const picker = composer.getByRole("button", { name: "Attach files" });
  const fileChooser = page.waitForEvent("filechooser");
  await picker.click();
  await (await fileChooser).setFiles([
    { name: "map.png", mimeType: "image/png", buffer: png }, inlineText("remove.txt", "This file should never be sent")
  ]);
  await composer.getByRole("button", { name: "Preview map.png" }).click();
  const preview = page.getByRole("dialog", { name: "Preview map.png" });
  await expect(preview.getByRole("img")).toBeVisible();
  await preview.getByRole("button", { name: "Close preview for map.png" }).click();
  await composer.getByRole("button", { name: "Remove remove.txt" }).click();
  await expect(composer.getByText("remove.txt")).toHaveCount(0);

  const streamed = Buffer.alloc(MAX_INLINE_ATTACHMENT_BYTES + 1, 0x61);
  const uploadResponse = page.waitForResponse(response => response.url().includes("/api/attachments/upload?sideChatSessionId="));
  await composer.locator('input[type="file"]').setInputFiles({ name: "large.bin", mimeType: "application/octet-stream", buffer: streamed });
  const upload = await uploadResponse;
  expect(upload.status()).toBe(201);
  const { attachment: staged } = await upload.json();
  expect(await (await page.request.get(apiBaseUrl + staged.fileUrl)).body()).toEqual(streamed);
  expect((await page.request.get(apiBaseUrl + staged.fileUrl.replace(session.id, otherSession.id))).status()).toBe(404);
  expect((await page.request.get(`${apiBaseUrl}/api/attachments/file?path=${encodeURIComponent(staged.path)}`)).status()).toBe(404);
  const wrongSessionSend = await page.request.post(`${apiBaseUrl}/api/session-inspector/ask`, {
    data: { sessionId: otherSession.id, question: "Wrong session", attachments: [staged], async: true }
  });
  expect(wrongSessionSend.status()).toBe(400);
  expect((await wrongSessionSend.json()).error).toContain("does not belong");

  const send = composer.getByRole("button", { name: "Send", exact: true });
  await composer.getByRole("switch", { name: "Fast Mode" }).click();
  const submitted = page.waitForRequest("**/api/session-inspector/ask");
  await send.click();
  expect((await submitted).postDataJSON()).toMatchObject({ fastMode: true });
  // This case starts a real detached discussion worker, including its cold module load.
  await expect(panel.getByText("E2E side chat answer")).toBeVisible({ timeout: 20_000 });
  await expect(composer.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await expect(composer.getByRole("button", { name: "Send", exact: true })).toHaveAttribute("title", /attach a file/);
  await expect(panel.locator(".side-chat-question").getByRole("button", { name: "Preview map.png" })).toBeVisible();
  await expect(panel.locator(".side-chat-question").getByRole("link", { name: "Download large.bin" })).toBeVisible();

  const state = await (await page.request.get(`${apiBaseUrl}/api/sessions/${session.id}/side-chats`)).json();
  const saved = state.sideChats.find((entry: { attachments?: { name: string }[] }) => entry.attachments?.some(file => file.name === "map.png"));
  expect(saved.question).toBe("");
  expect(saved.attachments.map((file: { name: string }) => file.name)).toEqual(["map.png", "large.bin"]);
  expect(await (await page.request.get(apiBaseUrl + saved.attachments[0].fileUrl)).body()).toEqual(png);
  expect(await (await page.request.get(apiBaseUrl + saved.attachments[1].fileUrl)).body()).toEqual(streamed);
  expect((await page.request.get(apiBaseUrl + saved.attachments[0].fileUrl.replace(session.id, otherSession.id))).status()).toBe(404);

  await page.reload();
  await page.getByRole("tab", { name: "Side chat", exact: true }).click();
  await expect(panel.locator(".side-chat-question").getByRole("button", { name: "Preview map.png" })).toBeVisible();
  await page.getByRole("tab", { name: "Turns", exact: true }).click();
  const mainComposer = page.locator("form.composer:visible");
  await mainComposer.locator('input[type="file"]').setInputFiles(inlineText("main-only.txt", "Main draft only"));
  await expect(mainComposer.getByText("main-only.txt")).toBeVisible();
  await page.getByRole("tab", { name: "Side chat", exact: true }).click();
  await expect(panel.getByText("main-only.txt")).toHaveCount(0);
  await page.getByRole("tab", { name: "Turns", exact: true }).click();
  await expect(mainComposer.getByText("main-only.txt")).toBeVisible();
});

test("Side Chat reports upload failures, drops drafts on session switch, and sends plain text on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.route("**/api/settings/roundtable-actors", route => route.fulfill({ json: { actors: [] } }));
  await page.route("**/api/sessions/*/side-chats", route => route.fulfill({ json: { sideChats: [], jobs: [] } }));
  let finishUpload = () => {};
  const pendingUpload = new Promise<void>(resolve => { finishUpload = resolve; });
  await page.route("**/api/attachments/upload?**", async route => {
    if (route.request().headers()["x-attachment-name"] !== "late.txt") {
      await route.fulfill({ status: 503, json: { error: "Test upload is offline." } });
      return;
    }
    await pendingUpload;
    await route.fulfill({ status: 201, json: { attachment: {
      id: "late", name: "late.txt", type: "text/plain", size: MAX_INLINE_ATTACHMENT_BYTES + 1, path: "side-a/late.txt"
    } } });
  });
  await page.route("**/api/session-inspector/ask", route => {
    const { sessionId, question, roundId, model } = route.request().postDataJSON();
    return route.fulfill({ json: { sideChat: { id: "fixture-answer", sessionId, question, model, roundId, answer: "Text received", created: new Date().toISOString() } } });
  });
  await page.goto("/e2e/support/side-chat-open.html");
  await page.getByRole("button", { name: "Side chat tab" }).click();
  const composer = page.locator(".side-chat-composer");
  const input = composer.locator('input[type="file"]');
  await input.setInputFiles({ name: "offline.txt", mimeType: "text/plain", buffer: Buffer.alloc(MAX_INLINE_ATTACHMENT_BYTES + 1) });
  await expect(composer.getByRole("alert")).toContainText("Could not attach offline.txt. Test upload is offline.");
  await expect(composer.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await input.setInputFiles(inlineText("first-chat.txt", "Keep this in the original Side Chat"));
  await expect(composer.getByText("first-chat.txt")).toBeVisible();
  await expect(composer.getByRole("alert")).toHaveCount(0);
  const lateResponse = page.waitForResponse(response => response.request().headers()["x-attachment-name"] === "late.txt");
  await input.setInputFiles({ name: "late.txt", mimeType: "text/plain", buffer: Buffer.alloc(MAX_INLINE_ATTACHMENT_BYTES + 1) });
  await expect(composer.getByRole("button", { name: "Attach files" })).toBeDisabled();
  await page.getByRole("button", { name: "Switch session" }).click();
  finishUpload();
  expect((await lateResponse).status()).toBe(201);
  await expect(composer.getByText("first-chat.txt")).toHaveCount(0);
  await expect(composer.getByText("late.txt")).toHaveCount(0);
  await page.getByRole("textbox").fill("Plain text");
  const request = page.waitForRequest("**/api/session-inspector/ask");
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  const body = (await request).postDataJSON();
  expect(body).toMatchObject({ sessionId: "side-b", question: "Plain text" });
  expect(body.attachments).toBeUndefined();
  await expect(page.getByText("Text received")).toBeVisible();
});

test("Side Chat turns pasted browser-bridge-context into an attachment in composer and dialog, and renders legacy inline context as an attachment", async ({ page }) => {
  const legacyContext = {
    kind: "browser-bridge-context",
    capturedAt: "2026-11-25T16:55:11.594Z",
    tabId: 609629219,
    url: "http://localhost:5173/?workspaceId=default",
    title: "(2) Threadex",
    selector: "div.side-chat-messages > section:nth-of-type(8) > div > div > p:nth-of-type(1)",
    "extension-context-key": "codex-browser-bridge:context:609629219:legacy"
  };
  const pastedContext = {
    kind: "browser-bridge-context",
    capturedAt: "2026-11-25T16:58:13.962Z",
    tabId: 609629220,
    url: "http://localhost:5173/?workspaceId=default#view=workspace-chat",
    title: "Threadex Composer",
    selector: ".side-chat-composer",
    "extension-context-key": "codex-browser-bridge:context:609629220:pasted"
  };
  await page.route("**/api/settings/roundtable-actors", route => route.fulfill({ json: { actors: [] } }));
  await page.route("**/api/sessions/*/side-chats", route => route.fulfill({
    json: {
      sideChats: [{
        id: "legacy-inline-1",
        sessionId: "side-a",
        roundId: "legacy-round-1",
        question: `${JSON.stringify(legacyContext)}\n\nWhy is this raw JSON?`,
        answer: "Checking it now.",
        model: "gpt-5.4",
        created: "2026-11-25T16:56:00.000Z"
      }],
      jobs: []
    }
  }));
  await page.route("**/api/session-inspector/ask", route => {
    const body = route.request().postDataJSON();
    return route.fulfill({
      json: {
        sideChat: {
          id: "pasted-answer-1",
          sessionId: body.sessionId,
          roundId: body.roundId,
          question: body.question,
          attachments: body.attachments,
          model: body.model,
          answer: "Attached context received.",
          created: "2026-11-25T16:59:00.000Z"
        }
      }
    });
  });

  await page.goto("/e2e/support/side-chat-open.html");
  await page.getByRole("button", { name: "Side chat tab" }).click();

  const messages = page.locator("div.side-chat-messages");
  const legacyQuestion = messages.locator(".side-chat-question").first();
  await expect(legacyQuestion.getByText("Browser page context")).toBeVisible();
  await expect(legacyQuestion.getByText("(2) Threadex")).toBeVisible();
  await expect(legacyQuestion.getByText("Why is this raw JSON?")).toBeVisible();
  await expect(legacyQuestion.locator("p", { hasText: "browser-bridge-context" })).toHaveCount(0);

  const composer = page.locator(".side-chat-composer");
  const textbox = composer.getByRole("textbox");
  await textbox.focus();
  await textbox.evaluate((element, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, JSON.stringify(pastedContext));

  await expect(composer.getByText("Browser page context")).toBeVisible();
  await expect(composer.getByText("Threadex Composer")).toBeVisible();
  await expect(textbox).not.toContainText("browser-bridge-context");

  const requestPromise = page.waitForRequest("**/api/session-inspector/ask");
  await composer.getByRole("button", { name: "Send", exact: true }).click();
  const payload = (await requestPromise).postDataJSON();
  expect(payload.question).toBe("");
  expect(payload.attachments).toHaveLength(1);
  expect(payload.attachments[0].name).toBe("browser-bridge-context-609629220.json");

  const sentQuestion = messages.locator(".side-chat-question").nth(1);
  await expect(sentQuestion.getByText("Browser page context")).toBeVisible();
  await expect(sentQuestion.getByText("Threadex Composer")).toBeVisible();
  await expect(sentQuestion.locator("p", { hasText: "browser-bridge-context" })).toHaveCount(0);
});
