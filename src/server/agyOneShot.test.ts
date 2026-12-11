import assert from "node:assert/strict";
import test from "node:test";
import { closeAgyOneShotPool, runAgyOneShot } from "./agyOneShot";
import type { AgyAcpTransportFactory } from "./agyRunner";

test("runAgyOneShot runs a prompt, enforces scratch write boundaries, and returns normalized usage", async () => {
  const outcomes: Array<{ tool: string; outcome: unknown }> = [];
  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method, params) {
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") {
        const meta = (params._meta as { antigravity?: { systemPrompt?: { append?: string } } })?.antigravity?.systemPrompt?.append;
        assert.ok(meta?.includes("Summarize concisely."));
        return {
          sessionId: "helper-1",
          models: { availableModels: [{ modelId: "gemini-3.8-flash-low" }], currentModelId: "gemini-4-neon-high" },
          modes: { currentModeId: "default" }
        };
      }
      if (method === "session/set_model") {
        assert.equal(params.modelId, "gemini-3.8-flash-low");
        return {};
      }
      if (method === "session/set_mode") return {};
      if (method === "session/prompt") {
        const insideWrite = await opts.onPermissionRequest({
          toolCall: { name: "write_file", kind: "edit", rawInput: { Path: "/tmp/scratch-box/out.txt" } },
          options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }]
        });
        const outsideWrite = await opts.onPermissionRequest({
          toolCall: { name: "write_file", kind: "edit", rawInput: { Path: "/etc/passwd" } },
          options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }]
        });
        outcomes.push({ tool: "inside", outcome: insideWrite }, { tool: "outside", outcome: outsideWrite });
        opts.onUpdate("helper-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "title: AGY integration" } });
        return { stopReason: "end_turn", usage: { inputTokens: 80, outputTokens: 12, cachedReadTokens: 20, cachedWriteTokens: 0, thoughtTokens: 4, totalTokens: 112 } };
      }
      throw new Error(`Unexpected method ${method}`);
    },
    notify() {},
    async close() {}
  });

  const result = await runAgyOneShot({
    model: "gemini-3.8-flash",
    reasoningEffort: "low",
    systemPrompt: "Summarize concisely.",
    prompt: "Summarize this session.",
    scratchDir: "/tmp/scratch-box"
  }, factory);

  assert.equal(result.responseText, "title: AGY integration");
  assert.equal(result.sessionId, "helper-1");
  assert.deepEqual(result.usage, {
    inputTokens: 100,
    cachedInputTokens: 20,
    outputTokens: 12,
    reasoningOutputTokens: 4,
    totalTokens: 112
  });
  assert.deepEqual(outcomes[0].outcome, { outcome: "selected", optionId: "allow" });
  assert.deepEqual(outcomes[1].outcome, { outcome: "selected", optionId: "deny" });
});

test("runAgyOneShot pools stateless ACP processes for parallel calls and continues live sessions without re-initializing", async () => {
  await closeAgyOneShotPool();
  let spawns = 0;
  let initializes = 0;
  let newSessions = 0;
  let resumes = 0;
  let closes = 0;
  const cancelled: string[] = [];

  const factory: AgyAcpTransportFactory = (opts) => {
    spawns++;
    return {
      async request(method, params) {
        if (method === "initialize") { initializes++; return { protocolVersion: 1 }; }
        if (method === "session/new") {
          newSessions++;
          return {
            sessionId: `pooled-${newSessions}`,
            models: { availableModels: [{ modelId: "gemini-4-neon-low" }], currentModelId: "gemini-4-neon-high" },
            modes: { currentModeId: "default" }
          };
        }
        if (method === "session/resume") { resumes++; return { sessionId: String(params.sessionId) }; }
        if (method === "session/set_model" || method === "session/set_mode") return {};
        if (method === "session/prompt") {
          const sid = String(params.sessionId);
          const text = ((params.prompt as Array<{ text?: string }>)?.[0]?.text ?? "");
          opts.onUpdate(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `echo:${sid}:${text}` } });
          return { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 8, cachedWriteTokens: 0, thoughtTokens: 1, totalTokens: 15 } };
        }
        throw new Error(`Unexpected method ${method}`);
      },
      notify(method, params) {
        if (method === "session/cancel") cancelled.push(String(params.sessionId));
      },
      async close() { closes++; }
    };
  };

  try {
    const [a, b] = await Promise.all([
      runAgyOneShot({ model: "gemini-4-neon", reasoningEffort: "low", systemPrompt: "JSON", prompt: "first", usePool: true }, factory),
      runAgyOneShot({ model: "gemini-4-neon", reasoningEffort: "low", systemPrompt: "JSON", prompt: "second", usePool: true }, factory)
    ]);
    assert.equal(spawns, 1, "parallel stateless calls share one ACP process");
    assert.equal(initializes, 1);
    assert.equal(newSessions, 2);
    assert.equal(closes, 0, "pooled process stays warm after calls");
    assert.equal(a.responseText, `echo:${a.sessionId}:first`);
    assert.equal(b.responseText, `echo:${b.sessionId}:second`);

    const followUp = await runAgyOneShot({
      model: "gemini-4-neon",
      reasoningEffort: "low",
      systemPrompt: "JSON",
      prompt: "delta-only",
      resume: a.sessionId,
      usePool: true
    }, factory);
    assert.equal(spawns, 1);
    assert.equal(newSessions, 2, "live session continuation skips session/new");
    assert.equal(resumes, 0, "live session continuation skips session/resume");
    assert.equal(followUp.sessionId, a.sessionId);
    assert.equal(followUp.responseText, `echo:${a.sessionId}:delta-only`);
    assert.deepEqual(cancelled, []);
  } finally {
    await closeAgyOneShotPool();
  }
  assert.equal(closes, 1, "closeAgyOneShotPool closes the warm process");
});
