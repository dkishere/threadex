import assert from "node:assert/strict";
import test from "node:test";
import type { CollaborationGroup } from "../collaboration";
import { CollaborationService } from "./collaborationService";
import type { SessionStore, SessionTurnRecord } from "./sessionStore";

test("actor messages select the specified member group when a session belongs to several groups", async () => {
  const groups = ["tree", "parallel"].map(id => ({ id, workspaceId: "ws", mainSessionId: "source", messages: [], results: [],
    members: [{ localId: "main", sessionId: "source", stopped: false }, { localId: "target", sessionId: `${id}-target`, stopped: false }] })) as unknown as CollaborationGroup[];
  const store = { listCollaborationGroups: async () => groups,
    listSessionTurns: async () => [{ id: "turn", status: "running" }], listSessionTurnLiveItems: async () => [],
    getSessionTurn: async () => ({ id: "turn", sessionId: "source", status: "running" }),
    changeCollaboration: async (id: string, _initial: unknown, mutate: (group: CollaborationGroup) => unknown) => mutate(groups.find(group => group.id === id)!)
  } as unknown as SessionStore;
  const service = new CollaborationService(store, "http://unused", () => []);
  await service.send("source", { to: "target", requestId: "request", message: "Coordinate", reason: "Parallel work", turnId: "turn" }, "parallel");
  assert.equal(groups[0].messages.length, 0);
  assert.equal(groups[1].messages.length, 1);
  await assert.rejects(service.send("source", { to: "target" }, "not-a-member"), /not enabled/);
});

test("delivery refreshes the leased group rather than the first group sharing its main session", async () => {
  const groups = ["tree", "parallel"].map(id => ({ id, mainSessionId: "source", lease: null, results: [],
    members: [{ localId: "target", sessionId: `${id}-target`, stopped: false }],
    messages: [{ id: `${id}-message`, state: "pending", to: "target" }] })) as unknown as CollaborationGroup[];
  const store = { listCollaborationGroups: async () => groups,
    changeCollaboration: async (id: string, _initial: unknown, mutate: (group: CollaborationGroup) => unknown) => mutate(groups.find(group => group.id === id)!)
  } as unknown as SessionStore;
  const service = new CollaborationService(store, "http://unused", () => []);
  const internal = service as unknown as { collect: (group: CollaborationGroup) => Promise<void>; deliver: (group: CollaborationGroup, message: CollaborationGroup["messages"][number]) => Promise<void> };
  const deliveries: string[] = [];
  internal.collect = async () => {};
  internal.deliver = async (group, message) => { deliveries.push(group.id); message.state = "delivered"; };
  await service.pulse();
  assert.deepEqual(deliveries, ["tree", "parallel"]);
});

function forkStore(input: { threadId: string; turns: Array<Partial<SessionTurnRecord>>; nativeLink?: boolean }) {
  let group: CollaborationGroup | null = null;
  const sessions = new Map<string, Record<string, unknown>>([["main", { id: "main", workspaceId: "ws", cwd: "/repo",
    accountId: null, title: "Main", threadId: input.threadId, parentSessionId: null, forkedFromTurnId: null, description: "" }]]);
  const turns = new Map<string, Array<Partial<SessionTurnRecord>>>([["main", input.turns]]);
  const nativeLookups: string[] = [];
  const store = {
    listCollaborationGroups: async () => group ? [group] : [],
    getSession: async (id: string) => sessions.get(id) ?? null,
    upsertSession: async (session: Record<string, unknown>) => { sessions.set(String(session.id), session); },
    getSessionModelPreferences: async () => ({ selectedModel: "gpt-6-sol", selectedEffort: "high", gearProfiles: [], activeGearIndex: 0 }),
    setSessionModelPreferences: async () => {},
    resolveApprovalPolicy: async () => "on-request",
    resolveSessionWorkspaceManager: async () => null,
    listSessionTurns: async (id: string) => turns.get(id) ?? [],
    listSessionSteerMessages: async () => ({}),
    listSessionTurnLiveItems: async () => [],
    collaborationNativeTurn: async (_session: string, turnId: string, threadId: string) => {
      nativeLookups.push(turnId);
      return input.nativeLink ? { threadId, lastTurnId: `native-${turnId}` } : null;
    },
    changeCollaboration: async (_id: string, initial: CollaborationGroup | null, change: (value: CollaborationGroup) => unknown) => {
      group ??= initial;
      return change(group!);
    }
  } as unknown as SessionStore;
  return { store, turns, nativeLookups, group: () => group! };
}

const sourceTurns: Array<Partial<SessionTurnRecord>> = [
  { id: "t1", status: "done", userInput: "First request", agentResponse: "First result", runnerExitCode: 0, created: "2026-10-26T09:00:00Z" },
  { id: "t2", status: "done", userInput: "Boundary request", agentResponse: "Boundary result", runnerExitCode: 0, created: "2026-10-26T09:01:00Z" },
  { id: "t3", status: "running", userInput: "Still running request", agentResponse: "", runnerExitCode: null, created: "2026-10-26T09:02:00Z" }
];

test("Claude source forks from a completed turn while a later turn is still running", async () => {
  const fixture = forkStore({ threadId: "claude:source-thread", turns: sourceTurns });
  const service = new CollaborationService(fixture.store, "http://unused", () => []);
  const member = await service.fork("main", { requestId: "r1", task: "Check in parallel", model: "gpt-6-sol" });
  assert.equal(member.sourceTurnId, "t2", "defaults to the latest completed turn, not the running one");
  assert.equal(member.fork, null, "Claude threads have no Codex native fork");
  assert.deepEqual(fixture.nativeLookups, []);
  const context = await service.runnerContext(member.sessionId, "worker-turn");
  assert.ok(context?.recovery, "worker is seeded from the source transcript");
  assert.match(context.recovery.handoff, /Boundary result/);
  assert.doesNotMatch(context.recovery.handoff, /Still running request/, "turns after the boundary are excluded");
  assert.equal(context.priorContext, "");
});

test("Claude workers from a Codex source use the transcript instead of a Codex native fork", async () => {
  const fixture = forkStore({ threadId: "codex-thread", turns: sourceTurns, nativeLink: true });
  const service = new CollaborationService(fixture.store, "http://unused", () => []);
  const member = await service.fork("main", { requestId: "r2", task: "Review", model: "claude-opus-5-5", turnId: "t1" });
  assert.equal(member.fork, null);
  const context = await service.runnerContext(member.sessionId, "worker-turn");
  assert.match(context!.recovery!.handoff, /First result/);
  assert.doesNotMatch(context!.recovery!.handoff, /Boundary request/);
});

test("Codex workers keep the native fork and fall back to the transcript without a native link", async () => {
  const linked = forkStore({ threadId: "codex-thread", turns: sourceTurns, nativeLink: true });
  const native = await new CollaborationService(linked.store, "http://unused", () => []).fork("main", { requestId: "r3", task: "Go", model: "gpt-6-sol" });
  assert.deepEqual(native.fork, { threadId: "codex-thread", lastTurnId: "native-t2" });
  assert.equal(await new CollaborationService(linked.store, "http://unused", () => []).runnerContext(native.sessionId, "w").then(c => c?.recovery), null);
  const unlinked = forkStore({ threadId: "codex-thread", turns: sourceTurns });
  const fallback = await new CollaborationService(unlinked.store, "http://unused", () => []).fork("main", { requestId: "r4", task: "Go", model: "gpt-6-sol" });
  assert.equal(fallback.fork, null);
});

test("main's agent can spawn a worker during its first turn, seeded by the brief alone", async () => {
  const running = [{ id: "t1", status: "running", userInput: "First request still running", agentResponse: "", runnerExitCode: null }] as Array<Partial<SessionTurnRecord>>;
  for (const threadId of ["claude:source-thread", "codex-thread"]) {
    const fixture = forkStore({ threadId, turns: running, nativeLink: true });
    const service = new CollaborationService(fixture.store, "http://unused", () => []);
    await assert.rejects(service.fork("main", { requestId: "a0", task: "Go", origin: "agent", spawnTurnId: "elsewhere" }), /spawning turn/);
    const member = await service.fork("main", { requestId: "a1", task: "Review the parser", model: "claude-opus-5-5", origin: "agent", spawnTurnId: "t1" });
    assert.equal(member.sourceTurnId, null);
    assert.equal(member.spawnTurnId, "t1", "the timeline shows the worker under the turn that delegated it");
    assert.equal(member.fork, null);
    assert.deepEqual(fixture.nativeLookups, [], "no boundary means no native fork lookup");
    assert.equal(fixture.group().messages[0].reason, "Main agent delegated Concurrent work");
    assert.equal(fixture.group().messages[0].text, "Review the parser");
    const context = await service.runnerContext(member.sessionId, "worker-turn");
    assert.doesNotMatch(context?.recovery?.handoff ?? "", /First request still running/, "main's running turn is never inherited");
  }
});

test("Managed Concurrent resolves the worker's effort and preserves explicit settings and retry receipts", async () => {
  const running = { id: "managed", status: "running", requestMetadata: { managedMode: true } } as const;
  const fixture = forkStore({ threadId: "codex-thread", turns: [running] });
  const service = new CollaborationService(fixture.store, "http://unused", () => []);
  const input = { task: "Investigate the unresolved boundary bug", origin: "agent", spawnTurnId: running.id, model: "gpt-6.1-terra" };
  const automatic = { ...input, requestId: "deep", workloadKind: "deep_reasoning" };
  const worker = await service.fork("main", automatic);
  assert.equal(worker.effort, "max");
  assert.equal((await service.fork("main", automatic)).sessionId, worker.sessionId);
  await assert.rejects(service.fork("main", { ...automatic, workloadKind: "mechanical" }), /already belongs/);
  assert.equal((await service.fork("main", { ...input, requestId: "ordinary" })).effort, "xhigh");
  assert.equal((await service.fork("main", { ...automatic, requestId: "explicit", modelReasoningEffort: "medium" })).effort, "medium");
});

function waitFixture() {
  const turns: Record<string, Array<Partial<SessionTurnRecord>>> = {
    main: [{ id: "main-turn", status: "running", sessionId: "main" }],
    c1: [{ id: "c1-turn", status: "done", agentResponse: "Parser reviewed", runnerExitCode: 0 }],
    c2: [{ id: "c2-turn", status: "running" }]
  };
  const group = { id: "group", workspaceId: "ws", mainSessionId: "main", revision: 0, lease: null, results: [], messages: [],
    members: ["main", "c1", "c2"].map(localId => ({ localId, sessionId: localId, model: "gpt-6-sol", observed: {}, stopped: false }))
  } as unknown as CollaborationGroup;
  const store = {
    listCollaborationGroups: async () => [group],
    listSessionTurns: async (id: string) => turns[id] ?? [],
    listSessionTurnLiveItems: async () => [],
    getSessionTurn: async (id: string) => Object.values(turns).flat().find(turn => turn.id === id) ?? null,
    inspectSession: async () => ({ fileChanges: [] }),
    changeCollaboration: async (_id: string, _initial: unknown, change: (value: CollaborationGroup) => unknown) => change(group)
  } as unknown as SessionStore;
  const service = new CollaborationService(store, "http://unused", () => []);
  const collect = () => (service as unknown as { collect(group: CollaborationGroup): Promise<void> }).collect(group);
  return { group, turns, service, collect };
}

test("concurrent_wait claims undelivered results for main's turn and reports settled workers", async () => {
  const { group, turns, service, collect } = waitFixture();
  await collect();
  const pending = group.messages.find(m => m.to === "main" && m.kind === "result")!;
  assert.equal(pending.state, "pending");
  const first = await service.wait("main", { turnId: "main-turn" });
  assert.deepEqual(first.results.map(result => [result.localId, result.summary]), [["c1", "Parser reviewed"]]);
  assert.deepEqual(first.members.map(member => [member.localId, member.settled]), [["c1", true], ["c2", false]]);
  assert.equal(pending.state, "delivered", "claimed results are not steered again");
  assert.equal(pending.targetTurnId, "main-turn");
  assert.equal(group.mainWait?.turnId, "main-turn");
  assert.deepEqual((await service.wait("main", { turnId: "main-turn" })).results, [], "a result is returned once");
  turns.c2 = [{ id: "c2-turn", status: "done", agentResponse: "Tests added", runnerExitCode: 0 }];
  await collect();
  const last = await service.wait("main", { turnId: "main-turn", localIds: ["c2"] });
  assert.deepEqual(last.results.map(result => result.localId), ["c2"]);
  assert.deepEqual(last.members.map(member => [member.localId, member.settled]), [["c2", true]]);
  await service.endWait("main", { turnId: "main-turn" });
  assert.equal(group.mainWait, null);
});

test("concurrent_wait is main-only, needs main's running turn and known workers", async () => {
  const { service } = waitFixture();
  await assert.rejects(service.wait("c1", { turnId: "c1-turn" }), /Only the main session/);
  await assert.rejects(service.wait("main", { turnId: "c1-turn" }), /running turn/);
  await assert.rejects(service.wait("main", { turnId: "main-turn", localIds: ["main"] }), /Unknown worker main/);
  await assert.rejects(service.wait("main", { turnId: "main-turn", localIds: ["c9"] }), /Unknown worker c9/);
});

test("results to main stay pending while its wait hold is live, then steer as usual", async () => {
  const { group, service, collect } = waitFixture();
  await collect();
  const internal = service as unknown as { collect: (group: CollaborationGroup) => Promise<void>; deliver: (group: CollaborationGroup, message: CollaborationGroup["messages"][number]) => Promise<void> };
  const delivered: string[] = [];
  internal.collect = async () => {};
  internal.deliver = async (_group, message) => { delivered.push(message.to); message.state = "delivered"; };
  group.mainWait = { turnId: "main-turn", until: Date.now() + 60_000 };
  await service.pulse();
  assert.deepEqual(delivered, []);
  group.mainWait = { turnId: "main-turn", until: Date.now() - 1 };
  await service.pulse();
  assert.deepEqual(delivered, ["main"], "an expired hold from a crashed CLI no longer blocks delivery");
});

test("a running or foreign source turn is rejected with a clear reason", async () => {
  const fixture = forkStore({ threadId: "claude:source-thread", turns: sourceTurns });
  const service = new CollaborationService(fixture.store, "http://unused", () => []);
  await assert.rejects(service.fork("main", { requestId: "r5", task: "Go", turnId: "t3" }), /completed source turn.*running turn/);
  await assert.rejects(service.fork("main", { requestId: "r6", task: "Go", turnId: "elsewhere" }), /does not belong/);
  assert.equal(fixture.group().members.length, 1, "rejections create no worker");
});

for (const resolution of ["completed", "cancelled"] as const) {
  test(`collect revisits a waiting checkpoint after its dependency is ${resolution}`, async () => {
    const group = {
      id: "group", mainSessionId: "main", results: [],
      members: ["main", "c1", "c2"].map(localId => ({ localId, sessionId: localId, observed: {}, stopped: false })),
      messages: [
        { id: "dependency", from: "c1", to: "main", sourceTurnId: "c1-turn", wait: true, completed: false, state: "delivered" },
        { id: "baseline", from: "c2", to: "c1", targetTurnId: "c1-turn", wait: true, completed: false, state: "delivered", depth: 0 }
      ]
    } as unknown as CollaborationGroup;
    const store = {
      listSessionTurns: async (id: string) => id === "c1" ? [
        { id: "c1-turn", status: "done", agentResponse: "Baseline finished", runnerExitCode: 0 }
      ] as SessionTurnRecord[] : [],
      changeCollaboration: async (_id: string, _revision: unknown, change: (value: CollaborationGroup) => unknown) => change(group),
      inspectSession: async () => ({ fileChanges: [] }),
    } as unknown as SessionStore;
    const service = new CollaborationService(store, "http://unused", () => []);
    const collect = () => (service as unknown as { collect(group: CollaborationGroup): Promise<void> }).collect(structuredClone(group));
    await collect();
    assert.equal(group.results.length, 0);
    assert.ok(group.members[1].observed["c1-turn"], "checkpoint was already fingerprinted");
    assert.equal(group.messages[1].completed, false);
    if (resolution === "completed") group.messages[0].completed = true;
    else group.messages[0].state = "cancelled";
    await collect();
    assert.equal(group.results.length, 1);
    assert.equal(group.results[0].summary, "Baseline finished");
    assert.equal(group.messages[1].completed, true, "C2 no longer waits on C1");
    assert.ok(group.messages.some(m => m.kind === "result" && m.to === "c2"));
    const count = group.messages.length;
    await collect();
    assert.equal(group.results.length, 1);
    assert.equal(group.messages.length, count, "repeated collection does not resend results");
  });
}

test("an actor coordination group neither makes a steered session a Concurrent worker nor hides its real group", async () => {
  const member = (localId: string, sessionId: string) => ({ localId, sessionId, stopped: false, fork: null, observed: {} });
  const coordination = { id: "actor_tree_abc", workspaceId: "ws", mainSessionId: "steerer", messages: [], results: [],
    members: [member("main", "steerer"), member("actor-task", "actor-task")] } as unknown as CollaborationGroup;
  const concurrent = { id: "collab_abc", workspaceId: "ws", mainSessionId: "actor-task", messages: [], results: [],
    members: [member("main", "actor-task"), member("c1", "worker")] } as unknown as CollaborationGroup;
  let groups = [coordination];
  const store = { listCollaborationGroups: async () => groups,
    listSessionTurns: async () => [{ id: "turn", status: "done" }], listSessionTurnLiveItems: async () => []
  } as unknown as SessionStore;
  const service = new CollaborationService(store, "http://unused", () => []);
  assert.equal(await service.view("actor-task"), null);
  await service.assertAcceptsPrompt("actor-task");
  assert.equal(await service.runnerContext("actor-task", "turn"), null);
  assert.equal((await service.view("actor-task", coordination.id))?.id, coordination.id, "steering still reaches it by ID");
  groups = [coordination, concurrent];
  assert.equal((await service.view("actor-task"))?.id, concurrent.id);
});

test("fork accepts cross-runtime AGY models, normalizes aliases, and guides on unknown models", async () => {
  const fixture = forkStore({ threadId: "agy:source-thread", turns: sourceTurns });
  const service = new CollaborationService(fixture.store, "http://unused", () => []);
  const neon = await service.fork("main", { requestId: "agy-neon", task: "Design UI", model: "gemini-4-neon-high", origin: "agent", spawnTurnId: "t3" });
  assert.equal(neon.model, "gemini-4-neon");
  assert.equal(neon.fork, null);
  const opus = await service.fork("main", { requestId: "claude-opus", task: "Design UI", model: "opus", origin: "agent", spawnTurnId: "t3" });
  assert.equal(opus.model, "claude-opus-5-5");
  assert.equal(opus.fork, null);
  const astra = await service.fork("main", { requestId: "codex-astra", task: "Design UI", model: "gpt-6.2-astra", origin: "agent", spawnTurnId: "t3" });
  assert.equal(astra.model, "gpt-6.2-astra");
  assert.equal(astra.fork, null);
  await assert.rejects(
    service.fork("main", { requestId: "bad-model", task: "Design UI", model: "unknown-model-x" }),
    /Unsupported Concurrent model "unknown-model-x".*help concurrent_spawn/
  );
});
