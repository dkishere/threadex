import assert from "node:assert/strict";
import test from "node:test";
import {
  ROOT_SUBAGENT_NESTING,
  extractSubagentPath,
  isExactRootSubagentActivity,
  isNonExpandableSubagentReference,
  isStrictDescendantSubagentPath,
  parseSubagentTranscriptPayload,
  visibleSubagentAgents,
} from "./subagentTranscript";

test("identifies only the exact /root parent activity", () => {
  assert.equal(
    isExactRootSubagentActivity({
      itemType: "subagent",
      label: "/root",
      status: "interacted",
      agents: [{ id: "parent", name: "/root", status: "interacted" }],
    }),
    true,
  );
  assert.equal(
    isExactRootSubagentActivity({
      itemType: "subagent",
      label: "/root/inspect_ui",
      status: "started",
      agents: [{ id: "child", name: "/root/inspect_ui", status: "started" }],
    }),
    false,
  );
  assert.equal(
    isExactRootSubagentActivity({
      itemType: "subagent",
      agents: [
        { id: "parent", name: "/root", status: "running" },
        { id: "child", name: "/root/child", status: "running" },
      ],
    }),
    false,
  );
});

test("removes a redundant empty inner activity row but keeps meaningful messages", () => {
  const item = {
    itemType: "subagent",
    label: "/root/inspect_ui",
    status: "Started",
    agents: [
      { id: "child", name: "/root/inspect_ui", status: "started" },
      { id: "child-message", name: "/root/inspect_ui", status: "started", message: "Checking the UI" },
      { id: "other", name: "/root/other", status: "started" },
    ],
  };
  assert.deepEqual(
    visibleSubagentAgents(item).map((agent) => agent.id),
    ["child-message", "other"],
  );
});

test("parses transcript turns and drops malformed items defensively", () => {
  const payload = parseSubagentTranscriptPayload({
    sessionId: "session-1",
    threadId: "thread-1",
    model: "gpt-6-sol",
    reasoningEffort: "high",
    delegatedPrompt: "Inspect the API flow",
    turns: [
      {
        id: "turn-1",
        status: "done",
        items: [
          {
            id: "message-1",
            eventType: "item.completed",
            itemType: "agent_message",
            text: "Finished inspection",
          },
          { itemType: "reasoning", text: "missing identifiers" },
        ],
      },
    ],
  });

  assert.equal(payload.turns.length, 1);
  assert.equal(payload.model, "gpt-6-sol");
  assert.equal(payload.reasoningEffort, "high");
  assert.equal(payload.delegatedPrompt, "Inspect the API flow");
  assert.equal(payload.turns[0]?.items.length, 1);
  assert.equal(payload.turns[0]?.items[0]?.itemType, "agent_message");
});

test("distinguishes strict child sub-agent paths from same-level siblings and prefix collisions", () => {
  assert.equal(isStrictDescendantSubagentPath("/root/pending", "/root/pending/worker"), true);
  assert.equal(isStrictDescendantSubagentPath("/root/pending", "/root/client"), false);
  assert.equal(isStrictDescendantSubagentPath("/root/pending", "/root/pending"), false);
  assert.equal(isStrictDescendantSubagentPath("/root/pending/worker", "/root/pending"), false);
  assert.equal(isStrictDescendantSubagentPath("/root/pending", "/root/pending2"), false);
  assert.equal(extractSubagentPath({ label: "/root/bulk/" }), "/root/bulk");
});

test("marks nested same-level mentions, ancestor cycles and pure peer interactions non-expandable while keeping true children expandable", () => {
  const peerInteraction = [{ tool: "activity", status: "interacted" }];
  assert.equal(
    isNonExpandableSubagentReference({
      nesting: ROOT_SUBAGENT_NESTING,
      targetAgentPath: "/root/pending",
      threadIds: ["thread-pending"],
      activityUpdates: peerInteraction,
    }),
    false,
    "root-level child references remain expandable",
  );

  const insidePending = {
    depth: 1,
    currentAgentPath: "/root/pending",
    ancestorThreadIds: new Set(["thread-root", "thread-pending"]),
  };

  assert.equal(
    isNonExpandableSubagentReference({
      nesting: insidePending,
      targetAgentPath: "/root/client",
      threadIds: ["thread-client"],
      activityUpdates: peerInteraction,
    }),
    true,
    "same-level sibling mention inside a sub-agent transcript is non-expandable",
  );

  assert.equal(
    isNonExpandableSubagentReference({
      nesting: insidePending,
      targetAgentPath: "/root/pending/worker",
      threadIds: ["thread-worker"],
      activityUpdates: [{ tool: "activity", status: "started" }],
    }),
    false,
    "true nested child sub-agent remains expandable",
  );

  assert.equal(
    isNonExpandableSubagentReference({
      nesting: insidePending,
      targetAgentPath: "/root/pending/worker",
      threadIds: ["thread-pending"],
      activityUpdates: [{ tool: "activity", status: "started" }],
    }),
    true,
    "references pointing back to an already-open ancestor thread are non-expandable",
  );

  assert.equal(
    isNonExpandableSubagentReference({
      nesting: { depth: 1, currentAgentPath: null, ancestorThreadIds: new Set(["thread-a"]) },
      targetAgentPath: null,
      threadIds: ["thread-b"],
      activityUpdates: peerInteraction,
    }),
    true,
    "pure peer interacted mentions without hierarchical paths stay non-expandable when nested",
  );

  assert.equal(
    isNonExpandableSubagentReference({
      nesting: { depth: 1, currentAgentPath: null, ancestorThreadIds: new Set(["thread-a"]) },
      targetAgentPath: null,
      threadIds: [],
      activityUpdates: [{ tool: "spawn_agent", status: "completed", prompt: "Inspect UI" }],
    }),
    false,
    "nested spawn_agent cards without hierarchical paths stay expandable",
  );
});
