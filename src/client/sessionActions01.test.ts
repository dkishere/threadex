import assert from "node:assert/strict";
import test from "node:test";
import { addSteerMessage, askAboutResponseQuote, captureResponseQuoteSelection, copyThreadexSessionUrl, currentWorkspaceId, enqueuePrompt, loadSessions, refreshSelectedSessionSnapshot, selectedSessionReferences, settleSteerMessage, startChatTurn, steerPrompt, submit } from "./sessionActions01";
import { buildCodexReference } from "../codexReference";
import { formatResponseAnnotationsPrompt, parseResponseAnnotations, type ResponseAnnotation } from "./responseAnnotations";
import { mockSubmissionStorage } from "./pendingSubmissions.testSupport";
import { acknowledgeSubmissionEvent, isSubmissionSending, readPendingSubmissions, savePendingSubmission } from "./pendingSubmissions";
import { toSessionPageState } from "./sessionUtils";
import { emptyComposerDraft, isEmptyComposerDraft, normalizeComposerDraft } from "./sessionHelpers03";

test("Managed mode survives an otherwise empty draft and older drafts default off", () => {
  const ctx = { emptyComposerDraft: () => emptyComposerDraft({}) };
  assert.equal(normalizeComposerDraft(ctx, { input: "" }).managedMode, false);
  const draft = normalizeComposerDraft(ctx, { managedMode: true });
  assert.equal(draft.managedMode, true);
  assert.equal(isEmptyComposerDraft({}, draft), false);
  assert.equal(isEmptyComposerDraft({}, emptyComposerDraft({})), true);
});

test("Managed mode does not prepend instructions to any submitted message", async () => {
  for (const route of ["direct", "queue", "fork", "steer", "off", "roundtable", "concurrent"]) {
    let sent = "";
    const capture = async (message: string) => { sent = message; };
    await submit({
      managedMode: route !== "off", input: "Execute the plan", attachments: [], selectedSkills: [],
      composerSessionLinks: [], composerResponseQuote: null, executionMode: "default",
      composerMode: route === "steer" ? "steer" : "queue",
      currentSessionIsRunning: ["queue", "fork", "steer"].includes(route),
      forkNextPrompt: route === "fork", sessionIdRef: { current: `managed-${route}` },
      replaceComposerLinkTokens: (value: string) => value,
      startChatTurn: capture, queuePrompt: capture, enqueuePrompt: capture, steerPrompt: capture,
      roundtableEnabled: route === "roundtable", startRoundtable: capture,
      concurrentSourceTurnId: route === "concurrent" ? "source" : null, startConcurrent: capture,
      setComposerForkNextPrompt() {}
    }, undefined);
    assert.equal(sent, "Execute the plan", route);
  }
});

test("fork keeps loop on the child route and passes round table fork intent", async () => {
  for (const running of [false, true]) for (const mode of ["default", "loop", "roundtable"]) {
    const calls: unknown[][] = [];
    const ctx = {
      input: "Child work", attachments: [], selectedSkills: [], composerSessionLinks: [],
      replaceComposerLinkTokens: (value: string) => value, sessionIdRef: { current: "fork-mode-test" },
      currentSessionIsRunning: running, composerMode: "queue", forkNextPrompt: true,
      executionMode: mode === "loop" ? "loop" : "default", roundtableEnabled: mode === "roundtable",
      startRoundtable: async (...args: unknown[]) => { calls.push(["roundtable", ...args]); },
      startChatTurn: async (...args: unknown[]) => { calls.push(["chat", ...args]); },
      enqueuePrompt: async (...args: unknown[]) => { calls.push(["queue", ...args]); },
      setComposerExecutionMode() {}, setComposerForkNextPrompt() {}
    };
    await submit(ctx, undefined);
    assert.deepEqual(calls, mode === "roundtable"
      ? [["roundtable", "Child work", [], [], true]]
      : running ? [["queue", "Child work", "queue", mode, [], [], true, undefined]]
        : [["chat", "Child work", [], mode, [], true, undefined]]);
  }
});

test("adding and submitting multiple quotes preserves each source and annotation", async t => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    getSelection: () => ({ removeAllRanges() {} }), requestAnimationFrame() {}
  } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let quotes: ResponseAnnotation[] | null = null;
  const ctx = {
    setComposerResponseQuote: (update: (current: ResponseAnnotation[] | null) => ResponseAnnotation[]) => { quotes = update(quotes); },
    setResponseQuotePopover() {}, inputEditorRef: { current: null }
  };
  const first: ResponseAnnotation = { text: "First selection", annotation: "Explain this", source: { type: "response", sessionUrl: "threadex://threadex/session#1" } };
  const second: ResponseAnnotation = { text: "Second selection", annotation: "Compare this", source: { type: "file", path: "example.ts", selection: { startLine: 1, startColumn: 1, endLine: 2, endColumn: 1 } } };
  askAboutResponseQuote(ctx, first);
  askAboutResponseQuote(ctx, second);
  assert.deepEqual(quotes, [first, second]);
  for (const input of ["Compare both selections", ""]) {
    let sent = "";
    await submit({
      attachments: [], composerResponseQuote: quotes, composerSessionLinks: [], input,
      replaceComposerLinkTokens: (value: string) => value,
      formatResponseAnnotationsPrompt, selectedSkills: [], sessionIdRef: { current: "multi-quote-test" },
      executionMode: "default", composerMode: "queue", currentSessionIsRunning: false,
      startChatTurn: async (message: string) => { sent = message; },
      setComposerExecutionMode() {}, setComposerForkNextPrompt() {}
    }, undefined);
    const parsed = parseResponseAnnotations(sent);
    assert.deepEqual(parsed?.annotations, [first, second]);
    assert.equal(parsed?.content, ["Explain this", "Compare this", input].filter(Boolean).join("\n\n"));
  }
});

test("quote popover interactions preserve the annotation when selection collapses", t => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    getSelection: () => ({ isCollapsed: true, rangeCount: 0 })
  } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const updates: unknown[] = [];
  const ctx = { setResponseQuotePopover: (value: unknown) => updates.push(value) };
  captureResponseQuoteSelection(ctx, { target: { closest: (selector: string) => selector === ".response-quote-popover" ? {} : null } });
  assert.deepEqual(updates, []);
  captureResponseQuoteSelection(ctx, { target: { closest: () => null } });
  assert.deepEqual(updates, [null]);
  captureResponseQuoteSelection(ctx, { target: { closest: (selector: string) => selector === ".actor-room-messages" ? {} : null } });
  assert.deepEqual(updates, [null, null], "actor selection clears the session popup and is handled by the actor composer");
});

test("manager reconciliation pins the finished turn and rejects a late response after switching to raw view", async t => {
  const viewKeyRef = { current: 1 };
  const snapshots: unknown[] = [];
  const urls: string[] = [];
  let switchToRaw = false;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    if (switchToRaw) viewKeyRef.current++;
    return new Response(JSON.stringify({ session: { id: "manager" }, turns: [{ id: "older-running", status: "done" }] }));
  });
  const ctx = {
    sessionIdRef: { current: "manager" }, viewKeyRef, workspaceManagerView: true,
    pendingReconciliationTurnIdsRef: { current: new Set<string>() },
    reconcilingTurnIdsRef: { current: new Set<string>() },
    applySelectedSessionSnapshot: (snapshot: unknown) => snapshots.push(snapshot),
    isLikelyBackendDisconnect: () => false, noteBackendDisconnect() {}, noteBackendRequestSucceeded() {}, setStatus() {}
  };
  await refreshSelectedSessionSnapshot(ctx, "manager", "older-running");
  assert.equal(urls[0], "/api/sessions/manager/snapshot?view=workspace-chat&turnId=older-running");
  assert.equal(snapshots.length, 1);
  switchToRaw = true;
  await refreshSelectedSessionSnapshot(ctx, "manager", "older-running");
  assert.equal(snapshots.length, 1, "the same session in another view must not accept the old page");
  assert.equal(ctx.reconcilingTurnIdsRef.current.size, 0);
});

test("direct submission is saved before composer clearing and survives a failed fetch", async t => {
  mockSubmissionStorage(t);
  let cleared = false;
  let postedTurnId: string | undefined;
  const noop = () => {};
  const ctx = new Proxy({
    activeWorkspaceIdRef: { current: "workspace" }, sessionIdRef: { current: "session" },
    stickToMessageBottomRef: { current: false }, viewKeyRef: { current: "view" },
    newSessionBaseSessionIdRef: { current: null }, streamTargetsRef: { current: {} },
    currentModelPreferences: () => ({ selectedModel: "model", selectedEffort: "low" }),
    resumeThreadId: "thread", selectedModel: "model",
    clearComposerInputDraft: () => {
      assert.equal(readPendingSubmissions()[0].message, "Do not lose this");
      cleared = true;
    },
    registerStreamTarget: (turnId: string, assistantMessageId: string, sessionId: string) => ({ turnId, assistantMessageId, sessionId }),
    reconnectRunner: async () => false,
  }, { get: (target, key) => key in target ? Reflect.get(target, key) : noop });
  t.mock.method(globalThis, "fetch", async (_url: string, options?: RequestInit) => {
    postedTurnId = JSON.parse(String(options?.body)).turnId;
    assert.equal(cleared, true);
    assert.equal(isSubmissionSending("session"), true);
    throw new Error("Network disconnected");
  });
  await startChatTurn(ctx, "Do not lose this", [], "default", [], false, false, true, undefined, "stable-turn");
  assert.equal(postedTurnId, "stable-turn");
  assert.equal(readPendingSubmissions()[0].turnId, postedTurnId);
  assert.equal(readPendingSubmissions()[0].lastError, "Network disconnected");
  assert.equal(isSubmissionSending("session"), false);
});

function recoveryContext() {
  const noop = () => {};
  return {
    AUTO_MODEL_VALUE: "auto", activeWorkspaceIdRef: { current: "workspace" },
    sessionIdRef: { current: "session" }, stickToMessageBottomRef: { current: false },
    viewKeyRef: { current: "view" }, newSessionBaseSessionIdRef: { current: null },
    streamTargetsRef: { current: {} }, selectedModel: "changed-model", resumeThreadId: "native-thread",
    currentModelPreferences: () => ({ selectedModel: "changed-model", selectedEffort: "low" }),
    setStatus: noop, setActiveTurnId: noop, markTurnRunning: noop, setMessages: noop,
    registerStreamTarget: (turnId: string, assistantMessageId: string, sessionId: string) => ({ turnId, assistantMessageId, sessionId }),
    unregisterStreamTarget: noop, noteBackendRequestSucceeded: noop, scheduleLoadSessions: noop,
    handleStreamEvent: noop, isLikelyBackendDisconnect: () => false,
    reconnectRunner: async () => false, patchAssistantMessage: noop, markTurnFinished: noop,
    clearComposerInputDraft: () => { throw new Error("Retry must preserve current draft"); },
    readEventStream: async (_body: unknown, onEvent: (event: unknown) => void) => onEvent({ type: "error", data: { message: "Account unavailable" } })
  };
}

test("direct send captures inherited settings once and preserves workspace gears in the API payload", async t => {
  mockSubmissionStorage(t);
  const workspaceGears = [{ model: "gpt-6.1-sol", effort: "low", fastMode: false }];
  let reads = 0;
  let body: any;
  let optimistic: any[] = [];
  const ctx = {
    ...recoveryContext(),
    currentModelPreferences: () => {
      reads++;
      return { selectedModel: reads === 1 ? "claude-opus-4-6" : "gpt-6.1-sol", selectedEffort: "max", fastMode: true,
        gearProfiles: workspaceGears, activeGearIndex: 0 };
    },
    setMessages: (update: (current: any[]) => any[]) => { optimistic = update(optimistic); }
  };
  t.mock.method(globalThis, "fetch", async (_url: string, options?: RequestInit) => {
    body = JSON.parse(String(options?.body));
    return new Response("");
  });
  await startChatTurn(ctx, "inherited settings", [], "default", [], false, false, false);
  assert.equal(reads, 1);
  assert.equal(body.model, "claude-opus-4-6");
  assert.equal(body.modelReasoningEffort, "max");
  assert.equal(body.fastMode, true);
  assert.deepEqual(body.modelPreferences.gearProfiles, workspaceGears);
  assert.equal(body.modelPreferences.activeGearIndex, 0);
  assert.equal(optimistic[0].model, body.model);
  assert.equal(optimistic[0].reasoningEffort, body.modelReasoningEffort);
});

test("retry preserves original ID, prompt, attachments and model while persisting SSE failure across reload", async t => {
  mockSubmissionStorage(t);
  savePendingSubmission({ id: "original", turnId: "original", sessionId: "session", workspaceId: "workspace",
    kind: "prompt", message: "俾個好D既outliner role prompt", createdAt: "2026-10-13T16:49:25Z",
    attachments: [{ name: "context.txt" }], settings: { managedMode: true, modelPreferences: { selectedModel: "gpt-6-astra", selectedEffort: "xhigh" }, approvalPolicy: "granular" } });
  let body: Record<string, unknown> = {};
  t.mock.method(globalThis, "fetch", async (_url: string, options?: RequestInit) => {
    body = JSON.parse(String(options?.body));
    return new Response("");
  });
  await startChatTurn(recoveryContext(), "different draft", [], "default", [], false, false, true, undefined, "original");
  assert.equal(body.turnId, "original");
  assert.equal(body.sessionId, "session");
  assert.equal(body.message, "俾個好D既outliner role prompt");
  assert.equal(body.managedMode, true);
  assert.equal(readPendingSubmissions()[0].settings.managedMode, true);
  assert.equal(body.model, "gpt-6-astra");
  assert.equal(body.modelReasoningEffort, "xhigh");
  assert.equal(body.approvalPolicy, "granular");
  assert.deepEqual(body.attachments, [{ name: "context.txt" }]);
  assert.equal(readPendingSubmissions()[0].createdAt, "2026-10-13T16:49:25Z");
  assert.equal(readPendingSubmissions()[0].lastError, "Account unavailable");
  assert.equal(isSubmissionSending("session"), false);
  const ctx = recoveryContext();
  ctx.sessionIdRef.current = "other-session";
  await assert.rejects(startChatTurn(ctx, "", [], "default", [], false, false, false, undefined, "original"), /original session/);
});

test("FreeHand direct send and delivery retry keep the explicit harness", async t => {
  mockSubmissionStorage(t);
  const requests: Array<Record<string, unknown>> = [];
  t.mock.method(globalThis, "fetch", async (url: string, options?: RequestInit) => {
    assert.equal(url, "/api/chat");
    requests.push(JSON.parse(String(options?.body)));
    return new Response("");
  });
  const ctx = { ...recoveryContext(), currentModelPreferences: () => ({ selectedModel: "gpt-6.1-sol", selectedEffort: "high" }) };
  await startChatTurn({ ...ctx, chatgptHarness: "freehand" }, "Test prompt", [], "default", [], false, false, false);
  const [saved] = readPendingSubmissions();
  assert.equal(saved.settings.chatgptHarness, "freehand");
  await startChatTurn(ctx, "", [], "default", [], false, false, false, undefined, saved.id);
  assert.deepEqual(requests.map(request => [request.turnId, request.chatgptHarness]), [[saved.id, "freehand"], [saved.id, "freehand"]]);
  acknowledgeSubmissionEvent({ type: "session", data: { sessionId: "session", turnId: saved.id, message: "FreeHand preview runner started" } });
  assert.equal(readPendingSubmissions().length, 0);
});

test("a failure before fetch remains recoverable and releases sending state", async t => {
  mockSubmissionStorage(t);
  const ctx = recoveryContext();
  ctx.registerStreamTarget = () => { throw new Error("View setup failed"); };
  await startChatTurn(ctx, "keep this", [], "default", [], false, false, false);
  assert.equal(readPendingSubmissions()[0].lastError, "View setup failed");
  assert.equal(isSubmissionSending("session"), false);
});

test("Managed mode is saved and posted as metadata while the user message stays unchanged", async t => {
  mockSubmissionStorage(t);
  const ctx = { ...recoveryContext(), managedMode: true };
  let body: Record<string, unknown> = {};
  t.mock.method(globalThis, "fetch", async (_url: string, options?: RequestInit) => {
    body = JSON.parse(String(options?.body));
    return new Response("");
  });
  await startChatTurn(ctx, "Execute the plan", [], "default", [], false, false, false);
  assert.equal(body.message, "Execute the plan");
  assert.equal(body.managedMode, true);
  assert.equal(readPendingSubmissions()[0].message, "Execute the plan");
  assert.equal(readPendingSubmissions()[0].settings.managedMode, true);
});

test("start ack releases the composer while the response stream is still open", async t => {
  mockSubmissionStorage(t);
  let release!: () => void;
  let emit!: (event: any) => void;
  const streamEnded = new Promise<void>(resolve => { release = resolve; });
  const noop = () => {};
  const ctx = new Proxy({
    activeWorkspaceIdRef: { current: "workspace" }, sessionIdRef: { current: "session" },
    stickToMessageBottomRef: { current: false }, viewKeyRef: { current: "view" },
    newSessionBaseSessionIdRef: { current: null }, streamTargetsRef: { current: {} },
    currentModelPreferences: () => ({ selectedModel: "model", selectedEffort: "low" }),
    resumeThreadId: "thread", selectedModel: "model",
    registerStreamTarget: (turnId: string, assistantMessageId: string, sessionId: string) => ({ turnId, assistantMessageId, sessionId }),
    handleStreamEvent: (event: any, target: any) => acknowledgeSubmissionEvent(event, target.turnId),
    readEventStream: async (_body: unknown, onEvent: (event: any) => void) => { emit = onEvent; await streamEnded; }
  }, { get: (target, key) => key in target ? Reflect.get(target, key) : noop });
  t.mock.method(globalThis, "fetch", async () => new Response(""));
  const running = startChatTurn(ctx, "wait for ack", [], "default", [], false, false, true, undefined, "sending-turn");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(isSubmissionSending("session"), true, "HTTP 200 does not release input");
  assert.equal(isSubmissionSending("another-session"), false);
  assert.equal(await startChatTurn(ctx, "duplicate", [], "default", [], false, false, true), false);
  emit({ type: "session", data: { sessionId: "session", turnId: "sending-turn", message: "Prompt runner started" } });
  assert.equal(isSubmissionSending("session"), false);
  assert.equal(readPendingSubmissions().length, 0);
  release();
  await running;
});

test("failed local write preserves direct and queued composer input", async t => {
  const storage = mockSubmissionStorage(t);
  t.mock.method(storage, "setItem", () => { throw new Error("Quota exceeded"); });
  let cleared = false;
  let status = "";
  const ctx = {
    queueRetryRef: { current: null },
    activeWorkspaceIdRef: { current: "workspace" }, sessionIdRef: { current: "session" },
    stickToMessageBottomRef: { current: false }, currentModelPreferences: () => ({}),
    clearComposerInputDraft: () => { cleared = true; },
    setStatus: (value: string) => { status = value; }
  };
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("must not send"); });
  assert.equal(await startChatTurn(ctx, "retain", [], "default", [], false, false, true), false);
  assert.equal(enqueuePrompt(ctx, "retain", "queue", "default", [], [], false, false, true), false);
  assert.equal(cleared, false);
  assert.equal(fetch.mock.callCount(), 0);
  assert.match(status, /unable to save locally/);
});

test("ordinary queue writes once to the backend and does not create a frontend queue item", async t => {
  mockSubmissionStorage(t);
  const calls: Array<{ url: string; body: any }> = [];
  let localQueueChanged = false;
  let refreshed: [string, string] | undefined;
  let cleared = false;
  const ctx = {
    queueRetryRef: { current: null },
    showQueuedPromptReceipt() {},
    activeWorkspaceIdRef: { current: "workspace" },
    sessionIdRef: { current: "session" },
    requestSettings: { model: "model", approvalPolicy: "never", clientLayout: "desktop" },
    clearComposerInputDraft: () => { cleared = true; },
    clearComposerSessionLinks() {},
    setAttachments() {},
    setComposerResponseQuote() {},
    setResponseQuotePopover() {},
    setSelectedSkills() {},
    setSlashTrigger() {},
    setStatus() {},
    setQueuedPrompts() { localQueueChanged = true; },
    refreshSelectedSessionSnapshot: async (sessionId: string, turnId: string) => { refreshed = [sessionId, turnId]; }
  };
  t.mock.method(globalThis, "fetch", async (url: string, options?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(options?.body)) });
    return new Response(JSON.stringify({ ok: true, turn: { id: calls[0].body.turnId, status: "todo" } }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  });

  const result = await enqueuePrompt(ctx, "run this after the active turn", "queue", "goal", [{ name: "skill" }], [{ id: "file-1", name: "note.txt" }], false, true);

  assert.equal(result, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/pending-turns");
  assert.equal(calls[0].body.message, "run this after the active turn");
  assert.equal(calls[0].body.executionMode, "goal");
  assert.deepEqual(calls[0].body.attachments, [{ id: "file-1", name: "note.txt" }]);
  assert.equal(calls[0].body.forcePlan, true);
  assert.equal(localQueueChanged, false);
  assert.equal(cleared, true);
  assert.deepEqual(refreshed, ["session", calls[0].body.turnId]);
  assert.equal(readPendingSubmissions().length, 0);
});

function queueFeedbackContext() {
  const state = { input: "draft", receipts: [] as Array<{ id: string; content: string; pending?: boolean }>, status: "", refreshes: 0 };
  const ctx = {
    queueRetryRef: { current: null },
    activeWorkspaceIdRef: { current: "workspace" }, sessionIdRef: { current: "session" },
    requestSettings: { model: "model" },
    showQueuedPromptReceipt: (receipt: { id: string; content: string; pending?: boolean }) => {
      const index = state.receipts.findIndex((item) => item.id === receipt.id);
      if (index < 0) state.receipts.push(receipt); else state.receipts[index] = receipt;
    },
    hideQueuedPromptReceipt: (id: string) => { state.receipts = state.receipts.filter((item) => item.id !== id); },
    clearComposerInputDraft: () => { state.input = ""; },
    clearComposerSessionLinks() {}, setAttachments() {}, setComposerResponseQuote() {},
    setResponseQuotePopover() {}, setSelectedSkills() {}, setSlashTrigger() {},
    setStatus: (value: string) => { state.status = value; },
    refreshSelectedSessionSnapshot: () => { state.refreshes++; return new Promise<void>(() => {}); }
  };
  return { ctx, state };
}

test("FreeHand queue and delivery retry keep the explicit harness", async t => {
  mockSubmissionStorage(t);
  const { ctx } = queueFeedbackContext();
  const requests: Array<Record<string, unknown>> = [];
  t.mock.method(globalThis, "fetch", async (url: string, options?: RequestInit) => {
    assert.equal(url, "/api/pending-turns");
    const request = JSON.parse(String(options?.body));
    requests.push(request);
    return requests.length === 1 ? Response.json({ error: "Queue unavailable" }, { status: 503 })
      : Response.json({ ok: true, turn: { id: request.turnId, status: "todo" } });
  });
  await enqueuePrompt({ ...ctx, requestSettings: { model: "gpt-6.1-sol", chatgptHarness: "freehand" } },
    "Queue this prompt", "queue", "default", [], [], false, false);
  const [saved] = readPendingSubmissions();
  assert.equal(saved.settings.chatgptHarness, "freehand");
  await enqueuePrompt(ctx, "", "queue", "default", [], [], false, false, false, saved.id);
  assert.deepEqual(requests.map(request => [request.turnId, request.chatgptHarness]), [[saved.id, "freehand"], [saved.id, "freehand"]]);
});

test("queue shows a pending item and clears the composer before the server responds", async t => {
  mockSubmissionStorage(t);
  const { ctx, state } = queueFeedbackContext();
  let finishRequest!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>((resolve) => { finishRequest = resolve; }));
  const pending = enqueuePrompt(ctx, "first", "queue", "default", [], [], false, false);
  assert.equal(state.input, "");
  assert.equal(state.receipts.length, 1);
  assert.equal(state.receipts[0].pending, true);
  assert.equal(readPendingSubmissions()[0].message, "first");
  finishRequest(Response.json({ ok: true, turn: { id: state.receipts[0].id, status: "todo" } }));
  // A snapshot refresh that never settles must not hold the queue result or the composer lock.
  assert.equal(await pending, true);
  assert.equal(state.refreshes, 1);
  assert.equal(state.receipts[0].pending, undefined);
  assert.equal(isSubmissionSending("session"), false);
});

test("consecutive queued prompts keep their order without duplicates", async t => {
  mockSubmissionStorage(t);
  const { ctx, state } = queueFeedbackContext();
  const posted: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, options?: RequestInit) => {
    const body = JSON.parse(String(options?.body));
    posted.push(body.message);
    return Response.json({ ok: true, turn: { id: body.turnId, status: "todo" } });
  });
  for (const message of ["one", "two", "three"]) {
    assert.equal(await enqueuePrompt(ctx, message, "queue", "default", [], [], false, false), true);
  }
  assert.deepEqual(posted, ["one", "two", "three"]);
  assert.deepEqual(state.receipts.map((receipt) => receipt.content), ["one", "two", "three"]);
  assert.equal(new Set(state.receipts.map((receipt) => receipt.id)).size, 3);
});

test("a failed queue removes its pending item and keeps the saved prompt for retry", async t => {
  mockSubmissionStorage(t);
  const { ctx, state } = queueFeedbackContext();
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "Queue unavailable" }, { status: 503 }));
  assert.equal(await enqueuePrompt(ctx, "retry me", "queue", "default", [], [], false, false), false);
  assert.deepEqual(state.receipts, []);
  assert.match(state.status, /Queue failed: Queue unavailable/);
  assert.equal(readPendingSubmissions()[0].message, "retry me");
  assert.equal(readPendingSubmissions()[0].lastError, "Queue unavailable");
  assert.equal(isSubmissionSending("session"), false);
});

test("retrying a saved queue item retains its ID, settings and draft through failure and acknowledgement", async t => {
  mockSubmissionStorage(t);
  const saved = {
    id: "saved-queue", turnId: "saved-queue", sessionId: "session", workspaceId: "original-workspace",
    kind: "prompt" as const, createdAt: "2026-10-15T08:50:28Z", message: "Original queued prompt",
    attachments: [{ name: "context.txt" }], settings: {
      queued: true, managedMode: true, model: "claude-opus-5-5", modelReasoningEffort: "high", approvalPolicy: "granular",
      executionMode: "goal", forcePlan: true, contextFork: true, skills: [{ name: "original-skill", path: "/skill" }]
    }
  };
  savePendingSubmission(saved);
  const ctx = {
    sessionIdRef: { current: "session" }, activeWorkspaceIdRef: { current: "changed-workspace" },
    queueRetryRef: { current: null }, requestSettings: { model: "changed-model" },
    clearComposerInputDraft: () => { throw new Error("Retry must preserve the current draft"); },
    showQueuedPromptReceipt() {}, setStatus() {}, async refreshSelectedSessionSnapshot() {}
  };
  const requests: any[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options?: RequestInit) => {
    assert.equal(url, "/api/pending-turns");
    requests.push(JSON.parse(String(options?.body)));
    return requests.length === 1 ? Response.json({ error: "Queue unavailable" }, { status: 503 })
      : Response.json({ ok: true, duplicate: true, turn: { id: saved.id, status: "todo" } });
  });
  const retry = () => enqueuePrompt(ctx, "changed draft", "queue", "default", [], [], false, false, true, saved.id);
  assert.equal(await retry(), false);
  assert.equal(readPendingSubmissions()[0].lastError, "Queue unavailable");
  assert.equal(readPendingSubmissions()[0].createdAt, saved.createdAt);
  assert.equal(isSubmissionSending("session"), false);
  assert.equal(await retry(), true);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(requests[0].turnId, saved.id);
  assert.equal(requests[0].message, saved.message);
  assert.equal(requests[0].workspaceId, saved.workspaceId);
  assert.deepEqual(requests[0].attachments, saved.attachments);
  for (const [key, value] of Object.entries(saved.settings)) assert.deepEqual(requests[0][key], value);
  assert.deepEqual(readPendingSubmissions(), []);
  assert.throws(retry, /no longer available/);
  savePendingSubmission(saved);
  ctx.sessionIdRef.current = "other-session";
  assert.throws(retry, /original session/);
});

test("new-session input is already backed up while session restoration is pending", async t => {
  mockSubmissionStorage(t);
  const ctx = {
    activeWorkspaceIdRef: { current: "workspace" }, sessionIdRef: { current: null },
    stickToMessageBottomRef: { current: false }, currentModelPreferences: () => ({}),
    setStatus() {},
    restoreKnownActiveSessionBeforeSend: async () => {
      assert.equal(readPendingSubmissions()[0].message, "Before restore");
      return false;
    }
  };
  assert.equal(await startChatTurn(ctx, "Before restore", [], "default", [], false, false, true), false);
  assert.equal(readPendingSubmissions().length, 1);
  assert.equal(isSubmissionSending(null), false);
});

function steerTestContext(t: import("node:test").TestContext) {
  mockSubmissionStorage(t);
  const state = { input: "correct direction", queued: [] as unknown[][], sent: [] as unknown[][], settled: [] as unknown[][], status: "", steering: false };
  const ctx = {
    currentRunningTurnId: "original-turn", sessionIdRef: { current: "session-1" }, isSteering: false,
    executionMode: "default",
    enqueuePrompt: (...args: unknown[]) => state.queued.push(args),
    addSteerMessage: (...args: unknown[]) => state.sent.push(args),
    settleSteerMessage: (...args: unknown[]) => state.settled.push(args),
    clearComposerInputDraft: () => { state.input = ""; },
    clearComposerSessionLinks() {}, setAttachments() {}, setComposerResponseQuote() {},
    setResponseQuotePopover() {}, setSelectedSkills() {}, setSlashTrigger() {},
    setComposerForcePlanNextPrompt() {},
    setComposerInput: (update: (input: string) => string) => { state.input = update(state.input); },
    setIsSteering: (value: boolean) => { state.steering = value; },
    setStatus: (value: string) => { state.status = value; },
    showToast() {}, noteBackendRequestSucceeded() {}, noteBackendDisconnect() {},
    isLikelyBackendDisconnect: () => false, parseResponseAnnotations: () => null,
    isInactiveSteerResponse: (status: number) => status === 409,
    async refreshSelectedSessionSnapshot() {}
  };
  return { ctx, state };
}

test("outcome tracking sends a steer to the current turn without queuing", async (t) => {
  const { ctx, state } = steerTestContext(t);
  let body: Record<string, unknown> = {};
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    body = JSON.parse(String(options.body));
    assert.equal(readPendingSubmissions()[0].message, "correct direction");
    return Response.json({ ok: true, commandId: body.commandId, attachments: [] });
  });
  assert.equal(await steerPrompt(ctx, state.input, [], true, [], true), "sent");
  assert.equal(body.turnId, "original-turn");
  assert.equal(body.forcePlan, true);
  assert.equal(state.queued.length, 0);
  assert.equal(state.sent.length, 1);
  assert.equal(state.sent[0][6], body.commandId);
  assert.deepEqual(state.settled, [["session-1", "original-turn", body.commandId, { attachments: [] }]]);
  assert.equal(state.steering, false);
  assert.equal(readPendingSubmissions().length, 0);
});

test("a steer appears as pending before the runner accepts it", async (t) => {
  const { ctx, state } = steerTestContext(t);
  let finishRequest!: (response: Response) => void;
  let body: Record<string, unknown> = {};
  t.mock.method(globalThis, "fetch", (_url: string, options: RequestInit) => {
    body = JSON.parse(String(options.body));
    return new Promise<Response>((resolve) => { finishRequest = resolve; });
  });
  const pending = steerPrompt(ctx, state.input, [], true, [], false);
  assert.equal(state.input, "");
  assert.equal(state.sent.length, 1);
  assert.equal(state.sent[0][6], body.commandId);
  assert.equal(state.sent[0][7], true);
  assert.equal(state.settled.length, 0);
  finishRequest(Response.json({ ok: true, commandId: "server-generated", attachments: [] }));
  assert.equal(await pending, "sent");
  // An older server that ignores the client ID still ends with exactly one confirmed steer.
  assert.deepEqual(state.settled, [["session-1", "original-turn", body.commandId, null]]);
  assert.equal(state.sent.length, 2);
  assert.equal(state.sent[1][6], "server-generated");
  assert.equal(state.sent[1][7], undefined);
});

test("a rejected steer stays a draft when stop and send have already started another turn", async (t) => {
  const { ctx, state } = steerTestContext(t);
  let finishRequest!: (response: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>((resolve) => { finishRequest = resolve; }));
  const pending = steerPrompt(ctx, state.input, [], true, [], false);
  assert.equal(isSubmissionSending("session-1"), true);
  ctx.currentRunningTurnId = "next-turn";
  finishRequest(Response.json({ error: "Agent is not running." }, { status: 409 }));
  assert.equal(await pending, false);
  assert.equal(state.input, "correct direction");
  assert.equal(state.queued.length, 0);
  assert.equal(state.sent.length, 1);
  assert.deepEqual(state.settled, [["session-1", "original-turn", state.sent[0][6], null]]);
  assert.match(state.status, /target turn has stopped or finished/);
  assert.equal(readPendingSubmissions()[0].message, "correct direction");
  assert.equal(state.steering, false);
  assert.equal(isSubmissionSending("session-1"), false);
});

test("settling a pending steer confirms or removes both the message and its timeline segment", () => {
  let messages: any[] = [{ id: "assistant", role: "assistant", turnId: "turn", segments: [] }];
  const setMessages = (update: (current: any[]) => any[]) => { messages = update(messages); };
  const ctx = { sessionIdRef: { current: "session" }, setMessages,
    appendSteerSegment: (segments: any[], message: any) => [...segments, { id: `steer:${message.id}`, type: "steer", pending: message.pending }] };
  const kept = "00000000-0000-4000-8000-00000000000a";
  const dropped = "00000000-0000-4000-8000-00000000000b";
  addSteerMessage(ctx, "session", "turn", "go left", [], "2026-11-05T00:00:00Z", false, kept, true);
  addSteerMessage(ctx, "session", "turn", "go right", [], "2026-11-05T00:00:01Z", false, dropped, true);
  assert.equal(messages.find((message) => message.id === kept).pending, true);
  settleSteerMessage(ctx, "session", "turn", kept, { attachments: [{ name: "saved" }] });
  settleSteerMessage(ctx, "session", "turn", dropped, null);
  const steers = messages.filter((message) => message.kind === "steer");
  assert.deepEqual(steers.map((message) => [message.id, message.pending, message.attachments]), [[kept, undefined, [{ name: "saved" }]]]);
  assert.deepEqual(messages[0].segments.map((segment: any) => [segment.id, segment.pending]), [[`steer:${kept}`, undefined]]);
});

test("uses the live workspace ref instead of a stale rendered workspace", () => {
  assert.equal(
    currentWorkspaceId({ current: "default" }, { id: "threadex" }),
    "default"
  );
});

test("falls back to the rendered workspace before the ref is initialized", () => {
  assert.equal(currentWorkspaceId({ current: null }, { id: "threadex" }), "threadex");
});

test("formats selected sessions as newline-separated Codex references", () => {
  assert.equal(
    selectedSessionReferences(
      [
        { workspaceId: "one", id: "local_1" },
        { workspaceId: "two", id: "local_2" }
      ],
      (workspaceId: string, id: string) => `codex://threads/${id}?workspace=${workspaceId}`
    ),
    "codex://threads/local_1?workspace=one\ncodex://threads/local_2?workspace=two"
  );
});

test("copies the canonical Threadex URL for the supplied workspace and session", async t => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const copied: string[] = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (value: string) => { copied.push(value); } } } });
  t.after(() => {
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  });
  const notices: string[] = [];
  await copyThreadexSessionUrl({ buildCodexReference, showToast: (message: string) => notices.push(message) }, "threadex workspace", "local_session-1");
  assert.deepEqual(copied, ["threadex://threadex%20workspace/tx_session-1"]);
  assert.deepEqual(notices, ["Threadex URL copied"]);
});

test("reports Threadex URL clipboard write failures", async t => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async () => { throw new Error("denied"); } } } });
  t.after(() => {
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else Reflect.deleteProperty(globalThis, "navigator");
  });
  const notices: string[] = [];
  await copyThreadexSessionUrl({ buildCodexReference, showToast: (message: string) => notices.push(message) }, "workspace-2", "tx_session-2");
  assert.deepEqual(notices, ["Could not copy Threadex URL"]);
});

test("consumes Loop mode after submitting one prompt", async () => {
  const executionModeUpdates: string[] = [];
  const startedTurns: unknown[][] = [];

  await submit(
    {
      attachments: [],
      composerLinkToken: (id: string) => id,
      composerMode: "queue",
      composerResponseQuote: null,
      composerSessionLinks: [],
      composerTodoPlanModeEnabled: false,
      currentSessionIsRunning: false,
      enqueuePrompt() {},
      executionMode: "loop",
      forkNextPrompt: false,
      formatComposerLinkMarkdown() { return ""; },
      formatResponseAnnotationsPrompt() { return ""; },
      input: "Finish this task",
      queuePrompt() {},
      replaceComposerLinkTokens(value: string) { return value; },
      selectedSkills: [],
      sessionIdRef: { current: "session-1" },
      setComposerExecutionMode(mode: string) { executionModeUpdates.push(mode); },
      setComposerForkNextPrompt() {},
      async startChatTurn(...args: unknown[]) { startedTurns.push(args); },
      async steerPrompt() {}
    },
    { preventDefault() {} }
  );

  assert.deepEqual(executionModeUpdates, ["default"]);
  assert.equal(startedTurns.length, 1);
  assert.equal(startedTurns[0][2], "loop");
});

test("does not consume Loop mode for an empty submission", async () => {
  const executionModeUpdates: string[] = [];

  await submit(
    {
      attachments: [],
      composerLinkToken: (id: string) => id,
      composerMode: "queue",
      composerResponseQuote: null,
      composerSessionLinks: [],
      composerTodoPlanModeEnabled: false,
      currentSessionIsRunning: false,
      enqueuePrompt() {},
      executionMode: "loop",
      forkNextPrompt: false,
      formatComposerLinkMarkdown() { return ""; },
      formatResponseAnnotationsPrompt() { return ""; },
      input: "   ",
      queuePrompt() {},
      replaceComposerLinkTokens(value: string) { return value; },
      selectedSkills: [],
      sessionIdRef: { current: "session-1" },
      setComposerExecutionMode(mode: string) { executionModeUpdates.push(mode); },
      setComposerForkNextPrompt() {},
      async startChatTurn() {},
      async steerPrompt() {}
    },
    { preventDefault() {} }
  );

  assert.deepEqual(executionModeUpdates, []);
});

test("direct steer submission bypasses the queue even when queue mode is active", async () => {
  const queued: string[] = [];
  const steered: string[] = [];
  const executionModeUpdates: string[] = [];

  await submit(
    {
      attachments: [],
      composerLinkToken: (id: string) => id,
      composerMode: "queue",
      composerResponseQuote: null,
      composerSessionLinks: [],
      composerTodoPlanModeEnabled: false,
      currentSessionIsRunning: true,
      enqueuePrompt(message: string) { queued.push(message); },
      executionMode: "loop",
      forkNextPrompt: false,
      formatComposerLinkMarkdown() { return ""; },
      formatResponseAnnotationsPrompt() { return ""; },
      input: "Change direction",
      queuePrompt(message: string) { queued.push(message); },
      replaceComposerLinkTokens(value: string) { return value; },
      selectedSkills: [],
      sessionIdRef: { current: "session-1" },
      setComposerExecutionMode(mode: string) { executionModeUpdates.push(mode); },
      setComposerForkNextPrompt() {},
      async startChatTurn() {},
      async steerPrompt(message: string) { steered.push(message); }
    },
    undefined,
    "steer"
  );

  assert.deepEqual(queued, []);
  assert.deepEqual(steered, ["Change direction"]);
  assert.deepEqual(executionModeUpdates, []);
});

test("submitting a queued prompt edit commits it without starting a new turn", async () => {
  const editRef = { current: { promptId: "queued-1" } };
  let committed = "";
  let started = false;

  await submit(
    {
      attachments: [],
      commitQueuedPromptEdit(value: string) { committed = value; },
      composerLinkToken: (id: string) => id,
      composerMode: "queue",
      composerResponseQuote: null,
      composerSessionLinks: [],
      composerTodoPlanModeEnabled: false,
      currentSessionIsRunning: false,
      enqueuePrompt() {},
      executionMode: "default",
      forkNextPrompt: false,
      formatComposerLinkMarkdown() { return ""; },
      formatResponseAnnotationsPrompt() { return ""; },
      input: "  edited queue text  ",
      queuePrompt() {},
      queuedPromptEditRef: editRef,
      replaceComposerLinkTokens(value: string) { return value; },
      selectedSkills: [],
      sessionIdRef: { current: "session-1" },
      setComposerExecutionMode() {},
      setComposerForkNextPrompt() {},
      async startChatTurn() { started = true; },
      async steerPrompt() {}
    },
    { preventDefault() {} }
  );

  assert.equal(committed, "edited queue text");
  assert.equal(started, false);
});

test("preserves composer line breaks when submitting a prompt", async () => {
  const startedTurns: unknown[][] = [];

  await submit(
    {
      attachments: [],
      composerLinkToken: (id: string) => id,
      composerMode: "queue",
      composerResponseQuote: null,
      composerSessionLinks: [],
      composerTodoPlanModeEnabled: false,
      currentSessionIsRunning: false,
      enqueuePrompt() {},
      executionMode: "default",
      forkNextPrompt: false,
      formatComposerLinkMarkdown() { return ""; },
      formatResponseAnnotationsPrompt() { return ""; },
      input: "First line\nSecond line",
      queuePrompt() {},
      replaceComposerLinkTokens(value: string) { return value; },
      selectedSkills: [],
      sessionIdRef: { current: "session-1" },
      setComposerExecutionMode() {},
      setComposerForkNextPrompt() {},
      async startChatTurn(...args: unknown[]) { startedTurns.push(args); },
      async steerPrompt() {}
    },
    { preventDefault() {} }
  );

  assert.equal(startedTurns[0][0], "First line\nSecond line");
});

test("loads the next page for one project without replacing other projects", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  let loadingProjects = new Set<string>();
  let received: unknown = null;
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify({
      sessions: [{ id: "alpha-21", cwd: "/work/alpha" }],
      page: { offset: 20, limit: 20, hasMore: false, total: 21, nextOffset: null }
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    await loadSessions({
      eventStore: {
        setSessionProjectPage(cwd: string, page: unknown, sessions: unknown[]) {
          received = { cwd, page, sessions };
        }
      },
      isLikelyBackendDisconnect() { return false; },
      noteBackendDisconnect() {},
      noteBackendRequestSucceeded() {},
      setIsLoadingSessions() {},
      setLoadingSessionProjects(update: (current: Set<string>) => Set<string>) {
        loadingProjects = update(loadingProjects);
      },
      setStatus() {},
      toSessionPageState
    }, 20, true, "/work/alpha");

    assert.equal(requestedUrl, "/api/sessions?cwd=%2Fwork%2Falpha&offset=20");
    assert.deepEqual(received, {
      cwd: "/work/alpha",
      page: {
        cwd: "/work/alpha",
        offset: 20,
        limit: 20,
        hasMore: false,
        total: 21,
        nextOffset: null
      },
      sessions: [{ id: "alpha-21", cwd: "/work/alpha" }]
    });
    assert.equal(loadingProjects.size, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
