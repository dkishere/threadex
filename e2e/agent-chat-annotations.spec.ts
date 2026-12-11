import type { Locator, Page } from "@playwright/test";
import { parseResponseAnnotations } from "../src/client/responseAnnotations";
import { buildCodexReference } from "../src/codexReference";
import { expect, test } from "./support/authenticated-test";
import { selectSession } from "./support/mock-runner";
import { scenarioSessions } from "./support/scenarios";

async function dragToSelectText(page: Page, content: Locator, excerpt: string) {
  await content.scrollIntoViewIfNeeded();
  const { left, right, middle } = await content.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent?.indexOf(text) ?? -1;
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      const bounds = range.getBoundingClientRect();
      return { left: bounds.left, right: bounds.right, middle: bounds.top + bounds.height / 2 };
    }
    throw new Error(`No text node contains "${text}"`);
  }, excerpt);
  await page.mouse.move(left + 1, middle);
  await page.mouse.down();
  await page.mouse.move(right - 1, middle, { steps: 12 });
  await page.mouse.up();
}

test("Agent Chat quotes selected header and turn text with the correct source", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1500 });
  const session = scenarioSessions.switchAlpha;
  const threadId = `thread-${session.id}`;
  const turnId = `${session.id}-baseline`;
  const sessionReference = buildCodexReference("default", threadId);
  const turnSource = { type: "response", sessionUrl: buildCodexReference("default", threadId, turnId), turnId, turnNumber: 1 };
  await selectSession(page.request, session.id);
  for (const endpoint of ["**/api/workspace/snapshot*", `**/api/sessions/${session.id}/snapshot*`]) {
    await page.route(endpoint, async (route) => {
      const response = await route.fetch();
      const payload = await response.json();
      const snapshot = payload.activeSession ?? payload;
      if (snapshot.session?.id === session.id) {
        const turn = snapshot.turns.find((item: { id: string }) => item.id === turnId);
        turn.liveItems = [
          { id: "command", itemType: "command_execution", eventType: "item.completed", command: "echo fixture", status: "completed", exitCode: 0, aggregatedOutput: "Fixture output" },
          { id: "issue", itemType: "agent_message", eventType: "item.completed", text: "", comment: {
            detail: "Verified the fixture in Chrome.",
            extracts: [{ type: "verification", shortMsg: "Checked fixture" }],
            issues: ["Fixture issue"], solutions: [{ issueKey: 1, solution: "Fixture resolution" }]
          } },
          { id: "plan", itemType: "todo_list", eventType: "item.completed", items: [{ text: "Verify the fixture", completed: true }] }
        ];
      }
      await route.fulfill({ response, json: payload });
    });
  }

  await page.goto(`/?workspaceId=default&sessionId=${session.id}`);
  const chat = page.getByRole("region", { name: "Codex chat" });
  const title = chat.getByRole("heading", { name: session.title });
  const quoteDialog = page.getByRole("dialog", { name: "Send selected text to composer" });
  const composer = chat.locator("form.composer");
  const turnCard = chat.locator(".prompt-turn-card").filter({ hasText: `Prompt for ${session.title}` });
  const turnPreview = turnCard.locator(".prompt-turn-copy");
  const responseMessage = chat.locator(`.message.assistant[data-turn-id="${turnId}"]`);
  const sessionIdLabel = chat.locator(".session-header-id > span");
  const command = chat.locator(".command-card").filter({ hasText: "echo fixture" });
  await chat.locator(".command-group > summary").click();
  await command.locator("summary").click();
  await responseMessage.evaluate((message) => {
    const scrollIntoView = message.scrollIntoView.bind(message);
    message.scrollIntoView = (options) => {
      if (typeof options === "object" && options.behavior === "smooth") {
        const jumps = Number(message.getAttribute("data-test-turn-jumps"));
        message.setAttribute("data-test-turn-jumps", String(jumps + 1));
      }
      scrollIntoView(options);
    };
  });

  const selections = [
    { content: chat.locator(".turn-conclusion", { hasText: session.title }), text: "Snapshot response", source: turnSource },
    { content: title, text: "Concurrent", source: { type: "response", sessionUrl: sessionReference } },
    { content: sessionIdLabel, text: session.id, source: { type: "response", sessionUrl: sessionReference } },
    { content: turnPreview, text: "Prompt for", source: turnSource },
    { content: chat.locator(".plan-step-title", { hasText: "Verify the fixture" }), text: "Verify the fixture", source: turnSource },
    { content: chat.locator(".structured-comment-short"), text: "Checked fixture", source: turnSource },
    { content: command.locator(".command-full-command code"), text: "echo", source: turnSource },
    { content: command.locator(".command-output"), text: "Fixture output", source: turnSource },
    { content: command.locator(".command-label"), text: "echo fixture", source: turnSource },
    { content: chat.locator(".turn-issue-text"), text: "Fixture issue", source: turnSource },
    { content: chat.locator(".turn-issue-solution"), text: "Fixture resolution", source: turnSource },
  ];
  for (const { content, text } of selections) {
    await dragToSelectText(page, content, text);
    expect(await page.evaluate(() => window.getSelection()?.toString().trim()), `selected excerpt: ${text}`).toBe(text);
    await expect(quoteDialog.getByText(text, { exact: true })).toBeVisible();
    await quoteDialog.getByRole("textbox", { name: "Annotation (optional)" }).fill(`Explain ${text}`);
    await quoteDialog.getByRole("button", { name: "Send to composer" }).click();
    await expect(composer.locator(".composer-response-quote").getByText(text, { exact: true })).toBeVisible();
  }

  expect(await responseMessage.getAttribute("data-test-turn-jumps")).toBeNull();
  await turnPreview.click();
  await expect(responseMessage).toHaveAttribute("data-test-turn-jumps", "1");
  await expect(quoteDialog).toHaveCount(0);
  await expect(chat.locator(".plan-step-card")).toHaveJSProperty("open", false);
  await expect(chat.locator("details.structured-comment")).toHaveJSProperty("open", false);
  await expect(command.locator(".command-output")).toBeVisible();
  await command.locator("summary").click();
  await expect(command.locator(".command-output")).toBeHidden();
  await expect(chat.getByRole("button", { name: "Copy Threadex session URL" })).toBeEnabled();
  await title.evaluate((heading) => {
    const sessionId = heading.closest(".session-header-title")!.querySelector(".session-header-id > span")!;
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(heading.firstChild!, 0, sessionId.firstChild!, sessionId.textContent!.length);
    heading.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    selection.removeAllRanges();
  });
  await expect(quoteDialog).toHaveCount(0);

  let submittedPrompt = "";
  await page.route("**/api/chat", async (route) => {
    const body = route.request().postDataJSON();
    submittedPrompt = body.message;
    expect(body.sessionId).toBe(session.id);
    await route.fulfill({ contentType: "text/event-stream", body: "event: done\ndata: {}\n\n" });
  });
  await composer.getByRole("textbox", { name: "Message" }).fill("Compare these excerpts");
  await composer.getByRole("textbox", { name: "Message" }).press("Enter");
  await expect.poll(() => parseResponseAnnotations(submittedPrompt)?.annotations).toEqual(
    selections.map(({ text, source }) => ({ text, source, annotation: `Explain ${text}` }))
  );
});
