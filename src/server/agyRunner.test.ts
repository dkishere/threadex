import assert from "node:assert/strict";
import test from "node:test";
import { USER_INPUT_METHOD, inputQuestions, inputResponse } from "../userInputRequest";
import {
  AGY_PROGRESS_INSTRUCTIONS,
  agyEnvironment,
  agyPermissions,
  agySystemPromptAppend,
  buildAgyElicitationResultFromDecision,
  buildUserInputParamsFromAgyElicitation,
  resolveAgyModelId,
  runAgyTurn,
  type AgyAcpTransportFactory,
  type AgyElicitationCreateResult,
  type AgyRunnerContext,
  type AgySteerCommand,
  type AgySteerResult
} from "./agyRunner";

function baseContext(overrides: Partial<AgyRunnerContext> = {}) {
  const events: Array<{ event: string; data: unknown }> = [];
  const internalLogs: Array<{ event: string; data: unknown }> = [];
  const steerResults: AgySteerResult[] = [];
  const approvalRequests: Array<{ method: string; params: unknown }> = [];
  let approvalDecision: unknown = "accept";
  const pendingSteers: AgySteerCommand[] = [];

  const ctx: AgyRunnerContext = {
    sessionId: "sess-1",
    turnId: "turn-1",
    threadId: null,
    model: "gemini-4-neon",
    reasoningEffort: "xhigh",
    cwd: "/tmp/project",
    input: [{ type: "text", text: "Hello Antigravity" }],
    appendSystemPrompt: "Threadex rule",
    modeId: "default",
    autoApproveAll: false,
    readOnly: false,
    sandboxMode: "workspace-write",
    mcpServers: [],
    approvedInspectorCommands: ["get_session"],
    extraEnv: {},
    emitEvent: async (event, data) => { events.push({ event, data }); },
    appendInternalLog: (event, data) => { internalLogs.push({ event, data }); },
    requestApproval: async (req) => { approvalRequests.push({ method: req.method, params: req.params }); return approvalDecision; },
    pendingSteerCommands: () => pendingSteers,
    writeSteerResult: (result) => { steerResults.push(result); },
    ...overrides
  };

  return {
    ctx,
    events,
    internalLogs,
    steerResults,
    approvalRequests,
    pendingSteers,
    setApprovalDecision: (decision: unknown) => { approvalDecision = decision; }
  };
}

test("agyEnvironment isolates HOME and bypasses macOS Keychain prompt for isolated accounts", () => {
  const macIsolated = agyEnvironment({ PATH: "/usr/bin" }, {}, "/tmp/agy-home-1", "darwin");
  assert.equal(macIsolated.HOME, "/tmp/agy-home-1");
  assert.equal(macIsolated.AGY_CLI_HIDE_LOGO, "1");
  assert.equal(macIsolated.SSH_CONNECTION, "127.0.0.1 0 127.0.0.1 22");

  const macHostDefault = agyEnvironment({ PATH: "/usr/bin", HOME: "/Users/me" }, {}, "", "darwin");
  assert.equal(macHostDefault.HOME, "/Users/me");
  assert.equal(macHostDefault.SSH_CONNECTION, undefined);

  const linuxIsolated = agyEnvironment({ PATH: "/usr/bin" }, {}, "/tmp/agy-home-1", "linux");
  assert.equal(linuxIsolated.HOME, "/tmp/agy-home-1");
  assert.equal(linuxIsolated.SSH_CONNECTION, undefined);

  const preservesExistingSsh = agyEnvironment(
    { PATH: "/usr/bin", SSH_CONNECTION: "10.0.0.2 50000 10.0.0.1 22" },
    {},
    "/tmp/agy-home-1",
    "darwin"
  );
  assert.equal(preservesExistingSsh.SSH_CONNECTION, "10.0.0.2 50000 10.0.0.1 22");
});

test("agyPermissions maps Threadex approval policies onto ACP modes", () => {
  assert.deepEqual(agyPermissions({ policy: "on-request", readOnly: false }), { modeId: "default", autoApproveAll: false });
  assert.deepEqual(agyPermissions({ policy: "granular", readOnly: false }), { modeId: "auto", autoApproveAll: false });
  assert.deepEqual(agyPermissions({ policy: "never", readOnly: false }), { modeId: "accept-edits", autoApproveAll: true });
  assert.deepEqual(agyPermissions({ policy: "never", readOnly: true }), { modeId: "plan", autoApproveAll: false });
});

test("resolveAgyModelId picks exact effort variant from available models", () => {
  const available = [
    { modelId: "gemini-4-neon-high" },
    { modelId: "gemini-4-neon-xhigh" },
    { modelId: "gemini-4-carbon-low" },
    { modelId: "gemini-4-carbon-medium" },
    { modelId: "gemini-4-carbon-high" },
    { modelId: "gemini-3.8-flash-low" },
    { modelId: "gemini-pro-orchestrator-neon" },
    { modelId: "gemini-pro-orchestrator" },
    { modelId: "gemini-pro-orchestrator-argon" }
  ];
  assert.equal(resolveAgyModelId("gemini-4-neon", "xhigh", available), "gemini-4-neon-xhigh");
  assert.equal(resolveAgyModelId("gemini-4-neon", "ultra", available), "gemini-4-neon-xhigh");
  assert.equal(resolveAgyModelId("gemini-4-carbon", "high", available), "gemini-4-carbon-high");
  assert.equal(resolveAgyModelId("gemini-4-carbon", "xhigh", available), "gemini-4-carbon-high");
  assert.equal(resolveAgyModelId("gemini-3.8-flash", "low", available), "gemini-3.8-flash-low");
  assert.equal(resolveAgyModelId("gemini-pro-orchestrator-neon", "high", available), "gemini-pro-orchestrator-neon");
  assert.equal(resolveAgyModelId("gemini-pro-orchestrator", "high", available), "gemini-pro-orchestrator");
  assert.equal(resolveAgyModelId("gemini-pro-orchestrator-g1-pro", "high", available), "gemini-pro-orchestrator-argon");
});

test("resolveAgyModelId strips the Threadex agy- prefix for AGY-served Claude models", () => {
  const available = [
    { modelId: "claude-opus-5-5-low" }, { modelId: "claude-opus-5-5-medium" }, { modelId: "claude-opus-5-5-high" },
    { modelId: "claude-sonnet-5-5-low" }, { modelId: "claude-sonnet-5-5-medium" }, { modelId: "claude-sonnet-5-5-high" }
  ];
  assert.equal(resolveAgyModelId("agy-claude-opus-5-5", "medium", available), "claude-opus-5-5-medium");
  assert.equal(resolveAgyModelId("agy-claude-opus-5-5", "xhigh", available), "claude-opus-5-5-high");
  assert.equal(resolveAgyModelId("agy-claude-sonnet-5-5", "low", available), "claude-sonnet-5-5-low");
  assert.equal(resolveAgyModelId("agy-claude-sonnet-5-5", "high"), "claude-sonnet-5-5-high");
});

test("runAgyTurn runs initialize, session/new, set_model, prompt, approvals, steering, and result", async () => {
  const harness = baseContext();
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let promptCount = 0;

  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method, params) {
      calls.push({ method, params });
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") {
        return {
          sessionId: "agy-sess-42",
          models: { availableModels: [{ modelId: "gemini-4-neon-high" }, { modelId: "gemini-4-neon-xhigh" }], currentModelId: "gemini-4-neon-high" },
          modes: { currentModeId: "default" }
        };
      }
      if (method === "session/set_model" || method === "session/set_mode") return {};
      if (method === "session/prompt") {
        promptCount += 1;
        if (promptCount === 1) {
          // Trigger permission request for a shell command.
          const outcome = await opts.onPermissionRequest({
            sessionId: "agy-sess-42",
            toolCall: { toolCallId: "call_1", name: "run_command", kind: "execute", rawInput: { CommandLine: "npm test" } },
            options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }]
          });
          assert.deepEqual(outcome, { outcome: "selected", optionId: "allow" });
          opts.onUpdate("agy-sess-42", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "First reply" } });
          // Queue a steer before prompt 1 completes.
          harness.pendingSteers.push({
            id: "steer-1",
            message: "Now check lint too",
            buildInput: () => [{ type: "text", text: "Now check lint too" }]
          });
          return { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 30, cachedWriteTokens: 0, thoughtTokens: 5, totalTokens: 150 } };
        }
        opts.onUpdate("agy-sess-42", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Steered reply" } });
        opts.onUpdate("agy-sess-42", { sessionUpdate: "usage_update", used: 500, size: 1048576 });
        return { stopReason: "end_turn", usage: { inputTokens: 50, outputTokens: 10, cachedReadTokens: 10, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 70 } };
      }
      throw new Error(`Unexpected method ${method}`);
    },
    notify() {},
    async close() {}
  });

  await runAgyTurn(harness.ctx, factory);

  assert.equal(calls.find((c) => c.method === "session/set_model")?.params.modelId, "gemini-4-neon-xhigh");
  assert.deepEqual(calls.find((c) => c.method === "initialize")?.params.clientCapabilities, { elicitation: { form: {} } });
  assert.equal(harness.approvalRequests.length, 1);
  assert.equal(harness.approvalRequests[0].method, "item/commandExecution/requestApproval");
  assert.equal(harness.steerResults.length, 1);
  assert.equal(harness.steerResults[0].ok, true);

  const sessionEvent = harness.events.find((e) => e.event === "session");
  assert.equal((sessionEvent?.data as Record<string, unknown>)?.threadId, "agy:agy-sess-42");

  const resultEvent = harness.events.find((e) => e.event === "result");
  const resultData = resultEvent?.data as Record<string, unknown>;
  assert.equal(resultData.threadId, "agy:agy-sess-42");
  assert.equal(resultData.reply, "Steered reply");
  assert.equal(resultData.tokenIn, 190);
  assert.equal(resultData.cachedInputTokens, 40);
  assert.equal(resultData.tokenOut, 30);
  assert.deepEqual(resultData.contextUsage, { totalTokens: 500, modelContextWindow: 1048576 });
  assert.ok(harness.events.some((e) => e.event === "done"));
});

test("runAgyTurn recovers with recoveryInput when session/resume reports session not found", async () => {
  const harness = baseContext({
    threadId: "agy:missing-id",
    recoveryInput: [{ type: "text", text: "Recovered transcript" }]
  });
  const methods: string[] = [];

  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method) {
      methods.push(method);
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/resume") throw new Error("Antigravity ACP error: session not found");
      if (method === "session/new") return { sessionId: "fresh-99", models: { currentModelId: "gemini-4-neon-xhigh" }, modes: { currentModeId: "default" } };
      if (method === "session/prompt") {
        opts.onUpdate("fresh-99", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Recovered OK" } });
        return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 15 } };
      }
      return {};
    },
    notify() {},
    async close() {}
  });

  await runAgyTurn(harness.ctx, factory);
  assert.ok(methods.includes("session/resume"));
  assert.ok(methods.includes("session/new"));
  assert.ok(harness.events.some((e) => e.event === "context_recovery"));
  const resultEvent = harness.events.find((e) => e.event === "result");
  assert.equal((resultEvent?.data as Record<string, unknown>)?.threadId, "agy:fresh-99");
});

test("runAgyTurn turns rate limit errors into pending rate_limit without failing exitCode", async () => {
  const harness = baseContext();
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;

  const factory: AgyAcpTransportFactory = () => ({
    async request(method) {
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") return { sessionId: "agy-rl", models: { currentModelId: "gemini-4-neon-xhigh" }, modes: { currentModeId: "default" } };
      if (method === "session/prompt") throw new Error("Antigravity ACP error: 429 RESOURCE_EXHAUSTED quota exceeded");
      return {};
    },
    notify() {},
    async close() {}
  });

  await runAgyTurn(harness.ctx, factory);
  const pendingEvent = harness.events.find((e) => e.event === "pending");
  assert.ok(pendingEvent);
  assert.equal((pendingEvent.data as Record<string, unknown>).reason, "rate_limit");
  assert.equal(process.exitCode, undefined);
  process.exitCode = prevExitCode;
});

test("buildUserInputParamsFromAgyElicitation handles single-select, multi-select, write-in, and numeric ordering", () => {
  const translated = buildUserInputParamsFromAgyElicitation({
    sessionId: "agy-1",
    toolCallId: "ask_1",
    mode: "form",
    message: "The agent has 3 questions.",
    requestedSchema: {
      type: "object",
      properties: {
        // Deliberately unsorted like Go JSON map output (q10 before q2).
        q10_other: { type: "string", title: "Any extra constraints?" },
        q1: {
          type: "string",
          title: "Which database?",
          oneOf: [
            { const: "pg", title: "PostgreSQL" },
            { const: "sqlite", title: "SQLite" }
          ]
        },
        q1_other: { type: "string", title: "Other", description: "Optional free-form answer to: Which database?" },
        q2: {
          type: "array",
          title: "Which environments?",
          items: {
            anyOf: [
              { const: "dev", title: "Development" },
              { const: "staging", title: "Staging" }
            ]
          }
        },
        q2_other: { type: "string", title: "Other", description: "Optional free-form answer to: Which environments?" }
      }
    }
  });
  assert.ok(translated);
  const validatedQuestions = inputQuestions(translated.params);
  assert.equal(validatedQuestions.length, 3);
  assert.deepEqual(validatedQuestions.map((q) => q.id), ["q1", "q2", "q10_other"]);
  assert.equal(validatedQuestions[0].multiSelect, undefined);
  assert.equal(validatedQuestions[0].isOther, true);
  assert.deepEqual(validatedQuestions[0].options, [
    { label: "PostgreSQL", description: "" },
    { label: "SQLite", description: "" }
  ]);
  assert.equal(validatedQuestions[1].multiSelect, true);
  assert.equal(validatedQuestions[1].isOther, true);
  assert.equal(validatedQuestions[2].options, undefined);
  assert.equal(validatedQuestions[2].isOther, true);

  // Validate a user decision combining single-select preset, multi-select preset + custom write-in, and pure free-text.
  const userDecision = inputResponse({
    answers: {
      q1: { answers: ["PostgreSQL"] },
      q2: { answers: ["Development", "Custom QA"] },
      q10_other: { answers: ["No downtime"] }
    }
  }, translated.params);
  assert.ok(userDecision);
  assert.deepEqual(buildAgyElicitationResultFromDecision(userDecision, translated.bindings), {
    action: "accept",
    content: {
      q1: "pg",
      q2: ["dev"],
      q2_other: "Custom QA",
      q10_other: "No downtime"
    }
  });

  // Single-select custom write-in routes to q1_other instead of q1.
  const singleWriteIn = inputResponse({
    answers: {
      q1: { answers: ["DuckDB"] },
      q2: { answers: ["Staging"] },
      q10_other: { answers: ["Fast"] }
    }
  }, translated.params);
  assert.ok(singleWriteIn);
  assert.deepEqual(buildAgyElicitationResultFromDecision(singleWriteIn, translated.bindings), {
    action: "accept",
    content: {
      q1_other: "DuckDB",
      q2: ["staging"],
      q10_other: "Fast"
    }
  });

  assert.deepEqual(buildAgyElicitationResultFromDecision("cancel", translated.bindings), { action: "cancel" });
  assert.deepEqual(buildAgyElicitationResultFromDecision("decline", translated.bindings), { action: "decline" });
});

test("runAgyTurn bridges elicitation/create to requestUserInput even when autoApproveAll is true", async () => {
  const harness = baseContext({ autoApproveAll: true, modeId: "accept-edits" });
  harness.setApprovalDecision({
    answers: {
      q1: { answers: ["Option A"] }
    }
  });
  let elicitationResult: AgyElicitationCreateResult | null = null;
  let permissionOutcome: unknown = null;

  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method) {
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") return { sessionId: "agy-elicit", models: { currentModelId: "gemini-4-neon-xhigh" }, modes: { currentModeId: "accept-edits" } };
      if (method === "session/prompt") {
        // Normal permission request should still auto-approve without prompting.
        permissionOutcome = await opts.onPermissionRequest({
          sessionId: "agy-elicit",
          toolCall: { toolCallId: "cmd_1", name: "run_command", kind: "execute", rawInput: { CommandLine: "echo hi" } },
          options: [{ optionId: "allow", kind: "allow_once" }]
        });
        // Elicitation must still prompt the user even under autoApproveAll.
        assert.ok(opts.onElicitationRequest);
        elicitationResult = await opts.onElicitationRequest({
          sessionId: "agy-elicit",
          toolCallId: "ask_1",
          mode: "form",
          message: "The agent has a question.",
          requestedSchema: {
            type: "object",
            properties: {
              q1: {
                type: "string",
                title: "Pick one?",
                oneOf: [
                  { const: "opt_a", title: "Option A" },
                  { const: "opt_b", title: "Option B" }
                ]
              },
              q1_other: { type: "string", title: "Other" }
            }
          }
        });
        opts.onUpdate("agy-elicit", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Got your answer." } });
        return { stopReason: "end_turn", usage: { inputTokens: 20, outputTokens: 10, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 30 } };
      }
      return {};
    },
    notify() {},
    async close() {}
  });

  await runAgyTurn(harness.ctx, factory);

  assert.deepEqual(permissionOutcome, { outcome: "selected", optionId: "allow" });
  assert.equal(harness.approvalRequests.length, 1);
  assert.equal(harness.approvalRequests[0].method, USER_INPUT_METHOD);
  assert.deepEqual(elicitationResult, {
    action: "accept",
    content: { q1: "opt_a" }
  });
});

test("runAgyTurn returns cancel action when user dismisses elicitation/create", async () => {
  const harness = baseContext();
  harness.setApprovalDecision("cancel");
  let elicitationResult: AgyElicitationCreateResult | null = null;

  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method) {
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") return { sessionId: "agy-cancel", models: { currentModelId: "gemini-4-neon-xhigh" }, modes: { currentModeId: "default" } };
      if (method === "session/prompt") {
        assert.ok(opts.onElicitationRequest);
        elicitationResult = await opts.onElicitationRequest({
          sessionId: "agy-cancel",
          toolCallId: "ask_cancel",
          mode: "form",
          message: "The agent has a question.",
          requestedSchema: {
            type: "object",
            properties: {
              q1: {
                type: "string",
                title: "Proceed?",
                oneOf: [{ const: "yes", title: "Yes" }, { const: "no", title: "No" }]
              },
              q1_other: { type: "string", title: "Other" }
            }
          }
        });
        opts.onUpdate("agy-cancel", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Understood." } });
        return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 15 } };
      }
      return {};
    },
    notify() {},
    async close() {}
  });

  await runAgyTurn(harness.ctx, factory);
  assert.equal(harness.approvalRequests.length, 1);
  assert.equal(harness.approvalRequests[0].method, USER_INPUT_METHOD);
  assert.deepEqual(elicitationResult, { action: "cancel" });
});

test("runAgyTurn keeps ACP alive for in-progress background tasks until reactive wakeup completes", async () => {
  const harness = baseContext({
    backgroundWaitMaxMs: 5000,
    backgroundHeartbeatMs: 5000,
    backgroundIdleGraceMs: 250,
    backgroundPostMessageSettleMs: 30
  });
  let closedAt: number | null = null;
  let wakeupCompletedAt: number | null = null;

  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method) {
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") return { sessionId: "agy-bg", models: { currentModelId: "gemini-4-neon-xhigh" }, modes: { currentModeId: "accept-edits" } };
      if (method === "session/prompt") {
        opts.onUpdate("agy-bg", {
          sessionUpdate: "tool_call",
          toolCallId: "call_bg_1",
          name: "run_command",
          kind: "execute",
          status: "in_progress",
          rawInput: { CommandLine: "npm test", WaitMsBeforeAsync: 500 }
        });
        opts.onUpdate("agy-bg", {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Tests running in background." }
        });
        // Simulate background task finishing after session/prompt returns end_turn,
        // followed by a second tool call and final summary from reactive wakeup.
        setTimeout(() => {
          opts.onUpdate("agy-bg", {
            sessionUpdate: "tool_call_update",
            toolCallId: "call_bg_1",
            name: "run_command",
            kind: "execute",
            status: "completed",
            rawOutput: { output: "3 passed", exit_code: 0 }
          });
        }, 30);
        setTimeout(() => {
          opts.onUpdate("agy-bg", {
            sessionUpdate: "tool_call",
            toolCallId: "call_bg_2",
            name: "run_command",
            kind: "execute",
            status: "in_progress",
            rawInput: { CommandLine: "npm run lint" }
          });
        }, 55);
        setTimeout(() => {
          opts.onUpdate("agy-bg", {
            sessionUpdate: "tool_call_update",
            toolCallId: "call_bg_2",
            name: "run_command",
            kind: "execute",
            status: "completed",
            rawOutput: { output: "lint ok", exit_code: 0 }
          });
        }, 85);
        setTimeout(() => {
          opts.onUpdate("agy-bg", {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "All tests and lint passed." }
          });
          opts.onUpdate("agy-bg", {
            sessionUpdate: "usage_update",
            used: 12000,
            size: 1048576
          });
          wakeupCompletedAt = Date.now();
        }, 110);
        return { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 120 } };
      }
      return {};
    },
    notify() {},
    async close() {
      closedAt = Date.now();
    }
  });

  await runAgyTurn(harness.ctx, factory);

  assert.ok(wakeupCompletedAt !== null && closedAt !== null && closedAt >= wakeupCompletedAt);
  assert.ok(harness.internalLogs.some((entry) => entry.event === "agy.awaiting_background_tasks"));
  assert.ok(harness.internalLogs.some((entry) => entry.event === "agy.background_wait_settled"));

  const resultEvent = harness.events.find((e) => e.event === "result");
  const resultData = resultEvent?.data as Record<string, unknown>;
  assert.equal(resultData.reply, "All tests and lint passed.");

  const agentMessages = harness.events
    .filter((e) => e.event === "item" && (e.data as Record<string, unknown>).itemType === "agent_message" && (e.data as Record<string, unknown>).phase)
    .map((e) => e.data as Record<string, unknown>);
  assert.equal(agentMessages.find((m) => m.text === "Tests running in background.")?.phase, "commentary");
  assert.equal(agentMessages.find((m) => m.text === "All tests and lint passed.")?.phase, "final_answer");
});

test("runAgyTurn does not block on IsDaemon background commands", async () => {
  const harness = baseContext({
    backgroundWaitMaxMs: 2000,
    backgroundIdleGraceMs: 500,
    backgroundPostMessageSettleMs: 100
  });
  const startedAt = Date.now();

  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method) {
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") return { sessionId: "agy-daemon", models: { currentModelId: "gemini-4-neon-xhigh" }, modes: { currentModeId: "accept-edits" } };
      if (method === "session/prompt") {
        opts.onUpdate("agy-daemon", {
          sessionUpdate: "tool_call",
          toolCallId: "call_daemon",
          name: "run_command",
          kind: "execute",
          status: "in_progress",
          rawInput: { CommandLine: "npm run dev", IsDaemon: true }
        });
        opts.onUpdate("agy-daemon", {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Dev server started." }
        });
        return { stopReason: "end_turn", usage: { inputTokens: 20, outputTokens: 10, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 30 } };
      }
      return {};
    },
    notify() {},
    async close() {}
  });

  await runAgyTurn(harness.ctx, factory);
  assert.ok(Date.now() - startedAt < 400);
  assert.ok(!harness.internalLogs.some((entry) => entry.event === "agy.awaiting_background_tasks"));
});

test("runAgyTurn emits heartbeats and finishes cleanly when backgroundWaitMaxMs expires", async () => {
  const harness = baseContext({
    backgroundWaitMaxMs: 90,
    backgroundHeartbeatMs: 30,
    backgroundIdleGraceMs: 200,
    backgroundPostMessageSettleMs: 30
  });

  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method) {
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") return { sessionId: "agy-exp", models: { currentModelId: "gemini-4-neon-xhigh" }, modes: { currentModeId: "accept-edits" } };
      if (method === "session/prompt") {
        opts.onUpdate("agy-exp", {
          sessionUpdate: "tool_call",
          toolCallId: "call_stuck",
          name: "run_command",
          kind: "execute",
          status: "in_progress",
          rawInput: { CommandLine: "sleep 9999" }
        });
        opts.onUpdate("agy-exp", {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Still running." }
        });
        return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 15 } };
      }
      return {};
    },
    notify() {},
    async close() {}
  });

  await runAgyTurn(harness.ctx, factory);
  assert.ok(harness.internalLogs.some((entry) => entry.event === "agy.background_tasks_heartbeat"));
  assert.ok(harness.internalLogs.some((entry) => entry.event === "agy.background_wait_expired"));
  assert.ok(harness.events.some((e) => e.event === "result"));
  assert.ok(harness.events.some((e) => e.event === "done"));
});

test("runAgyTurn pauses background idle timeout while waiting on user elicitation", async () => {
  const harness = baseContext({
    backgroundWaitMaxMs: 5000,
    backgroundHeartbeatMs: 5000,
    backgroundIdleGraceMs: 40,
    backgroundPostMessageSettleMs: 20,
    requestApproval: async () => {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
      return { answers: { q1: { answers: ["Yes"] } } };
    }
  });
  let elicitationAnswer: AgyElicitationCreateResult | null = null;

  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method) {
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") return { sessionId: "agy-bg-ask", models: { currentModelId: "gemini-4-neon-xhigh" }, modes: { currentModeId: "accept-edits" } };
      if (method === "session/prompt") {
        opts.onUpdate("agy-bg-ask", {
          sessionUpdate: "tool_call",
          toolCallId: "call_bg_ask",
          name: "run_command",
          kind: "execute",
          status: "in_progress",
          rawInput: { CommandLine: "npm test" }
        });
        setTimeout(() => {
          opts.onUpdate("agy-bg-ask", {
            sessionUpdate: "tool_call_update",
            toolCallId: "call_bg_ask",
            name: "run_command",
            kind: "execute",
            status: "completed",
            rawOutput: { output: "ok", exit_code: 0 }
          });
          void opts.onElicitationRequest?.({
            sessionId: "agy-bg-ask",
            toolCallId: "ask_after_bg",
            mode: "form",
            message: "Continue?",
            requestedSchema: {
              type: "object",
              properties: {
                q1: { type: "string", title: "Continue?", oneOf: [{ const: "yes", title: "Yes" }] }
              }
            }
          }).then((res) => {
            elicitationAnswer = res;
            opts.onUpdate("agy-bg-ask", {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "Continued after user answer." }
            });
            opts.onUpdate("agy-bg-ask", { sessionUpdate: "usage_update", used: 500, size: 1048576 });
          });
        }, 15);
        return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 15 } };
      }
      return {};
    },
    notify() {},
    async close() {}
  });

  await runAgyTurn(harness.ctx, factory);
  assert.deepEqual(elicitationAnswer, { action: "accept", content: { q1: "yes" } });
  const resultEvent = harness.events.find((e) => e.event === "result");
  assert.equal((resultEvent?.data as Record<string, unknown>)?.reply, "Continued after user answer.");
});

test("AGY_PROGRESS_INSTRUCTIONS asks for stage-level intention rather than per-batch reports", () => {
  assert.match(AGY_PROGRESS_INSTRUCTIONS, /new work stage/i);
  assert.match(AGY_PROGRESS_INSTRUCTIONS, /stage-level intention/i);
  assert.match(AGY_PROGRESS_INSTRUCTIONS, /stay silent across consecutive tool rounds/i);
  assert.doesNotMatch(AGY_PROGRESS_INSTRUCTIONS, /before each group of tool calls/i);

  const appended = agySystemPromptAppend(AGY_PROGRESS_INSTRUCTIONS);
  assert.ok(appended.includes(AGY_PROGRESS_INSTRUCTIONS));
  assert.match(appended, /Reply language:/);
});
