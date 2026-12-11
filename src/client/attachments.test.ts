import assert from "node:assert/strict";
import test from "node:test";
import { browserBridgeContextFromAttachment, extractInlineContextAttachments, isKnownTextAttachment, normalizeStoredUserInput, turnIssueContextFromAttachment } from "./attachments";
import { buildTurnIssueCopyPayload } from "./turnIssueCopy";

test("normalizes native attachment summaries into stored attachment cards", () => {
  const result = normalizeStoredUserInput(
    "check this\n\n[Attached files]\n- image.png (image/png, 130982 bytes)",
    "turn-1"
  );

  assert.equal(result.content, "check this");
  assert.deepEqual(result.attachments[0], {
    id: "turn-1:attachment:0",
    name: "image.png",
    type: "image/png",
    size: 130982,
    path: "turn-1/01-image.png",
    fileUrl: "/api/attachments/file?path=turn-1%2F01-image.png"
  });
});

test("normalizes imported image manifests and hides the image tag", () => {
  const path = "/Volumes/dev/tools/session-manager/data/uploads/imported/01-image.png";
  const result = normalizeStoredUserInput(
    `check this\n\nAttached files:\n- image.png (image/png, 130982 bytes, ${path}) <image name=[Image #1] path="${path}">\n</image>`,
    "imported-turn"
  );

  assert.equal(result.content, "check this");
  assert.equal(result.attachments.length, 1);
  assert.equal(result.attachments[0]?.path, path);
  assert.equal(result.attachments[0]?.fileUrl, `/api/attachments/file?path=${encodeURIComponent(path)}`);
});

test("recognizes text attachments by MIME type or known file extension", () => {
  const attachment = (name: string, type = "application/octet-stream") => ({ id: name, name, type, size: 10 });

  assert.equal(isKnownTextAttachment(attachment("notes.unknown", "text/plain")), true);
  assert.equal(isKnownTextAttachment(attachment("config.json")), true);
  assert.equal(isKnownTextAttachment(attachment("Dockerfile")), true);
  assert.equal(isKnownTextAttachment(attachment("photo.png", "image/png")), false);
  assert.equal(isKnownTextAttachment(attachment("archive.zip", "application/zip")), false);
});

test("extracts leading inline Browser Bridge and Threadex issue context JSON into attachments", () => {
  const browserContext = {
    kind: "browser-bridge-context",
    tabId: 609629219,
    url: "http://localhost:5173/?workspaceId=default",
    title: "(2) Threadex",
    selector: "div.side-chat-messages > section:nth-of-type(8) > div > div > p:nth-of-type(1)",
    "extension-context-key": "codex-browser-bridge:context:609629219:abc"
  };
  const extracted = extractInlineContextAttachments(
    `${JSON.stringify(browserContext)}\n\nPlease inspect this element`,
    "side-chat:round-1"
  );

  assert.equal(extracted.text, "Please inspect this element");
  assert.equal(extracted.attachments.length, 1);
  assert.equal(extracted.attachments[0]?.name, "browser-bridge-context-609629219.json");
  assert.deepEqual(browserBridgeContextFromAttachment(extracted.attachments[0]!), browserContext);

  const issueContext = buildTurnIssueCopyPayload({
    id: "codex-session-1",
    workspaceId: "default",
    sessionId: "tx_1",
    turnId: "turn-1",
    issueKey: 2,
    issue: "Inline issue JSON",
    solution: null
  });
  const extractedIssue = extractInlineContextAttachments(JSON.stringify(issueContext), "side-chat:round-2");
  assert.equal(extractedIssue.text, "");
  assert.equal(extractedIssue.attachments.length, 1);
  assert.deepEqual(turnIssueContextFromAttachment(extractedIssue.attachments[0]!), issueContext);

  const unrelated = '{"kind":"other","foo":"bar"}\nkeep me';
  assert.deepEqual(extractInlineContextAttachments(unrelated, "side-chat:round-3"), {
    text: unrelated,
    attachments: []
  });
});
