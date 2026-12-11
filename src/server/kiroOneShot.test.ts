import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgyAcpTransportFactory, AgyPermissionOutcome } from "./agyRunner";
import { KIRO_ONE_SHOT_ARGS, runKiroOneShot } from "./kiroOneShot";

test("runKiroOneShot trusts no tools, prepends instructions, sets the model and denies host writes", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const outcomes: AgyPermissionOutcome[] = [];
  let spawnArgs: string[] = [];
  const options = [{ optionId: "allow_once", kind: "allow_once" }, { optionId: "reject_once", kind: "reject_once" }];
  const factory: AgyAcpTransportFactory = (opts) => {
    spawnArgs = opts.args;
    return {
      async request(method, params) {
        calls.push({ method, params });
        if (method === "initialize") return { protocolVersion: 1 };
        if (method === "session/new") return { sessionId: "k-1", models: { availableModels: [{ modelId: "claude-haiku-5.5" }], currentModelId: "auto" } };
        if (method === "session/prompt") {
          opts.onUpdate("k-1", { sessionUpdate: "tool_call", toolCallId: "w1", title: "Creating x", kind: "edit", rawInput: { path: "/repo/x.txt" }, _meta: { kiro: { toolName: "write" } } });
          outcomes.push(await opts.onPermissionRequest({ sessionId: "k-1", toolCall: { toolCallId: "w1", rawInput: { path: "/repo/x.txt" } }, options }));
          outcomes.push(await opts.onPermissionRequest({ sessionId: "k-1", toolCall: { toolCallId: "s1", kind: "execute", rawInput: { command: "rm -rf /repo" } }, options }));
          opts.onUpdate("k-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Summary." } });
          return { stopReason: "end_turn" };
        }
        return {};
      },
      notify() {},
      async close() {}
    };
  };

  const result = await runKiroOneShot({ model: "kiro-claude-haiku-5.5", prompt: "Summarize", systemPrompt: "Be brief." }, factory);

  assert.deepEqual(spawnArgs, KIRO_ONE_SHOT_ARGS);
  assert.deepEqual(calls.map((call) => call.method), ["initialize", "session/new", "session/set_model", "session/prompt"]);
  assert.deepEqual(calls[2].params, { sessionId: "k-1", modelId: "claude-haiku-5.5" });
  const prompt = calls[3].params.prompt as Array<{ text: string }>;
  assert.equal(prompt[0].text, "Operating instructions for this session:\nBe brief.");
  assert.equal(prompt[1].text, "Summarize");
  assert.deepEqual(outcomes, [{ outcome: "selected", optionId: "reject_once" }, { outcome: "selected", optionId: "reject_once" }]);
  assert.equal(result.responseText, "Summary.");
  assert.equal(result.sessionId, "k-1");
});

test("runKiroOneShot allows scratch writes and resumes a helper session without replaying history", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "kiro-one-shot-"));
  const calls: string[] = [];
  const outcomes: AgyPermissionOutcome[] = [];
  const options = [{ optionId: "allow_once", kind: "allow_once" }, { optionId: "reject_once", kind: "reject_once" }];
  const factory: AgyAcpTransportFactory = (opts) => ({
    async request(method) {
      calls.push(method);
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/load") {
        opts.onUpdate("k-2", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old" } });
        return { configOptions: [{ id: "model", currentValue: "claude-haiku-5.5", options: [{ value: "claude-haiku-5.5" }] }] };
      }
      if (method === "session/prompt") {
        outcomes.push(await opts.onPermissionRequest({ sessionId: "k-2", toolCall: { toolCallId: "w", kind: "edit", rawInput: { path: join(scratch, "notes.md") } }, options }));
        outcomes.push(await opts.onPermissionRequest({ sessionId: "k-2", toolCall: { toolCallId: "w2", kind: "edit", rawInput: { path: "/etc/hosts" } }, options }));
        opts.onUpdate("k-2", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "new" } });
        return { stopReason: "end_turn" };
      }
      return {};
    },
    notify() {},
    async close() {}
  });
  try {
    const result = await runKiroOneShot({ model: "kiro-claude-haiku-5.5", prompt: "Continue", systemPrompt: "rules", scratchDir: scratch, resume: "k-2" }, factory);
    assert.deepEqual(calls, ["initialize", "session/load", "session/prompt"]);
    assert.deepEqual(outcomes, [{ outcome: "selected", optionId: "allow_once" }, { outcome: "selected", optionId: "reject_once" }]);
    assert.equal(result.responseText, "new");
    assert.equal(result.sessionId, "k-2");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
