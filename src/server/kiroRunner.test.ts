import assert from "node:assert/strict";
import test from "node:test";
import { MODEL_OPTIONS, crossesModelGroup, modelEfforts, modelProvider, normalizeModelEffort } from "../modelCatalog";
import { providerDisplayName, threadProvider } from "./sessionProviderThreads";
import type { AgyAcpTransportFactory, AgyRunnerContext } from "./agyRunner";
import { KiroStreamMapper, fromKiroThreadId, readKiroRawOutput, toKiroThreadId } from "./kiroEvents";
import { KIRO_PROGRESS_INSTRUCTIONS, isKiroAuthError, isKiroRateLimitError, kiroEnvironment, resolveKiroModelId, runKiroTurn } from "./kiroRunner";

const KIRO_MODELS = [{ modelId: "auto" }, { modelId: "claude-opus-5.5" }, { modelId: "claude-sonnet-5.5" }, { modelId: "claude-haiku-5.5" }];

function baseContext(overrides: Partial<AgyRunnerContext> = {}) {
  const events: Array<{ event: string; data: unknown }> = [];
  const approvals: Array<{ method: string; params: unknown }> = [];
  const ctx: AgyRunnerContext = {
    sessionId: "sess-1",
    turnId: "turn-1",
    threadId: null,
    model: "kiro-claude-opus-5.5",
    cwd: "/tmp/project",
    input: [{ type: "text", text: "Hello Kiro" }],
    appendSystemPrompt: "Threadex rule",
    modeId: "default",
    autoApproveAll: false,
    readOnly: false,
    sandboxMode: "workspace-write",
    mcpServers: [],
    extraEnv: {},
    emitEvent: async (event, data) => { events.push({ event, data }); },
    appendInternalLog: () => undefined,
    requestApproval: async (req) => { approvals.push({ method: req.method, params: req.params }); return "accept"; },
    pendingSteerCommands: () => [],
    writeSteerResult: () => undefined,
    ...overrides
  };
  return { ctx, events, approvals };
}

test("Kiro catalog models route to the kiro provider", () => {
  for (const model of ["kiro-auto", "kiro-claude-opus-5.5", "kiro-claude-sonnet-5.5", "kiro-claude-haiku-5.5"]) {
    assert.equal(modelProvider(model), "kiro");
    assert.ok(MODEL_OPTIONS.includes(model));
    assert.deepEqual(modelEfforts(model), ["low", "medium", "high", "xhigh", "max"]);
    assert.equal(normalizeModelEffort(model, "ultra"), "max");
  }
  assert.equal(modelProvider("claude-opus-5-5"), "claude");
  assert.equal(crossesModelGroup("kiro-auto", "claude-opus-5-5"), true);
  assert.equal(threadProvider("kiro:abc"), "kiro");
  assert.equal(providerDisplayName("kiro"), "Kiro");
});

test("Kiro thread ids round-trip and never match other providers", () => {
  assert.equal(toKiroThreadId("abc"), "kiro:abc");
  assert.equal(fromKiroThreadId("kiro:abc"), "abc");
  assert.equal(fromKiroThreadId("agy:abc"), null);
  assert.equal(fromKiroThreadId(null), null);
});

test("resolveKiroModelId strips the Threadex prefix and keeps the current model when Kiro lacks it", () => {
  assert.equal(resolveKiroModelId("kiro-auto", undefined, KIRO_MODELS), "auto");
  assert.equal(resolveKiroModelId("kiro-claude-opus-5.5", "high", KIRO_MODELS), "claude-opus-5.5");
  assert.equal(resolveKiroModelId("kiro-claude-haiku-5.5"), "claude-haiku-5.5");
  assert.equal(resolveKiroModelId("kiro-claude-opus-9", undefined, KIRO_MODELS), "");
});

test("kiroEnvironment points HOME at isolated accounts only", () => {
  assert.equal(kiroEnvironment({ HOME: "/Users/me" }, {}, "/tmp/kiro-home").HOME, "/tmp/kiro-home");
  assert.equal(kiroEnvironment({ HOME: "/Users/me" }, {}, "").HOME, "/Users/me");
  assert.equal(kiroEnvironment({ HOME: "/Users/me" }, { A: "1" }, null).A, "1");
});

test("Kiro error classifiers separate limits from logins", () => {
  assert.equal(isKiroRateLimitError("Kiro ACP error: Too many requests"), true);
  assert.equal(isKiroRateLimitError("monthly usage limit reached"), true);
  assert.equal(isKiroAuthError("Not logged in"), true);
  assert.equal(isKiroAuthError("token expired, please log in"), true);
  assert.equal(isKiroAuthError("file not found"), false);
});

test("readKiroRawOutput reads Text and Json items", () => {
  assert.deepEqual(readKiroRawOutput({ items: [{ Text: "Created x.txt" }] }), { text: "Created x.txt", exitCode: null });
  assert.deepEqual(readKiroRawOutput({ items: [{ Json: { exit_status: "exit status: 2", stdout: "out", stderr: "err" } }] }), { text: "out\nerr", exitCode: 2 });
  assert.deepEqual(readKiroRawOutput(undefined), { text: "", exitCode: null });
});

test("KiroStreamMapper carries command output and names into completed tool items", () => {
  const mapper = new KiroStreamMapper();
  const started = mapper.handleUpdate({
    sessionUpdate: "tool_call", toolCallId: "t1", title: "Running: echo hi", kind: "execute",
    rawInput: { command: "echo hi" }, _meta: { kiro: { toolName: "shell" } }
  });
  assert.equal(started.length, 1);
  assert.equal(started[0].kind === "item" && started[0].item.itemType, "command_execution");

  // Kiro sends the output in an update without status, then a terminal update without content.
  mapper.handleUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1", content: [{ type: "content", content: { type: "text", text: "hi\n" } }] });
  const done = mapper.handleUpdate({
    sessionUpdate: "tool_call_update", toolCallId: "t1", kind: "execute", status: "completed", title: "Running: echo hi",
    rawInput: { command: "echo hi" }, rawOutput: { items: [{ Json: { exit_status: "exit status: 0", stdout: "hi\n", stderr: "" } }] }
  });
  const item = done.find((output) => output.kind === "item");
  assert.ok(item && item.kind === "item");
  assert.equal(item.item.itemType, "command_execution");
  assert.equal(item.item.command, "echo hi");
  assert.equal(item.item.aggregatedOutput, "hi\n");
  assert.equal(item.item.exitCode, 0);

  assert.deepEqual(mapper.enrichToolCall({ toolCallId: "t1", title: "Running: echo hi" }), {
    toolCallId: "t1", title: "Running: echo hi", name: "shell", kind: "execute"
  });
});

test("KiroStreamMapper renders writes with ACP diff content as file changes", () => {
  const mapper = new KiroStreamMapper();
  mapper.handleUpdate({
    sessionUpdate: "tool_call", toolCallId: "w1", title: "Creating x.txt", kind: "edit",
    content: [{ type: "diff", path: "/tmp/x.txt", oldText: null, newText: "a" }],
    rawInput: { command: "create", path: "/tmp/x.txt", content: "a" }, _meta: { kiro: { toolName: "write" } }
  });
  const done = mapper.handleUpdate({
    sessionUpdate: "tool_call_update", toolCallId: "w1", kind: "edit", status: "completed",
    rawOutput: { items: [{ Text: "Successfully created /tmp/x.txt (1 lines)." }] }
  });
  const item = done.find((output) => output.kind === "item");
  assert.ok(item && item.kind === "item");
  assert.equal(item.item.itemType, "file_change");
  assert.deepEqual(item.item.changes, [{ path: "/tmp/x.txt", kind: "add", after: "a" }]);
});

test("runKiroTurn drives kiro-cli acp: prepends instructions, sets the model, maps approvals and returns the reply", async () => {
  const harness = baseContext();
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let spawnArgs: string[] = [];
  const factory: AgyAcpTransportFactory = (opts) => {
    spawnArgs = opts.args;
    return {
      async request(method, params) {
        calls.push({ method, params });
        if (method === "initialize") return { protocolVersion: 1 };
        if (method === "session/new") {
          return { sessionId: "k-1", models: { availableModels: KIRO_MODELS, currentModelId: "auto" }, modes: { currentModeId: "kiro_default" } };
        }
        if (method === "session/prompt") {
          opts.onUpdate("k-1", {
            sessionUpdate: "tool_call", toolCallId: "t1", title: "Running: ls", kind: "execute",
            rawInput: { command: "ls" }, _meta: { kiro: { toolName: "shell" } }
          });
          const outcome = await opts.onPermissionRequest({
            sessionId: "k-1",
            toolCall: { toolCallId: "t1", title: "Running: ls", rawInput: { command: "ls" } },
            options: [{ optionId: "allow_once", kind: "allow_once" }, { optionId: "reject_once", kind: "reject_once" }]
          });
          assert.deepEqual(outcome, { outcome: "selected", optionId: "allow_once" });
          opts.onUpdate("k-1", { sessionUpdate: "tool_call_update", toolCallId: "t1", kind: "execute", status: "completed", rawOutput: { items: [{ Json: { exit_status: "exit status: 0", stdout: "a\n", stderr: "" } }] } });
          opts.onUpdate("k-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
          return { stopReason: "end_turn" };
        }
        return {};
      },
      notify() {},
      async close() {}
    };
  };

  await runKiroTurn(harness.ctx, factory);

  assert.deepEqual(spawnArgs, ["acp"]);
  assert.deepEqual(calls.map((call) => call.method), ["initialize", "session/new", "session/set_model", "session/prompt"]);
  assert.equal(calls[1].params._meta, undefined);
  assert.deepEqual(calls[2].params, { sessionId: "k-1", modelId: "claude-opus-5.5" });
  const prompt = calls[3].params.prompt as Array<{ type: string; text: string }>;
  assert.match(prompt[0].text, /^Operating instructions for this session:\nThreadex rule/);
  assert.equal(prompt[1].text, "Hello Kiro");
  assert.equal(harness.approvals[0].method, "item/commandExecution/requestApproval");
  assert.equal((harness.approvals[0].params as { command: string }).command, "ls");
  const session = harness.events.find((entry) => entry.event === "session");
  assert.equal((session?.data as { threadId: string }).threadId, "kiro:k-1");
  const result = harness.events.find((entry) => entry.event === "result");
  assert.equal((result?.data as { reply: string }).reply, "Done.");
});

test("runKiroTurn on the v3 engine selects model and effort through session/set_config_option", async () => {
  const harness = baseContext({ model: "kiro-claude-sonnet-5.5", reasoningEffort: "high" });
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method, params) {
      calls.push({ method, params });
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") {
        return { sessionId: "sess_v3", modes: { currentModeId: "vibe" }, configOptions: [{ id: "mode", currentValue: "vibe", options: [{ value: "vibe" }] }] };
      }
      if (method === "session/set_config_option" && params.configId === "effortLevel") throw new Error("unsupported");
      if (method === "session/prompt") {
        opts.onUpdate("sess_v3", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
        return { stopReason: "end_turn" };
      }
      return {};
    },
    notify() {},
    async close() {}
  });

  await runKiroTurn(harness.ctx, factory);

  assert.deepEqual(calls.map((call) => call.method), ["initialize", "session/new", "session/set_config_option", "session/set_config_option", "session/prompt"]);
  assert.deepEqual(calls[2].params, { sessionId: "sess_v3", configId: "model", value: "claude-sonnet-5.5" });
  assert.deepEqual(calls[3].params, { sessionId: "sess_v3", configId: "effortLevel", value: "high" });
  const result = harness.events.find((entry) => entry.event === "result");
  assert.equal((result?.data as { reply: string }).reply, "ok");
});

test("KiroStreamMapper reads v3 command output from rawOutput.output", () => {
  const mapper = new KiroStreamMapper();
  mapper.handleUpdate({ sessionUpdate: "tool_call", toolCallId: "c1", title: "Echo", kind: "execute", status: "pending", rawInput: { command: "echo hi" } });
  const done = mapper.handleUpdate({
    sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", rawInput: { command: "echo hi" },
    rawOutput: { output: "hi", exitCode: 0, message: "Output:\nhi\n\nExit Code: 0" }
  });
  const item = done.find((output) => output.kind === "item");
  assert.ok(item && item.kind === "item" && item.item.itemType === "command_execution");
  assert.equal(item.item.command, "echo hi");
  assert.equal(item.item.aggregatedOutput, "hi");
  assert.equal(item.item.exitCode, 0);
});

test("runKiroTurn resumes with session/load and ignores replayed history", async () => {
  const harness = baseContext({ threadId: "kiro:k-9", model: "kiro-auto" });
  const calls: string[] = [];
  const prompts: Array<Array<{ type: string; text: string }>> = [];
  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method, params) {
      calls.push(method);
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/load") {
        opts.onUpdate("k-9", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old reply" } });
        return { models: { availableModels: KIRO_MODELS, currentModelId: "auto" } };
      }
      if (method === "session/prompt") {
        prompts.push(params.prompt as Array<{ type: string; text: string }>);
        opts.onUpdate("k-9", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "new reply" } });
        return { stopReason: "end_turn" };
      }
      return {};
    },
    notify() {},
    async close() {}
  });

  await runKiroTurn(harness.ctx, factory);

  assert.deepEqual(calls, ["initialize", "session/load", "session/prompt"]);
  // The full operating instructions are not resent, but the progress guidance is repeated each resumed turn.
  assert.equal(prompts[0][0].text, `Reminder for this turn:\n${KIRO_PROGRESS_INSTRUCTIONS}`);
  assert.ok(!prompts[0][0].text.includes("Threadex rule"));
  assert.equal(prompts[0][1].text, "Hello Kiro");
  const messages = harness.events
    .filter((entry) => entry.event === "item")
    .map((entry) => (entry.data as { text?: string }).text);
  assert.ok(!messages.includes("old reply"));
  const result = harness.events.find((entry) => entry.event === "result");
  assert.equal((result?.data as { reply: string }).reply, "new reply");
});

test("runKiroTurn reports login failures with the Kiro hint", async () => {
  const reports: string[] = [];
  const harness = baseContext({ reportAccountEvent: async (kind) => { reports.push(kind); } });
  const factory: AgyAcpTransportFactory = () => ({
    async request(method) {
      if (method === "initialize") return { protocolVersion: 1 };
      throw new Error("Kiro ACP error: Not logged in");
    },
    notify() {},
    async close() {}
  });
  const previousExitCode = process.exitCode;
  await runKiroTurn(harness.ctx, factory);
  process.exitCode = previousExitCode;
  const error = harness.events.find((entry) => entry.event === "error");
  assert.match((error?.data as { message: string }).message, /^Kiro login required\. Log in from Accounts → Kiro/);
  assert.deepEqual(reports, ["auth_failed"]);
});
