import assert from "node:assert/strict";
import test from "node:test";
import type { AgyAcpTransportFactory } from "./agyRunner";
import { freeHandPreviewTransport, runFreeHandTurn } from "./freehandRunner";

const nativeSessionId = "freehand-native-session";
const model = "gpt-6.1-sol";

test("the disabled preview rejects the production transport before resolving the workspace or starting ACP", () => {
  assert.throws(() => freeHandPreviewTransport({ workspaceCwd: "/missing-freehand-preview-workspace", model }), /FreeHand preview is disabled/);
});

function setupFreeHandTurn(overrides: Partial<Parameters<typeof runFreeHandTurn>[0]> = {}) {
  const abortController = new AbortController();
  const events: Array<{ name: string; data: unknown }> = [];
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const notices: typeof requests = [];
  const turn = {
    sessionId: "threadex-session",
    turnId: "threadex-turn",
    model,
    workspaceCwd: "/workspace",
    fullAccess: true,
    reasoningEffort: "high",
    message: "The current user message",
    signal: abortController.signal,
    emitEvent: async (name: string, data: unknown) => { events.push({ name, data }); },
    ...overrides
  };
  const run = (
    handleRequest: (
      method: string, options: Parameters<AgyAcpTransportFactory>[0]
    ) => Promise<Record<string, unknown>> | Record<string, unknown>,
    handleClose = () => {}
  ) => runFreeHandTurn(turn, ({ model: selectedModel, reasoningEffort }) => {
    assert.equal(selectedModel, model);
    assert.equal(reasoningEffort, "high");
    return {
      cwd: "/isolated-threadex-session",
      spawn: (options) => ({
        request: async (method, params) => {
          requests.push({ method, params });
          if (method === "initialize") return { protocolVersion: 1 };
          if (method === "session/new") return { sessionId: nativeSessionId };
          return handleRequest(method, options);
        },
        notify: (method, params) => { notices.push({ method, params }); },
        close: async () => { handleClose(); }
      })
    };
  });
  return { abortController, events, notices, requests, run };
}

function reply(options: Parameters<AgyAcpTransportFactory>[0], text: string, sourceId = nativeSessionId) {
  options.onUpdate(sourceId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text }
  });
}

test("FreeHand starts a fresh isolated session and streams its reply without a Codex thread ID", async () => {
  const message = "Persisted Threadex history\n\nCurrent user request:\nThe current user message";
  const preview = setupFreeHandTurn({ message });
  assert.equal(await preview.run(async (method, options) => {
    assert.equal(method, "session/prompt");
    assert.deepEqual(await options.onPermissionRequest({ sessionId: nativeSessionId }), { outcome: "cancelled" });
    reply(options, "Hello ");
    reply(options, "there.");
    return { stopReason: "end_turn" };
  }), 0);
  assert.deepEqual(preview.requests.slice(1), [
    { method: "session/new", params: { cwd: "/isolated-threadex-session", mcpServers: [] } },
    { method: "session/prompt", params: { sessionId: nativeSessionId, prompt: [{ type: "text", text: message }] } }
  ]);
  assert.deepEqual(preview.events.map(({ name }) => name), ["freehand.session", "item", "item", "item", "result", "done"]);
  assert.deepEqual(preview.events[0].data, { nativeSessionId, transport: "native-acp" });
  const result = preview.events.find(({ name }) => name === "result")?.data as Record<string, unknown>;
  assert.equal(result.reply, "Hello there.");
  assert.equal(result.sessionId, "threadex-session");
  assert.equal(Object.hasOwn(result, "threadId"), false);
});

test("native FreeHand fails closed before spawning without writable Full access", async () => {
  const preview = setupFreeHandTurn({ fullAccess: false });
  assert.equal(await preview.run(() => assert.fail("No ACP request expected")), 1);
  assert.deepEqual(preview.requests, []);
  assert.match(JSON.stringify(preview.events[0].data), /Full access/);
});

test("FreeHand resumes only the exact ID and suppresses loaded and unrelated chunks", async () => {
  const preview = setupFreeHandTurn({ nativeSessionId });
  assert.equal(await preview.run((method, options) => {
    if (method === "session/load") {
      reply(options, "Historical reply");
      return {};
    }
    assert.equal(method, "session/prompt");
    reply(options, "Wrong session", "unrelated-session");
    reply(options, "New reply");
    return { stopReason: "end_turn" };
  }), 0);
  assert.deepEqual(preview.requests[1], {
    method: "session/load",
    params: { cwd: "/isolated-threadex-session", mcpServers: [], sessionId: nativeSessionId }
  });
  assert.equal(preview.requests.filter(({ method }) => method === "session/prompt").length, 1);
  assert.doesNotMatch(JSON.stringify(preview.events), /Historical reply|Wrong session/);
  assert.match(JSON.stringify(preview.events), /New reply/);
});

test("FreeHand never silently starts a new session when exact load fails", async () => {
  const preview = setupFreeHandTurn({ nativeSessionId });
  assert.equal(await preview.run((method) => {
    assert.equal(method, "session/load");
    throw new Error("FreeHand ACP error: Session not found.");
  }), 1);
  assert.deepEqual(preview.requests.map(({ method }) => method), ["initialize", "session/load"]);
  assert.deepEqual(preview.events, [
    { name: "error", data: { message: "FreeHand ACP error: Session not found.", chatgptHarness: "freehand" } },
    { name: "done", data: { ok: true } }
  ]);
});

test("FreeHand cancellation targets the active native prompt and preserves its partial reply", async () => {
  const preview = setupFreeHandTurn();
  let closed = false;
  assert.equal(await preview.run((method, options) => {
    assert.equal(method, "session/prompt");
    reply(options, "Partial reply");
    preview.abortController.abort();
    reply(options, "Late reply");
    return { stopReason: "cancelled" };
  }, () => { closed = true; }), 143);
  assert.equal(closed, true);
  assert.deepEqual(preview.notices, [{ method: "session/cancel", params: { sessionId: nativeSessionId } }]);
  const result = preview.events.find(({ name }) => name === "result")?.data as Record<string, unknown>;
  assert.equal(result.aborted, true);
  assert.equal(result.reply, "Partial reply");
});

test("FreeHand rejects unsupported requests before starting its process", async () => {
  const preview = setupFreeHandTurn({ unsupportedRequest: true });
  assert.equal(await preview.run(() => assert.fail("The transport must remain closed.")), 1);
  assert.deepEqual(preview.requests, []);
  assert.equal(preview.events[0].name, "error");
});
