import assert from "node:assert/strict";
import test from "node:test";
import {
  AGY_TODO_ITEM_ID,
  AgyStreamMapper,
  fromAgyThreadId,
  isAgyThreadId,
  readAgyUsage,
  toAgyThreadId
} from "./agyEvents";

test("agy thread id helpers round-trip and isolate prefix", () => {
  assert.equal(toAgyThreadId("abc-123"), "agy:abc-123");
  assert.equal(fromAgyThreadId("agy:abc-123"), "abc-123");
  assert.equal(fromAgyThreadId("claude:abc-123"), null);
  assert.equal(fromAgyThreadId("codex-thread"), null);
  assert.equal(isAgyThreadId("agy:abc-123"), true);
  assert.equal(isAgyThreadId("claude:abc-123"), false);
});

test("AgyStreamMapper streams thoughts, commentary before tools, and final answer", () => {
  const mapper = new AgyStreamMapper();

  const t1 = mapper.handleUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Plan " } });
  const t2 = mapper.handleUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "step 1" } });
  assert.equal(t1[0].kind, "item");
  assert.equal(t1[0].kind === "item" && t1[0].item.itemType, "reasoning");
  assert.equal(t2[0].kind === "item" && t2[0].item.itemType === "reasoning" && t2[0].item.text, "Plan step 1");

  const m1 = mapper.handleUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Checking files." } });
  assert.equal(m1.length, 2);
  assert.equal(m1[0].kind === "item" && m1[0].item.eventType, "item.completed");
  assert.equal(m1[0].kind === "item" && m1[0].item.itemType, "reasoning");
  assert.equal(m1[1].kind === "item" && m1[1].item.itemType, "agent_message");

  const tcStart = mapper.handleUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "call_1",
    name: "run_command",
    kind: "execute",
    status: "in_progress",
    title: "echo hi",
    rawInput: { CommandLine: "echo hi" }
  });
  const commentary = tcStart.find((o) => o.kind === "item" && o.item.itemType === "agent_message" && o.item.phase === "commentary");
  assert.ok(commentary);
  const cmdStart = tcStart.find((o) => o.kind === "item" && o.item.itemType === "command_execution");
  assert.ok(cmdStart && cmdStart.kind === "item" && cmdStart.item.itemType === "command_execution");
  assert.equal(cmdStart.item.command, "echo hi");
  assert.equal(cmdStart.item.status, "inProgress");

  const tcDone = mapper.handleUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "call_1",
    name: "run_command",
    kind: "execute",
    status: "completed",
    rawOutput: { output: "hi\n", exit_code: 0 },
    content: [{ type: "content", content: { type: "text", text: "hi\n" } }]
  });
  assert.equal(tcDone.length, 1);
  assert.equal(tcDone[0].kind, "item");
  assert.equal(tcDone[0].kind === "item" && tcDone[0].item.itemType === "command_execution" && tcDone[0].item.exitCode, 0);
  assert.equal(tcDone[0].kind === "item" && tcDone[0].item.itemType === "command_execution" && tcDone[0].item.aggregatedOutput, "hi\n");

  mapper.handleUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done!" } });
  const end = mapper.finishTurn(true);
  const finalItem = end.find((o) => o.kind === "item" && o.item.itemType === "agent_message" && o.item.phase === "final_answer");
  assert.ok(finalItem && finalItem.kind === "item" && finalItem.item.itemType === "agent_message");
  assert.equal(finalItem.item.text, "Done!");
  assert.equal(mapper.lastAgentText, "Done!");
});

test("AgyStreamMapper maps edit diffs, web search, subagent, plan, declined tools, and usage", () => {
  const mapper = new AgyStreamMapper();

  const editDone = mapper.handleUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "call_edit",
    name: "edit_file",
    kind: "edit",
    status: "completed",
    content: [{ type: "diff", path: "src/app.ts", oldText: "a", newText: "b" }]
  });
  assert.equal(editDone[0].kind === "item" && editDone[0].item.itemType, "file_change");
  assert.deepEqual(
    editDone[0].kind === "item" && editDone[0].item.itemType === "file_change" ? editDone[0].item.changes : null,
    [{ path: "src/app.ts", kind: "update", before: "a", after: "b" }]
  );

  mapper.markDeclined("call_declined");
  const declined = mapper.handleUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "call_declined",
    name: "run_command",
    kind: "execute",
    status: "failed",
    rawInput: { CommandLine: "rm -rf /" }
  });
  assert.equal(declined[0].kind === "item" && declined[0].item.itemType === "command_execution" && declined[0].item.status, "declined");

  const web = mapper.handleUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "call_web",
    name: "search_web",
    kind: "search",
    status: "in_progress",
    rawInput: { query: "threadex acp" }
  });
  assert.equal(web[0].kind === "item" && web[0].item.itemType, "web_search");

  const plan = mapper.handleUpdate({
    sessionUpdate: "plan",
    entries: [{ content: "Inspect", status: "completed" }, { content: "Patch", status: "in_progress" }]
  });
  assert.equal(plan[0].kind === "item" && plan[0].item.id, AGY_TODO_ITEM_ID);
  assert.equal(plan[0].kind === "item" && plan[0].item.itemType, "todo_list");

  const usageUpdate = mapper.handleUpdate({ sessionUpdate: "usage_update", used: 5000, size: 1048576 });
  assert.deepEqual(usageUpdate, [{ kind: "usage_update", used: 5000, size: 1048576 }]);

  assert.deepEqual(readAgyUsage({ inputTokens: 100, outputTokens: 20, cachedReadTokens: 40, cachedWriteTokens: 0, thoughtTokens: 10, totalTokens: 160 }), {
    inputTokens: 100, outputTokens: 20, cachedReadTokens: 40, cachedWriteTokens: 0, thoughtTokens: 10, totalTokens: 160
  });
});

test("AgyStreamMapper suppresses ask_question tool calls without leaving inProgress command items", () => {
  const mapper = new AgyStreamMapper();

  mapper.handleUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Need a quick choice." } });

  const started = mapper.handleUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "call_ask_1",
    name: "ask_question",
    kind: "other",
    status: "in_progress",
    title: "Run ask_question"
  });
  assert.equal(started.some((o) => o.kind === "item" && o.item.itemType === "command_execution"), false);
  const commentary = started.find((o) => o.kind === "item" && o.item.itemType === "agent_message" && o.item.phase === "commentary");
  assert.ok(commentary);

  const completed = mapper.handleUpdate({
    sessionUpdate: "tool_call_update",
    toolCallId: "call_ask_1",
    name: "ask_question",
    status: "completed",
    rawOutput: { answers: ["Option A"] }
  });
  assert.deepEqual(completed, []);

  // Also suppress when only the ACP title ("Run ask_question") is provided without a name field.
  const titleOnly = mapper.handleUpdate({
    sessionUpdate: "tool_call",
    toolCallId: "call_ask_2",
    kind: "other",
    status: "in_progress",
    title: "Run ask_question"
  });
  assert.deepEqual(titleOnly, []);
});
