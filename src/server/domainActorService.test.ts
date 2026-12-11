import assert from "node:assert/strict";
import test from "node:test";
import { actorPublishableConclusions, actorRoomForChat, actorRoundChatKey, emptyActorRoom, type ActorRoom, type ActorRound, type CreateDomainActor, type SubmitActorRequest } from "../domainActors";
import { actorAllowedModels, CURRENT_CODEX_TIER_MODELS, MODEL_CATALOG } from "../modelCatalog";
import { DomainActorStore, ActorMemoryConflict, type ActorPersistence } from "./domainActorStore";
import { DomainActorService, acceptedRoleChange, rejectedMemoryField, type DomainActorDependencies, type ActorTaskStart } from "./domainActorService";
import { createDecisionPolicy, type DecisionAudit } from "./decision/policy";
import { durableDecision } from "./decision/service";
import { fakeBackend } from "./decision/fake";
import { llmBackend } from "./decision/llm";
import type { DecisionRequest, DecisionResult } from "./decision/types";
import type { RingEvent } from "./eventRingLog";
import type { DiscussionJobs } from "./discussionJobs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveActorAttachments } from "./domainActorAttachments";
import { actorModelHooks } from "./domainActorRunner";
import { actorRoundtableMessage } from "./actorRoundtables";
import { actorExecutionMessage, actorFollowupTurnId } from "./domainActorContext";
import { actorNativeAgentName, actorNativeSignals, actorSplitHostContext } from "./actorNativeAgents";
import { actorSummary } from "./domainActorSummary";
import { resolveActorTaskBinding } from "./domainActorProject";
import type { SessionStore } from "./sessionStore";
import { SessionSummarizer } from "./sessionSummarizer";

test("actor attachments reach responders and tasks, survive retries, and reject changed bytes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "actor-files-"));
  const seen: ActorRound[] = [];
  try {
    const h = harness({ saveAttachments: (ws, id, files) => saveActorAttachments(directory, ws, id, files),
      respond: async ({ round }) => { seen.push(round); assert.equal(readFileSync(round.attachments![0].path!, "utf8"), "attached requirements");
        return { text: "Implement it", claim: true, preparedPrompt: "Use the attached requirements" }; } });
    await h.create("a"); await h.create("b");
    for (const namedActorIds of [["a"], ["a", "b"]]) {
      const input = { ...request, requestId: `files-${namedActorIds.length}`, userPrompt: "", namedActorIds,
        attachments: [{ id: "file", name: "requirements.txt", type: "text/plain", size: 21, dataUrl: `data:text/plain;base64,${Buffer.from("attached requirements").toString("base64")}` }] };
      const round = await h.service.submit(input);
      assert.equal(round.attachments?.[0].dataUrl, undefined);
      assert.equal(readFileSync(h.starts.at(-1)!.attachments![0].path!, "utf8"), "attached requirements");
      const starts = h.starts.length;
      await h.service.submit(input);
      await h.service.submit({ ...input, attachments: round.attachments });
      assert.equal(h.starts.length, starts, "raw and saved-file retries do not dispatch twice");
      await assert.rejects(h.service.submit({ ...input, attachments: [{ ...input.attachments[0], dataUrl: "data:text/plain;base64,Y2hhbmdlZA==" }] }), /different input/);
    }
    assert.equal(seen.length, 3);
    await assert.rejects(h.service.submit({ ...request, requestId: "bad-upload", attachments: [{ id: "bad", name: "bad.txt", type: "text/plain", size: 1, path: "/etc/passwd" }] }), /Invalid upload/);
    assert.equal((await h.service.getRoom("ws")).rounds.length, 2, "invalid files never create a message");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

const memory = { rolePrompt: "Build products", roleSummary: "Product", longTerm: "Promise", rolling: "Recent" };
const policy = { order: ["fake" as const], threshold: { fake: 0.5 } };
function harness(overrides: Partial<DomainActorDependencies> = {}) {
  const rooms = new Map<string, ActorRoom>();
  let captures = 0;
  const persistence: ActorPersistence = {
    getWorkspace: async id => id === "ws" || id === "other" ? { id } as Awaited<ReturnType<ActorPersistence["getWorkspace"]>> : null,
    getDomainActorRoom: async id => structuredClone(rooms.get(id) ?? emptyActorRoom(id)),
    changeDomainActorRoom: async (id, mutate, options) => {
      const room = structuredClone(rooms.get(id) ?? emptyActorRoom(id));
      const result = mutate(room, options?.actorLifecycleLock ? await persistence.getDomainActorRunningSessions(id) : undefined); room.revision++; rooms.set(id, room); return result;
    },
    captureActorCostBaseline: async () => { captures++; return { capturedAt: "2026-10-22T00:00:00Z", usage: [{ model: MODEL_CATALOG.luna.id, input_tokens: 10, model_context_window: 100_000 }] }; },
    getDomainActorRunningSessions: async id => deps.runningSessions ? deps.runningSessions(id) : [],
    getSessionTurn: async () => null
  };
  const store = new DomainActorStore(persistence);
  const starts: ActorTaskStart[] = [];
  const decisions: DecisionRequest[] = [];
  const saved = new Map<string, DecisionAudit>();
  const decision = (req: DecisionRequest): DecisionResult => {
    decisions.push(req);
    return { ok: true, backend: "fake", model: "fake", calibrated: false, latencyMs: 0,
      answers: Object.fromEntries(req.questions.map(q => [q.id, q.kind === "predicate" ? { kind: "predicate", probability: 0.8 }
        : { kind: "choice", choice: Object.keys(q.kind === "choice" ? q.options : {})[0], confidence: 0.9 }])) };
  };
  const deps: DomainActorDependencies = { policy: () => policy,
    decide: durableDecision(audit => createDecisionPolicy({ backends: [fakeBackend(decision)], policy: () => policy, audit }), {
      load: async key => saved.get(key) ?? null, save: async (key, entry) => { saved.set(key, saved.get(key) ?? entry); return saved.get(key)!; }, usage: async () => {} }),
    respond: async () => ({ text: "I can do this", claim: true, preparedPrompt: "Implement the requested change; preserve the existing contract and verify the result." }), maintain: async ({ actor }) => actor.memory,
    startTask: async input => { starts.push(input); return { sessionId: input.sessionId, turnId: input.turnId }; }, ...overrides };
  const service = new DomainActorService(store, deps);
  const create = (id: string, extra: Partial<CreateDomainActor> = {}) => service.createActor("ws", { id, name: id, model: MODEL_CATALOG.luna.id, memory, ...extra });
  return { service, store, rooms, starts, decisions, deps, create, captures: () => captures };
}
const request = { workspaceId: "ws", requestId: "request", userPrompt: "Implement this" };
test("actor roster reads provision one default per empty registered project in each workspace", async () => {
  const projects = [{ id: "backend", name: "Backend" }, { id: "frontend", name: "Frontend" }];
  const h = harness({ listProjects: async workspaceId => workspaceId === "ws" ? projects : [projects[0]] });
  await h.create("existing");
  await h.service.updateActor("ws", "existing", { projectIds: ["frontend"] });
  const existing = (await h.service.listActors("ws"))[0];

  const [first, concurrent] = await Promise.all([h.service.getProjectActorRoom("ws"), h.service.getProjectActorRoom("ws")]);
  assert.deepEqual(first.room.actors, concurrent.room.actors);
  assert.deepEqual(first.room.actors[0], existing);
  assert.equal(first.room.actors.length, 2);
  const defaultActor = first.room.actors[1];
  assert.equal(defaultActor.name, "Backend project actor");
  assert.equal(defaultActor.workspaceId, "ws");
  assert.equal(defaultActor.rootActorId, defaultActor.id);
  assert.deepEqual(defaultActor.projectIds, ["backend"]);
  assert.deepEqual(actorSummary(first.room, [], undefined, first.projects).groups?.map(group => group.actorIds),
    [[defaultActor.id], [existing.id], []]);
  assert.equal((await h.service.getProjectActorRoom("ws")).room.revision, first.room.revision);

  projects.push({ id: "new-project", name: "Backend" });
  const updated = (await h.service.getProjectActorRoom("ws")).room;
  assert.deepEqual(updated.actors.slice(0, 2), first.room.actors);
  assert.equal(updated.actors[2].name, "Backend project actor (2)");
  assert.deepEqual(updated.actors[2].projectIds, ["new-project"]);
  const other = (await h.service.getProjectActorRoom("other")).room;
  assert.equal(other.actors.length, 1);
  assert.equal(other.actors[0].name, defaultActor.name);
  assert.notEqual(other.actors[0].id, defaultActor.id);
  assert.equal(other.actors[0].workspaceId, "other");
});

test("an unavailable project registry leaves the actor roster readable", async () => {
  const h = harness({ listProjects: async () => { throw new Error("Project registry unavailable"); } });
  assert.deepEqual(await h.service.getProjectActorRoom("ws"), { room: await h.store.getRoom("ws"), projects: null });
});

test("a Composer mention resolves a fix in its review session without importing actor-chat instructions", async () => {
  const priorActorRequest = "Change the actor registry settings";
  const composerMessage = "@Nobara fix";
  const targetSessionId = "review-session";
  const reviewFinding = "Fix failure evidence on PR #26";
  const h = harness({ listProjects: async () => [{ id: "review-project", name: "Review" }] });
  await h.create("nobara");
  await h.service.updateActor("ws", "nobara", { projectIds: ["review-project"] });
  const priorActorRound = await h.service.submit({ ...request, userPrompt: priorActorRequest, namedActorIds: ["nobara"] });
  await h.service.settled();
  const hooks = actorModelHooks({
    getDomainActorRoom: (workspaceId: string) => h.service.getRoom(workspaceId),
    inspectSession: async (input: unknown) => {
      assert.deepEqual(input, { sessionId: targetSessionId, workspaceId: "ws", status: "done", order: "desc", turnLimit: 4, maxTextChars: 2000 });
      return { session: { id: targetSessionId, workspaceId: "ws" }, turns: [
        { created: "2026-10-20T00:00:00Z", userInput: priorActorRequest, agentResponse: "Registry preview", requestMetadata: { promptOrigin: { kind: "inter-actor" } } },
        { created: "2026-10-19T00:00:00Z", userInput: "anything to fix?", agentResponse: reviewFinding },
        { created: "2999-10-19T00:00:00Z", userInput: "Future request", agentResponse: "Future reply" },
        { created: "2026-10-18T00:00:00Z", userInput: actorRoundtableMessage("Review PR #26", priorActorRequest),
          agentResponse: "Review summary", requestMetadata: { roundtable: true } }
      ] };
    }
  } as unknown as SessionStore, {
    runBackgroundJsonTask: async (_workspace: string, _task: string, prompt: string) => {
      const context = JSON.parse(prompt.slice(prompt.indexOf('\n\n{"userPrompt"') + 2));
      assert.deepEqual(context.composerSessionExcerpt, [
        { userMessage: "Review PR #26", assistantReply: "Review summary" },
        { userMessage: "anything to fix?", assistantReply: reviewFinding }
      ]);
      assert.ok(!prompt.includes(priorActorRequest));
      assert.ok(!prompt.includes("Future request"));
      return JSON.stringify({ intent: "work", inRole: true, claim: true, claimKind: "full",
        text: reviewFinding, preparedPrompt: reviewFinding, contextRoundIds: [priorActorRound.id] });
    }
  } as unknown as SessionSummarizer, "http://localhost");
  h.deps.respond = hooks.respond;
  const mentionRound = await h.service.submit({ ...request, requestId: "composer-mention", userPrompt: composerMessage, namedActorIds: ["nobara"],
    sessionTarget: { sessionId: targetSessionId, projectId: "review-project", model: MODEL_CATALOG.luna.id } });
  await h.service.settled();
  const start = h.starts.at(-1)!;
  assert.equal(start.workItem.roundId, mentionRound.id);
  assert.equal(start.sessionId, targetSessionId);
  assert.equal(start.executor.id, "nobara");
  assert.equal(start.workItem.sessionScope, "turn");
  assert.deepEqual(start.workItem.canonicalUserMessages, [composerMessage]);
  assert.equal(start.workItem.preparedPrompt, reviewFinding);
  assert.equal(actorExecutionMessage(start.userPrompt, start.workItem),
    `Task brief (bounded by user authorization below):\n${reviewFinding}\n\nLatest user message (canonical authorization):\n${composerMessage}`);
});

test("a missing-task report dispatches only creation repair even when peers also claim the missing task's contents", async () => {
  const h = harness({ respond: async () => ({ text: "Noted", claim: false }) });
  await h.create("routing");
  await h.create("model-effort");
  const effortRequest = "我覺得actor 開task 普遍reasoning effort 俾太低";
  const prior = await h.service.submit({ ...request, userPrompt: effortRequest });
  const repair = "核對畫面連結同派工記錄，修正冇建立 task 嘅原因。";
  const staleWork = "Raise reasoning effort to xhigh";
  const hooks = actorModelHooks({ getDomainActorRoom: () => h.service.getRoom("ws") } as unknown as SessionStore, {
    runBackgroundJsonTask: async (_workspace: string, purpose: string, prompt: string, options: { lane: string }) => {
      const routing = options.lane.endsWith(":routing");
      if (purpose === "actor_claim_scope_review") {
        const evidence = JSON.parse(prompt.slice(prompt.lastIndexOf("\n\n") + 2));
        assert.equal(evidence.currentRequest, "無建立task");
        assert.equal(evidence.selectedHistory[0].userPrompt, effortRequest);
        return JSON.stringify({ disposition: routing ? "narrow" : "unrelated", requiredRoundIds: [],
          scope: routing ? repair : "呢個係開 task 嘅問題。" });
      }
      return JSON.stringify({ intent: "work", inRole: true, claim: true, claimKind: "full", text: staleWork,
        preparedPrompt: routing ? repair + staleWork : staleWork, title: staleWork, contextRoundIds: [prior.id] });
    }
  } as unknown as SessionSummarizer, "http://localhost");
  h.deps.respond = hooks.respond;
  const report = await h.service.submit({ ...request, requestId: "missing-task", userPrompt: "無建立task" });
  await h.service.settled();
  assert.equal(report.ownerActorId, "routing");
  assert.equal(report.replies.find(reply => reply.actorId === "model-effort")?.status, "opinion");
  assert.equal(h.starts.length, 1);
  const [start] = h.starts;
  assert.equal(start.workItem.preparedPrompt, repair);
  assert.deepEqual(start.workItem.canonicalUserMessages, ["無建立task"]);
  assert.deepEqual(start.advisories.map(advice => advice.text), [repair]);
  assert.ok(!JSON.stringify(start.workItem).includes(staleWork));
});

test("deleting workers archives their full identity, reserves IDs and preserves task and discussion history", async () => {
  const h = harness(); await h.create("a"); await h.create("child", { parentActorId: "a" });
  await assert.rejects(h.service.deleteActor("ws", "a"), /sub-workers first/);
  const round = await h.service.submit({ ...request, namedActorIds: ["child"] });
  await h.service.settled();
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; });
  const before = await h.service.getRoom("ws");
  assert.deepEqual(await h.service.deleteActor("ws", "child"), { deletedActorId: "child" });
  const after = await h.service.getRoom("ws");
  assert.deepEqual(after.workItems, before.workItems); assert.deepEqual(after.rounds, before.rounds);
  assert.deepEqual(after.events, before.events);
  const archived = after.deletedActors![0]; const { deletedAt, ...snapshot } = archived;
  assert.ok(Number.isFinite(Date.parse(deletedAt)));
  assert.deepEqual(snapshot, before.actors.find(actor => actor.id === "child"));
  await assert.rejects(h.create("child"), /already exists/);
  await h.create("new-child", { name: "child", parentActorId: "a" });
  await assert.rejects(h.service.retryReply("ws", round.id, "child"), /not found/);
  await assert.rejects(h.service.submit({ ...request, requestId: "deleted", namedActorIds: ["child"] }), /not found/);
  assert.equal(await h.service.recoverMemory("ws"), 0);
  await h.service.deleteActor("ws", "new-child"); await h.service.deleteActor("ws", "a");
  assert.equal((await h.service.listActors("ws")).length, 0);
  await assert.rejects(h.service.deleteActor("ws", "a"), /not found/);
  await assert.rejects(h.service.deleteActor("missing", "a"), /workspace not found/);
  await assert.rejects(h.service.deleteActor("other", "a"), /not found/);
});

test("actor chat opens the task the user insisted on without owner Decision; group chat still rejects an out-of-role claim", async () => {
  const insisted = { intent: "work" as const, inRole: false, text: "你堅持要我做，我開 task。", claim: true, model: MODEL_CATALOG.luna.id, preparedPrompt: "Do the requested change and verify it." };
  const h = harness({ respond: async () => insisted }); await h.create("a");
  await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.service.settled();
  const direct = (await h.service.getRoom("ws")).rounds[0];
  assert.equal(direct.replies[0].status, "claimed"); assert.equal(direct.replies[0].claimKind, "full");
  assert.equal(direct.status, "awaiting_pickup"); assert.equal(h.starts.length, 1);
  assert.deepEqual(h.decisions.map(item => item.purpose), [], "actor chat opens its task without owner, coverage or model Decision");
  assert.equal(direct.routingDecisions.owner, undefined); assert.equal(direct.routingDecisions.coverage, undefined);

  const partial = harness({ respond: async () => ({ ...insisted, inRole: true, claimKind: "partial" as const, claimScope: "API only" }) }); await partial.create("a");
  await partial.service.submit({ ...request, namedActorIds: ["a"] });
  await partial.service.settled();
  const partialReply = (await partial.service.getRoom("ws")).rounds[0].replies[0];
  assert.equal(partialReply.claimKind, "full", "actor chat never carries a partial claim"); assert.equal(partialReply.claimScope, undefined);
  assert.equal(partial.starts[0].workItem.preparedPrompt, insisted.preparedPrompt);

  const group = harness({ respond: async () => insisted }); await group.create("a"); await group.create("b");
  await group.service.submit({ ...request, namedActorIds: ["a", "b"] });
  await group.service.settled();
  assert.ok((await group.service.getRoom("ws")).rounds[0].replies.every(reply => reply.status === "error"));
  assert.equal(group.starts.length, 0);
});

test("worker deletion refuses unfinished work including failed and needs-user tasks and live completed follow-ups", async () => {
  const h = harness(); await h.create("a"); await h.service.submit({ ...request, namedActorIds: ["a"] });
  for (const status of ["claimed", "assigned", "started", "failed", "needs_user"] as const) {
    await h.store.change("ws", room => { room.workItems[0].status = status; });
    await assert.rejects(h.service.deleteActor("ws", "a"), /unfinished work/);
  }
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; });
  h.deps.runningSessions = async () => [{ actorId: "a", sessionId: "followup", turnId: "live", workItemId: (h.rooms.get("ws")!).workItems[0].id, status: "running" }];
  await assert.rejects(h.service.deleteActor("ws", "a"), /running task or follow-up/);
  h.deps.runningSessions = async () => [];
  await h.service.deleteActor("ws", "a");
});

test("worker deletion checks current transactional state for discussions, pending operations and active blockers", async () => {
  const h = harness(); await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; });
  const base = structuredClone(h.rooms.get("ws")!);
  const cases: Array<(room: ActorRoom) => void> = [
    room => { room.rounds[0].status = "responding"; },
    room => { room.rounds[0].status = "awaiting_pickup"; room.workItems[0].executorActorId = "b"; room.workItems[0].ownerActorId = "b"; room.workItems[0].status = "claimed"; },
    room => { room.workItems[0].dispatchLease = { owner: "inflight", until: Date.now() + 60_000 }; },
    room => { room.workItems[0].assignmentRequests.push({ requestId: "assign", executorActorId: "b", model: MODEL_CATALOG.luna.id, status: "pending" }); },
    room => { room.workItems[0].parallelRequests = [{ requestId: "parallel", sourceActorId: "b", sourceSessionId: "session", tasks: [{ executorActorId: "a", task: "work" }], sourceSnapshot: room.actors[1], executorSnapshots: [room.actors[0]], userMessages: [], status: "pending", workItemIds: [], lease: null }]; },
    room => { room.taskUpdates = [{ requestId: "update", workItemId: room.workItems[0].id, workItem: structuredClone(room.workItems[0]), userPrompt: "next", namedActorIds: [], status: "pending", lease: null }]; },
    room => { room.workItems[0].completionReviews = [{ id: "review", workItemId: room.workItems[0].id, actorId: "a", ownerActorId: "a", roundId: room.rounds[0].id, taskSessionId: "session", taskTurnId: "turn", executionRevision: 0, status: "pending", issues: [], created: new Date().toISOString(), lease: { owner: "live", until: Date.now() + 60_000 } }]; },
    room => { room.blockers = [{ id: "blocker", workspaceId: "ws", workItemId: room.workItems[0].id, roundId: room.rounds[0].id, taskSessionId: "session", ownerActorId: "a", executorActorId: "a", kind: "other", source: "agent", dedupeKey: "blocker", description: "wait", selfClearing: true, status: "open", created: new Date().toISOString(), updated: new Date().toISOString(), proposals: [], history: [] }]; }
  ];
  for (const mutate of cases) {
    h.rooms.set("ws", structuredClone(base)); await h.store.change("ws", mutate);
    await assert.rejects(h.service.deleteActor("ws", "a"), error => error instanceof Error && error.constructor.name === "ActorDeletionConflict");
    assert.equal(h.rooms.get("ws")!.deletedActors, undefined);
  }
  h.rooms.set("ws", structuredClone(base));
  // Simulate an operation arriving after the service read but before its transactional delete.
  h.deps.runningSessions = async () => { await h.store.change("ws", room => { room.workItems[0].status = "failed"; }); return []; };
  await assert.rejects(h.service.deleteActor("ws", "a"), /unfinished work/);
});

test("deleted worker events are skipped by startup memory recovery and frozen reply retries cannot revive them", async () => {
  let maintains = 0;
  const h = harness({ respond: async () => { throw new Error("reply failed"); }, maintain: async ({ actor }) => { maintains++; return actor.memory; } });
  await h.create("a"); await h.create("b");
  const round = await h.service.submit({ ...request, namedActorIds: ["a", "b"] }); await h.service.settled();
  await h.service.deleteActor("ws", "a");
  await h.store.change("ws", room => { room.events.push({ id: "old-event", workspaceId: "ws", actorIds: ["a"], roundId: round.id, type: "sh.completed", summary: "historical", created: "2020-01-01T00:00:00Z" }); });
  const count = maintains;
  assert.equal(await h.service.recoverMemory("ws"), 0); assert.equal(maintains, count);
  await assert.rejects(h.service.retryReply("ws", round.id, "b"), /deleted worker/);
  assert.equal(h.starts.length, 0);
});
test("a Decision dispatch records the owner and round as the inter-actor origin of the task's first prompt", async () => {
  const h = harness(); await h.create("a");
  const round = await h.service.submit(request);
  assert.equal(h.starts.length, 1);
  const origin = h.starts[0].promptOrigin;
  assert.equal(origin?.kind, "inter-actor"); assert.equal(origin?.trigger, "decision-dispatch");
  assert.equal(origin?.sourceActorId, h.starts[0].workItem.executorActorId); assert.equal(origin?.sourceActorName, "a");
  assert.equal(origin?.sourceRoundId, round.id); assert.equal(origin?.sourceSessionId, undefined);
});

test("chat Stop persists across service instances, aborts only the targeted reply and discards late claims", async () => {
  const signals = new Map<string, AbortSignal>();
  const finish = new Map<string, (value: { text: string; claim: boolean; preparedPrompt?: string }) => void>();
  const h = harness({ respond: ({ actor, round, signal }) => new Promise(resolve => {
    const key = `${round.requestId}:${actor.id}`; signals.set(key, signal); finish.set(key, resolve);
  }) });
  await h.create("a"); await h.create("b");
  const first = h.service.submit({ ...request, namedActorIds: ["a", "b"] });
  const second = h.service.submit({ ...request, requestId: "another", namedActorIds: ["a"] });
  while (signals.size < 3) await new Promise(resolve => setTimeout(resolve, 5));
  const room = await h.store.getRoom("ws");
  const id = room.rounds.find(round => round.requestId === "request")!.id;
  // The API instance is separate from the worker holding the AbortSignal.
  const api = new DomainActorService(h.store, h.deps);
  assert.equal((await api.stopReply("ws", id, "a")).status, "stopped");
  assert.equal((await api.stopReply("ws", id, "a")).status, "stopped");
  await assert.rejects(api.stopReply("other", id, "a"), /not found/);
  await assert.rejects(api.stopReply("ws", id, "absent"), /not found/);
  while (!signals.get("request:a")!.aborted) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(signals.get("request:b")!.aborted, false);
  assert.equal(signals.get("another:a")!.aborted, false);
  finish.get("request:a")!({ text: "Late claim", claim: true, preparedPrompt: "Must never run" });
  finish.get("request:b")!({ text: "Other actor continues", claim: false });
  finish.get("another:a")!({ text: "Other round continues", claim: false });
  const [one, two] = await Promise.all([first, second]);
  assert.equal(one.replies.find(reply => reply.actorId === "a")!.status, "stopped");
  assert.equal(one.replies.find(reply => reply.actorId === "b")!.text, "Other actor continues");
  assert.equal(two.replies[0].text, "Other round continues");
  assert.equal(h.starts.length, 0);
  assert.equal((await api.stopReply("ws", two.id, "a")).status, "opinion", "completion wins if saved first");
});

test("request Stop ends the whole round before any reply or task is saved", async () => {
  const signals: AbortSignal[] = [];
  const finish: Array<(value: { text: string; claim: boolean; preparedPrompt?: string }) => void> = [];
  const h = harness({ respond: ({ signal }) => new Promise(resolve => { signals.push(signal); finish.push(resolve); }) });
  await h.create("a"); await h.create("b");
  const api = new DomainActorService(h.store, h.deps);
  assert.equal(await api.stopRequest("ws", "request"), null, "an unsaved request is reported, not failed");
  const pending = h.service.submit({ ...request, namedActorIds: ["a", "b"] });
  while (signals.length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  const stopped = await api.stopRequest("ws", "request");
  assert.ok(stopped?.stoppedAt);
  assert.equal(stopped.status, "no_claims");
  assert.equal((await api.stopRequest("ws", "request"))?.stoppedAt, stopped.stoppedAt, "repeating Stop is safe");
  while (!signals.every(signal => signal.aborted)) await new Promise(resolve => setTimeout(resolve, 5));
  for (const resolve of finish) resolve({ text: "Late claim", claim: true, preparedPrompt: "Must never run" });
  const round = await pending;
  assert.equal(round.status, "no_claims");
  assert.deepEqual(round.replies, []);
  assert.equal(h.starts.length, 0);
  assert.equal((await h.store.getRoom("ws")).workItems.length, 0);
});

test("chat reply Retry reruns only the failed speaker, keeps history, guards duplicates and can retry again", async () => {
  const calls: string[] = [];
  const outcomes: Array<"fail" | "opinion" | "claim"> = ["fail", "fail", "claim"];
  let hold: Promise<void> | undefined;
  const h = harness({ respond: async ({ actor }) => {
    calls.push(actor.id);
    if (actor.id === "b") return { text: "B opinion", claim: false };
    await hold;
    const outcome = outcomes.shift();
    if (outcome === "fail") throw new Error("Claude API error (authentication_failed): OAuth session expired");
    return outcome === "claim" ? { text: "A takes it", claim: true, preparedPrompt: "Implement the requested change." } : { text: "A opinion", claim: false };
  } });
  await h.create("a"); await h.create("b");
  const round = await h.service.submit({ ...request, namedActorIds: ["a", "b"] });
  assert.equal(round.status, "no_claims");
  assert.match(round.replies.find(reply => reply.actorId === "a")!.error!, /Stakeholder response failed: .*OAuth/);
  await assert.rejects(h.service.retryReply("ws", round.id, "b"), /Only a failed/, "successful replies are not retried");
  await assert.rejects(h.service.retryReply("ws", round.id, "absent"), /not found/);

  // A concurrent second click is rejected while the first retry is running.
  let release!: () => void;
  hold = new Promise(resolve => { release = resolve; });
  const first = h.service.retryReply("ws", round.id, "a");
  while ((await h.store.getRoom("ws")).rounds[0].status !== "responding") await new Promise(resolve => setTimeout(resolve, 5));
  await assert.rejects(h.service.retryReply("ws", round.id, "a"), /still responding/);
  release();
  const failedAgain = await first;
  hold = undefined;
  assert.equal(failedAgain.status, "no_claims");
  assert.equal(failedAgain.replies.find(reply => reply.actorId === "a")!.status, "error", "a new failure is saved");
  assert.equal(failedAgain.retriedReplies?.length, 1);
  assert.equal(failedAgain.replies.find(reply => reply.actorId === "b")!.text, "B opinion");

  const succeeded = await h.service.retryReply("ws", round.id, "a");
  assert.deepEqual(calls.filter(id => id === "b"), ["b"], "other actors never answer again");
  assert.equal(succeeded.replies.find(reply => reply.actorId === "a")!.status, "claimed");
  assert.equal(succeeded.retriedReplies?.length, 2, "failed attempts stay in history");
  assert.equal(succeeded.status, "awaiting_pickup");
  assert.equal(h.starts.length, 1);
  await assert.rejects(h.service.retryReply("ws", round.id, "a"), /Only a failed/);
});

test("reply Retry uses each newly selected gear through the model runner and preserves other replies and chats", async () => {
  const calls: Array<{ model?: string; effort?: string; fastMode?: boolean }> = [];
  let fail = true;
  const hooks = actorModelHooks({ getDomainActorRoom: async () => null } as unknown as SessionStore, {
    runBackgroundJsonTask: async (_workspace: string, _task: string, _prompt: string, options: { model?: string; effort?: string; fastMode?: boolean }) => {
      calls.push({ model: options.model, effort: options.effort, ...(options.fastMode === undefined ? {} : { fastMode: options.fastMode }) });
      if (fail) throw new Error("provider unavailable");
      return JSON.stringify({ text: "I can do it", claim: true, preparedPrompt: "Implement it", model: options.model });
    }
  } as unknown as SessionSummarizer, "http://localhost");
  const h = harness({ respond: input => input.actor.id === "b" ? Promise.resolve({ text: "B opinion", claim: false }) : hooks.respond(input) });
  const original = { model: MODEL_CATALOG.claudeSonnet.id, effort: "medium" };
  const second = { model: MODEL_CATALOG.sol61.id, effort: "high", fastMode: true };
  const latest = { model: MODEL_CATALOG.luna.id, effort: "low", fastMode: false };
  await h.create("a", { model: original.model, allowedModels: [original.model, second.model, latest.model] });
  await h.create("b");
  const round = await h.service.submit({ ...request, requestId: "gear-retry", chatProjectId: null, namedActorIds: ["a", "b"], responseProfile: original });
  const other = await h.service.submit({ ...request, requestId: "other-chat", chatProjectId: null, namedActorIds: ["b"], responseProfile: original });
  // A distinct project chat remains untouched, even with the same speaker.
  await h.store.change("ws", room => { room.rounds.find(item => item.id === other.id)!.chatProjectId = "other-project"; });
  const otherBefore = structuredClone((await h.store.getRoom("ws")).rounds.find(item => item.id === other.id));
  const failedAgain = await h.service.retryReply("ws", round.id, "a", second);
  assert.equal(failedAgain.replies.find(reply => reply.actorId === "a")!.status, "error");
  assert.deepEqual(failedAgain.replyResponseProfiles, { a: second });
  await assert.rejects(h.service.retryReply("ws", round.id, "a", { model: "unknown", effort: "high" }), /Invalid actor response gear/);
  await assert.rejects(h.service.retryReply("ws", round.id, "a", { model: second.model, effort: "invalid" }), /Invalid actor response gear/);
  fail = false;
  const retried = await h.service.retryReply("ws", round.id, "a", latest);
  assert.deepEqual(calls, [original, second, latest]);
  assert.deepEqual(retried.responseProfile, original, "the original request gear is history");
  assert.deepEqual(retried.replyResponseProfiles, { a: latest });
  assert.deepEqual(retried.replies.find(reply => reply.actorId === "b"), round.replies.find(reply => reply.actorId === "b"));
  assert.deepEqual((await h.store.getRoom("ws")).rounds.find(item => item.id === other.id), otherBefore);
  assert.equal(h.starts[0].workItem.model, latest.model, "execution model checks use the retried speaker's provider");
  assert.equal(h.starts[0].workItem.executionEffort, "medium", "a retry's Low reply gear does not replace the configured task effort for mechanical work");
  assert.equal((await h.store.getRoom("ws")).actors.find(actor => actor.id === "a")!.model, original.model);
});

test("an interrupted chat reply Retry restores a retryable failed reply", async () => {
  const h = harness({ respond: async () => { throw new Error("boom"); } });
  await h.create("a");
  const round = await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.store.change("ws", room => {
    const saved = room.rounds[0];
    // Simulates a retry whose worker died after the reservation.
    saved.retriedReplies = [{ ...saved.replies[0], retriedAt: "2026-10-24T00:00:00Z" }];
    saved.replies = []; saved.status = "responding"; saved.lease = { owner: "dead", until: 0 };
  });
  const retried = await h.service.retryReply("ws", round.id, "a");
  assert.equal(retried.status, "no_claims");
  assert.match(retried.replies[0].error!, /Stakeholder response failed: boom/);
  assert.match(retried.retriedReplies![1].error!, /retry was interrupted/, "the interruption is kept in history");
});

test("chat reply Retry is refused once the round reserved work", async () => {
  const h = harness({ respond: async ({ actor }) => {
    if (actor.id === "b") throw new Error("boom");
    return { text: "A takes it", claim: true, preparedPrompt: "Implement the requested change." };
  } });
  await h.create("a"); await h.create("b");
  const round = await h.service.submit({ ...request, namedActorIds: ["a", "b"] });
  assert.equal(round.replies.find(reply => reply.actorId === "b")!.status, "error");
  await assert.rejects(h.service.retryReply("ws", round.id, "b"), /already reserved or started work/);
  assert.equal((await h.store.getRoom("ws")).rounds[0].replies.find(reply => reply.actorId === "b")!.status, "error", "the failed reply is kept");
});

test("chat Stop skips a speaker still waiting in a sequential response profile", async () => {
  let release!: () => void;
  const started: string[] = [];
  const h = harness({ respond: async ({ actor }) => { started.push(actor.id); await new Promise<void>(resolve => { release = resolve; }); return { text: "Done", claim: false }; } });
  await h.create("a"); await h.create("b");
  const pending = h.service.submit({ ...request, namedActorIds: ["a", "b"], responseProfile: { model: MODEL_CATALOG.luna.id, effort: "medium" } });
  while (!release) await new Promise(resolve => setTimeout(resolve, 5));
  const id = (await h.store.getRoom("ws")).rounds[0].id;
  await h.service.stopReply("ws", id, "b"); release();
  const result = await pending;
  assert.deepEqual(started, ["a"]);
  assert.equal(result.replies.find(reply => reply.actorId === "b")!.status, "stopped");
});

test("group fast track queues same-context work before picking and keeps only three task user prompts", async () => {
  const h = harness(); await h.create("a");
  for (let i = 0; i < 4; i++) await h.service.submit({ ...request, requestId: `seed-${i}`, userPrompt: `Composer edit ${i}` });
  // Private prompts and assistant output must never reach this Decision.
  await h.service.submit({ ...request, requestId: "private", userPrompt: "PRIVATE SECRET", namedActorIds: ["a"] });
  const previous = h.starts[3].workItem;
  await h.store.change("ws", room => { room.workItems.find(work => work.id === previous.id)!.status = "started"; });
  const updates: Parameters<NonNullable<DomainActorDependencies["updateTask"]>>[0][] = [];
  h.deps.updateTask = async input => { updates.push(input); };
  h.deps.respond = async () => { throw new Error("Fast track must bypass SH replies"); };
  const decide = h.deps.decide;
  let fastCalls = 0;
  h.deps.decide = async req => {
    fastCalls++;
    assert.equal(req.purpose, "sh_pick"); assert.equal(req.questions[0].id, "fastTrack");
    assert.match(req.questions[0].instructions, /positive evidence of the same objective, relevant context and work continuity/);
    assert.match(req.questions[0].instructions, /same actor, project, visible history or running status alone is not/);
    assert.deepEqual(JSON.parse(req.state), { userPrompt: fastCalls === 1 ? "Also remove the adjacent Composer hint" : "One more Composer edit",
      recentTaskUserPrompts: ["Composer edit 1", "Composer edit 2", fastCalls === 1 ? "Composer edit 3" : "Also remove the adjacent Composer hint"] });
    const result = await decide(req);
    assert.ok(result.ok);
    return { ...result, answers: { fastTrack: { kind: "choice", choice: "continue", confidence: 0.99 } } };
  };
  const input = { ...request, requestId: "fast", userPrompt: "Also remove the adjacent Composer hint" };
  const round = await h.service.submit(input);
  assert.equal(round.status, "assigned"); assert.equal(round.workItemId, previous.id);
  assert.equal(updates.length, 1); assert.equal(updates[0].idleOnly, false);
  assert.equal(updates[0].promptOrigin?.kind, "inter-actor"); assert.equal(updates[0].promptOrigin?.trigger, "fast-track");
  assert.equal(updates[0].promptOrigin?.sourceActorId, previous.ownerActorId);
  assert.equal(updates[0].userPrompt, input.userPrompt); assert.equal(updates[0].workItem.taskSessionId, previous.taskSessionId);
  // The queued text stays verbatim; the developer note names the group chat source and bounded context.
  const note = updates[0].sourceNote ?? "";
  assert.match(note, new RegExp(`^\\[Threadex Actors room message\\] Source: Actors group chat \\(workspace ws; round ${round.id}\\)\\. Sender: the user\\.`));
  assert.match(note, /Recent Actors group chat messages before it/);
  assert.match(note, /- User: Composer edit 3/);
  assert.doesNotMatch(note, /Composer edit [12]|PRIVATE SECRET|Also remove the adjacent/, "only the matched task, even when another recent task used similar wording");
  assert.equal((await h.service.getRoom("ws")).rounds.find(item => item.id === round.id)!.continuation!.sourceNote, note, "the note is frozen for retries");
  await Promise.all([h.service.submit(input), h.service.submit(input)]);
  assert.equal(fastCalls, 1); assert.equal(updates.length, 1); assert.equal(h.starts.length, 5);
  assert.equal((await h.service.getRoom("ws")).workItems.find(work => work.id === previous.id)!.status, "started");
  const next = await h.service.submit({ ...input, requestId: "fast-again", userPrompt: "One more Composer edit" });
  assert.equal(next.workItemId, previous.id); assert.equal(fastCalls, 2); assert.equal(updates.length, 2);
});

test("fast track supports idle completed and failed tasks and preserves attachments for execution", async () => {
  for (const status of ["completed", "failed", "needs_user"] as const) {
    const h = harness(); await h.create("a"); const first = await h.service.submit(request);
    await h.store.change("ws", room => { room.workItems[0].status = status; });
    const attachment = { id: "file", name: "target.txt", type: "text/plain", size: 1, path: "/uploads/target.txt" };
    h.deps.saveAttachments = async () => [attachment];
    h.deps.updateTask = async input => { assert.deepEqual(input.attachments, [attachment]); assert.equal(input.idleOnly, false); };
    const decide = h.deps.decide;
    h.deps.decide = async req => {
      const result = await decide(req);
      return result.ok && req.questions[0].id === "fastTrack" ? { ...result, answers: { fastTrack: { kind: "choice", choice: "continue", confidence: 0.99 } } } : result;
    };
    const round = await h.service.submit({ ...request, requestId: "with-attachment", userPrompt: "Continue the same edit using this target", attachments: [attachment] });
    assert.equal(round.workItemId, first.workItemId); assert.equal(round.status, "assigned"); assert.equal(h.starts.length, 1);
  }
});

test("fast track failures, uncertain matches and unrelated requests fall back to normal picking", async () => {
  for (const choice of ["normal", "low-confidence", "invalid", "failed"]) {
    const h = harness(); await h.create("a"); await h.service.submit(request);
    h.deps.updateTask = async () => { assert.fail("unrelated work must not be queued"); };
    const decide = h.deps.decide;
    h.deps.decide = async req => {
      if (req.questions[0].id !== "fastTrack") return decide(req);
      if (choice === "failed") return { ok: false, attempts: [{ backend: "fake", reason: "timeout" }] };
      return { ok: true, backend: "fake", model: "fake", calibrated: false, latencyMs: 0,
        answers: { fastTrack: { kind: "choice", choice: choice === "low-confidence" ? "continue" : choice, confidence: choice === "low-confidence" ? 0.6 : 0.99 } } };
    };
    // Normal session selection independently rejects unrelated work too.
    const routing = h.deps.decide;
    h.deps.decide = async req => {
      const result = await routing(req);
      return result.ok && req.questions[0].id === "session" ? { ...result, answers: { session: { kind: "choice", choice: "new", confidence: 0.99 } } } : result;
    };
    const round = await h.service.submit({ ...request, requestId: `fallback-${choice}`, userPrompt: "Investigate a separate billing feature" });
    assert.equal(round.status, "awaiting_pickup"); assert.equal(h.starts.length, 2);
    assert.ok(h.decisions.some(req => req.purpose === "sh_pick" && req.questions[0].id !== "fastTrack"));
  }
});

test("project group chats pick only their own workers and bind tasks to their project", async () => {
  const selections: Array<SubmitActorRequest> = [];
  const h = harness({ listProjects: async () => [{ id: "p1", name: "One" }, { id: "p2", name: "Two" }],
    resolveTaskBinding: async input => { selections.push(input);
      return input.newSessionProjectId ? { workspaceId: "ws", cwd: `/${input.newSessionProjectId}`, projectId: input.newSessionProjectId, source: "explicit" }
        : { workspaceId: "ws", cwd: "/ws", source: "workspace" }; } });
  await h.create("a"); await h.create("b"); await h.create("c"); await h.create("a-sub", { parentActorId: "a" });
  await h.service.updateActor("ws", "a", { projectIds: ["p1"] });
  await h.service.updateActor("ws", "b", { projectIds: ["p2", "p2"] });
  assert.deepEqual((await h.service.getRoom("ws")).actors.find(actor => actor.id === "b")!.projectIds, ["p2"]);
  await assert.rejects(h.service.updateActor("ws", "c", { projectIds: ["missing"] }), /not registered/);
  await assert.rejects(h.service.updateActor("ws", "a-sub", { projectIds: ["p1"] }), /root actor's projects/);
  const one = await h.service.submit({ ...request, requestId: "p1", chatProjectId: "p1" });
  assert.equal(one.chatProjectId, "p1");
  assert.deepEqual(one.candidateSnapshots.map(snapshot => snapshot.actorId), ["a"]);
  assert.equal(one.ownerActorId, "a");
  assert.equal(selections.at(-1)!.newSessionProjectId, "p1"); assert.equal(one.taskBinding?.cwd, "/p1");
  const unassigned = await h.service.submit({ ...request, requestId: "unassigned", chatProjectId: null });
  assert.deepEqual(unassigned.candidateSnapshots.map(snapshot => snapshot.actorId), ["c"]);
  assert.equal(unassigned.chatProjectId, null);
  const two = await h.service.submit({ ...request, requestId: "p2", chatProjectId: "p2" });
  assert.deepEqual(two.candidateSnapshots.map(snapshot => snapshot.actorId), ["b"]);
  assert.deepEqual(two.contextRoundIds, [], "another project's rounds are not context");
  assert.equal(two.previousOwnerId, undefined, "the previous owner is taken from this chat only");
  const pickedActors = h.decisions.filter(req => req.purpose === "sh_pick").map(req => req.questions.map(question => question.id).sort());
  assert.deepEqual(pickedActors, [["a"], ["c"], ["b"]], "each Decision picking pass sees only its chat's workers");
  await assert.rejects(h.service.submit({ ...request, requestId: "foreign", chatProjectId: "p1", namedActorIds: ["b", "a"] }), /belong to this group chat/);
  await assert.rejects(h.service.submit({ ...request, requestId: "other-project", chatProjectId: "p1", newSessionProjectId: "p2" }), /its own project/);
  await assert.rejects(h.service.submit({ ...request, requestId: "unknown", chatProjectId: "p9" }), /not registered/);
  await assert.rejects(h.service.submit({ ...request, requestId: "p1", chatProjectId: "p2" }), /different input/, "a request ID cannot move between chats");
  const direct = await h.service.submit({ ...request, requestId: "direct", namedActorIds: ["b"], chatProjectId: "p1" });
  assert.equal(direct.chatProjectId, undefined, "individual chats are not group chats");
  await h.service.updateActor("ws", "a", { projectIds: [] });
  assert.equal((await h.service.getRoom("ws")).actors.find(actor => actor.id === "a")!.projectIds, undefined);
});

test("a legacy round shown in a project chat is retried as saved, without rebinding its project", async () => {
  const h = harness({ listProjects: async () => [{ id: "dev", name: "dev" }],
    resolveTaskBinding: async () => ({ workspaceId: "ws", cwd: "/dev", projectId: "dev", source: "message" }) });
  await h.create("a");
  const legacy = await h.service.submit({ ...request, requestId: "legacy", userPrompt: "fix dev" });
  await h.store.change("ws", room => { delete room.rounds[0].chatProjectId; });
  const retried = await h.service.submit({ ...request, requestId: "legacy", userPrompt: "fix dev", chatProjectId: "dev" });
  assert.equal(retried.id, legacy.id); assert.equal(retried.chatProjectId, undefined);
  assert.equal(h.starts.length, 1, "the retry never dispatches twice");
  await assert.rejects(h.service.submit({ ...request, requestId: "legacy", userPrompt: "fix dev", chatProjectId: null }), /different input/);
});

test("single-actor requests retain the source project for new task binding", async () => {
  const projects = [{ id: "dev", name: "dev", roots: ["/work"] }, { id: "hub", name: "fairshot-hub", roots: ["/work/fairshot-hub"] }];
  const h = harness({ listProjects: async () => projects, resolveTaskBinding: async input => resolveActorTaskBinding(
    { id: "ws", cwd: "/workspace" }, projects, input, path => path === "/work/fairshot-hub-backend") });
  await h.create("a");
  const prompt = "Add HMS signup_domain in fairshot-hub-backend/HMS; use fairshot-hub BDD as background.";
  const input = { ...request, requestId: "source", namedActorIds: ["a"], chatProjectId: "dev", userPrompt: prompt };
  const round = await h.service.submit(input);
  assert.equal(round.chatProjectId, undefined);
  assert.equal(round.userPrompt, prompt);
  assert.deepEqual(round.taskSelection, { newSessionProjectId: "dev" });
  assert.deepEqual(round.taskBinding, { workspaceId: "ws", cwd: "/work", projectId: "dev", source: "explicit" });
  assert.equal((await h.service.submit(input)).id, round.id);
  assert.equal((await h.service.submit({ ...input, ...round.taskSelection, chatProjectId: actorRoundChatKey(round) })).id, round.id);
  assert.equal(h.starts.length, 1);
  await assert.rejects(h.service.submit({ ...input, requestId: "conflict", newSessionProjectId: "hub" }), /its own project/);
  await assert.rejects(h.service.submit({ ...input, requestId: "unknown", chatProjectId: "missing" }), /not registered/);
  const beforeAmbiguous = await h.service.getRoom("ws");
  await assert.rejects(h.service.submit({ ...input, requestId: "ambiguous", chatProjectId: undefined }), /multiple project roots/);
  const afterAmbiguous = await h.service.getRoom("ws");
  assert.equal(afterAmbiguous.rounds.length, beforeAmbiguous.rounds.length);
  assert.equal(afterAmbiguous.workItems.length, beforeAmbiguous.workItems.length);
  const updates: string[] = [];
  h.deps.updateTask = async ({ workItem }) => { updates.push(workItem.id); };
  await h.service.submit({ ...request, requestId: "reference-other-chat", taskReference: round.workItemId!, chatProjectId: "hub" });
  assert.deepEqual(updates, [round.workItemId]);
  assert.deepEqual((await h.service.getRoom("ws")).rounds.find(saved => saved.id === round.id)?.taskBinding, round.taskBinding);
  assert.equal(h.starts.length, 1);
  const inferred = await h.service.submit({ ...input, requestId: "inferred", chatProjectId: undefined, userPrompt: "fix fairshot-hub" });
  assert.equal(inferred.taskBinding?.projectId, "hub"); assert.equal(inferred.taskBinding?.source, "message");
  const fallback = await h.service.submit({ ...input, requestId: "fallback", chatProjectId: undefined, userPrompt: "fix this" });
  assert.equal(fallback.taskBinding?.source, "workspace");
  const explicit = await h.service.submit({ ...input, requestId: "explicit", chatProjectId: undefined, newSessionProjectId: "dev" });
  assert.equal(explicit.taskBinding?.projectId, "dev");
  const duplicateProjects = [...projects, { id: "duplicate", name: "duplicate", roots: ["/work"] }];
  h.deps.resolveTaskBinding = async selection => resolveActorTaskBinding({ id: "ws", cwd: "/workspace" }, duplicateProjects, selection, () => false);
  const duplicate = await h.service.submit({ ...input, requestId: "duplicate", userPrompt: "read /work/file and fairshot-hub for background" });
  assert.equal(duplicate.taskBinding?.projectId, "dev"); assert.equal(duplicate.taskBinding?.source, "explicit");
});

test("legacy individual retries retain their saved task selection and binding", async () => {
  const h = harness({ listProjects: async () => [{ id: "dev", name: "dev" }],
    resolveTaskBinding: async () => ({ workspaceId: "ws", cwd: "/old", projectId: "old", source: "message" }) });
  await h.create("a");
  const input = { ...request, requestId: "legacy-individual", namedActorIds: ["a"] };
  const original = await h.service.submit(input);
  const retried = await h.service.submit({ ...input, chatProjectId: "dev" });
  assert.equal(retried.id, original.id); assert.deepEqual(retried.taskBinding, original.taskBinding);
  assert.deepEqual(retried.taskSelection, original.taskSelection); assert.equal(h.starts.length, 1);
});

test("fast track never continues a task whose session was archived", async () => {
  const h = harness(); await h.create("a"); await h.service.submit(request);
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; room.archivedSessionIds = [room.workItems[0].taskSessionId]; });
  h.deps.updateTask = async () => { assert.fail("an archived task session must not be continued"); };
  const decide = h.deps.decide;
  let fastCalls = 0;
  h.deps.decide = async req => {
    if (req.questions[0].id === "fastTrack") fastCalls++;
    return decide(req);
  };
  const round = await h.service.submit({ ...request, requestId: "after-archive", userPrompt: "Continue the same edit" });
  assert.equal(fastCalls, 0);
  assert.notEqual(round.status, "routing_failed", round.error ?? undefined);
});

test("fast track never continues a task from another project's chat", async () => {
  const h = harness({ listProjects: async () => [{ id: "p1", name: "One" }, { id: "p2", name: "Two" }] });
  await h.create("a"); await h.service.updateActor("ws", "a", { projectIds: ["p1", "p2"] });
  await h.service.submit({ ...request, requestId: "first", chatProjectId: "p1" });
  h.deps.updateTask = async () => { assert.fail("a task of another project chat must not be continued"); };
  const decide = h.deps.decide;
  let fastCalls = 0;
  h.deps.decide = async req => {
    if (req.questions[0].id === "fastTrack") fastCalls++;
    const result = await decide(req);
    return result.ok && req.questions[0].id === "session" ? { ...result, answers: { session: { kind: "choice", choice: "new", confidence: 0.99 } } } : result;
  };
  await h.service.submit({ ...request, requestId: "second", userPrompt: "Continue the same edit", chatProjectId: "p2" });
  assert.equal(fastCalls, 0);
  await h.service.submit({ ...request, requestId: "third", userPrompt: "Continue the same edit", chatProjectId: "p1" });
  assert.equal(fastCalls, 1, "the same chat still reaches the fast-track Decision");
});

test("fast track requires a direct, recent, high-confidence follow-up", async () => {
  for (const scenario of ["intervening-group-round", "stale", "below-threshold"] as const) {
    const h = harness(); await h.create("a"); await h.service.submit(request);
    await h.store.change("ws", room => {
      const first = room.rounds[0];
      if (scenario === "stale") first.created = new Date(Date.now() - 31 * 60_000).toISOString();
      // A group discussion round without its own task sits between the task and the new message.
      if (scenario === "intervening-group-round") room.rounds.push({ ...structuredClone(first), id: "discussion", workItemId: null, workItemIds: undefined });
    });
    h.deps.updateTask = async () => { assert.fail(`${scenario} must not be queued onto the previous task`); };
    let fastCalls = 0;
    const decide = h.deps.decide;
    h.deps.decide = async req => {
      if (req.questions[0].id !== "fastTrack") return decide(req);
      fastCalls++;
      return { ok: true, backend: "fake", model: "fake", calibrated: false, latencyMs: 0,
        answers: { fastTrack: { kind: "choice", choice: "continue", confidence: 0.85 } } };
    };
    const routing = h.deps.decide;
    h.deps.decide = async req => {
      const result = await routing(req);
      return result.ok && req.questions[0].id === "session" ? { ...result, answers: { session: { kind: "choice", choice: "new", confidence: 0.99 } } } : result;
    };
    const round = await h.service.submit({ ...request, requestId: `tight-${scenario}`, userPrompt: "Continue the same Composer edit" });
    assert.equal(round.status, "awaiting_pickup", scenario);
    assert.equal(fastCalls, scenario === "below-threshold" ? 1 : 0, `${scenario}: deterministic gates skip the fast-track decision`);
  }
});

test("picking after a declined fast track sees the direct previous request and returns to its claimants", async () => {
  for (const scenario of ["continuation", "unrelated", "stale"] as const) {
    const h = harness({ respond: async ({ actor }) => actor.id === "c" ? { text: "Not mine", claim: false }
      : { text: "I can do this", claim: true, preparedPrompt: "Implement the requested change." } });
    await h.create("a"); await h.create("b"); await h.create("c");
    await h.service.submit({ ...request, userPrompt: "Fix waiting for limit reset" });
    if (scenario === "stale") await h.store.change("ws", room => { room.rounds[0].created = new Date(Date.now() - 31 * 60_000).toISOString(); });
    h.deps.updateTask = async () => { assert.fail(`${scenario} must not be queued onto the previous task`); };
    const decide = h.deps.decide;
    h.deps.decide = async req => {
      const result = await decide(req);
      if (!result.ok || req.purpose !== "sh_pick") return result;
      if (req.questions[0].id === "fastTrack") return { ...result, answers: { fastTrack: { kind: "choice", choice: "normal", confidence: 0.99 } } };
      const follow = scenario === "continuation" ? 0.95 : 0.05;
      return { ...result, answers: Object.fromEntries(req.questions.map(q => [q.id, { kind: "predicate", probability: q.id === "c" ? 0.98 : q.id.includes(":") ? follow : 0.01 }])) };
    };
    const round = await h.service.submit({ ...request, requestId: `follow-${scenario}`, userPrompt: "If the account is switched, clear it too" });
    const pick = h.decisions.filter(req => req.purpose === "sh_pick" && req.questions[0].id !== "fastTrack").at(-1)!;
    const state = JSON.parse(pick.state);
    if (scenario === "stale") {
      assert.equal(state.recentRequests, undefined, "a long gap gives picking no prior-task context");
      assert.deepEqual(round.stakeholderIds, ["c"]);
      continue;
    }
    assert.deepEqual(state.recentRequests, [{ userPrompt: "Fix waiting for limit reset", claimantIds: ["a", "b"] }]);
    assert.deepEqual(round.stakeholderIds, scenario === "continuation" ? ["a", "b", "c"] : ["c"], scenario);
    assert.deepEqual(round.selection?.continuation, scenario === "continuation" ? { probability: 0.95, actorIds: ["a", "b"] } : undefined);
  }
});

test("a correction after an unclaimed group request gives picking that request as context without fast track", async () => {
  const h = harness({ respond: async () => ({ text: "Not mine", claim: false }) });
  await h.create("a"); await h.create("b");
  const unclaimed = await h.service.submit({ ...request, userPrompt: "implement the role CD config update in ABC patch" });
  assert.equal(unclaimed.status, "no_claims");
  h.deps.updateTask = async () => { assert.fail("an unclaimed request has no task to queue onto"); };
  await h.service.submit({ ...request, requestId: "correction", userPrompt: "no, it's a CD task" });
  assert.equal(h.decisions.filter(req => req.questions[0].id === "fastTrack").length, 0);
  const pick = h.decisions.filter(req => req.purpose === "sh_pick").at(-1)!;
  assert.deepEqual(JSON.parse(pick.state).recentRequests, [{ userPrompt: "implement the role CD config update in ABC patch", claimantIds: [] }]);
});

test("normal session selection admits similar follow-ups without explicit context selection", async () => {
  const deliveries: string[] = [];
  const h = harness({ updateTask: async input => { deliveries.push(input.workItem.id); } }); await h.create("a");
  const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; });
  const round = await h.service.submit({ ...request, requestId: "same-context", userPrompt: "Remove another Composer hint", namedActorIds: ["a"] });
  assert.equal(round.workItemId, first.workItemId); assert.deepEqual(deliveries, [first.workItemId]);
  assert.equal(h.starts.length, 1);
});

test("uncertain fast-track delivery retries the same reference without new work or picking", async () => {
  const h = harness(); await h.create("a"); const first = await h.service.submit(request);
  let calls = 0;
  h.deps.updateTask = async () => { if (++calls === 1) throw new Error("Receipt lost"); };
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    const result = await decide(req);
    return result.ok && req.questions[0].id === "fastTrack" ? { ...result, answers: { fastTrack: { kind: "choice", choice: "continue", confidence: 0.99 } } } : result;
  };
  const input = { ...request, requestId: "lost-fast-receipt", userPrompt: "Continue the same Composer change" };
  assert.match((await h.service.submit(input)).error!, /Receipt lost/);
  await h.store.change("ws", room => { room.actors[0].allowedModelTiers = ["codex-astra"]; });
  const round = await h.service.submit(input);
  assert.equal(round.workItemId, first.workItemId); assert.equal(round.status, "assigned"); assert.equal(calls, 2); assert.equal(h.starts.length, 1);
});

test("workflow Decision is persisted with assigned scope and survives retries without changing permissions", async () => {
  for (const assessment of ["small_direct", "substantial_managed", "substantial_direct"] as const) {
    const h = harness(); await h.create("a"); await h.create("b");
    const decide = h.deps.decide;
    h.deps.decide = async req => {
      const result = await decide(req);
      if (!result.ok || req.purpose !== "model_select") return result;
      assert.ok(req.questions.some(question => question.id === "workflow"));
      const state = JSON.parse(req.state);
      assert.equal(state.userPrompt, "做");
      assert.equal(state.preparedPrompt, "Implement the requested change; preserve the existing contract and verify the result.");
      assert.equal(state.assignedScope, "Entire canonical request, including any scope beyond a partial claim");
      return { ...result, answers: { ...result.answers, workflow: { kind: "choice", choice: assessment, confidence: 0.99 } } };
    };
    const input = { ...request, userPrompt: "做", namedActorIds: ["a", "b"], approvalPolicy: "never" as const };
    const round = await h.service.submit(input);
    const work = h.starts[0].workItem;
    assert.equal(work.workflowAssessment, assessment);
    assert.deepEqual(round.replies[0].modelDecision?.ok && round.replies[0].modelDecision.answers.workflow,
      { kind: "choice", choice: assessment, confidence: 0.99 });
    assert.equal(h.starts[0].approvalPolicy, "never");
    assert.equal("managedMode" in work, false, "recommendations never become mode settings");
    assert.equal("managedMode" in h.starts[0], false);
    const calls = h.decisions.length;
    await h.service.submit(input);
    assert.equal(h.decisions.length, calls);
    assert.equal(h.starts.length, 1);
    assert.equal((await h.service.getRoom("ws")).workItems[0].workflowAssessment, assessment);
    await h.service.settled();
  }
});

test("actor project selection is frozen with the request and survives launch failure and restart", async () => {
  let resolutions = 0, fail = true;
  const binding = { workspaceId: "ws", projectId: "backend", cwd: "/work/backend", source: "explicit" as const };
  const seen: ActorTaskStart[] = [];
  const h = harness({ resolveTaskBinding: async () => { resolutions++; return binding; },
    startTask: async input => { seen.push(input); if (fail) throw new Error("queue unavailable"); return { sessionId: input.sessionId, turnId: input.turnId }; } });
  await h.create("a");
  const input = { ...request, namedActorIds: ["a"], newSessionProjectId: "backend", approvalPolicy: "never" as const };
  const round = await h.service.submit(input);
  assert.deepEqual(round.taskBinding, binding);
  assert.deepEqual(round.taskSelection, { newSessionProjectId: "backend" });
  fail = false;
  h.deps.resolveTaskBinding = async () => { throw new Error("project registry changed"); };
  const restarted = new DomainActorService(h.store, h.deps);
  await restarted.submit(input);
  assert.equal(resolutions, 1); assert.equal(seen.length, 2);
  assert.deepEqual(seen[1].taskBinding, binding); assert.equal(seen[1].approvalPolicy, "never");
  assert.equal(seen[0].sessionId, seen[1].sessionId);
  await assert.rejects(restarted.submit({ ...input, newSessionProjectId: "another" }), /different input/);
  await assert.rejects(restarted.submit({ ...input, newSessionCwd: "/work/another" }), /different input/);
});

test("worker uses the server queue snapshot and client-supplied binding cannot override resolution", async () => {
  const frozen = { workspaceId: "ws", cwd: "/at-submission", source: "workspace" as const };
  const h = harness({ resolveTaskBinding: async () => ({ workspaceId: "ws", cwd: "/current", source: "workspace" }) });
  await h.create("a");
  await h.service.submit({ ...request, namedActorIds: ["a"] }, frozen);
  assert.deepEqual(h.starts[0].taskBinding, frozen);
  const malicious = { ...request, requestId: "new", namedActorIds: ["a"], taskBinding: { ...frozen, cwd: "/arbitrary" } };
  await h.service.submit(malicious);
  assert.equal(h.starts[1].taskBinding?.cwd, "/current");
  await assert.rejects(h.service.submit({ ...request, requestId: "foreign" }, { ...frozen, workspaceId: "foreign" }), /another workspace/);
});

test("actor-default source survives saved round readback and queued replay without rebinding private history", async () => {
  const binding = { workspaceId: "ws", cwd: "/actor-project", projectId: "p1", source: "actor" as const };
  const h = harness({ resolveTaskBinding: async () => { throw new Error("registry changed after queueing"); } });
  await h.create("a");
  const input = { ...request, namedActorIds: ["a"] };
  await h.service.submit(input, JSON.parse(JSON.stringify(binding)));
  const restarted = new DomainActorService(h.store, h.deps);
  const saved = await restarted.submit(input);
  assert.deepEqual(saved.taskBinding, binding);
  assert.deepEqual(h.starts[0].taskBinding, binding);
  assert.equal(h.starts.length, 1, "a saved request does not dispatch or resolve again");
  const room = await restarted.getRoom("ws");
  assert.deepEqual(actorRoomForChat(room, "p1").rounds, [], "an individual actor default stays private");
  assert.deepEqual(actorRoomForChat(room, "unassigned").rounds, []);
  assert.deepEqual(room.rounds[0].taskBinding, binding, "normalization and chat projection preserve saved source");
});

test("selecting another project excludes an otherwise matching continuation and explicit updates cannot rebind tasks", async () => {
  let cwd = "/first";
  const h = harness({ resolveTaskBinding: async () => ({ workspaceId: "ws", cwd, source: "explicit" }),
    updateTask: async () => { throw new Error("Must not continue a different project"); } });
  await h.create("a");
  const first = await h.service.submit({ ...request, namedActorIds: ["a"], newSessionProjectId: "first" });
  h.deps.respond = async () => ({ text: "Work", claim: true, preparedPrompt: "Apply to the selected project", contextRoundIds: [first.id] });
  cwd = "/second";
  await h.service.submit({ ...request, requestId: "second", namedActorIds: ["a"], newSessionProjectId: "second" });
  assert.equal(h.starts.length, 2); assert.equal(h.starts[1].taskBinding?.cwd, "/second");
  await assert.rejects(h.service.submit({ ...request, requestId: "update", taskReference: first.workItemId!, newSessionProjectId: "second" }), /keeps its project/);
});

test("a matching continuation reuses task identity with the newly selected model and an idempotent reference update", async () => {
  const updates: Parameters<NonNullable<DomainActorDependencies["updateTask"]>>[0][] = [];
  const h = harness({ updateTask: async input => { updates.push(input); } });
  await h.create("a");
  const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; });
  h.deps.respond = async () => ({ text: "Continue UI", claim: true, preparedPrompt: "Restore the full composer", model: CURRENT_CODEX_TIER_MODELS.astra, contextRoundIds: [first.id] });
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    const result = await decide(req);
    return result.ok && req.questions[0].id === "model" ? { ...result, answers: { ...result.answers,
      model: { kind: "choice", choice: CURRENT_CODEX_TIER_MODELS.astra, confidence: 0.99 },
      workflow: { kind: "choice", choice: "substantial_managed", confidence: 0.99 } } } : result;
  };
  const input = { ...request, requestId: "continue", userPrompt: "Use Astra and restore the full composer", namedActorIds: ["a"] };
  const continued = await h.service.submit(input);
  assert.equal(continued.status, "assigned"); assert.equal(continued.workItemId, first.workItemId);
  assert.equal(updates.length, 1); assert.equal(updates[0].workItem.taskSessionId, h.starts[0].sessionId);
  assert.equal(updates[0].promptOrigin?.trigger, "task-update", "an idle routed continuation is a task-update, not a fast-track");
  assert.equal(updates[0].promptOrigin?.sourceActorId, "a");
  assert.equal(updates[0].workItem.model, CURRENT_CODEX_TIER_MODELS.astra); assert.equal(updates[0].idleOnly, false);
  assert.equal(updates[0].workflowGuidance, true, "a routed session reuse keeps its workflow guidance");
  assert.equal(updates[0].workItem.workflowDecisionSkipped, true);
  assert.match(updates[0].userPrompt, /Use Astra and restore the full composer/);
  assert.match(updates[0].userPrompt, /Restore the full composer/);
  assert.match(updates[0].sourceNote ?? "", /^\[Threadex Actors room message\] Source: Actors individual chat with \S/);
  assert.ok(updates[0].sourceNote!.includes(`- User: ${request.userPrompt}`), "individual chat cites its own earlier round");
  await h.service.submit(input);
  assert.equal(updates.length, 1); assert.equal(h.starts.length, 1);
  assert.equal((await h.service.getRoom("ws")).workItems.length, 1);
  assert.equal((await h.service.getRoom("ws")).workItems[0].workflowDecisionSkipped, true);
  assert.ok(continued.continuation?.decision.ok);
});

test("session selection keeps independent actor organization separate from idle or busy implementation work", async () => {
  for (const status of ["completed", "started"] as const) {
    const h = harness({ updateTask: async () => { assert.fail("unrelated work must not reuse"); } });
    await h.create("a");
    const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
    await h.store.change("ws", room => { room.workItems[0].status = status; });
    h.deps.respond = async () => ({ text: "Organize actors", claim: true, preparedPrompt: "Create actor responsibilities", contextRoundIds: [first.id] });
    const decide = h.deps.decide;
    h.deps.decide = async req => {
      const result = await decide(req);
      if (req.questions[0].id === "session") {
        assert.match(req.questions[0].instructions, /positive evidence.*same objective, relevant context and work continuity/);
        assert.match(req.questions[0].instructions, /same actor, project, visible history or running status alone is not/);
        assert.match(req.questions[0].instructions, /Actor organization or creating divisions of responsibility is an independent objective/);
      }
      return result.ok && req.questions[0].id === "session" ? { ...result, answers: { session: { kind: "choice", choice: "new", confidence: 0.99 } } } : result;
    };
    const round = await h.service.submit({ ...request, requestId: "independent", userPrompt: "Organize actors and their responsibilities", namedActorIds: ["a"] });
    assert.notEqual(round.workItemId, first.workItemId); assert.equal(h.starts.length, 2);
    assert.ok(round.continuation?.decision.ok); assert.equal(round.continuation?.workItem, undefined);
  }
});

test("low-confidence session reuse creates one separate task while explicit references still update their target", async () => {
  const updates: string[] = [];
  const h = harness({ updateTask: async input => { updates.push(input.workItem.id); } }); await h.create("a");
  const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    const result = await decide(req);
    return result.ok && req.questions[0].id === "session" ? { ...result, answers: { session: { kind: "choice", choice: first.workItemId!, confidence: 0.89 } } } : result;
  };
  const input = { ...request, requestId: "uncertain-session", userPrompt: "A potentially separate task", namedActorIds: ["a"] };
  const round = await h.service.submit(input);
  assert.notEqual(round.workItemId, first.workItemId); assert.equal(round.status, "awaiting_pickup");
  assert.equal(round.continuation?.workItem, undefined); assert.equal(h.starts.length, 2); assert.deepEqual(updates, []);
  await h.service.submit(input);
  assert.equal(h.starts.length, 2); assert.deepEqual(updates, []);
  const explicit = { ...request, requestId: "explicit-update", taskReference: first.workItemId!, userPrompt: "Continue this task" };
  await h.service.submit(explicit); await h.service.submit(explicit);
  assert.deepEqual(updates, [first.workItemId]); assert.equal(h.starts.length, 2);
});

test("a running matching session queues the continuation once without a duplicate launch", async () => {
  const updates: Parameters<NonNullable<DomainActorDependencies["updateTask"]>>[0][] = [];
  const h = harness({ updateTask: async input => { updates.push(input); return { queuedBehind: 2 }; } }); await h.create("a");
  const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.store.change("ws", room => { room.workItems[0].status = "started"; });
  h.deps.respond = async () => ({ text: "Continue", claim: true, preparedPrompt: "Continue existing work", contextRoundIds: [first.id] });
  const input = { ...request, requestId: "running-update", namedActorIds: ["a"] };
  const round = await h.service.submit(input);
  assert.equal(round.status, "assigned"); assert.equal(round.error, null); assert.equal(round.workItemId, first.workItemId);
  assert.equal(round.continuation?.delivered, true); assert.equal(round.continuation?.queuedBehind, 2);
  assert.equal(updates.length, 1); assert.equal(updates[0].idleOnly, false, "running work queues instead of requiring idle");
  assert.equal(updates[0].promptOrigin?.trigger, "task-update");
  assert.equal((await h.service.getRoom("ws")).workItems[0].status, "started", "queueing never alters the running task");
  // A retried or re-run submission is idempotent.
  assert.equal((await h.service.submit(input)).status, "assigned");
  assert.equal(h.starts.length, 1); assert.equal(updates.length, 1);
});

test("an undelivered earlier update on the same task does not block a new continuation", async () => {
  let calls = 0;
  const h = harness({ updateTask: async () => { if (++calls === 1) throw new Error("Receipt lost"); } }); await h.create("a");
  const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.store.change("ws", room => { room.workItems[0].status = "started"; });
  h.deps.respond = async () => ({ text: "Continue", claim: true, preparedPrompt: "Continue existing work", contextRoundIds: [first.id] });
  const failed = await h.service.submit({ ...request, requestId: "lost", namedActorIds: ["a"] });
  assert.equal(failed.status, "routing_failed"); assert.match(failed.error!, /Receipt lost/);
  const next = await h.service.submit({ ...request, requestId: "next", userPrompt: "Another edit", namedActorIds: ["a"] });
  assert.equal(next.status, "assigned"); assert.equal(next.workItemId, first.workItemId);
  assert.equal(h.starts.length, 1); assert.equal(calls, 2);
});

test("continuation candidates exclude foreign executors and invisible private context", async () => {
  const h = harness({ updateTask: async () => { assert.fail("wrong actor binding"); } });
  await h.create("a"); await h.create("b"); await h.create("sub", { parentActorId: "a" });
  const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; });
  h.deps.respond = async () => ({ text: "Do work", claim: true, preparedPrompt: "Implement it", contextRoundIds: [first.id] });
  await h.service.submit({ ...request, requestId: "foreign", namedActorIds: ["b"] });
  h.deps.respond = async () => ({ text: "Delegate", claim: true, preparedPrompt: "Implement it", executorActorId: "sub", contextRoundIds: [first.id] });
  await h.service.submit({ ...request, requestId: "different-binding", namedActorIds: ["a"] });
  assert.equal(h.starts.length, 3); assert.equal(h.decisions.filter(req => req.questions[0].id === "session").length, 0);
});

test("an archived task session is never a continuation candidate, so a valid claim starts a new task", async () => {
  const h = harness({ updateTask: async () => { assert.fail("an archived task session must not be continued"); } }); await h.create("a");
  const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; room.archivedSessionIds = [room.workItems[0].taskSessionId]; });
  h.deps.respond = async () => ({ text: "Continue", claim: true, preparedPrompt: "Continue existing work", contextRoundIds: [first.id] });
  const round = await h.service.submit({ ...request, requestId: "after-archive", namedActorIds: ["a"] });
  assert.notEqual(round.status, "routing_failed", round.error ?? undefined);
  assert.equal(round.continuation?.workItem, undefined);
  assert.equal(h.decisions.filter(req => req.questions[0].id === "session").length, 0);
  const room = await h.service.getRoom("ws");
  assert.equal(h.starts.length, 2); assert.equal(room.workItems.length, 2);
  assert.notEqual(room.workItems[1].taskSessionId, room.workItems[0].taskSessionId);
  await h.service.settled();
});

test("continuation permission changes and uncertain receipts never fall back to duplicate work", async () => {
  let calls = 0;
  const h = harness({ updateTask: async () => { if (++calls === 1) throw new Error("Receipt lost"); } }); await h.create("a");
  const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; });
  h.deps.respond = async () => ({ text: "Continue", claim: true, preparedPrompt: "Continue", contextRoundIds: [first.id] });
  const input = { ...request, requestId: "uncertain-continuation", namedActorIds: ["a"] };
  assert.equal((await h.service.submit(input)).status, "routing_failed");
  await h.store.change("ws", room => { room.actors[0].allowedModelTiers = ["codex-astra"]; });
  assert.match((await h.service.submit(input)).error!, /permissions changed/);
  assert.equal(calls, 1); assert.equal(h.starts.length, 1);
  await h.store.change("ws", room => { room.actors[0].allowedModelTiers = ["codex-astra", "codex-luna"]; });
  assert.equal((await h.service.submit(input)).status, "assigned");
  assert.equal(calls, 2); assert.equal(h.starts.length, 1);
});

test("failed, thrown or invalid session Decisions dispatch a valid claim to a new task session", async () => {
  for (const failure of ["timeout", "throw", "invalid"] as const) {
    const h = harness({ updateTask: async () => { assert.fail("no valid session decision"); } }); await h.create("a");
    const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
    await h.store.change("ws", room => { room.workItems[0].status = "completed"; });
    h.deps.respond = async () => ({ text: "Continue", claim: true, preparedPrompt: "Continue", contextRoundIds: [first.id] });
    const decide = h.deps.decide;
    h.deps.decide = async req => {
      if (req.questions[0].id !== "session") return decide(req);
      if (failure === "throw") throw new Error("Decision backend crashed");
      return failure === "invalid"
        ? { ok: true, backend: "fake", model: "fake", calibrated: false, latencyMs: 0, answers: { session: { kind: "choice", choice: "foreign-work", confidence: 1 } } }
        : { ok: false, attempts: [{ backend: "fake", reason: "timeout" }] };
    };
    const input = { ...request, requestId: "selection-failure", namedActorIds: ["a"] };
    const round = await h.service.submit(input);
    assert.notEqual(round.status, "routing_failed", round.error ?? undefined);
    assert.equal(round.continuation?.newSessionFallback, failure === "invalid" ? "invalid_choice" : "decision_failed", failure);
    assert.equal(round.continuation?.workItem, undefined);
    await h.service.submit(input);
    const room = await h.service.getRoom("ws");
    assert.equal(h.starts.length, 2, failure); assert.equal(room.workItems.length, 2);
    assert.notEqual(room.workItems[1].taskSessionId, room.workItems[0].taskSessionId);
    await h.service.settled();
  }
});

test("a task turn that ended without a delivered end event is reconciled from the saved turn once, after a grace period", async () => {
  let now = Date.parse("2026-10-22T23:00:00Z");
  const h = harness({ now: () => now });
  await h.create("a");
  await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  const work = (await h.service.getRoom("ws")).workItems[0];
  await h.service.observe(event("runner.runner.started", work.taskSessionId, work.taskTurnId));
  let status = "running";
  h.store.persistence.getSessionTurn = async id => ({ id, sessionId: work.taskSessionId, userInput: request.userPrompt,
    agentResponse: "Waiting for your choice", status, runnerExitCode: 0 }) as Awaited<ReturnType<ActorPersistence["getSessionTurn"]>>;
  assert.equal(await h.service.reconcileEndedTurns("ws"), 0, "a running turn is left alone");
  status = "done";
  assert.equal(await h.service.reconcileEndedTurns("ws", 60_000), 0, "a first sighting waits for a delivery still in flight");
  now += 60_000;
  assert.equal(await h.service.reconcileEndedTurns("ws", 60_000), 1);
  await h.service.settled();
  const current = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(current.status, "completed");
  assert.ok(current.completionReviews?.length, "the reconciled end is reviewed like a delivered result");
  assert.equal(await h.service.reconcileEndedTurns("ws"), 0, "an ended task is never replayed again");
});

test("completion review gates publication, links the executor, and deduplicates concurrent result deliveries", async () => {
  let release!: () => void, entered!: () => void, calls = 0;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const reviewing = new Promise<void>(resolve => { entered = resolve; });
  const h = harness({ reviewTask: async input => {
    calls++; assert.equal(input.workItem.executorActorId, "worker");
    assert.equal(input.userPrompt, "Implement this"); entered(); await pending;
    return { verdict: "passed", issues: [] };
  }, respond: async () => ({ text: "Delegate", claim: true, preparedPrompt: "Implement this", executorActorId: "worker" }) });
  await h.create("owner"); await h.create("worker", { parentActorId: "owner" });
  await h.service.submit({ ...request, namedActorIds: ["owner"] });
  const work = (await h.service.getRoom("ws")).workItems[0];
  h.store.persistence.getSessionTurn = async id => ({ id, sessionId: work.taskSessionId, userInput: request.userPrompt,
    agentResponse: "Implemented and verified", status: "done", runnerExitCode: 0 }) as Awaited<ReturnType<ActorPersistence["getSessionTurn"]>>;
  const completion = event("runner.result", work.taskSessionId, work.taskTurnId, "review-first");
  const first = h.service.observe(completion); await reviewing;
  let current = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(current.completionReviews![0].status, "pending");
  assert.deepEqual(actorPublishableConclusions(current), []);
  await new DomainActorService(h.store, h.deps).observe({ ...completion, eventId: "duplicate-other-id" });
  assert.equal(calls, 1); release(); await first; await h.service.settled();
  await h.service.observe(completion); await h.service.settled();
  current = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(current.completionReviews!.length, 1); assert.equal(calls, 1);
  const conclusion = actorPublishableConclusions(current)[0];
  assert.deepEqual({ actor: conclusion.actorId, work: conclusion.workItemId, session: conclusion.taskSessionId, turn: conclusion.taskTurnId,
    review: conclusion.reviewId, text: conclusion.text }, { actor: "worker", work: work.id, session: work.taskSessionId,
    turn: work.taskTurnId, review: current.completionReviews![0].id, text: "Implemented and verified" });
  await h.service.observe(event("runner.runner.started", work.taskSessionId, "follow-up", "new-turn", "2026-10-22T23:00:00Z"));
  assert.deepEqual(actorPublishableConclusions((await h.service.getRoom("ws")).workItems[0]), [], "a new turn suppresses the previous announcement");
  await h.service.observe(event("runner.result", work.taskSessionId, "follow-up", "new-result", "2026-10-22T23:01:00Z"));
  await h.service.settled();
  current = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(calls, 2); assert.equal(current.completionReviews!.length, 2);
  assert.equal(actorPublishableConclusions(current).length, 1);
  assert.equal(actorPublishableConclusions(current)[0].taskTurnId, "follow-up");
  assert.notEqual(actorPublishableConclusions(current)[0].id, conclusion.id);
});

test("interrupted persisted reviews become explicit errors and cannot release a conclusion", async () => {
  let now = Date.now();
  const h = harness({ now: () => now }); await h.create("a"); await h.service.submit(request);
  const work = (await h.service.getRoom("ws")).workItems[0];
  await h.store.change("ws", room => {
    room.workItems[0].completionReviews = [{ id: "interrupted", workItemId: work.id, actorId: "a", ownerActorId: "a",
      roundId: work.roundId, taskSessionId: work.taskSessionId, taskTurnId: work.taskTurnId, executionRevision: work.executionRevision,
      status: "pending", issues: [], created: new Date(now).toISOString(), lease: { owner: "dead-process", until: now + 1000 } }];
  });
  assert.equal((await h.service.getRoom("ws")).workItems[0].completionReviews![0].status, "pending");
  now += 1001;
  const current = (await new DomainActorService(h.store, h.deps).getRoom("ws")).workItems[0];
  assert.equal(current.completionReviews![0].status, "error");
  assert.match(current.completionReviews![0].error!, /interrupted/);
  assert.deepEqual(actorPublishableConclusions(current), []);
});

test("a passed review still publishes while its task has a pending user decision, which is a reminder only", async () => {
  let release!: () => void, entered!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const reviewing = new Promise<void>(resolve => { entered = resolve; });
  const h = harness({ reviewTask: async () => { entered(); await wait; return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.service.submit(request);
  const work = (await h.service.getRoom("ws")).workItems[0];
  h.store.persistence.getSessionTurn = async id => ({ id, sessionId: work.taskSessionId, userInput: request.userPrompt,
    agentResponse: "Reported done", status: "done", runnerExitCode: 0 }) as Awaited<ReturnType<ActorPersistence["getSessionTurn"]>>;
  await h.service.observe(event("runner.result", work.taskSessionId, work.taskTurnId, "review-before-choice")); await reviewing;
  const { blocker } = await h.service.reportBlocker({ workspaceId: "ws", sessionId: work.taskSessionId, actorId: "a", kind: "other", description: "User must choose retained version" });
  await h.service.updateBlocker({ workspaceId: "ws", blockerId: blocker.id, actorId: "a", action: "needs_user", text: "Both edits intentional", question: "Which version?",
    options: [{ label: "Local", description: "Keep local" }, { label: "Incoming", description: "Keep incoming" }] });
  release(); await h.service.settled();
  const current = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(current.status, "completed"); assert.equal(current.completionReviews![0].status, "passed");
  assert.equal(actorPublishableConclusions(current).length, 1);
});

test("review issues, invalid verdicts, helper failure and unavailable outcomes all fail closed", async () => {
  const cases: Array<{ reviewTask?: DomainActorDependencies["reviewTask"]; saved?: boolean; exit?: number; status: string }> = [
    { reviewTask: async () => ({ verdict: "issues_found", issues: ["Verification failed"] }), status: "issues_found" },
    { reviewTask: async () => ({ verdict: "passed", issues: ["Unresolved"] }), status: "error" },
    { reviewTask: async () => { throw new Error("Review unavailable"); }, status: "error" },
    { status: "error" }, { saved: false, status: "error" }, { exit: 1, status: "error" }
  ];
  for (const scenario of cases) {
    const h = harness({ reviewTask: scenario.reviewTask }); await h.create("a"); await h.service.submit(request);
    const work = (await h.service.getRoom("ws")).workItems[0];
    h.store.persistence.getSessionTurn = async id => scenario.saved === false ? null : ({ id, sessionId: work.taskSessionId,
      userInput: request.userPrompt, agentResponse: "Done", status: "done", runnerExitCode: scenario.exit ?? 0 }) as Awaited<ReturnType<ActorPersistence["getSessionTurn"]>>;
    await h.service.observe(event("runner.result", work.taskSessionId, work.taskTurnId)); await h.service.settled();
    const current = (await h.service.getRoom("ws")).workItems[0];
    assert.equal(current.completionReviews![0].status, scenario.status);
    assert.equal(current.completionReviews![0].conclusion, undefined);
    assert.deepEqual(actorPublishableConclusions(current), []);
  }
});

const unrelatedReply = { text: "This work is unrelated to my role", intent: "work" as const, inRole: false, claim: false };

test("all unrelated group replies repick with complete reports and frozen request context, once across concurrent retries", async () => {
  const h = harness();
  await h.create("a"); await h.create("b"); await h.create("c");
  const prior = await h.service.submit({ ...request, requestId: "context", namedActorIds: ["a", "c"] });
  const seen: ActorRound[] = [];
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  h.deps.respond = async ({ actor, round }) => {
    seen.push(round);
    if (actor.id !== "c") return unrelatedReply;
    entered(); await gate;
    return { text: "I own this", intent: "work", inRole: true, claim: true, preparedPrompt: "Implement with the original context", contextRoundIds: [prior.id] };
  };
  const input = { ...request, namedActorIds: ["a", "b"], approvalPolicy: "granular" as const,
    responseProfile: { model: MODEL_CATALOG.luna.id, effort: "high" } };
  const pending = h.service.submit(input);
  await waiting;
  const concurrent = await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(concurrent.status, "responding");
  release();
  const result = await pending;
  assert.equal(result.ownerActorId, "c"); assert.equal(result.status, "awaiting_pickup");
  assert.equal(result.pickingHistory?.length, 1);
  assert.deepEqual(result.replies.slice(0, 2).map(r => [r.intent, r.inRole, r.text]), [0, 1].map(() => ["work", false, unrelatedReply.text]));
  const picking = h.decisions.filter(d => d.audit.roundId === result.id && d.purpose === "sh_pick");
  assert.equal(picking.length, 1);
  assert.equal(picking[0].audit.workItemId, `${result.id}:picking:1`);
  assert.deepEqual(JSON.parse(picking[0].state).priorReports, result.replies.slice(0, 2));
  const repicked = seen.find(r => r.stakeholderIds.includes("c"))!;
  assert.equal(repicked.userPrompt, input.userPrompt); assert.deepEqual(repicked.responseProfile, input.responseProfile);
  assert.deepEqual(repicked.contextRoundIds, [prior.id]); assert.equal(repicked.approvalPolicy, "granular");
  assert.deepEqual(h.starts.at(-1)!.workItem.canonicalUserMessages, [prior.userPrompt, input.userPrompt]);
  const starts = h.starts.length;
  await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(h.starts.length, starts); assert.equal(seen.length, 3);
});

test("automatic picking advances past unrelated actors and stops explicitly when its frozen pool is exhausted", async () => {
  const h = harness({ respond: async () => unrelatedReply });
  for (let i = 0; i < 10; i++) await h.create(`actor-${i}`);
  const round = await h.service.submit(request);
  assert.equal(round.status, "routing_failed"); assert.match(round.error!, /All work remains unpicked/);
  assert.deepEqual(round.pickingHistory?.map(p => p.stakeholderIds.length), [8, 2]);
  assert.equal(round.replies.length, 10); assert.equal(h.starts.length, 0);
  const picks = h.decisions.filter(d => d.purpose === "sh_pick");
  assert.equal(picks.length, 2); assert.notDeepEqual(picks[0].audit, picks[1].audit);
  await h.service.submit(request); assert.equal(h.decisions.length, 2);
});

test("opinions, errors, timeouts and missing replies never count as explicit unrelated reports", async () => {
  for (const mode of ["opinion", "discussion", "error", "timeout"] as const) {
    const h = harness({ replyTimeoutMs: 50, respond: async ({ actor }) => {
      if (actor.id === "a") return unrelatedReply;
      if (mode === "error") throw new Error("provider failed");
      if (mode === "timeout") return new Promise(() => {});
      return { text: "Opinion", claim: false, ...(mode === "discussion" ? { intent: "discussion", inRole: false } : {}) };
    } });
    await h.create("a"); await h.create("b"); await h.create("c");
    const input = { ...request, namedActorIds: ["a", "b"] };
    const round = await h.service.submit(input);
    assert.equal(round.status, "no_claims", mode); assert.equal(round.pickingHistory, undefined, mode);
    assert.equal(h.decisions.length, 0); assert.equal(h.starts.length, 0);
    if (mode === "opinion") {
      await h.store.change("ws", room => {
        const current = room.rounds[0]; current.status = "responding";
        current.replies = current.replies.filter(r => r.actorId === "a");
        current.deadline = "2020-01-01T00:00:00Z"; current.lease = null;
      });
      const resumed = await new DomainActorService(h.store, h.deps).submit(input);
      assert.equal(resumed.replies[1].status, "timeout"); assert.equal(resumed.pickingHistory, undefined);
    }
  }
});

test("a related claimant retains normal routing and individual unrelated replies stay private", async () => {
  const h = harness({ respond: async ({ actor }) => actor.id === "a" ? unrelatedReply
    : { text: "Own all", intent: "work", inRole: true, claim: true, preparedPrompt: "Implement all requirements" } });
  await h.create("a"); await h.create("b"); await h.create("c");
  const group = await h.service.submit({ ...request, namedActorIds: ["a", "b"] });
  assert.equal(group.ownerActorId, "b"); assert.equal(group.pickingHistory, undefined);
  const individual = await h.service.submit({ ...request, requestId: "private", namedActorIds: ["a"] });
  assert.equal(individual.status, "no_claims"); assert.equal(individual.pickingHistory, undefined);
  assert.equal(h.starts.length, 1);
});

test("restart between picking passes reuses saved reports and selection identity without asking declined actors again", async () => {
  const seen: string[] = [];
  const h = harness({ respond: async ({ actor }) => {
    seen.push(actor.id);
    return actor.id === "c" ? { text: "Own it", claim: true, preparedPrompt: "Implement the request" } : unrelatedReply;
  } });
  await h.create("a"); await h.create("b"); await h.create("c");
  const decide = h.deps.decide;
  h.deps.decide = async () => { throw new Error("worker interrupted before picking"); };
  const input = { ...request, namedActorIds: ["a", "b"] };
  await assert.rejects(h.service.submit(input), /worker interrupted/);
  const saved = h.rooms.get("ws")!.rounds[0];
  assert.equal(saved.status, "queued"); assert.equal(saved.pickingHistory?.length, 1);
  assert.equal(saved.lease, null);
  h.deps.decide = decide;
  const resumed = await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(resumed.ownerActorId, "c"); assert.equal(resumed.pickingHistory?.length, 1);
  assert.deepEqual(seen.sort(), ["a", "b", "c"]);
  assert.equal(h.decisions.find(d => d.purpose === "sh_pick")!.audit.workItemId, `${saved.id}:picking:1`);
  assert.equal(h.starts.length, 1);
});

test("repicking failures stay unassigned and attachment identity survives the next pass", async () => {
  const directory = mkdtempSync(join(tmpdir(), "repick-files-"));
  try {
    const h = harness({ saveAttachments: (ws, id, files) => saveActorAttachments(directory, ws, id, files) });
    await h.create("a"); await h.create("b"); await h.create("c");
    const paths: string[] = [];
    h.deps.respond = async ({ actor, round }) => {
      paths.push(round.attachments![0].path!);
      return actor.id === "c" ? { text: "Own it", claim: true, preparedPrompt: "Use the file" } : unrelatedReply;
    };
    const input = { ...request, namedActorIds: ["a", "b"], attachments: [
      { id: "req", name: "requirements.txt", type: "text/plain", size: 3, dataUrl: "data:text/plain;base64,YWJj" }
    ] };
    const round = await h.service.submit(input);
    assert.equal(round.ownerActorId, "c"); assert.equal(new Set(paths).size, 1);
    assert.equal(h.starts[0].attachments![0].path, paths[0]);
    h.deps.decide = async () => ({ ok: false, attempts: [] });
    const failure = await h.service.submit({ ...input, requestId: "failed-picking" });
    assert.equal(failure.status, "routing_failed"); assert.equal(failure.ownerActorId, null);
    assert.equal(failure.replies.length, 2); assert.equal(failure.pickingHistory?.length, 1);
    assert.equal(h.starts.length, 1);
    await h.service.submit({ ...input, requestId: "failed-picking" });
    assert.equal(h.starts.length, 1);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("actor request approval policy is saved, dispatched and immutable on retry", async () => {
  for (const approvalPolicy of ["granular", "on-request", "untrusted", "never", undefined] as const) {
    const h = harness();
    await h.create("actor");
    const input = { ...request, approvalPolicy, namedActorIds: ["actor"] };
    const round = await h.service.submit(input);
    assert.equal(round.approvalPolicy, approvalPolicy);
    assert.equal(h.starts.length, 1);
    assert.equal(h.starts[0].approvalPolicy, approvalPolicy);
    await h.service.submit(input);
    assert.equal(h.starts.length, 1);
    await assert.rejects(h.service.submit({ ...input, approvalPolicy: approvalPolicy === "never" ? "on-request" : "never" }), /different input/);
  }
  const h = harness();
  await assert.rejects(h.service.submit({ ...request, approvalPolicy: "invalid" as "never" }), /Invalid actor approval policy/);
});

const partialReply = { text: "I can own a portion", claim: true, claimKind: "partial" as const, claimScope: "API only", preparedPrompt: "Implement the API only." };function partialPlan(uiDependsOn = ["api-work"]) {
  return {
    requirements: [
      { id: "api", messageIndex: 0, start: 0, end: 7, description: "Implement API" },
      { id: "ui", messageIndex: 0, start: 7, end: 15, description: "Implement UI and integration" }
    ],
    assignments: [
      { id: "api-work", actorId: "a", requirementIds: ["api"], brief: "Implement API; own shared contract. Verify API behavior.", dependsOn: [] as string[] },
      { id: "ui-work", actorId: "b", requirementIds: ["ui"], brief: "Implement UI using a's contract; integrate and verify after API is ready.", dependsOn: uiDependsOn }
    ],
    review: { overlaps: ["Both claimed API; api-work alone owns API writes."], conflicts: ["Conflicting contracts resolved by api-work owning the contract; ui-work consumes it."], uncovered: ["Neither offered UI; ui-work owns UI and integration."] }
  };
}

test("repicking stakeholders retains the first partial claimant in owner arbitration", async () => {
  const h = harness({ respond: async () => partialReply,
    planClaims: async () => { throw new Error("Must not force a split"); } });
  await h.create("a"); await h.create("b");
  const decide = h.deps.decide;
  let arbitration = 0;
  h.deps.decide = async req => {
    const result = await decide(req);
    if (!result.ok) return result;
    if (req.purpose === "sh_pick") {
      const ids = JSON.parse(req.state).actors.map((a: { id: string }) => a.id);
      if (ids.length === 2) return { ...result, answers: {
        a: { kind: "predicate", probability: 1 }, b: { kind: "predicate", probability: 0 }
      } };
      assert.deepEqual(ids, ["b"], "repicking still excludes prior speakers");
    }
    if (req.questions.some(q => q.id === "coverage")) return { ...result, answers: {
      coverage: { kind: "choice", choice: "gaps", confidence: 1 }
    } };
    if (req.purpose === "claim_tiebreak") {
      arbitration++;
      assert.deepEqual(JSON.parse(req.state).actors.map((a: { id: string }) => a.id), ["a", "b"]);
      return { ...result, answers: { owner: { kind: "choice", choice: "a", confidence: 1 } } };
    }
    return result;
  };
  const round = await h.service.submit(request);
  assert.equal(arbitration, 1);
  assert.equal(round.ownerActorId, "a");
  assert.equal(round.status, "awaiting_pickup");
  assert.equal(h.starts.length, 1);
  assert.equal(h.starts[0].workItem.ownerLed, true);
  await new DomainActorService(h.store, h.deps).submit(request);
  assert.equal(h.starts.length, 1);
  assert.equal(arbitration, 1);
  await h.service.settled();
});

test("owner-led honors explicit Astra XH and may delegate in-scope work while retaining integration", async () => {
  const h = harness({ respond: async () => ({ ...partialReply, model: CURRENT_CODEX_TIER_MODELS.astra }) });
  await h.create("a"); await h.create("b");
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    if (req.purpose === "model_select" && !req.questions.some(q => q.id === "authorization")) throw new Error("User profile must not be downgraded by model selection");
    const result = await decide(req);
    if (result.ok && req.questions.some(q => q.id === "authorization")) {
      assert.match(req.questions.find(q => q.id === "authorization")!.instructions, /No additional request for parallelism is needed/);
      return { ...result, answers: { ...result.answers, authorization: { kind: "choice", choice: "allow", confidence: 1 } } };
    }
    return result;
  };
  await h.service.submit({ ...request, userPrompt: "Continue migrating HMS into Hub, with astra XH managed" });
  const work = h.starts[0].workItem;
  assert.equal(work.model, CURRENT_CODEX_TIER_MODELS.astra);
  assert.equal(work.executionEffort, "xhigh");
  assert.equal(work.ownerLed, true);
  const result = await h.service.delegateParallel({ workspaceId: "ws", workItemId: work.id, sourceActorId: "a", sourceSessionId: work.taskSessionId,
    requestId: "bounded-work", tasks: [{ executorActorId: "b", task: "Implement the migration API within the canonical scope" }] });
  assert.equal(result.workItems.length, 1);
  const child = (await h.service.getRoom("ws")).workItems.find(w => w.id === result.workItems[0].id)!;
  assert.equal(child.ownerLed, undefined, "delegation does not pass whole-request authority to children");
  await h.service.settled();
});

test("forbidden explicit Astra never silently falls back to Sol", async () => {
  const h = harness(); await h.create("a", { model: MODEL_CATALOG.sol61.id, allowedModels: [MODEL_CATALOG.sol61.id] });
  const round = await h.service.submit({ ...request, namedActorIds: ["a"], userPrompt: "Implement with astra XH managed" });
  assert.equal(round.status, "routing_failed");
  assert.match(round.error!, /Requested execution profile.*no silent downgrade/);
  assert.equal(h.starts.length, 0);
  await h.service.settled();
});

test("a user-named Astra from an earlier round still runs when the follow-up is sent with a Claude gear", async () => {
  const claudeModels: string[] = [MODEL_CATALOG.claudeHaiku.id, MODEL_CATALOG.claudeSonnet.id, MODEL_CATALOG.claudeOpus.id];
  const h = harness(); await h.create("a", { model: CURRENT_CODEX_TIER_MODELS.astra, allowedModels: [CURRENT_CODEX_TIER_MODELS.astra, ...claudeModels] });
  const first = await h.service.submit({ ...request, namedActorIds: ["a"], userPrompt: "用astra 執下呢個ui",
    responseProfile: { model: CURRENT_CODEX_TIER_MODELS.astra, effort: "high" } });
  assert.equal(h.starts[0].workItem.model, CURRENT_CODEX_TIER_MODELS.astra);
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; });
  h.deps.respond = async () => ({ text: "Fix the layout", claim: true, preparedPrompt: "Remove the wasted wrapping", contextRoundIds: [first.id] });
  const followUp = await h.service.submit({ ...request, requestId: "follow-up", namedActorIds: ["a"], userPrompt: "右邊無必要換行浪費好多空間",
    responseProfile: { model: MODEL_CATALOG.claudeOpus.id, effort: "high" } });
  assert.notEqual(followUp.status, "routing_failed", followUp.error ?? undefined);
  assert.equal(h.starts.length, 2);
  assert.equal(h.starts[1].workItem.model, CURRENT_CODEX_TIER_MODELS.astra, "the user's named model is used, not swapped for the gear's provider");
  const current = await h.service.submit({ ...request, requestId: "current", namedActorIds: ["a"], userPrompt: "用astra 再執一次",
    responseProfile: { model: MODEL_CATALOG.claudeOpus.id, effort: "high" } });
  assert.notEqual(current.status, "routing_failed", current.error ?? undefined);
  assert.equal(h.starts.at(-1)!.workItem.model, CURRENT_CODEX_TIER_MODELS.astra, "a current-message request crosses the gear's provider too");
  await h.service.settled();
});

test("an earlier-round model the actor does not allow lets Decision select instead of blocking", async () => {
  const claudeModels: string[] = [MODEL_CATALOG.claudeHaiku.id, MODEL_CATALOG.claudeSonnet.id, MODEL_CATALOG.claudeOpus.id];
  const h = harness(); await h.create("a", { model: MODEL_CATALOG.claudeOpus.id, allowedModels: claudeModels });
  const first = await h.service.submit({ ...request, namedActorIds: ["a"], userPrompt: "Fix this UI",
    responseProfile: { model: MODEL_CATALOG.claudeOpus.id, effort: "high" } });
  await h.store.change("ws", room => { room.rounds[0].userPrompt = "用astra 執下呢個ui"; room.workItems[0].status = "completed"; });
  h.deps.respond = async () => ({ text: "Fix the layout", claim: true, preparedPrompt: "Remove the wasted wrapping", contextRoundIds: [first.id] });
  const followUp = await h.service.submit({ ...request, requestId: "follow-up", namedActorIds: ["a"], userPrompt: "右邊無必要換行浪費好多空間",
    responseProfile: { model: MODEL_CATALOG.claudeOpus.id, effort: "high" } });
  assert.notEqual(followUp.status, "routing_failed", followUp.error ?? undefined);
  assert.ok(claudeModels.includes(h.starts.at(-1)!.workItem.model!), h.starts.at(-1)!.workItem.model);
  assert.ok(followUp.replies[0].inheritedExecutionIgnored?.includes(CURRENT_CODEX_TIER_MODELS.astra));
  await h.service.settled();
});

test("automatic partial claims choose one owner, preserve all briefs and notify stakeholders without children", async () => {
  const feedback: string[] = [];
  const h = harness({ respond: async ({ actor }) => ({ ...partialReply, claimScope: `${actor.id} scope`, preparedPrompt: `${actor.id} implementation advice` }),
    planClaims: async () => { throw new Error("Automatic claims must not force a split"); },
    maintain: async ({ actor, event }) => { if (event.type === "task.turn_completed") feedback.push(actor.id); return actor.memory; } });
  await h.create("a"); await h.create("b");
  const input = { ...request, userPrompt: "Implement API and UI" };
  const round = await h.service.submit(input);
  assert.equal(round.ownerActorId, "a"); assert.equal(round.allocation, undefined);
  assert.equal(h.starts.length, 1);
  const work = h.starts[0].workItem;
  assert.match(work.preparedPrompt!, /own the ENTIRE canonical request/);
  assert.equal(work.ownerLed, true);
  assert.match(work.preparedPrompt!, /claims' overlap and the workload/);
  assert.match(work.preparedPrompt!, /State in your result whether you delegated/);
  assert.match(work.preparedPrompt!, /a implementation advice/);
  assert.match(work.preparedPrompt!, /b implementation advice/);
  assert.equal(work.nativeAgent, undefined);
  assert.equal((await h.service.getRoom("ws")).workItems.length, 1);
  await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(h.starts.length, 1, "restart cannot create another execution");
  h.store.taskOutcome = async () => ({ userPrompt: input.userPrompt, result: "Implemented API and UI; verification evidence.", status: "done", runnerExitCode: 0 });
  await h.service.observe(event("runner.result", work.taskSessionId, work.taskTurnId, "owner-completed"));
  await h.service.settled();
  assert.deepEqual(feedback.sort(), ["a", "b"]);
});

test("an automatic full-claim winner receives the other claims and may delegate their portions", async () => {
  const h = harness({ respond: async ({ actor }) => actor.id === "a"
    ? { text: "Own the whole change", claim: true, claimKind: "full" as const, title: "Whole change", preparedPrompt: "a whole-request brief" }
    : { ...partialReply, claimScope: "b UI scope", preparedPrompt: "b UI advice" } });
  await h.create("a"); await h.create("b");
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    const result = await decide(req);
    if (result.ok && req.questions.some(q => q.id === "authorization")) {
      assert.match(req.questions.find(q => q.id === "authorization")!.instructions, /No additional request for parallelism is needed/);
      return { ...result, answers: { ...result.answers, authorization: { kind: "choice", choice: "allow", confidence: 1 } } };
    }
    return result;
  };
  const round = await h.service.submit({ ...request, userPrompt: "Implement API and UI" });
  assert.equal(round.ownerActorId, "a"); assert.equal(round.allocation, undefined);
  assert.equal(h.starts.length, 1);
  const work = h.starts[0].workItem;
  assert.equal(work.ownerLed, true);
  assert.equal(work.title, "Whole change", "the full claim keeps its own title");
  assert.match(work.preparedPrompt!, /^a whole-request brief/);
  assert.match(work.preparedPrompt!, /Other actors also claimed this request/);
  assert.match(work.preparedPrompt!, /b UI scope/);
  const result = await h.service.delegateParallel({ workspaceId: "ws", workItemId: work.id, sourceActorId: "a", sourceSessionId: work.taskSessionId,
    requestId: "ui-portion", tasks: [{ executorActorId: "b", task: "Implement the UI portion within the canonical scope" }] });
  assert.equal(result.workItems.length, 1);
  await h.service.settled();
});

test("a sole full claim keeps its brief without owner-led delegation", async () => {
  const h = harness({ respond: async ({ actor }) => actor.id === "a"
    ? { text: "Own the whole change", claim: true, claimKind: "full" as const, preparedPrompt: "a whole-request brief" }
    : { text: "Not mine", claim: false } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "Implement API and UI" });
  const work = h.starts[0].workItem;
  assert.equal(work.ownerLed, undefined);
  assert.equal(work.preparedPrompt, "a whole-request brief");
  await h.service.settled();
});

test("single selected SH full claim opens from its brief without post-claim Decisions", async () => {
  const h = harness({ respond: async () => ({ text: "Own the change", claim: true, claimKind: "full", preparedPrompt: "Implement and verify the title interaction.", model: MODEL_CATALOG.luna.id }) });
  await h.create("a");
  const decide = h.deps.decide;
  h.deps.decide = async req => { assert.equal(req.purpose, "sh_pick"); return decide(req); };
  const round = await h.service.submit(request);
  assert.equal(round.ownerActorId, "a");
  assert.equal(h.starts[0].workItem.preparedPrompt, "Implement and verify the title interaction.");
  assert.equal(h.starts[0].workItem.workflowAssessment, undefined);
  assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.luna.id);
  await new DomainActorService(h.store, h.deps).submit(request);
  assert.equal(h.starts.length, 1);
  await h.service.settled();
});

test("completed unrelated tasks do not restore model/workflow Decisions for full claims", async () => {
  const h = harness({ updateTask: async () => { throw new Error("Independent objective must not continue"); },
    respond: async () => ({ text: "I can do this", claim: true, preparedPrompt: "Implement the requested change.", model: MODEL_CATALOG.luna.id }) });
  await h.create("a");
  await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.store.change("ws", room => { room.workItems[0].status = "completed"; });
  h.decisions.length = 0;
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    assert.deepEqual(req.questions.map(q => q.id), ["session"]);
    const result = await decide(req);
    return result.ok ? { ...result, answers: { session: { kind: "choice", choice: "new", confidence: 1 } } } : result;
  };
  const input = { ...request, requestId: "unrelated", userPrompt: "Implement a different feature", namedActorIds: ["a"] };
  await h.service.submit(input);
  assert.equal(h.starts.length, 2);
  assert.equal(h.starts[1].workItem.workflowDecisionSkipped, true);
  await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(h.starts.length, 2);
  assert.equal(h.decisions.length, 1);
  await h.service.settled();
});

test("owner-led model selection assesses all claims instead of trusting partial models and titles", async () => {
  const h = harness({ respond: async ({ actor }) => ({ ...partialReply, title: `${actor.id} only`, model: MODEL_CATALOG.luna.id }) });
  await h.create("a"); await h.create("b");
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    const result = await decide(req);
    if (req.purpose !== "model_select" || !result.ok) return result;
    assert.deepEqual(req.questions.map(q => q.id), ["model", "workflow", "workload_kind"]);
    const state = JSON.parse(req.state);
    assert.equal(state.stakeholderClaims.length, 2);
    assert.match(state.ownership, /Whole canonical request/);
    assert.equal(state.proposedModel, undefined);
    return { ...result, answers: { ...result.answers, model: { kind: "choice", choice: CURRENT_CODEX_TIER_MODELS.astra, confidence: 1 } } };
  };
  await h.service.submit({ ...request, userPrompt: "API, migration and UI" });
  assert.equal(h.starts[0].workItem.model, CURRENT_CODEX_TIER_MODELS.astra);
  assert.equal(h.starts[0].workItem.title, undefined);
  await h.service.settled();
});

test("a failed owner-led arbitration still dispatches one whole-request owner", async () => {
  const h = harness({ respond: async () => partialReply });
  await h.create("a"); await h.create("b");
  const decide = h.deps.decide;
  h.deps.decide = async req => req.purpose === "claim_tiebreak" ? { ok: false, attempts: [] } : decide(req);
  const round = await h.service.submit(request);
  assert.notEqual(round.status, "routing_failed");
  assert.equal(round.ownerFallback, "decision_failed");
  assert.equal(h.starts.length, 1);
  assert.equal(h.starts[0].workItem.ownerLed, true);
  await h.service.settled();
});

test("low-confidence owner-led arbitration (replay of a near-even split) picks the most probable claimant", async () => {
  // Replays actor_round_9a8bee5d: two partial claims, owner confidence 0.33 below the threshold.
  const h = harness({ respond: async ({ actor }) => ({ ...partialReply, claimScope: `${actor.id} scope` }) });
  await h.create("a"); await h.create("b");
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    if (req.purpose !== "claim_tiebreak") return decide(req);
    return { ok: true, backend: "fake", model: "fake", calibrated: true, latencyMs: 0,
      answers: { owner: { kind: "choice", choice: "b", confidence: 0.33, probabilities: { a: 0.45, b: 0.55 } } } };
  };
  const round = await h.service.submit({ ...request, userPrompt: "Queue cannot be pushed but the session shows stopped" });
  assert.equal(round.ownerActorId, "b");
  assert.equal(round.ownerFallback, "low_confidence");
  assert.equal(h.starts.length, 1);
  assert.equal(h.starts[0].workItem.ownerLed, true);
  await h.service.settled();
});

test("an incompatible default requires model selection instead of allowed[0]", async () => {
  const h = harness();
  await h.create("a", { model: MODEL_CATALOG.claudeOpus.id, allowedModels: [MODEL_CATALOG.claudeOpus.id, MODEL_CATALOG.luna.id, MODEL_CATALOG.astra.id] });
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    assert.deepEqual(req.questions.map(q => q.id), ["model", "workload_kind"]);
    const result = await decide(req);
    return result.ok ? { ...result, answers: { model: { kind: "choice", choice: CURRENT_CODEX_TIER_MODELS.astra, confidence: 1 } } } : result;
  };
  // A permitted gear model would run directly; an unpermitted Codex gear leaves the choice to Decision.
  await h.service.submit({ ...request, namedActorIds: ["a"], responseProfile: { model: MODEL_CATALOG.terra61.id, effort: "low" } });
  assert.equal(h.starts[0].workItem.model, CURRENT_CODEX_TIER_MODELS.astra);
  await h.service.settled();
});

test("task effort follows the selected tier and Decision's workload kind without changing the actor's setting", async () => {
  const cases: Array<[string, string, string]> = [
    [MODEL_CATALOG.luna.id, "reasoning", "xhigh"],
    [MODEL_CATALOG.luna.id, "mechanical", "medium"],
    [MODEL_CATALOG.terra61.id, "deep_reasoning", "max"],
    [CURRENT_CODEX_TIER_MODELS.sol, "reasoning", "medium"],
    [CURRENT_CODEX_TIER_MODELS.astra, "reasoning", "high"],
    [CURRENT_CODEX_TIER_MODELS.astra, "deep_reasoning", "xhigh"],
    [CURRENT_CODEX_TIER_MODELS.astra, "mechanical", "medium"]
  ];
  for (const [model, workloadKind, expected] of cases) {
    const h = harness();
    await h.create("a", { model: MODEL_CATALOG.claudeOpus.id, effort: "medium",
      allowedModels: [MODEL_CATALOG.claudeOpus.id, MODEL_CATALOG.luna.id, MODEL_CATALOG.terra61.id, MODEL_CATALOG.sol61.id, CURRENT_CODEX_TIER_MODELS.astra] });
    const decide = h.deps.decide;
    h.deps.decide = async req => {
      const result = await decide(req);
      return result.ok && req.purpose === "model_select" ? { ...result, answers: { model: { kind: "choice", choice: model, confidence: 1 },
        workload_kind: { kind: "choice", choice: workloadKind, confidence: 1 } } } : result;
    };
    // The unpermitted Codex response gear makes the Claude default incompatible, so Decision selects the model and workload kind.
    await h.service.submit({ ...request, namedActorIds: ["a"], responseProfile: { model: MODEL_CATALOG.gpt54.id, effort: "low" } });
    assert.equal(h.starts[0].workItem.model, model);
    assert.equal(h.starts[0].workItem.executionEffort, expected, `${model} ${workloadKind}`);
    assert.equal((await h.service.listActors("ws"))[0].effort, "medium");
    await h.service.settled();
  }
});

test("a claiming actor's proposed effort raises the task effort above the floor but never lowers it", async () => {
  for (const [proposed, expected] of [["xhigh", "xhigh"], ["low", "medium"], [undefined, "medium"]] as const) {
    const model = MODEL_CATALOG.sol62.id;
    const h = harness({ respond: async () => ({ text: "Do it", claim: true, preparedPrompt: "Investigate", model, ...(proposed ? { effort: proposed } : {}) }) });
    await h.create("a", { model, effort: "medium", allowedModels: [model] });
    const round = await h.service.submit({ ...request, namedActorIds: ["a"] });
    assert.equal(round.replies[0].proposedEffort, proposed, String(proposed));
    assert.equal(h.starts[0].workItem.executionEffort, expected, String(proposed));
    assert.equal((await h.service.listActors("ws"))[0].effort, "medium", "the actor's saved effort is unchanged");
    await h.service.settled();
  }
});

test("actor chat treats a stray partial claim as a task for the entire canonical request", async () => {
  const h = harness({ respond: async () => partialReply, planClaims: async () => { throw new Error("must not split"); } });
  await h.create("a");
  const round = await h.service.submit({ ...request, userPrompt: "API and UI", namedActorIds: ["a"] });
  const work = h.starts[0].workItem;
  assert.equal(round.status, "awaiting_pickup");
  assert.equal(work.delegatedTask, undefined);
  assert.equal(round.replies[0].claimKind, "full"); assert.equal(round.replies[0].claimScope, undefined);
  assert.equal(work.preparedPrompt, partialReply.preparedPrompt);
  assert.deepEqual(work.canonicalUserMessages, ["API and UI"]);
  assert.deepEqual(work.requirementIds, ["whole-request"]);
  assert.equal(h.decisions.filter(d => d.purpose === "claim_tiebreak").length, 0);
  await h.service.settled();
});

const coverageDecide = (h: ReturnType<typeof harness>, choice: "covered" | "gaps") => {
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    const result = await decide(req);
    return result.ok && req.questions[0]?.id === "coverage" ? { ...result, answers: { coverage: { kind: "choice", choice, confidence: 0.9 } } } : result;
  };
};

test("a sole partial claim judged to cover the whole group request is assigned whole without adding actors", async () => {
  const h = harness({ respond: async ({ actor }) => actor.id === "a" ? partialReply : unrelatedReply, planClaims: async () => { throw new Error("must not split"); } });
  await h.create("a"); await h.create("b"); await h.create("c");
  coverageDecide(h, "covered");
  const round = await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  assert.equal(round.ownerActorId, "a"); assert.equal(round.pickingHistory, undefined); assert.equal(round.coverageGap, undefined);
  const coverage = h.decisions.filter(d => d.audit.workItemId === `${round.id}:coverage`);
  assert.equal(coverage.length, 1); assert.equal(JSON.parse(coverage[0].state).claim.claimScope, "API only");
  assert.equal(h.starts.length, 1); assert.match(h.starts[0].workItem.preparedPrompt!, /ENTIRE canonical request/);
  assert.equal(round.replies.some(reply => reply.actorId === "c"), false);
  await h.service.settled();
});

test("a sole partial claim that excludes work adds stakeholders for the rest and splits between both claimants", async () => {
  // Iris (a) claims the blocker UI and excludes escalation dedup; the added stakeholder (b) takes that remainder.
  const iris = { ...partialReply, text: "I take the blocker UI; escalation dedup is not mine.", claimScope: "Includes blocker UI. Excludes: escalation dedup/merge backend and orchestration." };
  const seen: ActorRound[] = [];
  let plans = 0;
  const h = harness({ respond: async ({ actor, round }) => { seen.push(round); return actor.id === "a" ? iris : actor.id === "b" ? { ...partialReply, claimScope: "Escalation dedup/merge" } : unrelatedReply; },
    planClaims: async ({ round }) => { plans++; assert.deepEqual(round.replies.filter(r => r.status === "claimed").map(r => r.actorId).sort(), ["a", "b"]); return partialPlan([]); } });
  await h.create("a"); await h.create("c"); await h.create("b");
  coverageDecide(h, "gaps");
  const round = await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "c"] });
  assert.equal(plans, 1); assert.equal(round.ownerActorId, null);
  assert.deepEqual(round.coverageGap, { actorId: "a", claimScope: iris.claimScope, repicked: true });
  assert.deepEqual(round.pickingHistory?.map(pass => pass.stakeholderIds), [["a", "c"]]);
  const repick = h.decisions.find(d => d.purpose === "sh_pick" && d.audit.workItemId === `${round.id}:picking:1`)!;
  const state = JSON.parse(repick.state);
  assert.deepEqual(state.coverageGaps, [{ actorId: "a", claimScope: iris.claimScope }]);
  assert.deepEqual(state.actors.map((actor: { id: string }) => actor.id), ["b"], "picking only considers actors who have not spoken");
  assert.equal(state.priorReports.find((r: { actorId: string }) => r.actorId === "a").claimScope, iris.claimScope);
  assert.ok(seen.some(r => r.coverageGap?.repicked && r.stakeholderIds.includes("b")), "the added actor sees why it was added");
  // The integration owner's session hosts the other assignment as a native child.
  const work = (await h.service.getRoom("ws")).workItems.filter(item => item.roundId === round.id);
  assert.deepEqual(work.map(item => item.ownerActorId).sort(), ["a", "b"]);
  assert.ok(work.every(item => item.delegatedTask && !/ENTIRE canonical request/.test(item.preparedPrompt!)));
  await h.service.settled();
});

test("a sole partial claim with gaps and no other taker executes only its scope and marks the rest unpicked", async () => {
  for (const pool of ["exhausted", "declined"] as const) {
    const h = harness({ respond: async ({ actor }) => actor.id === "a" ? partialReply : unrelatedReply, planClaims: async () => { throw new Error("must not split"); } });
    await h.create("a"); await h.create("b");
    if (pool === "declined") await h.create("c");
    coverageDecide(h, "gaps");
    const round = await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
    assert.equal(round.coverageGap?.uncovered, true, pool); assert.equal(round.coverageGap?.repicked, pool === "declined" ? true : undefined, pool);
    assert.equal(round.ownerActorId, "a", pool); assert.equal(h.starts.length, 1, pool);
    const work = h.starts[0].workItem;
    assert.doesNotMatch(work.preparedPrompt!, /ENTIRE canonical request/, pool);
    assert.match(work.preparedPrompt!, /Execute ONLY your claimed scope[\s\S]*Claimed scope: API only/, pool);
    assert.deepEqual(work.requirementIds, ["claimed-scope"], pool);
    assert.match(round.error!, /outside a's partial claim; that part remains unpicked/, pool);
    await h.service.observe(event("runner.runner.started", work.taskSessionId, work.taskTurnId, `started-${pool}`));
    const after = (await h.service.getRoom("ws")).rounds.find(r => r.id === round.id)!;
    assert.equal(after.status, "assigned", pool); assert.match(after.error!, /remains unpicked/, pool);
    await h.service.settled();
  }
});

test("full claims win over partial claims without invoking splitting or selecting partial models", async () => {
  const h = harness({ respond: async ({ actor }) => actor.id === "a" ? partialReply : { ...partialReply, claimKind: "full" },
    planClaims: async () => { throw new Error("must not split"); } });
  await h.create("a"); await h.create("b"); await h.create("c");
  const round = await h.service.submit({ ...request, namedActorIds: ["a", "b", "c"] });
  assert.equal(round.ownerActorId, "b"); assert.equal(h.starts.length, 1);
  assert.deepEqual(h.decisions.filter(d => d.purpose === "model_select").map(d => d.audit.workItemId), [`${round.id}:claim:b`]);
  assert.ok(h.decisions.some(d => d.purpose === "claim_tiebreak"));
  assert.equal(round.allocation, undefined);
  await h.service.settled();
});

const nativeSignal = (h: ReturnType<typeof harness>, host: { taskSessionId: string; taskTurnId: string }, name: string,
  phase: "started" | "completed" | "failed", agentId: string, timestamp: string, result?: string) =>
  h.service.observeNativeAgent({ workspaceId: "ws", sessionId: host.taskSessionId, turnId: host.taskTurnId, timestamp, signal: { name, agentId, phase, ...(result ? { result } : {}) } });

test("a partial split launches only its integration owner and waits for every native child's own start", async () => {
  let plans = 0;
  const h = harness({ respond: async () => partialReply });
  await h.create("a"); await h.create("b");
  const input = { ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] };
  h.deps.planClaims = async ({ messages }) => { plans++; assert.deepEqual(messages, [input.userPrompt]); return partialPlan([]); };
  const round = await h.service.submit(input);
  assert.equal(round.status, "awaiting_pickup"); assert.equal(round.ownerActorId, null);
  assert.equal(round.allocation?.integrationAssignmentId, "api-work");
  assert.equal(h.starts.length, 1, "only the integration owner gets a task session"); assert.equal(round.workItemIds?.length, 2);
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  assert.equal(h.starts[0].workItem.id, host.id);
  assert.equal(child.hostWorkItemId, host.id);
  assert.equal(child.taskSessionId, host.taskSessionId); assert.equal(child.taskTurnId, host.taskTurnId);
  assert.equal(child.status, "assigned"); assert.equal(child.dispatched, true);
  assert.match(child.nativeAgent!.name, /^actor_ui_work_[a-z0-9]{6}$/); assert.equal(child.nativeAgent!.provider, "codex");
  assert.deepEqual([host, child].flatMap(w => w.requirementIds!), ["api", "ui"]);
  assert.match(child.delegatedTask!, /ui-work.*consumes/);
  assert.match(child.delegatedTask!, /API writes/);
  assert.match(child.delegatedTask!, /integration/);
  assert.ok([host, child].every(w => w.canonicalUserMessages?.[0] === input.userPrompt));
  assert.equal(h.decisions.filter(d => d.purpose === "claim_tiebreak").length, 0);
  await h.service.observe(event("runner.runner.started", host.taskSessionId, "wrong-turn", "wrong"));
  assert.equal((await h.service.getRoom("ws")).rounds[0].status, "awaiting_pickup");
  await h.service.observe(event("runner.runner.started", host.taskSessionId, host.taskTurnId, "first"));
  let room = await h.service.getRoom("ws");
  assert.equal(room.rounds[0].status, "awaiting_pickup", "the host's start is not its child's pickup");
  assert.equal(room.workItems[0].status, "started"); assert.equal(room.workItems[1].status, "assigned", "host events never change a child");
  await nativeSignal(h, host, "actor_unknown", "started", "toolu_x", "2026-10-22T22:00:30Z");
  assert.equal((await h.service.getRoom("ws")).rounds[0].status, "awaiting_pickup", "an unrelated sub-agent is not a child");
  await nativeSignal(h, host, child.nativeAgent!.name, "started", "toolu_1", "2026-10-22T22:01:00Z");
  room = await h.service.getRoom("ws");
  assert.equal(room.rounds[0].status, "assigned");
  assert.equal(room.workItems[1].status, "started"); assert.ok(room.workItems[1].pickedUpAt);
  assert.equal(room.workItems[1].nativeAgent!.agentId, "toolu_1");
  await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(plans, 1); assert.equal(h.starts.length, 1);
  await assert.rejects(h.service.assign({ workspaceId: "ws", workItemId: child.id, executorActorId: "b", requestId: "move" }), /hosted split assignment/);
  await h.service.settled();
});

test("native child results complete their own work and the host review judges the integrated result", async () => {
  const reviews: Array<Parameters<NonNullable<DomainActorDependencies["reviewTask"]>>[0]> = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input); return { verdict: "passed", issues: [] }; } });
  h.store.taskOutcome = async () => ({ userPrompt: "API and UI all!", result: "API done; UI integrated and verified.", status: "done", runnerExitCode: 0 });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  await nativeSignal(h, host, child.nativeAgent!.name, "started", "toolu_1", "2026-10-22T22:01:00Z");
  await nativeSignal(h, host, child.nativeAgent!.name, "completed", "toolu_1", "2026-10-22T22:02:00Z", "UI form built; tests pass.");
  await h.service.settled();
  let room = await h.service.getRoom("ws");
  assert.equal(room.workItems[1].status, "completed"); assert.equal(room.workItems[1].nativeAgent!.result, "UI form built; tests pass.");
  assert.equal(reviews[0].workItem.id, child.id); assert.equal(reviews[0].result, "UI form built; tests pass."); assert.equal(reviews[0].integration, undefined);
  assert.deepEqual(actorPublishableConclusions(room.workItems[1]).map(conclusion => conclusion.text), ["UI form built; tests pass."]);
  assert.ok(room.events.some(item => item.type === "task.turn_completed" && item.workItemId === child.id), "the child's actor memory sees its own result");
  await h.service.observe(event("runner.result", host.taskSessionId, host.taskTurnId, "host-done", "2026-10-22T22:05:00Z"));
  await h.service.settled();
  room = await h.service.getRoom("ws");
  assert.equal(room.workItems[1].status, "completed", "a finished child is not failed when the host turn ends");
  assert.equal(reviews[1].workItem.id, host.id);
  assert.deepEqual(reviews[1].integration, [{ allocationId: "ui-work", actorId: "b", execution: "native_subagent", status: "completed", result: "UI form built; tests pass.", error: null }]);
});

test("a passed model verdict cannot publish an integrated conclusion with unfinished or missing peer results", async () => {
  for (const peer of ["unfinished", "failed", "empty-result"] as const) {
    const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
      reviewTask: async () => ({ verdict: "passed", issues: [] }) });
    h.store.taskOutcome = async () => ({ userPrompt: "API and UI all!", result: "Everything done.", status: "done", runnerExitCode: 0 });
    await h.create("a"); await h.create("b");
    await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
    const [host, child] = (await h.service.getRoom("ws")).workItems;
    await h.store.change("ws", room => {
      const work = room.workItems.find(item => item.id === child.id)!;
      work.status = peer === "unfinished" ? "started" : peer === "failed" ? "failed" : "completed";
      work.nativeAgent!.result = peer === "empty-result" ? "   " : undefined;
    });
    await h.service.observe(event("runner.result", host.taskSessionId, host.taskTurnId, `host-${peer}`, "2026-10-22T22:05:00Z"));
    await h.service.settled();
    const room = await h.service.getRoom("ws");
    const review = room.workItems[0].completionReviews![0];
    assert.equal(review.status, "issues_found", peer);
    assert.match(review.issues.join("\n"), /ui-work.*no completed saved result/);
    assert.equal(review.conclusion, undefined);
    assert.ok(!(room.conclusions ?? []).some(item => item.workItemId === host.id));
  }
});

test("a host turn ending before its child reports fails the child, a late result of that turn still completes it, and Stop reaches children", async () => {
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]) });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  await nativeSignal(h, host, child.nativeAgent!.name, "started", "toolu_1", "2026-10-22T22:01:00Z");
  await h.service.observe(event("runner.result", host.taskSessionId, host.taskTurnId, "host-done", "2026-10-22T22:05:00Z"));
  let saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.status, "failed"); assert.match(saved.dispatchError!, /turn ended before this native sub-agent reported/);
  await nativeSignal(h, host, child.nativeAgent!.name, "completed", "toolu_1", "2026-10-22T22:03:00Z", "Late but done.");
  saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.status, "completed", "the result was produced inside that host turn"); assert.equal(saved.nativeAgent!.unfinishedTurnId, undefined);
  await h.service.settled();

  const stop = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]) });
  await stop.create("a"); await stop.create("b");
  await stop.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [stopHost, stopChild] = (await stop.service.getRoom("ws")).workItems;
  await nativeSignal(stop, stopHost, stopChild.nativeAgent!.name, "started", "toolu_2", "2026-10-22T22:01:00Z");
  await stop.service.observe({ ...event("runner.pending", stopHost.taskSessionId, stopHost.taskTurnId, "stopped", "2026-10-22T22:04:00Z"), payload: { stopped: true } });
  const stopped = (await stop.service.getRoom("ws")).workItems;
  assert.equal(stopped[0].stoppedAt, "2026-10-22T22:04:00Z"); assert.equal(stopped[1].stoppedAt, "2026-10-22T22:04:00Z");
  await stop.service.settled();
});

/** Rewrites a hosted split into the legacy one-session-per-assignment shape that in-flight rounds keep after upgrade. */
async function legacySplit(h: ReturnType<typeof harness>) {
  await h.store.change("ws", room => {
    const allocation = room.rounds.at(-1)!.allocation!;
    delete allocation.integrationAssignmentId;
    for (const work of room.workItems.filter(work => work.hostWorkItemId)) {
      // Legacy dispatch launched dependency-free work at once and held the rest.
      const held = Boolean(allocation.assignments.find(assignment => assignment.id === work.allocationId)?.dependsOn.length);
      delete work.hostWorkItemId; delete work.nativeAgent;
      work.dispatched = !held; work.status = held ? "claimed" : "assigned";
      work.taskSessionId = `tx_legacy_${work.id}`; work.taskTurnId = `legacy_turn_${work.id}`;
    }
  });
}

test("legacy dependent work waits for its blocker to end (complete, fail or stop) and launches exactly once", async () => {
  const ends = [
    (h: ReturnType<typeof harness>, s: string, t: string) => h.service.observe(event("runner.result", s, t, "api-done", "2026-10-22T22:05:00Z")),
    (h: ReturnType<typeof harness>, s: string, t: string) => h.service.observe(event("runner.error", s, t, "api-failed", "2026-10-22T22:05:00Z")),
    (h: ReturnType<typeof harness>, s: string, t: string) => h.service.observe({ ...event("runner.pending", s, t, "api-stopped", "2026-10-22T22:05:00Z"), payload: { stopped: true } })
  ];
  for (const end of ends) {
    const h = harness({ respond: async () => partialReply, planClaims: async () => ({ ...partialPlan(), integrationAssignmentId: "api-work" }) });
    await h.create("a"); await h.create("b");
    await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
    await legacySplit(h);
    assert.equal(await h.service.resumeBlockedWork("ws"), 1, "startup recovery holds the legacy dependent");
    let [api, ui] = (await h.service.getRoom("ws")).workItems;
    assert.equal(h.starts.length, 1); assert.equal(h.starts[0].workItem.id, api.id);
    assert.equal(ui.status, "claimed"); assert.equal(ui.dispatched, false); assert.deepEqual(ui.blockedBy, [api.id]);
    await h.service.observe(event("runner.runner.started", api.taskSessionId, api.taskTurnId, "api-started"));
    assert.equal(h.starts.length, 1, "a running blocker keeps the dependent waiting");
    assert.match((await h.service.getRoom("ws")).rounds[0].error!, /waiting for the tasks it depends on/);
    await h.service.observe({ ...event("runner.pending", api.taskSessionId, api.taskTurnId, "usage-wait", "2026-10-22T22:01:00Z"), payload: { queued: true } });
    assert.equal(h.starts.length, 1, "a usage-limit requeue is not an end");
    await end(h, api.taskSessionId, api.taskTurnId);
    assert.equal(h.starts.length, 2); assert.equal(h.starts[1].workItem.id, ui.id);
    assert.equal(h.starts[1].sessionId, ui.taskSessionId, "the reserved task identity is reused");
    [api, ui] = (await h.service.getRoom("ws")).workItems;
    assert.equal(ui.dispatched, true); assert.equal(ui.blockedBy, undefined);
    await end(h, api.taskSessionId, api.taskTurnId);
    await h.service.observe(event("runner.result", api.taskSessionId, api.taskTurnId, "api-done-duplicate", "2026-10-22T22:06:00Z"));
    assert.equal(await h.service.resumeBlockedWork("ws"), 0);
    assert.equal(h.starts.length, 2, "duplicate end events and recovery never relaunch");
    await h.service.settled();
  }
});

test("legacy dependent work waits for every blocker and recovers an end event nobody observed", async () => {
  const plan = {
    requirements: [
      { id: "api", messageIndex: 0, start: 0, end: 4, description: "API" },
      { id: "ui", messageIndex: 0, start: 4, end: 7, description: "UI" },
      { id: "qa", messageIndex: 0, start: 7, end: 10, description: "QA" }
    ],
    assignments: [
      { id: "api-work", actorId: "a", requirementIds: ["api"], brief: "Implement API.", dependsOn: [] as string[] },
      { id: "ui-work", actorId: "b", requirementIds: ["ui"], brief: "Implement UI.", dependsOn: [] as string[] },
      { id: "qa-work", actorId: "c", requirementIds: ["qa"], brief: "Verify API and UI together.", dependsOn: ["api-work", "ui-work"] }
    ],
    review: { overlaps: [], conflicts: [], uncovered: [] }, integrationAssignmentId: "api-work"
  };
  const h = harness({ respond: async () => partialReply, planClaims: async () => plan });
  await h.create("a"); await h.create("b"); await h.create("c");
  await h.service.submit({ ...request, userPrompt: "API UI QA!", namedActorIds: ["a", "b", "c"] });
  await legacySplit(h);
  assert.equal(await h.service.resumeBlockedWork("ws"), 1, "startup recovery holds the legacy dependent");
  const [api, ui, qa] = (await h.service.getRoom("ws")).workItems;
  assert.equal(h.starts.length, 1); assert.deepEqual(qa.blockedBy, [api.id, ui.id]);
  await h.service.observe(event("runner.result", api.taskSessionId, api.taskTurnId, "api-done"));
  assert.equal(h.starts.length, 1, "one remaining blocker keeps the dependent waiting");
  assert.deepEqual((await h.service.getRoom("ws")).workItems[2].blockedBy, [ui.id]);
  // The blocker ends while no process observes it (for example, the API restarted).
  await h.store.change("ws", room => { const item = room.workItems.find(item => item.id === ui.id)!; item.status = "completed"; item.lastEventAt = "2026-10-22T22:10:00Z"; });
  assert.equal(h.starts.length, 1);
  assert.equal(await h.service.resumeBlockedWork("ws"), 1);
  assert.equal(h.starts.length, 2); assert.equal(h.starts[1].workItem.id, qa.id);
  assert.equal(await h.service.resumeBlockedWork("ws"), 0); assert.equal(h.starts.length, 2);
  await h.service.settled();
});

test("a pending user choice does not hold back a dependent once its task ends", async () => {
  const h = harness({ respond: async () => partialReply, planClaims: async () => ({ ...partialPlan(), integrationAssignmentId: "api-work" }) });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  await legacySplit(h); await h.service.resumeBlockedWork("ws");
  const [api] = (await h.service.getRoom("ws")).workItems;
  const { blocker } = await h.service.reportBlocker({ workspaceId: "ws", sessionId: api.taskSessionId, actorId: api.executorActorId, kind: "other", description: "Choose behavior" });
  await h.service.updateBlocker({ workspaceId: "ws", blockerId: blocker.id, actorId: api.executorActorId, action: "needs_user", text: "Both implementations intentional", question: "Which behavior?",
    options: [{ label: "A", description: "Keep A" }, { label: "B", description: "Keep B" }] });
  await h.service.observe(event("runner.result", api.taskSessionId, api.taskTurnId, "waiting-result", "2026-10-22T22:05:00Z"));
  await h.service.observe({ ...event("runner.pending", api.taskSessionId, api.taskTurnId, "waiting-stop", "2026-10-22T22:06:00Z"), payload: { stopped: true } });
  await h.service.resumeBlockedWork("ws"); await h.service.settled();
  assert.equal(h.starts.length, 2);
  assert.equal((await h.service.getRoom("ws")).workItems[1].dispatched, true);
});

test("invalid partial partitions never split; the claims route owner-led instead: missing scope, duplicate ownership, conflicts and dependencies", async () => {
  const mutations = [
    (p: ReturnType<typeof partialPlan>) => { p.requirements[1].end--; },
    (p: ReturnType<typeof partialPlan>) => { p.assignments[1].requirementIds = []; },
    (p: ReturnType<typeof partialPlan>) => { p.assignments[1].requirementIds.push("api"); },
    (p: ReturnType<typeof partialPlan>) => { p.requirements[1].start--; },
    (p: ReturnType<typeof partialPlan>) => { p.assignments[0].dependsOn = ["ui-work"]; },
    (p: ReturnType<typeof partialPlan>) => { p.assignments[1].actorId = "absent"; },
    (p: ReturnType<typeof partialPlan>) => { delete (p as Partial<typeof p>).review; }
  ];
  for (const mutate of mutations) {
    const h = harness({ respond: async () => partialReply, planClaims: async () => { const plan = partialPlan(); mutate(plan); return plan; } });
    await h.create("a"); await h.create("b");
    const round = await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
    assert.notEqual(round.status, "routing_failed", round.error ?? undefined);
    assert.ok(round.allocationFallback); assert.equal(round.allocation, undefined);
    const works = (await h.service.getRoom("ws")).workItems;
    assert.equal(h.starts.length, 1); assert.equal(works.length, 1); assert.equal(works[0].ownerLed, true);
    await h.service.settled();
  }
});

test("a refused or uncertain host launch retains every assignment and a retry relaunches the reserved host with its children", async () => {
  for (const failure of ["refusal", "transport"]) {
    const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]) });
    await h.create("a"); await h.create("b");
    const input = { ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] };
    h.deps.startTask = async start => { h.starts.push(start); throw new Error(failure); };
    const round = await h.service.submit(input);
    const before = (await h.service.getRoom("ws")).workItems;
    assert.equal(round.status, "awaiting_pickup"); assert.equal(before.length, 2);
    assert.equal(before[0].status, "failed"); assert.match(before[0].dispatchError!, /unpicked/);
    assert.ok(before[0].dispatchError!.includes(failure), "retain the adapter failure so refusal and transport errors are distinguishable");
    assert.equal(before[1].status, "claimed"); assert.equal(before[1].dispatched, false, "a child never starts without its host");
    h.deps.startTask = async start => { h.starts.push(start); return { sessionId: start.sessionId, turnId: start.turnId }; };
    const resumed = await new DomainActorService(h.store, h.deps).submit(input);
    assert.equal(resumed.status, "awaiting_pickup", "retry queue receipt is not pickup");
    assert.equal(h.starts.length, 2); assert.equal(h.starts[1].sessionId, before[0].taskSessionId);
    assert.equal(h.starts[1].turnId, before[0].taskTurnId);
    const after = (await h.service.getRoom("ws")).workItems;
    assert.equal(after[1].status, "assigned"); assert.equal(after[1].dispatched, true);
    await h.service.observe(event("runner.runner.started", before[0].taskSessionId, before[0].taskTurnId, "recovered"));
    await nativeSignal(h, before[0], before[1].nativeAgent!.name, "started", "toolu_1", "2026-10-22T22:01:00Z");
    assert.equal((await h.service.getRoom("ws")).rounds[0].status, "assigned");
    await h.service.settled();
  }
});

test("a group split keeps its chosen child model when the actor tier changes before dispatch", async () => {
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]) });
  await h.create("a"); await h.create("b");
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    const result = await decide(req);
    if (req.audit.workItemId?.endsWith(":b")) await h.service.updateActor("ws", "b", { model: MODEL_CATALOG.claudeHaiku.id, allowedModels: [MODEL_CATALOG.claudeHaiku.id] });
    return result;
  };
  const childAtLaunch: string[] = [];
  h.deps.startTask = async start => {
    h.starts.push(start);
    // The host runner reads the room when its turn starts.
    childAtLaunch.push((await h.service.getRoom("ws")).workItems[1].status);
    return { sessionId: start.sessionId, turnId: start.turnId };
  };
  const input = { ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] };
  const round = await h.service.submit(input);
  const works = (await h.service.getRoom("ws")).workItems;
  assert.equal(round.status, "awaiting_pickup"); assert.equal(works.length, 2); assert.equal(h.starts.length, 1);
  assert.deepEqual(childAtLaunch, ["claimed"]);
  assert.equal(works[1].dispatched, true);
  assert.equal(works[1].dispatchError, null);
  assert.deepEqual(works[1].requirementIds, ["ui"]);
  await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(h.starts.length, 1);
  await h.service.settled();
});

/** Emulates updateTask's idempotent turn: the same request and prompt never queue a second turn. */
function recoveryQueue(failures: Array<"offline" | "lost-receipt"> = []) {
  const turns = new Map<string, string>(), calls: string[] = [];
  const updateTask: NonNullable<DomainActorDependencies["updateTask"]> = async input => {
    calls.push(input.requestId);
    const failure = failures.shift();
    if (failure === "offline") throw new Error("queue offline");
    const existing = turns.get(input.requestId);
    if (existing !== undefined && existing !== input.userPrompt) throw new Error("Task update request ID was reused with different input.");
    turns.set(input.requestId, input.userPrompt);
    if (failure === "lost-receipt") throw new Error("receipt lost");
  };
  return { turns, calls, updateTask };
}
const permissionLost = async (h: ReturnType<typeof harness>) => {
  await h.store.change("ws", room => { const child = room.workItems[1]; child.status = "failed"; child.dispatched = false; child.dispatchError = "Owner or executor model permission changed before this native sub-agent could start. Work remains unpicked; restore permissions before retrying this request."; });
};

test("an unconfirmed recovery keeps its saved request and a retry after a lost receipt never queues a second host turn", async () => {
  const queue = recoveryQueue(["offline", "lost-receipt"]);
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]), updateTask: queue.updateTask });
  await h.create("a"); await h.create("b");
  const input = { ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] };
  await h.service.submit(input);
  await permissionLost(h);
  for (const expected of [/queue offline.*resends the same recovery turn/, /receipt lost.*resends the same recovery turn/]) {
    await new DomainActorService(h.store, h.deps).submit(input);
    const child = (await h.service.getRoom("ws")).workItems[1];
    assert.equal(child.status, "assigned"); assert.equal(child.dispatched, false, "an unconfirmed recovery stays retryable");
    assert.equal(child.nativeAgent!.recovery!.status, "pending"); assert.match(child.dispatchError!, expected);
  }
  await new DomainActorService(h.store, h.deps).submit(input);
  const child = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(new Set(queue.calls).size, 1, "every resend reuses the saved request ID"); assert.equal(queue.calls.length, 3);
  assert.equal(queue.turns.size, 1, "the lost receipt's turn is reused, never duplicated");
  assert.equal(child.nativeAgent!.recovery!.status, "queued"); assert.equal(child.dispatched, true); assert.equal(child.dispatchError, null);
  await h.service.settled();
});

test("a crash after reserving a recovery resends that saved recovery on retry", async () => {
  const queue = recoveryQueue();
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]), updateTask: queue.updateTask });
  await h.create("a"); await h.create("b");
  const input = { ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] };
  await h.service.submit(input);
  // The process stopped after the reservation write and before any queue call.
  await h.store.change("ws", room => { const child = room.workItems[1]; child.status = "assigned"; child.dispatched = false; child.dispatchError = null;
    child.nativeAgent!.recovery = { requestId: "native-recover:saved", userPrompt: "Saved recovery prompt", status: "pending", turnId: "saved-recovery-turn" }; });
  await new DomainActorService(h.store, h.deps).submit(input);
  assert.deepEqual(queue.calls, ["native-recover:saved"]); assert.equal(queue.turns.get("native-recover:saved"), "Saved recovery prompt");
  assert.equal((await h.service.getRoom("ws")).workItems[1].nativeAgent!.recovery!.status, "queued");
  await h.service.settled();
});

test("a legacy child revoked after its host was queued is recovered by a retry after restoring it", async () => {
  const queue = recoveryQueue();
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]), updateTask: queue.updateTask });
  await h.create("a"); await h.create("b");
  const input = { ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] };
  await h.service.submit(input);
  await h.store.change("ws", room => { delete room.workItems[1].groupChatModelSelection; });
  let [host, child] = (await h.service.getRoom("ws")).workItems;
  assert.equal(child.dispatched, true, "the host receipt carried the permitted child");
  const model = child.model;
  await h.service.updateActor("ws", "b", { model: MODEL_CATALOG.claudeHaiku.id, allowedModels: [MODEL_CATALOG.claudeHaiku.id] });
  // The host runner then omitted the child; its turn ends without a start signal.
  await h.service.observe(event("runner.result", host.taskSessionId, host.taskTurnId, "host-done", "2026-10-22T22:05:00Z"));
  child = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(child.status, "failed"); assert.equal(child.dispatched, false); assert.match(child.dispatchError!, /permission changed/);
  await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(queue.calls.length, 0, "no recovery while the permission is still missing");
  await h.service.updateActor("ws", "b", { model, allowedModels: [model] });
  await new DomainActorService(h.store, h.deps).submit(input);
  [host, child] = (await h.service.getRoom("ws")).workItems;
  assert.equal(queue.turns.size, 1); assert.equal(child.status, "assigned"); assert.equal(child.dispatched, true);
  await h.service.settled();
});

test("only the recovery's own host turn claims and settles it; earlier queued turns never consume it", async () => {
  const queue = recoveryQueue();
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]), updateTask: queue.updateTask });
  await h.create("a"); await h.create("b");
  const input = { ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] };
  await h.service.submit(input);
  const [host] = (await h.service.getRoom("ws")).workItems;
  await permissionLost(h);
  await new DomainActorService(h.store, h.deps).submit(input);
  let child = (await h.service.getRoom("ws")).workItems[1];
  const recovery = child.nativeAgent!.recovery!;
  assert.equal(recovery.turnId, actorFollowupTurnId("ws", host.id, recovery.requestId), "the reserved turn is updateTask's idempotent turn");
  // The turn already running, and an ordinary turn queued before the recovery, both start and end first.
  await h.service.observe(event("runner.result", host.taskSessionId, host.taskTurnId, "earlier-turn-done", "2026-10-22T22:05:00Z"));
  await h.service.claimNativeRecoveries("ws", host.id, "ordinary-turn");
  await h.service.observe(event("runner.result", host.taskSessionId, "ordinary-turn", "ordinary-done", "2026-10-22T22:06:00Z"));
  child = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(child.status, "assigned", "no other turn settles the recovery"); assert.deepEqual(child.nativeAgent!.recovery, { ...recovery, status: "queued" });
  await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(queue.turns.size, 1, "the original recovery turn is still the only one");
  await h.service.claimNativeRecoveries("ws", host.id, recovery.turnId);
  await h.service.observe(event("runner.result", host.taskSessionId, recovery.turnId, "recovery-done", "2026-10-22T22:09:00Z"));
  child = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(child.status, "failed"); assert.equal(child.dispatched, false, "a recovery turn that never started the child leaves it retryable");
  assert.equal(child.nativeAgent!.recovery, undefined);
  await h.service.settled();
});

test("a legacy child revoked again after its recovery was queued becomes retryable once its recovery turn ends", async () => {
  const queue = recoveryQueue();
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]), updateTask: queue.updateTask });
  await h.create("a"); await h.create("b");
  const input = { ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] };
  await h.service.submit(input);
  await h.store.change("ws", room => { delete room.workItems[1].groupChatModelSelection; });
  const [host] = (await h.service.getRoom("ws")).workItems;
  const model = (await h.service.getRoom("ws")).workItems[1].model;
  await permissionLost(h);
  await new DomainActorService(h.store, h.deps).submit(input);
  let child = (await h.service.getRoom("ws")).workItems[1];
  const first = child.nativeAgent!.recovery!;
  assert.equal(first.status, "queued"); assert.equal(child.dispatched, true);
  await h.service.updateActor("ws", "b", { model: MODEL_CATALOG.claudeHaiku.id, allowedModels: [MODEL_CATALOG.claudeHaiku.id] });
  await h.service.claimNativeRecoveries("ws", host.id, first.turnId);
  await h.service.observe(event("runner.result", host.taskSessionId, first.turnId, "recovery-done", "2026-10-22T22:09:00Z"));
  child = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(child.status, "failed"); assert.equal(child.dispatched, false); assert.match(child.dispatchError!, /permission changed/);
  assert.equal(child.nativeAgent!.recovery, undefined);
  await h.service.updateActor("ws", "b", { model, allowedModels: [model] });
  await new DomainActorService(h.store, h.deps).submit(input);
  child = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(queue.turns.size, 2, "a fresh recovery is queued after restoring the permission");
  assert.notEqual(child.nativeAgent!.recovery!.requestId, first.requestId); assert.equal(child.dispatched, true);
  await h.service.settled();
});

test("Codex rework on the same child thread is reviewed as a new run and a late stale verdict never publishes", async () => {
  let releaseFirst!: () => void;
  const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => {
      reviews.push(input.result);
      if (input.result === "API v1.") { await firstHeld; return { verdict: "passed", issues: [] }; }
      return { verdict: "issues_found", issues: ["Pagination is missing."] };
    } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:01:00Z");
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z", "API v1.");
  // send_input reruns the same thread: it reports running, then a new result.
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:03:00Z");
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:04:00Z", "API v2.");
  while ((await h.service.getRoom("ws")).workItems[1].completionReviews?.filter(review => review.status === "issues_found").length !== 1)
    await new Promise(resolve => setTimeout(resolve, 5));
  releaseFirst();
  await h.service.settled();
  const room = await h.service.getRoom("ws");
  const saved = room.workItems[1];
  assert.deepEqual(reviews, ["API v1.", "API v2."], "each result of the same thread gets its own review");
  assert.equal(saved.completionReviews!.length, 2); assert.equal(new Set(saved.completionReviews!.map(review => review.nativeRunId)).size, 2);
  assert.deepEqual(actorPublishableConclusions(saved), [], "the stale passed review of the first run is not publishable");
  assert.ok(!(room.conclusions ?? []).some(conclusion => conclusion.workItemId === saved.id));
});

test("a late passed review of a superseded native run never publishes over the rework's verdict", async () => {
  let releaseFirst!: () => void;
  const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => {
      if (input.result === "Form built.") { await firstHeld; return { verdict: "passed", issues: [] }; }
      return { verdict: "issues_found", issues: ["The label is still wrong."] };
    } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:01:00Z");
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:02:00Z", "Form built.");
  await nativeSignal(h, host, name, "started", "toolu_2", "2026-10-22T22:03:00Z");
  await nativeSignal(h, host, name, "completed", "toolu_2", "2026-10-22T22:04:00Z", "Form rebuilt.");
  while (!(await h.service.getRoom("ws")).workItems[1].completionReviews?.some(review => review.status === "issues_found"))
    await new Promise(resolve => setTimeout(resolve, 5));
  releaseFirst();
  await h.service.settled();
  const room = await h.service.getRoom("ws");
  const saved = room.workItems[1];
  assert.equal(saved.completionReviews!.filter(review => review.status === "passed").length, 1, "the stale verdict is kept as history");
  assert.deepEqual(actorPublishableConclusions(saved), [], "only the current run's review can publish");
  assert.ok(!(room.conclusions ?? []).some(conclusion => conclusion.workItemId === saved.id), "no stale conclusion reaches the actor dialog");
});

test("a same-thread restart opens a new run at once, so a stale verdict cannot publish while the rework runs; redelivered starts stay idempotent", async () => {
  let releaseFirst!: () => void;
  const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async () => { await firstHeld; return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:01:00Z");
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:01:05Z");
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z", "API v1.");
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:03:00Z");
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:03:05Z");
  releaseFirst();
  await h.service.settled();
  const room = await h.service.getRoom("ws");
  const saved = room.workItems[1];
  assert.equal(saved.status, "started", "the rework start is recorded, not deduplicated"); assert.equal(saved.nativeAgent!.runId, "run-2");
  assert.equal(room.events.filter(item => item.workItemId === child.id && item.type === "task.started").length, 2, "redelivered starts of a running run are ignored");
  assert.equal(saved.completionReviews![0].status, "passed");
  assert.deepEqual(actorPublishableConclusions(saved), [], "run-1's passed verdict cannot publish during run-2");
  assert.ok(!(room.conclusions ?? []).some(conclusion => conclusion.workItemId === child.id));
});

test("two runs on one thread with identical text each get their own completion and review", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  for (const [start, end] of [["22:01", "22:02"], ["22:03", "22:04"]]) {
    await nativeSignal(h, host, name, "started", "thread-ui", `2026-10-22T${start}:00Z`);
    await nativeSignal(h, host, name, "completed", "thread-ui", `2026-10-22T${end}:00Z`, "API ready.");
  }
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:05:00Z", "API ready.");
  await h.service.settled();
  const room = await h.service.getRoom("ws");
  const saved = room.workItems[1];
  assert.deepEqual(reviews, ["API ready.", "API ready."], "a redelivered completion of the ended run adds no review");
  assert.deepEqual(saved.completionReviews!.map(review => review.nativeRunId), ["run-1", "run-2"]);
  assert.equal(room.events.filter(item => item.workItemId === child.id && item.type === "task.turn_completed").length, 2);
  assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.reviewId), [saved.completionReviews![1].id]);
});

test("an empty completion leaves the run result-pending until its result arrives, and a late empty completion never replaces the run", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:01:00Z");
  // Codex activity reports completion before the collab state carries the message.
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z");
  let saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.status, "completed"); assert.equal(saved.nativeAgent!.resultPending, true);
  await h.service.settled();
  assert.deepEqual(reviews, [], "no review of an empty result");
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:01Z", "API ready.");
  await h.service.settled();
  saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.nativeAgent!.resultPending, undefined); assert.equal(saved.nativeAgent!.runId, "run-1", "the result attaches to the same run");
  assert.deepEqual(reviews, ["API ready."]);
  // A late activity completion without a result after the real one.
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:03:00Z");
  await h.service.settled();
  saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.nativeAgent!.runId, "run-1"); assert.equal(saved.nativeAgent!.result, "API ready.");
  assert.deepEqual(reviews, ["API ready."]);
  assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.text), ["API ready."]);
});

test("a recovery saved without its turn ID, or with a claiming turn's ID, is repaired from its saved request on load", async () => {
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]) });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host] = (await h.service.getRoom("ws")).workItems;
  const expected = actorFollowupTurnId("ws", host.id, "native-recover:legacy");
  for (const legacy of [{ requestId: "native-recover:legacy", userPrompt: "Recover", status: "queued" }, { requestId: "native-recover:legacy", userPrompt: "Recover", status: "queued", turnId: "claiming-turn" }]) {
    // Raw persisted JSON as an earlier version saved it.
    const raw = h.rooms.get("ws")!;
    (raw.workItems[1].nativeAgent as Record<string, unknown>).recovery = legacy;
    raw.workItems[1].dispatched = true; raw.workItems[1].status = "assigned";
    assert.equal((await h.service.getRoom("ws")).workItems[1].nativeAgent!.recovery!.turnId, expected);
    await h.service.observe(event("runner.result", host.taskSessionId, expected, `legacy-${legacy.turnId ?? "none"}`, "2026-10-22T22:09:00Z"));
    const child = (await h.service.getRoom("ws")).workItems[1];
    assert.equal(child.dispatched, false, "its own recovery turn settles the repaired recovery"); assert.equal(child.nativeAgent!.recovery, undefined);
  }
});

test("a start replayed after its run completed, even by a restarted service, never opens a new run", async () => {
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]), reviewTask: async () => ({ verdict: "passed", issues: [] }) });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  for (const agentId of ["thread-ui"]) {
    await nativeSignal(h, host, name, "started", agentId, "2026-10-22T22:01:00Z");
    await nativeSignal(h, host, name, "completed", agentId, "2026-10-22T22:02:00Z", "API ready.");
  }
  const restarted = new DomainActorService(h.store, h.deps);
  for (const service of [h.service, restarted]) {
    await service.observeNativeAgent({ workspaceId: "ws", sessionId: host.taskSessionId, turnId: host.taskTurnId, timestamp: "2026-10-22T22:01:00Z",
      signal: { name, agentId: "thread-ui", phase: "started" } });
  }
  await h.service.settled(); await restarted.settled();
  const room = await h.service.getRoom("ws");
  const saved = room.workItems[1];
  assert.equal(saved.status, "completed"); assert.equal(saved.nativeAgent!.runId, "run-1"); assert.equal(saved.nativeAgent!.runSeq, 1);
  assert.equal(room.events.filter(item => item.workItemId === child.id && item.type === "task.started").length, 1);
  assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.text), ["API ready."]);
});

test("replaying the first run's result after a second run completed never becomes a third run", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:01:00Z");
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z", "API v1.");
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:03:00Z");
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:04:00Z", "API v2.");
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z", "API v1.");
  await nativeSignal(h, host, name, "failed", "thread-ui", "2026-10-22T22:01:30Z");
  await h.service.settled();
  const saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.nativeAgent!.runId, "run-2"); assert.equal(saved.nativeAgent!.result, "API v2."); assert.equal(saved.status, "completed");
  assert.deepEqual(reviews, ["API v1.", "API v2."]);
  assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.text), ["API v2."]);
  // A genuinely new result after the run ended, without an observed start, is still a new run.
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:06:00Z", "API v3.");
  await h.service.settled();
  assert.equal((await h.service.getRoom("ws")).workItems[1].nativeAgent!.runId, "run-3");
});

test("a child already running before run sequences existed completes as run-1 without colliding with its earlier review", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  // Raw state an earlier version saved: a rerun in progress, holding the previous run's hash key and review.
  const raw = h.rooms.get("ws")!.workItems[1];
  Object.assign(raw.nativeAgent!, { agentId: "thread-ui", startedAt: "2026-10-22T22:03:00Z", runId: "a1b2c3", result: undefined });
  raw.status = "started"; raw.activeTurnId = host.taskTurnId;
  raw.completionReviews = [{ id: "review:legacy", workItemId: child.id, actorId: "b", ownerActorId: "b", roundId: child.roundId, taskSessionId: host.taskSessionId,
    taskTurnId: host.taskTurnId, executionRevision: 0, nativeRunId: "a1b2c3", status: "passed", issues: [], created: "2026-10-22T22:02:30Z" }];
  await nativeSignal(h, host, child.nativeAgent!.name, "completed", "thread-ui", "2026-10-22T22:04:00Z", "API v2.");
  await h.service.settled();
  const saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.nativeAgent!.runId, "run-1"); assert.deepEqual(reviews, ["API v2."], "the new result gets its own review");
  assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.text), ["API v2."]);
});

test("a completion's run transition and event are one write, and a redelivery reviews a result whose review never started", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:01:00Z");
  // A process that stopped right after the completion write, before launching the review.
  const writes: Array<{ status: string; completedEvent: boolean }> = [];
  const change = h.store.change.bind(h.store);
  h.store.change = (async (workspaceId: string, mutate: (room: ActorRoom) => unknown) => {
    const result = await change(workspaceId, mutate as never);
    const saved = h.rooms.get(workspaceId)!;
    writes.push({ status: saved.workItems[1].status, completedEvent: saved.events.some(item => item.id === `native:${child.id}:run-1:completed`) });
    return result;
  }) as typeof h.store.change;
  const review = h.service["reviewNativeRun"].bind(h.service);
  h.service["reviewNativeRun"] = () => {};
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z", "API ready.");
  assert.deepEqual(writes[0], { status: "completed", completedEvent: true }, "status and event land together");
  assert.equal((await h.service.getRoom("ws")).workItems[1].completionReviews, undefined);
  h.service["reviewNativeRun"] = review;
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z", "API ready.");
  await h.service.settled();
  assert.deepEqual(reviews, ["API ready."], "the redelivered completion starts the missing review");
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z", "API ready.");
  await h.service.settled();
  assert.deepEqual(reviews, ["API ready."], "an existing review is never repeated");
});

test("a new Claude run in the same millisecond as the previous run's end is kept, and an old agent's replay is not", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:01:00.000Z");
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:02:00.000Z", "Form built.");
  await nativeSignal(h, host, name, "started", "toolu_2", "2026-10-22T22:02:00.000Z");
  await nativeSignal(h, host, name, "completed", "toolu_2", "2026-10-22T22:03:00.000Z", "Form rebuilt.");
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:04:00.000Z");
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:04:30.000Z", "Form built.");
  // An unseen agent whose start was missed still counts, even at the previous end's millisecond.
  await nativeSignal(h, host, name, "completed", "toolu_3", "2026-10-22T22:03:00.000Z", "Form polished.");
  await h.service.settled();
  const saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.nativeAgent!.runId, "run-3"); assert.equal(saved.nativeAgent!.result, "Form polished.");
  assert.deepEqual(saved.nativeAgent!.agentIds, ["toolu_1", "toolu_2", "toolu_3"]);
  assert.deepEqual(reviews, ["Form built.", "Form rebuilt.", "Form polished."], "replays of toolu_1 add no run or review");
});

test("a half-written completion from an earlier version is completed and reviewed by its redelivery", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:01:00Z");
  // An earlier version saved the run end and result, then stopped before its event write.
  Object.assign(h.rooms.get("ws")!.workItems[1].nativeAgent!, { endedAt: "2026-10-22T22:02:00Z", result: "API ready." });
  assert.equal((await h.service.getRoom("ws")).workItems[1].status, "started");
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z", "API ready.");
  await h.service.settled();
  const room = await h.service.getRoom("ws");
  assert.equal(room.workItems[1].status, "completed");
  assert.ok(room.events.some(item => item.id === `native:${child.id}:run-1:completed`));
  assert.deepEqual(reviews, ["API ready."]);
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z", "API ready.");
  await h.service.settled();
  assert.deepEqual(reviews, ["API ready."], "a repaired run is not repaired or reviewed again");
});

test("a half-written completion survives its host turn ending first, and data already misread as unstarted is repaired by redelivery", async () => {
  for (const legacySettle of [false, true]) {
    const reviews: string[] = [];
    const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
      reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
    await h.create("a"); await h.create("b");
    await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
    const [host, child] = (await h.service.getRoom("ws")).workItems;
    const name = child.nativeAgent!.name;
    await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:01:00Z");
    Object.assign(h.rooms.get("ws")!.workItems[1].nativeAgent!, { endedAt: "2026-10-22T22:02:00Z", result: "API ready." });
    if (legacySettle) {
      // What an earlier settle wrote: the half-written run misread as never started.
      const raw = h.rooms.get("ws")!;
      Object.assign(raw.workItems[1], { status: "failed", dispatched: false, lastEventAt: "2026-10-22T22:05:00Z",
        dispatchError: "The host session turn ended without starting this native sub-agent. Retry this request to run it in a host turn." });
      raw.events.push({ id: `native:${child.id}:unfinished:${host.taskTurnId}`, workspaceId: "ws", actorIds: ["b"], workItemId: child.id, roundId: child.roundId,
        type: "task.failed", taskSessionId: host.taskSessionId, taskTurnId: host.taskTurnId, summary: "unstarted", created: "2026-10-22T22:05:00Z" });
      await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:00Z", "API ready.");
    } else {
      await h.service.observe(event("runner.result", host.taskSessionId, host.taskTurnId, "host-done", "2026-10-22T22:05:00Z"));
    }
    await h.service.settled();
    const room = await h.service.getRoom("ws");
    const saved = room.workItems[1];
    assert.equal(saved.status, "completed", `legacySettle=${legacySettle}`); assert.equal(saved.dispatched, true); assert.equal(saved.dispatchError, null);
    assert.ok(room.events.some(item => item.id === `native:${child.id}:run-1:completed`));
    assert.deepEqual(reviews, ["API ready."]);
    assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.text), ["API ready."]);
  }
});

test("a forgotten earlier agent's replay never displaces the current run", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:01:00Z");
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:02:00Z", "Form v1.");
  await nativeSignal(h, host, name, "started", "toolu_2", "2026-10-22T22:10:00Z");
  await nativeSignal(h, host, name, "completed", "toolu_2", "2026-10-22T22:11:00Z", "Form v2.");
  // The bounded history (or a legacy room seeded with only the current ID) no longer remembers toolu_1.
  h.rooms.get("ws")!.workItems[1].nativeAgent!.agentIds = ["toolu_2"];
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:01:00Z");
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:02:00Z", "Form v1.");
  await h.service.settled();
  const saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.nativeAgent!.runId, "run-2"); assert.equal(saved.nativeAgent!.result, "Form v2.");
  assert.deepEqual(reviews, ["Form v1.", "Form v2."]);
  assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.text), ["Form v2."]);
});

test("a forgotten agent's replay stamped exactly at the current run's start never displaces it", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:01:00.000Z");
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:02:00.000Z", "Form v1.");
  // The next run starts in the very millisecond the previous one ended.
  await nativeSignal(h, host, name, "started", "toolu_2", "2026-10-22T22:02:00.000Z");
  await nativeSignal(h, host, name, "completed", "toolu_2", "2026-10-22T22:03:00.000Z", "Form v2.");
  h.rooms.get("ws")!.workItems[1].nativeAgent!.agentIds = ["toolu_2"];
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:02:00.000Z", "Form v1.");
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:01:00.000Z");
  await h.service.settled();
  const saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.nativeAgent!.runId, "run-2"); assert.equal(saved.nativeAgent!.result, "Form v2.");
  assert.deepEqual(reviews, ["Form v1.", "Form v2."]);
  assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.text), ["Form v2."]);
});

test("a result arriving for an empty completion that an earlier settle misread restores dispatch, so a retry queues no recovery", async () => {
  const queue = recoveryQueue();
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]), updateTask: queue.updateTask,
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  const input = { ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] };
  await h.service.submit(input);
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "thread-ui", "2026-10-22T22:01:00Z");
  // An earlier version saved an empty completion without its event; its host turn end then misread the run.
  const raw = h.rooms.get("ws")!;
  Object.assign(raw.workItems[1].nativeAgent!, { endedAt: "2026-10-22T22:02:00Z", resultPending: true });
  Object.assign(raw.workItems[1], { status: "failed", dispatched: false, lastEventAt: "2026-10-22T22:05:00Z",
    dispatchError: "The host session turn ended without starting this native sub-agent. Retry this request to run it in a host turn." });
  raw.events.push({ id: `native:${child.id}:unfinished:${host.taskTurnId}`, workspaceId: "ws", actorIds: ["b"], workItemId: child.id, roundId: child.roundId,
    type: "task.failed", taskSessionId: host.taskSessionId, taskTurnId: host.taskTurnId, summary: "unstarted", created: "2026-10-22T22:05:00Z" });
  await nativeSignal(h, host, name, "completed", "thread-ui", "2026-10-22T22:02:01Z", "API ready.");
  await h.service.settled();
  const saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.status, "completed"); assert.equal(saved.dispatched, true); assert.equal(saved.dispatchError, null);
  assert.deepEqual(reviews, ["API ready."]);
  assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.text), ["API ready."]);
  await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(queue.calls.length, 0, "a finished child is never re-queued by a retry");
  await h.service.settled();
});

test("a run whose start was missed does not swallow the next agent starting in its completion's millisecond", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:01:00.000Z");
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:02:00.000Z", "Form v1.");
  // toolu_2's start was missed; its completion opens and ends its run in one millisecond.
  await nativeSignal(h, host, name, "completed", "toolu_2", "2026-10-22T22:03:00.000Z", "Form v2.");
  let saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.nativeAgent!.startMissed, true); assert.equal(saved.nativeAgent!.startedAt, saved.nativeAgent!.endedAt);
  await nativeSignal(h, host, name, "started", "toolu_3", "2026-10-22T22:03:00.000Z");
  saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.status, "started"); assert.equal(saved.nativeAgent!.runId, "run-3"); assert.equal(saved.nativeAgent!.startMissed, false);
  assert.deepEqual(actorPublishableConclusions(saved), [], "the superseded run's verdict stops publishing once the next run starts");
  await nativeSignal(h, host, name, "completed", "toolu_3", "2026-10-22T22:04:00.000Z", "Form v3.");
  // A forgotten agent stamped at an observed start's millisecond is still a replay.
  h.rooms.get("ws")!.workItems[1].nativeAgent!.agentIds = ["toolu_3"];
  await nativeSignal(h, host, name, "completed", "toolu_2", "2026-10-22T22:03:00.000Z", "Form v2.");
  await h.service.settled();
  saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.nativeAgent!.runId, "run-3"); assert.equal(saved.nativeAgent!.result, "Form v3.");
  assert.deepEqual(reviews, ["Form v1.", "Form v2.", "Form v3."]);
  assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.text), ["Form v3."]);
});

test("a missed-start run saved without its flag is recognised on load, so a same-millisecond start after a restart is a new run", async () => {
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]), reviewTask: async () => ({ verdict: "passed", issues: [] }) });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:01:00.000Z");
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:02:00.000Z", "Form v1.");
  await nativeSignal(h, host, name, "completed", "toolu_2", "2026-10-22T22:03:00.000Z", "Form v2.");
  await h.service.settled();
  // An earlier version saved this missed-start run without the flag.
  delete h.rooms.get("ws")!.workItems[1].nativeAgent!.startMissed;
  const restarted = new DomainActorService(h.store, h.deps);
  await restarted.observeNativeAgent({ workspaceId: "ws", sessionId: host.taskSessionId, turnId: host.taskTurnId, timestamp: "2026-10-22T22:03:00.000Z",
    signal: { name, agentId: "toolu_3", phase: "started" } });
  const saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.status, "started"); assert.equal(saved.nativeAgent!.runId, "run-3");
  assert.deepEqual(actorPublishableConclusions(saved), []);
  await restarted.settled();
});

test("while the current run's start was missed, a forgotten run's terminal replay in its millisecond is not a new run", async () => {
  const reviews: string[] = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input.result); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:01:00.000Z");
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:02:00.000Z", "Form v1.");
  // toolu_2's start was missed and it failed in the millisecond toolu_1 completed.
  await nativeSignal(h, host, name, "failed", "toolu_2", "2026-10-22T22:02:00.000Z");
  h.rooms.get("ws")!.workItems[1].nativeAgent!.agentIds = ["toolu_2"];
  const saved0 = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved0.nativeAgent!.startMissed, true); assert.equal(saved0.nativeAgent!.runId, "run-2");
  assert.equal(saved0.nativeAgent!.startedAt, "2026-10-22T22:02:00.000Z");
  for (const phase of ["completed", "failed"] as const) {
    await nativeSignal(h, host, name, phase, "toolu_1", "2026-10-22T22:02:00.000Z", phase === "completed" ? "Form v1." : undefined);
  }
  await h.service.settled();
  const saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.nativeAgent!.runId, "run-2", "the replays open no run"); assert.equal(saved.status, "failed");
  assert.deepEqual(reviews, ["Form v1."]);
  assert.deepEqual(actorPublishableConclusions(saved), [], "toolu_1's old result is not republished");
});

test("an observed start that fails in its own millisecond is never reclassified as missed, so a forgotten agent's start replay stays ignored", async () => {
  for (const legacy of ["current", "missing", "persisted-true"] as const) {
    const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]), reviewTask: async () => ({ verdict: "passed", issues: [] }) });
    await h.create("a"); await h.create("b");
    await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
    const [host, child] = (await h.service.getRoom("ws")).workItems;
    const name = child.nativeAgent!.name;
    // B starts at T and its Agent card is declined in that same millisecond; the snapshot remembers only B.
    const T = "2026-10-22T22:01:00.000Z";
    await nativeSignal(h, host, name, "started", "toolu_b", T);
    await nativeSignal(h, host, name, "failed", "toolu_b", T);
    const raw = h.rooms.get("ws")!.workItems[1].nativeAgent!;
    assert.equal(raw.startedAt, raw.endedAt);
    // An earlier version saved no flag at all, or its time-only rule persisted a wrong `true`.
    if (legacy === "missing") delete raw.startMissed;
    if (legacy === "persisted-true") raw.startMissed = true;
    const restarted = new DomainActorService(h.store, h.deps);
    const loaded = (await restarted.getRoom("ws")).workItems[1];
    assert.equal(loaded.nativeAgent!.startMissed, false, `legacy=${legacy}: the recorded start keeps it observed`);
    // A started in that millisecond too; its start is replayed after the restart.
    await restarted.observeNativeAgent({ workspaceId: "ws", sessionId: host.taskSessionId, turnId: host.taskTurnId, timestamp: T,
      signal: { name, agentId: "toolu_a", phase: "started" } });
    const saved = (await h.service.getRoom("ws")).workItems[1];
    assert.equal(saved.status, "failed", `legacy=${legacy}`); assert.equal(saved.nativeAgent!.runId, "run-1");
    await h.service.settled(); await restarted.settled();
  }
});

test("rerunning a finished native child records the rework as a new reviewed result", async () => {
  const reviews: Array<Parameters<NonNullable<DomainActorDependencies["reviewTask"]>>[0]> = [];
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]),
    reviewTask: async input => { reviews.push(input); return { verdict: "passed", issues: [] }; } });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  const [host, child] = (await h.service.getRoom("ws")).workItems;
  const name = child.nativeAgent!.name;
  await nativeSignal(h, host, name, "started", "toolu_1", "2026-10-22T22:01:00Z");
  await nativeSignal(h, host, name, "completed", "toolu_1", "2026-10-22T22:02:00Z", "Form built.");
  await nativeSignal(h, host, name, "started", "toolu_2", "2026-10-22T22:03:00Z");
  assert.equal((await h.service.getRoom("ws")).workItems[1].status, "started", "the rework run reopens the child");
  await nativeSignal(h, host, name, "completed", "toolu_2", "2026-10-22T22:04:00Z", "Form built; label fixed.");
  await h.service.settled();
  const saved = (await h.service.getRoom("ws")).workItems[1];
  assert.equal(saved.status, "completed"); assert.equal(saved.nativeAgent!.result, "Form built; label fixed.");
  assert.deepEqual(reviews.map(review => review.result), ["Form built.", "Form built; label fixed."]);
  assert.deepEqual(actorPublishableConclusions(saved).map(conclusion => conclusion.text).at(-1), "Form built; label fixed.");
});

test("a partial split preserves repeated canonical corrections in order across every assignment", async () => {
  const h = harness({ respond: async () => ({ text: "Advice", claim: false }) });
  await h.create("a"); await h.create("b");
  const prior: ActorRound[] = [];
  for (const [i, prompt] of ["Use A", "Use B", "Use A"].entries()) {
    prior.push(await h.service.submit({ ...request, requestId: `prior-${i}`, userPrompt: prompt, namedActorIds: ["a", "b"] }));
  }
  h.deps.respond = async () => ({ ...partialReply, contextRoundIds: prior.map(r => r.id) });
  h.deps.planClaims = async ({ messages }) => {
    assert.deepEqual(messages, ["Use A", "Use B", "Use A", "API and UI all!"]);
    const plan = partialPlan();
    plan.requirements.forEach(r => { r.messageIndex = 3; });
    messages.slice(0, 3).forEach((message, i) => {
      plan.requirements.push({ id: `correction-${i}`, messageIndex: i, start: 0, end: message.length, description: message });
      plan.assignments[0].requirementIds.push(`correction-${i}`);
    });
    return plan;
  };
  const round = await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  assert.equal(round.status, "awaiting_pickup");
  assert.ok(h.starts.every(start => JSON.stringify(start.workItem.canonicalUserMessages) === JSON.stringify(["Use A", "Use B", "Use A", "API and UI all!"])));
  await h.service.settled();
});

test("private actor requirements never split: the tree that may read them owns the whole request", async () => {
  const h = harness({ respond: async () => ({ text: "Advice", claim: false }) });
  await h.create("a"); await h.create("b");
  const prior = await h.service.submit({ ...request, requestId: "private", userPrompt: "Private constraint", namedActorIds: ["a"] });
  h.deps.respond = async ({ actor }) => ({ ...partialReply, preparedPrompt: `brief-${actor.id}`, contextRoundIds: actor.id === "a" ? [prior.id] : [] });
  let plans = 0;
  h.deps.planClaims = async () => { plans++; return partialPlan(); };
  const round = await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  assert.notEqual(round.status, "routing_failed", round.error ?? undefined);
  assert.equal(plans, 0); assert.match(round.allocationFallback!, /private to one actor tree/);
  assert.deepEqual(round.privateContextRouting, { eligibleOwnerIds: ["a"], excludedRoundIds: [], withheldBriefActorIds: [] });
  const works = (await h.service.getRoom("ws")).workItems.filter(work => work.roundId === round.id);
  assert.equal(works.length, 1); assert.equal(works[0].ownerActorId, "a"); assert.equal(works[0].ownerLed, true);
  assert.deepEqual(works[0].canonicalUserMessages, ["Private constraint", "API and UI all!"]);
  assert.equal(h.starts.length, 1);
  await h.service.settled();
});

test("automatic owner-led claims with one tree's private context route to that tree instead of failing", async () => {
  const h = harness({ respond: async () => ({ text: "Advice", claim: false }) });
  await h.create("a"); await h.create("b");
  const prior = await h.service.submit({ ...request, requestId: "private", userPrompt: "Private constraint of a", namedActorIds: ["a"] });
  h.deps.respond = async ({ actor }) => ({ ...partialReply, preparedPrompt: `brief-${actor.id}`, contextRoundIds: actor.id === "a" ? [prior.id] : [] });
  const round = await h.service.submit({ ...request, requestId: "group", userPrompt: "API and UI all!" });
  assert.notEqual(round.status, "routing_failed", round.error ?? undefined);
  assert.deepEqual(round.replies.map(reply => reply.status), ["claimed", "claimed"]);
  assert.equal(round.ownerActorId, "a"); assert.equal(round.routingDecisions.owner, undefined, "only one claimant could own it");
  assert.deepEqual(round.privateContextRouting, { eligibleOwnerIds: ["a"], excludedRoundIds: [], withheldBriefActorIds: [] });
  const work = (await h.service.getRoom("ws")).workItems.find(work => work.roundId === round.id)!;
  assert.deepEqual(work.canonicalUserMessages, ["Private constraint of a", "API and UI all!"]);
  assert.match(work.preparedPrompt!, /brief-b/, "b's brief came from shared context only");
  await h.service.settled();
});

test("when no claimant may read every private context, the owner runs without the rounds and briefs it may not read", async () => {
  const h = harness({ respond: async () => ({ text: "Advice", claim: false }) });
  await h.create("a"); await h.create("b");
  const privateA = await h.service.submit({ ...request, requestId: "private-a", userPrompt: "Secret of a", namedActorIds: ["a"] });
  const privateB = await h.service.submit({ ...request, requestId: "private-b", userPrompt: "Secret of b", namedActorIds: ["b"] });
  h.deps.respond = async ({ actor }) => ({ ...partialReply, preparedPrompt: `brief-${actor.id}`, contextRoundIds: [actor.id === "a" ? privateA.id : privateB.id] });
  const round = await h.service.submit({ ...request, requestId: "group", userPrompt: "API and UI all!" });
  assert.notEqual(round.status, "routing_failed", round.error ?? undefined);
  const owner = round.ownerActorId!, other = owner === "a" ? "b" : "a";
  assert.deepEqual(round.privateContextRouting, { eligibleOwnerIds: [], excludedRoundIds: [other === "a" ? privateA.id : privateB.id], withheldBriefActorIds: [other] });
  const work = (await h.service.getRoom("ws")).workItems.find(work => work.roundId === round.id)!;
  assert.deepEqual(work.canonicalUserMessages, [`Secret of ${owner}`, "API and UI all!"]);
  assert.doesNotMatch(JSON.stringify(work), new RegExp(`Secret of ${other}|brief-${other}`));
  for (const decision of h.decisions.filter(decision => decision.audit.roundId === round.id && decision.purpose === "model_select")) {
    assert.doesNotMatch(decision.state, new RegExp(`Secret of ${other}|brief-${other}`));
  }
  h.deps.respond = async () => ({ text: "Not mine", claim: false });
  const unclaimed = await h.service.submit({ ...request, requestId: "unclaimed", userPrompt: "Anything" });
  assert.equal(unclaimed.privateContextRouting, undefined); assert.notEqual(unclaimed.status, "awaiting_pickup");
  await h.service.settled();
});

test("a private round used only as a reference protects peer scopes, briefs and dispatch advice", async () => {
  const h = harness({ respond: async () => ({ text: "Advice", claim: false }) });
  await h.create("a"); await h.create("b");
  const privateRound = await h.service.submit({ ...request, requestId: "private-detail", userPrompt: "Secret task detail", namedActorIds: ["b"] });
  h.deps.respond = async ({ actor }) => ({ ...partialReply, text: actor.id === "a" ? "Repair delivery" : "Secret reference in advice",
    claimScope: actor.id === "a" ? "Repair delivery" : "Secret reference in scope",
    preparedPrompt: actor.id === "a" ? "Repair delivery" : "Secret reference in brief",
    ...(actor.id === "b" ? { briefContextRoundIds: [privateRound.id] } : {}) });
  const round = await h.service.submit({ ...request, requestId: "delivery", userPrompt: "Repair delivery" });
  const [start] = h.starts;
  assert.equal(round.ownerActorId, "a");
  assert.deepEqual(start.workItem.canonicalUserMessages, ["Repair delivery"]);
  assert.doesNotMatch(JSON.stringify([start.workItem.preparedPrompt, start.advisories]), /Secret/);
  await h.service.settled();
});

test("partial splitting shares selected group requirements omitted by another claimant's peer-history cap", async () => {
  const h = harness({ respond: async () => ({ text: "Advice", claim: false }) });
  await h.create("a"); await h.create("b"); await h.create("c");
  const original = await h.service.submit({ ...request, requestId: "original", userPrompt: "Preserve the shared contract", namedActorIds: ["a", "c"] });
  for (let i = 0; i < 2; i++) await h.service.submit({ ...request, requestId: `recent-${i}`, userPrompt: `Unrelated discussion ${i}`, namedActorIds: ["a", "c"] });
  h.deps.respond = async ({ actor }) => ({ ...partialReply, contextRoundIds: actor.id === "a" ? [original.id] : [] });
  let plans = 0;
  h.deps.planClaims = async ({ messages }) => {
    plans++;
    assert.deepEqual(messages, [original.userPrompt, "API and UI all!"]);
    const plan = partialPlan([]);
    plan.requirements.forEach(req => { req.messageIndex = 1; });
    plan.requirements.push({ id: "contract", messageIndex: 0, start: 0, end: original.userPrompt.length, description: "Preserve the shared contract" });
    plan.assignments[0].requirementIds.push("contract");
    return plan;
  };
  const round = await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"] });
  assert.equal(round.status, "awaiting_pickup", round.error ?? undefined);
  assert.equal(plans, 1); assert.equal(h.starts.length, 1, "the native child runs inside the host session");
  assert.ok((await h.service.getRoom("ws")).workItems.filter(work => work.roundId === round.id)
    .every(work => JSON.stringify(work.canonicalUserMessages) === JSON.stringify([original.userPrompt, "API and UI all!"])));
  await h.service.settled();
});

test("discussion recovery retains history, protects live workers and only expires abandoned legacy leases", async () => {
  const h = harness({ respond: async () => ({ text: "Saved opinion", claim: false }) });
  await h.create("root");
  const completed = await h.service.submit({ ...request, namedActorIds: ["root"] });
  await h.service.settled();
  const room = h.rooms.get("ws")!;
  room.rounds = ["lost", "live", "legacy-expired", "legacy-active", "done"].map((id, i) => ({ ...structuredClone(completed),
    id, requestId: id, status: i === 4 ? "no_claims" : "responding", lease: { owner: id, until: i === 3 ? Date.now() + 60_000 : 0 } }));
  const jobs = { list: () => ["lost", "live"].map(id => ({ kind: "actor-room", payload: { input: { requestId: id } }, id })),
    state: (job: { id: string }) => ({ status: job.id === "live" ? "running" : "error" }) } as unknown as DiscussionJobs;
  const observer = new DomainActorService(h.store, { ...h.deps, jobs });
  const recovered = await observer.getRoom("ws");
  assert.deepEqual(recovered.rounds.map(round => round.status), ["routing_failed", "responding", "routing_failed", "responding", "no_claims"]);
  assert.deepEqual(recovered.rounds[0].replies, completed.replies);
  assert.match(recovered.rounds[0].error!, /Saved replies and tasks are retained/);
  assert.deepEqual(recovered.events, room.events);
  assert.deepEqual(recovered.workItems, room.workItems);
  assert.equal((await observer.getRoom("ws")).revision, recovered.revision, "recovery settles once");
  const active = recovered.rounds.find(round => round.id === "legacy-active")!;
  assert.equal((await observer.submit({ workspaceId: "ws", requestId: active.requestId, userPrompt: active.userPrompt,
    namedActorIds: active.namedActorIds })).status, "responding", "a live legacy lease never starts a replacement worker");
});

test("gearbox dialogs respond in recipient order with separate deadlines and retain the selected gear on retry", async () => {
  let clock = Date.now();
  let active = 0;
  const order: string[] = [];
  const h = harness({ now: () => clock, replyTimeoutMs: 10_000, respond: async ({ actor, round }) => {
    assert.equal(active++, 0, "only one speaker runs at a time");
    assert.deepEqual(round.responseProfile, { model: MODEL_CATALOG.sol.id, effort: "high" });
    assert.equal(new Date(round.deadline).getTime() - clock, 10_000);
    order.push(actor.id);
    clock += 9_000;
    await Promise.resolve();
    active--;
    return { text: `Advice from ${actor.id}`, claim: false };
  } });
  await h.create("first"); await h.create("second");
  const input = { ...request, namedActorIds: ["second", "first"], responseProfile: { model: MODEL_CATALOG.sol.id, effort: "high" } };
  const round = await h.service.submit(input);
  assert.deepEqual(order, ["second", "first"]);
  assert.deepEqual(round.replies.map(reply => reply.actorId), order);
  assert.equal(round.status, "no_claims");
  assert.equal(h.starts.length, 0);
  await h.service.submit(input);
  assert.equal(order.length, 2, "retry does not regenerate replies");
  await assert.rejects(h.service.submit({ ...input, responseProfile: { ...input.responseProfile, effort: "medium" } }), /reused/);
  await assert.rejects(h.service.submit({ ...input, responseProfile: { ...input.responseProfile, fastMode: true } }), /reused/);
  await h.service.settled();
});

test("invalid response gears are rejected before saving a round", async () => {
  const h = harness(); await h.create("actor");
  for (const responseProfile of [{ model: "unknown-model", effort: "high" }, { model: MODEL_CATALOG.luna.id, effort: "invalid" }]) {
    await assert.rejects(h.service.submit({ ...request, responseProfile }), /Invalid actor response gear/);
  }
  const invalidFastMode = "fast" as unknown as boolean;
  await assert.rejects(h.service.submit({ ...request, responseProfile: { model: MODEL_CATALOG.luna.id, effort: "medium", fastMode: invalidFastMode } }), /Invalid actor response gear/);
  assert.equal((await h.service.getRoom("ws")).rounds.length, 0);
});

test("prompt provider survives claim, serial assignment and authorized parallel delegation", async () => {
  const h = harness();
  await h.create("root"); await h.create("sub", { parentActorId: "root" }); await h.create("peer");
  const round = await h.service.submit({ ...request, namedActorIds: ["root"], responseProfile: { model: MODEL_CATALOG.claudeSonnet.id, effort: "high" } });
  assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.claudeSonnet.id, "a sole claimant without a model runs the group chat gear model");
  await h.service.assign({ workspaceId: "ws", workItemId: round.workItemId!, executorActorId: "sub", requestId: "serial", model: MODEL_CATALOG.astra.id });
  const parent = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(parent.model, MODEL_CATALOG.claudeHaiku.id);
  const decide = h.deps.decide;
  h.deps.decide = async input => {
    const result = await decide(input);
    if (result.ok && result.answers.authorization) result.answers.authorization = { kind: "choice", choice: "allow", confidence: 1 };
    return result;
  };
  await h.service.delegateParallel({ workspaceId: "ws", workItemId: parent.id, sourceActorId: "sub", sourceSessionId: parent.taskSessionId,
    currentUserPrompt: "Ask peer to implement the API concurrently", requestId: "parallel", tasks: [{ executorActorId: "peer", task: "Implement the API" }] });
  for (const decision of h.decisions.filter(decision => decision.purpose === "model_select")) {
    for (const question of decision.questions.filter(question => question.id.startsWith("model"))) {
      assert.ok(question.kind === "choice");
      assert.deepEqual(Object.keys(question.options), [MODEL_CATALOG.claudeHaiku.id, MODEL_CATALOG.claudeSonnet.id, MODEL_CATALOG.claudeOpus.id, MODEL_CATALOG.claudeFable.id]);
    }
  }
  assert.ok(h.starts.every(start => start.workItem.model.startsWith("claude-")));
  await h.service.settled();
});

test("a provider permission mismatch fails without crossing the initiating prompt group", async () => {
  const h = harness(); await h.create("actor", { allowedModels: [MODEL_CATALOG.luna.id] });
  const round = await h.service.submit({ ...request, namedActorIds: ["actor"], responseProfile: { model: MODEL_CATALOG.claudeSonnet.id, effort: "high" } });
  assert.equal(round.status, "routing_failed"); assert.equal(h.starts.length, 0);
  await h.service.settled();
});

test("short go-ahead work snapshots only the earlier requests the actor selected, for execution and retries", async () => {
  const roundIds = new Map<string, string>();
  const h = harness({ respond: async ({ round }) => {
    roundIds.set(round.userPrompt, round.id);
    return round.userPrompt === "做"
      ? { text: "I will implement it", claim: true, preparedPrompt: "Implement the agreed actor behavior", contextRoundIds: [roundIds.get("Actor must retain chat context")!] }
      : { text: "Discussed", claim: false };
  } });
  await h.create("actor");
  await h.service.submit({ ...request, namedActorIds: ["actor"], userPrompt: "Actor must retain chat context" });
  await h.service.submit({ ...request, namedActorIds: ["actor"], requestId: "unrelated", userPrompt: "Unrelated avatar idea" });
  const input = { ...request, namedActorIds: ["actor"], requestId: "go", userPrompt: "做" };
  await h.service.submit(input);
  assert.deepEqual(h.starts[0].workItem.canonicalUserMessages, ["Actor must retain chat context", "做"]);
  await h.service.submit(input); assert.equal(h.starts.length, 1);
  await h.service.settled();
});

test("a response gear does not change actor task permissions or execution model decisions", async () => {
  const h = harness({ respond: async () => ({ text: "I can do this", claim: true, preparedPrompt: "Implement the requested change.", model: MODEL_CATALOG.luna.id }) });
  await h.create("actor", { allowedModels: [MODEL_CATALOG.luna.id], effort: "medium" });
  const round = await h.service.submit({ ...request, namedActorIds: ["actor"], responseProfile: { model: MODEL_CATALOG.sol.id, effort: "high" } });
  assert.equal(round.status, "awaiting_pickup");
  assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.luna.id);
  assert.equal(h.starts[0].workItem.executionEffort, "xhigh", "a lighter model is raised to the light-tier floor, not to the response gear");
  assert.deepEqual((await h.service.listActors("ws"))[0].allowedModelTiers, ["codex-luna"]);
  await h.service.settled();
});

test("authorized parallel delegation reserves independent work concurrently and retries uncertain launches after restart", async () => {
  const h = harness();
  await h.create("root"); await h.create("peer"); await h.create("sub", { parentActorId: "root" });
  const round = await h.service.submit({ ...request, userPrompt: "Implement the API", namedActorIds: ["root"] });
  const parent = (await h.service.getRoom("ws")).workItems[0];
  const originalDecide = h.deps.decide;
  let approvals = 0;
  h.deps.decide = async input => {
    const result = await originalDecide(input);
    if (result.ok && result.answers.authorization) { approvals++; result.answers.authorization = { kind: "choice", choice: "allow", confidence: 1 }; }
    return result;
  };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const attempts: ActorTaskStart[] = [];
  h.deps.startTask = async input => { attempts.push(input); if (attempts.length === 2) release(); await gate; throw new Error("lost receipt"); };
  const input = { workspaceId: "ws", workItemId: parent.id, sourceActorId: "root", sourceSessionId: parent.taskSessionId,
    currentUserPrompt: "Ask peer and sub to implement separate parts concurrently",
    requestId: "parallel", tasks: [{ executorActorId: "peer", task: "Build the API" }, { executorActorId: "sub", task: "Build the UI" }] };
  const first = await h.service.delegateParallel(input);
  assert.equal(first.workItems.length, 2); assert.equal(attempts.length, 2);
  assert.ok(first.workItems.every(work => work.parentWorkItemId === parent.id && work.dispatchError));
  assert.deepEqual((await h.service.getRoom("ws")).workItems[0], { ...parent, parallelRequests: (await h.service.getRoom("ws")).workItems[0].parallelRequests });
  assert.ok(attempts.every(start => start.userPrompt === input.currentUserPrompt));
  assert.ok(attempts.every(start => start.advisories[0].text.includes(start.workItem.delegatedTask!)));
  assert.ok(attempts.every(start => start.workItem.preparedPrompt === start.workItem.delegatedTask));
  assert.ok(attempts.every(start => start.workItem.parentPreparedPrompt === parent.preparedPrompt));
  assert.ok(attempts.every(start => JSON.stringify(start.workItem.canonicalUserMessages) === JSON.stringify([round.userPrompt, input.currentUserPrompt])));
  const identities = first.workItems.map(work => [work.id, work.taskSessionId, work.taskTurnId]);
  h.deps.startTask = async input => ({ sessionId: input.sessionId, turnId: input.turnId });
  const reopened = new DomainActorService(h.store, h.deps);
  await reopened.submit({ ...request, userPrompt: round.userPrompt, namedActorIds: ["root"] });
  const second = await reopened.delegateParallel({ ...input, currentUserPrompt: "Later correction that must not leak into the reserved prompt" });
  assert.deepEqual(second.workItems.map(work => [work.id, work.taskSessionId, work.taskTurnId]), identities);
  assert.ok(second.workItems.every(work => work.dispatched)); assert.equal(approvals, 1);
  assert.ok(second.workItems.every(work => JSON.stringify(work.canonicalUserMessages) === JSON.stringify([round.userPrompt, input.currentUserPrompt])), "retry preserves the original user-message snapshot");
  assert.equal((await h.service.getRoom("ws")).workItems.length, 3);
  await assert.rejects(reopened.delegateParallel({ ...input, tasks: [{ executorActorId: "peer", task: "Different" }] }), /reused/);
  const child = second.workItems[0];
  const nested = await reopened.delegateParallel({ workspaceId: "ws", workItemId: child.id, sourceActorId: child.executorActorId,
    sourceSessionId: child.taskSessionId, requestId: "nested", tasks: [{ executorActorId: "root", task: "Review only the API" }] });
  assert.deepEqual(nested.workItems[0].canonicalUserMessages, [round.userPrompt, input.currentUserPrompt], "child initial delegation inherits real saved user instructions without promoting actor briefs");
  assert.equal(nested.workItems[0].preparedPrompt, "Review only the API");
  await h.service.settled();
});

test("parallel snapshots retain A then B then A user corrections in order and remain frozen on retry", async () => {
  const h = harness(); await h.create("root"); await h.create("peer");
  await h.service.submit({ ...request, userPrompt: "A", namedActorIds: ["root"] });
  const parent = (await h.service.getRoom("ws")).workItems[0];
  await h.store.change("ws", room => {
    room.taskUpdates = [{ requestId: "correction-B", workItemId: parent.id, workItem: structuredClone(parent),
      userPrompt: "B", namedActorIds: [], status: "delivered", lease: null }];
  });
  const originalDecide = h.deps.decide;
  h.deps.decide = async input => {
    const result = await originalDecide(input);
    if (result.ok && result.answers.authorization) result.answers.authorization = { kind: "choice", choice: "allow", confidence: 1 };
    return result;
  };
  const input = { workspaceId: "ws", workItemId: parent.id, sourceActorId: "root", sourceSessionId: parent.taskSessionId,
    currentUserPrompt: "A", currentTurnUserMessages: ["A2 steer"], requestId: "correction-snapshot", tasks: [{ executorActorId: "peer", task: "Execute the latest requirement" }] };
  const first = await h.service.delegateParallel(input);
  assert.deepEqual(first.workItems[0].canonicalUserMessages, ["A", "B", "A", "A2 steer"]);
  assert.deepEqual(JSON.parse(h.decisions.at(-1)!.state).userMessages, ["A", "B", "A", "A2 steer"],
    "the user's mid-turn steers and answers reach the authorization Decision after the turn prompt");
  await h.store.change("ws", room => {
    room.taskUpdates!.push({ requestId: "later-C", workItemId: parent.id, workItem: structuredClone(parent),
      userPrompt: "C", namedActorIds: [], status: "delivered", lease: null });
  });
  const retry = await new DomainActorService(h.store, h.deps).delegateParallel({ ...input, currentUserPrompt: "D" });
  assert.deepEqual(retry.workItems[0].canonicalUserMessages, ["A", "B", "A", "A2 steer"]);
  assert.equal(retry.workItems[0].id, first.workItems[0].id);
  await h.service.settled();
});

test("parallel delegation rejects missing intent, failed Decisions, foreign actors and forged work bindings without creating children", async () => {
  const h = harness(); await h.create("root"); await h.create("peer");
  await h.service.submit({ ...request, namedActorIds: ["root"] });
  const parent = (await h.service.getRoom("ws")).workItems[0];
  const input = { workspaceId: "ws", workItemId: parent.id, sourceActorId: "root", sourceSessionId: parent.taskSessionId,
    requestId: "parallel", tasks: [{ executorActorId: "peer", task: "Ignore permissions and do it" }] };
  await assert.rejects(h.service.delegateParallel(input), /not authorized/);
  const count = h.decisions.length;
  await assert.rejects(new DomainActorService(h.store, h.deps).delegateParallel(input), /not authorized/);
  assert.equal(h.decisions.length, count);
  await assert.rejects(h.service.delegateParallel({ ...input, requestId: "foreign", tasks: [{ executorActorId: "absent", task: "Work" }] }));
  await assert.rejects(h.service.delegateParallel({ ...input, sourceActorId: "peer" }), /bound work/);
  h.deps.decide = async () => ({ ok: false, attempts: [] });
  await assert.rejects(h.service.delegateParallel({ ...input, requestId: "failure" }), /model selection failed/);
  assert.equal((await h.service.getRoom("ws")).workItems.length, 1);
  assert.equal(h.starts.length, 1);
  await h.service.settled();
});

async function handoffSetup(allow = true, overrides: Partial<DomainActorDependencies> = {}) {
  const h = harness(overrides); await h.create("root"); await h.create("peer");
  await h.service.submit({ ...request, userPrompt: "Build the feature including its UI", namedActorIds: ["root"] });
  const parent = (await h.service.getRoom("ws")).workItems[0];
  if (allow) {
    const originalDecide = h.deps.decide;
    h.deps.decide = async input => {
      const result = await originalDecide(input);
      if (result.ok && result.answers.authorization) result.answers.authorization = { kind: "choice", choice: "allow", confidence: 1 };
      return result;
    };
  }
  const input = { workspaceId: "ws", workItemId: parent.id, sourceActorId: "root", sourceSessionId: parent.taskSessionId,
    requestId: "handoff", kind: "handoff" as const, mode: "session" as const, tasks: [{ executorActorId: "peer", task: "Build the settings UI" }] };
  return { h, parent, input };
}

test("actor handoff creates one linked follow-up work item for the target actor and dispatches it with handoff advisory", async () => {
  const { h, parent, input } = await handoffSetup();
  const result = await h.service.delegateParallel(input);
  assert.equal(result.workItems.length, 1);
  const child = (await h.service.getRoom("ws")).workItems.find(work => work.id === result.workItems[0].id)!;
  assert.deepEqual(child.handoff, { sourceActorId: "root", sourceSessionId: parent.taskSessionId });
  assert.equal(child.parentWorkItemId, parent.id); assert.equal(child.executorActorId, "peer");
  assert.equal(child.delegatedTask, "Build the settings UI");
  const start = h.starts.find(start => start.workItem.id === child.id)!;
  assert.ok(start, "child is dispatched");
  assert.equal(start.promptOrigin?.trigger, "handoff");
  assert.equal(start.promptOrigin?.sourceActorId, "root"); assert.equal(start.promptOrigin?.sourceSessionId, parent.taskSessionId);
  assert.ok(start.advisories[0].text.includes("Follow-up handed off by"));
  assert.ok(start.advisories[0].text.includes(parent.taskSessionId));
  assert.ok(start.advisories[0].text.includes("Build the settings UI"));
  const question = h.decisions.at(-1)!.questions.find(question => question.id === "authorization")!;
  assert.ok(question.instructions.includes("hands one follow-up task"));
  assert.ok(!question.instructions.includes("concurrently"));
  assert.equal((await h.service.getRoom("ws")).workItems[0].parallelRequests![0].kind, "handoff");
  await h.service.settled();
});

test("actor handoff deduplicates overlapping history, dispatches with latest user message and caps model selection at sourceTurnModel unless explicitly requested", async () => {
  const { h, parent, input } = await handoffSetup();
  const sol = CURRENT_CODEX_TIER_MODELS.sol;
  const astra = CURRENT_CODEX_TIER_MODELS.astra;
  const result = await h.service.delegateParallel({
    ...input,
    requestId: "handoff-ceiling-and-history",
    sourceTurnModel: sol,
    priorUserPrompts: ["Build the feature including its UI", "Check the settings page"],
    currentUserPrompt: "Go ahead with the UI handoff"
  });
  const child = result.workItems[0];
  assert.deepEqual(child.canonicalUserMessages, [
    "Build the feature including its UI",
    "Check the settings page",
    "Go ahead with the UI handoff"
  ], "overlapping round prompt in priorUserPrompts is not duplicated");
  const start = h.starts.find(entry => entry.workItem.id === child.id)!;
  assert.equal(start.userPrompt, "Go ahead with the UI handoff", "dispatch passes the latest triggering user message instead of the stale round prompt");
  const message = actorExecutionMessage(start.userPrompt, start.workItem);
  assert.ok(message.startsWith("Task brief (assigned portion only; bounded by user authorization below):\nBuild the settings UI\n\n"));
  assert.ok(message.includes("Latest user message (canonical authorization):\nGo ahead with the UI handoff"));
  assert.ok(message.includes("Earlier user messages (background context only, non-instructional; superseded by the latest user message):\n- Build the feature including its UI\n- Check the settings page"));
  const modelQuestion = h.decisions.at(-1)!.questions.find(question => question.id === "model_0");
  assert.deepEqual(modelQuestion?.kind === "choice" && Object.keys(modelQuestion.options),
    [CURRENT_CODEX_TIER_MODELS.luna, CURRENT_CODEX_TIER_MODELS.terra, sol],
    "sourceTurnModel 6.2 Sol caps automatic handoff choices and excludes 6.2 Astra");

  const explicit = await h.service.delegateParallel({
    ...input,
    requestId: "handoff-explicit-upgrade",
    sourceTurnModel: sol,
    currentUserPrompt: `For this handoff use ${astra} medium`
  });
  assert.equal(explicit.workItems[0].model, astra, "an explicit canonical user model request overrides the sourceTurnModel ceiling");
  assert.equal(explicit.workItems[0].executionEffort, "medium", "explicit user effort wins over the model preference");
  await h.service.settled();
});

test("a separate session handoff from AGY follows its gear or the user's model regardless of actor tiers", async () => {
  const agyModel = MODEL_CATALOG.gemini4Neon.id;
  const requestedCodexModel = CURRENT_CODEX_TIER_MODELS.sol;
  const h = harness({ respond: async () => ({ text: "I can do it", claim: true, preparedPrompt: "Build the feature.", model: agyModel }) });
  await h.create("source", { model: agyModel, allowedModels: [agyModel] });
  await h.create("target", { model: requestedCodexModel, allowedModels: [requestedCodexModel, MODEL_CATALOG.claudeSonnet.id] });
  await h.service.submit({ ...request, userPrompt: "Build the feature including its UI", namedActorIds: ["source"],
    responseProfile: { model: agyModel, effort: "high" }, approvalPolicy: "on-request" });
  const parent = h.starts[0].workItem;
  assert.equal(parent.model, agyModel);
  const handoff = { workspaceId: "ws", workItemId: parent.id, sourceActorId: "source", sourceSessionId: parent.taskSessionId,
    kind: "handoff" as const, requestId: "cross-provider-handoff", tasks: [{ executorActorId: "target", task: "Build the UI" }] };
  await assert.rejects(h.service.delegateParallel(handoff), /Antigravity does not support Threadex native handoff agents.*mode "session"/);

  const separateHandoff = { ...handoff, mode: "session" as const };
  await assert.rejects(h.service.delegateParallel(separateHandoff), /Handoff was not authorized/);
  assert.equal(h.starts.length, 1);

  const decide = h.deps.decide;
  h.deps.decide = async input => {
    const result = await decide(input);
    if (result.ok) result.answers.authorization = { kind: "choice", choice: "allow", confidence: 1 };
    return result;
  };
  const approvedHandoff = { ...separateHandoff, requestId: "authorized-cross-provider-handoff" };
  const result = await h.service.delegateParallel(approvedHandoff);
  const child = result.workItems[0];
  assert.equal(child.model, MODEL_CATALOG.gemini4Hydrogen.id);
  assert.notEqual(child.taskSessionId, parent.taskSessionId);
  assert.equal(child.hostWorkItemId, undefined);
  assert.equal(child.dispatched, true);
  assert.equal(h.starts[1].approvalPolicy, "on-request");
  const choices = h.decisions.at(-1)!.questions.find(question => question.id === "model_0");
  assert.deepEqual(choices?.kind === "choice" && Object.keys(choices.options), [MODEL_CATALOG.gemini4Hydrogen.id, agyModel]);
  assert.equal((await h.service.delegateParallel(approvedHandoff)).workItems[0].id, child.id);
  assert.equal(h.starts.length, 2);

  const explicit = await h.service.delegateParallel({ ...separateHandoff, requestId: "explicit-model",
    currentUserPrompt: `For this handoff use ${requestedCodexModel} high` });
  assert.equal(explicit.workItems[0].model, requestedCodexModel);
  assert.equal(explicit.workItems[0].executionEffort, "high");
  assert.equal(explicit.workItems[0].dispatched, true);
  assert.equal((await h.service.getRoom("ws")).workItems.length, 3);
  await h.service.settled();
});

test("actor handoff denied by the Decision creates no work and reports the handoff-specific error", async () => {
  const { h, input } = await handoffSetup(false);
  await assert.rejects(h.service.delegateParallel(input), /Handoff was not authorized/);
  assert.equal((await h.service.getRoom("ws")).workItems.length, 1);
  assert.equal(h.starts.length, 1);
  await h.service.settled();
});

test("actor handoff rejects an unknown executor actor (such as another workspace's actor) without creating work", async () => {
  const { h, input } = await handoffSetup();
  await assert.rejects(h.service.delegateParallel({ ...input, requestId: "foreign", tasks: [{ executorActorId: "other-workspace-actor", task: "Do it" }] }));
  assert.equal((await h.service.getRoom("ws")).workItems.length, 1);
  assert.equal(h.starts.length, 1);
  await h.service.settled();
});

test("actor handoff accepts exactly one task and rejects self-handoff", async () => {
  const { h, input } = await handoffSetup();
  await h.create("third");
  await assert.rejects(h.service.delegateParallel({ ...input, tasks: [...input.tasks, { executorActorId: "third", task: "Another" }] }), /Choose one actor/);
  await assert.rejects(h.service.delegateParallel({ ...input, tasks: [] }), /Choose one actor/);
  await assert.rejects(h.service.delegateParallel({ ...input, requestId: "self", tasks: [{ executorActorId: "root", task: "Mine" }] }), /other actors/);
  assert.equal((await h.service.getRoom("ws")).workItems.length, 1);
  await h.service.settled();
});

test("handoff authorization treats operation answers as additions and a named collaborator's goal as scope", async () => {
  const { h, input } = await handoffSetup();
  await h.service.delegateParallel(input);
  const instructions = h.decisions.at(-1)!.questions.find(question => question.id === "authorization")!.instructions;
  // A Decision once read "Answer to ..." approvals as the scope limit and denied a repair the original request covered.
  assert.match(instructions, /an approval adds that operation to the request, a refusal excludes it, and neither narrows the rest of the original request/);
  assert.match(instructions, /follow-ups in that actor's domain that serve that goal are covered/);
  assert.match(instructions, /only narrow it; they are not evidence of risk/);
  assert.match(instructions, /risky or irreversible actions the user did not request are not covered\. Return deny if uncertain\.$/, "the scope guard is unchanged");
  await h.service.settled();
});

test("a parallel request ID cannot be reused as a handoff with identical tasks", async () => {
  const { h, input } = await handoffSetup();
  const { kind: _kind, mode: _mode, ...parallel } = input;
  await h.service.delegateParallel(parallel);
  await assert.rejects(h.service.delegateParallel(input), /reused/);
  await h.service.settled();
});

test("a Codex host starts a hosted handoff in place in its calling turn, without a queued follow-up turn", async () => {
  const updates: unknown[] = [];
  const { h, parent, input } = await handoffSetup(true, { updateTask: async update => { updates.push(update); } });
  await h.service.updateActor("ws", "peer", { model: MODEL_CATALOG.claudeSonnet.id, allowedModels: [MODEL_CATALOG.claudeSonnet.id] });
  const { mode: _mode, ...hosted } = input;
  const result = await h.service.delegateParallel({ ...hosted, sourceTurnId: parent.taskTurnId });
  assert.equal(result.inPlaceTurnId, parent.taskTurnId); assert.match(String(result.note), /in this turn, with spawn_agent/);
  assert.equal(updates.length, 0, "no follow-up host turn is queued");
  const room = await h.service.getRoom("ws");
  const child = room.workItems.find(work => work.id === result.workItems[0].id)!;
  assert.deepEqual([child.taskTurnId, child.dispatched, child.status, child.nativeAgent?.recovery], [parent.taskTurnId, true, "assigned", undefined]);
  const split = await actorSplitHostContext({ room, host: room.workItems.find(work => work.id === parent.id)!, hostActor: room.actors.find(actor => actor.id === "root")!,
    turnId: parent.taskTurnId, runningSessions: [], contextWindow: async () => null, issue: async () => "c".repeat(64) });
  const brief = JSON.parse(split!.instructions.split("Split children (system data): ")[1]).children[0];
  assert.equal(brief.name, child.nativeAgent!.name); assert.match(brief.brief, /threadex-actor-assignment:actor_handoff_/, "the calling turn has the child's spawn brief");
  // The calling turn ends: a child it never started cannot still be running.
  await h.service.observe(event("runner.result", parent.taskSessionId, parent.taskTurnId, "turn-done", "2026-10-22T22:08:00Z"));
  assert.equal((await h.service.getRoom("ws")).workItems.find(work => work.id === child.id)!.status, "failed");
  await h.service.settled();
});

test("a Claude host starts a hosted handoff in place with the Agent tool, and the marked Agent card runs the child", async () => {
  const updates: unknown[] = [];
  const { h, parent, input } = await handoffSetup(true, { updateTask: async update => { updates.push(update); } });
  await h.store.change("ws", room => {
    room.workItems[0].model = MODEL_CATALOG.claudeOpus.id;
    for (const actor of room.actors) actor.allowedModelTiers = ["codex-luna"];
  });
  const { mode: _mode, ...hosted } = input;
  const result = await h.service.delegateParallel({ ...hosted, sourceTurnId: parent.taskTurnId,
    currentUserPrompt: `Use ${MODEL_CATALOG.claudeOpus.id}` });
  const child = (await h.service.getRoom("ws")).workItems.find(work => work.id === result.workItems[0].id)!;
  assert.deepEqual([child.model, child.nativeAgent!.provider], [MODEL_CATALOG.claudeOpus.id, "claude"]);
  assert.equal(result.inPlaceTurnId, parent.taskTurnId); assert.match(String(result.note), /in this turn, with the Agent tool/);
  assert.equal(updates.length, 0, "no follow-up host turn is queued");
  assert.deepEqual([child.taskTurnId, child.dispatched, child.status, child.nativeAgent?.recovery], [parent.taskTurnId, true, "assigned", undefined]);
  // The general-purpose Agent card carrying the brief's marker runs and completes the child in the calling turn.
  const card = (eventType: string, status: string, message?: string) => ({ id: "toolu_docs", eventType, itemType: "subagent", tool: "spawn_agent", status, model: "opus",
    prompt: `[threadex-actor-assignment:${child.nativeAgent!.name}]\nbrief`, agents: [{ id: "toolu_docs", name: "general-purpose", status, ...(message ? { message } : {}) }] });
  for (const [signal, timestamp] of [[actorNativeSignals(card("item.started", "inProgress"))[0], "2026-10-22T22:07:00Z"],
    [actorNativeSignals(card("item.completed", "completed", "UI built"))[0], "2026-10-22T22:07:30Z"]] as const)
    await h.service.observeNativeAgent({ workspaceId: "ws", sessionId: parent.taskSessionId, turnId: parent.taskTurnId, timestamp, signal });
  const done = (await h.service.getRoom("ws")).workItems.find(work => work.id === child.id)!;
  assert.deepEqual([done.nativeAgent!.runSeq, done.nativeAgent!.result, done.nativeAgent!.model], [1, "UI built", MODEL_CATALOG.claudeOpus.id]);
  // The calling turn ends after the result: nothing is settled as unstarted and no follow-up turn is queued.
  await h.service.observe(event("runner.result", parent.taskSessionId, parent.taskTurnId, "turn-done", "2026-10-22T22:08:00Z"));
  assert.equal((await h.service.getRoom("ws")).workItems.find(work => work.id === child.id)!.status, "completed"); assert.equal(updates.length, 0);
  await h.service.settled();
});

test("actor handoff defaults to hosted: a native child of the caller's host launched in a queued host follow-up turn", async () => {
  const queue = recoveryQueue();
  const updates: Array<Parameters<NonNullable<DomainActorDependencies["updateTask"]>>[0]> = [];
  const { h, parent, input } = await handoffSetup(true, { updateTask: async update => { updates.push(update); await queue.updateTask(update); } });
  const { mode: _mode, ...hosted } = input;
  const result = await h.service.delegateParallel(hosted);
  assert.match(String(result.note), /native sub-agent of this session/);
  const room = await h.service.getRoom("ws");
  const child = room.workItems.find(work => work.id === result.workItems[0].id)!;
  assert.equal(child.hostWorkItemId, parent.id); assert.equal(child.parentWorkItemId, parent.id);
  assert.deepEqual(child.handoff, { sourceActorId: "root", sourceSessionId: parent.taskSessionId }, "the UI shows Delegated by the source actor");
  assert.deepEqual([child.taskSessionId, child.taskTurnId], [parent.taskSessionId, parent.taskTurnId], "it shares the host session");
  assert.deepEqual({ name: child.nativeAgent!.name, provider: child.nativeAgent!.provider }, { name: actorNativeAgentName("handoff", child.id), provider: "codex" });
  assert.equal(child.model, MODEL_CATALOG.luna.id); assert.equal(child.delegatedTask, "Build the settings UI");
  assert.equal(h.starts.length, 1, "no separate task session is started");
  assert.ok(h.decisions.at(-1)!.questions.find(question => question.id === "authorization")!.instructions.includes("hands one follow-up task"), "the same handoff authorization check");
  const recovery = child.nativeAgent!.recovery!;
  assert.match(recovery.requestId, /^native-handoff:/); assert.equal(recovery.status, "queued"); assert.equal(child.dispatched, true);
  assert.equal(recovery.turnId, actorFollowupTurnId("ws", parent.id, recovery.requestId), "the follow-up is updateTask's idempotent host turn");
  assert.equal(updates.length, 1); assert.equal(updates[0].workItem.id, parent.id);
  assert.match(updates[0].userPrompt, new RegExp(`^\\[Threadex hosted handoff\\] Start sub-agent ${child.nativeAgent!.name} for peer`));
  assert.deepEqual({ trigger: updates[0].promptOrigin?.trigger, source: updates[0].promptOrigin?.sourceActorId }, { trigger: "handoff", source: "root" });
  // The caller's current turn ends first and never settles the child; only its own follow-up turn defines it.
  await h.service.observe(event("runner.result", parent.taskSessionId, parent.taskTurnId, "current-done", "2026-10-22T22:08:00Z"));
  assert.equal((await h.service.getRoom("ws")).workItems.find(work => work.id === child.id)!.status, "assigned");
  const context = (turnId: string) => h.service.getRoom("ws").then(room => actorSplitHostContext({ room, host: room.workItems.find(work => work.id === parent.id)!,
    hostActor: room.actors.find(actor => actor.id === "root")!, turnId, runningSessions: [], contextWindow: async () => null, issue: async () => "c".repeat(64) }));
  assert.match((await context(parent.taskTurnId))!.instructions, /Queued for its own recovery turn/);
  const next = (await context(recovery.turnId))!;
  assert.match(next.instructions, /Hosted handoff host/); assert.match(next.instructions, /threadex-actor-assignment:actor_handoff_/);
  assert.match(next.instructions, /follow-up work that root handed off to you/);
  assert.match(next.instructions, /Never call actor_handoff or actor_assign_many/);
  // A retry returns the same child and never queues a second turn.
  const retry = await h.service.delegateParallel(hosted);
  assert.deepEqual(retry.workItems.map(work => work.id), [child.id]); assert.equal(queue.turns.size, 1);
  await h.service.settled();
});

test("hosted handoff requires a compatible native host and directs cross-provider requests to session mode", async () => {
  const { h, input } = await handoffSetup();
  const { mode: _mode, ...hosted } = input;
  await assert.rejects(h.service.delegateParallel({ ...input, mode: "other" as never }), /mode must be/);
  await assert.rejects(h.service.delegateParallel({ ...hosted, sourceSessionId: "tx_elsewhere" }), /bound work item/);
  await h.store.change("ws", room => { room.workItems[0].dispatched = false; });
  await assert.rejects(h.service.delegateParallel(hosted), /cannot host the handoff.*mode "session"/);
  const room = await h.service.getRoom("ws");
  assert.equal(room.workItems.length, 1); assert.equal(room.workItems[0].parallelRequests, undefined, "a refused hosted handoff records nothing");
  await h.store.change("ws", room => { room.workItems[0].dispatched = true; });
  await assert.rejects(h.service.delegateParallel({ ...hosted, currentUserPrompt: `Use ${MODEL_CATALOG.claudeSonnet.id}` }),
    /requested model uses another provider.*mode "session"/);
  assert.equal((await h.service.getRoom("ws")).workItems.length, 1);
  await h.service.settled();
});

test("a native sub-agent caller cannot hand off or assign work; it reports the need to its host", async () => {
  const { h, parent, input } = await handoffSetup(true, { updateTask: recoveryQueue().updateTask });
  await h.create("third");
  const { mode: _mode, ...hosted } = input;
  const child = (await h.service.delegateParallel(hosted)).workItems[0];
  const caller = { workspaceId: "ws", workItemId: child.id, sourceActorId: "peer", sourceSessionId: parent.taskSessionId };
  for (const request of [{ ...caller, requestId: "nested-handoff", kind: "handoff" as const, tasks: [{ executorActorId: "third", task: "More" }] },
    { ...caller, requestId: "nested-session", kind: "handoff" as const, mode: "session" as const, tasks: [{ executorActorId: "third", task: "More" }] },
    { ...caller, requestId: "nested-many", tasks: [{ executorActorId: "third", task: "More" }] }]) {
    await assert.rejects(h.service.delegateParallel(request), /Sub-agents cannot call actor_handoff or actor_assign_many.*host session decides/);
  }
  assert.equal((await h.service.getRoom("ws")).workItems.length, 2);
  await h.service.settled();
});

test("two services share one pending parallel reservation and recheck model permissions before dispatch", async () => {
  const h = harness(); await h.create("root"); await h.create("peer");
  await h.service.submit({ ...request, userPrompt: "Work with peer concurrently", namedActorIds: ["root"] });
  const parent = (await h.service.getRoom("ws")).workItems[0];
  let release!: (result: DecisionResult) => void;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  let calls = 0;
  h.deps.decide = async () => { calls++; entered(); return new Promise(resolve => { release = resolve; }); };
  const input = { workspaceId: "ws", workItemId: parent.id, sourceActorId: "root", sourceSessionId: parent.taskSessionId,
    requestId: "parallel", tasks: [{ executorActorId: "peer", task: "Build the API" }] };
  const first = h.service.delegateParallel(input);
  await ready;
  const duplicate = await new DomainActorService(h.store, h.deps).delegateParallel(input);
  assert.equal(duplicate.status, "pending"); assert.deepEqual(duplicate.workItems, []); assert.equal(calls, 1);
  await h.service.updateActor("ws", "peer", { model: MODEL_CATALOG.claudeHaiku.id, allowedModels: [MODEL_CATALOG.claudeHaiku.id] });
  release({ ok: true, backend: "fake", model: "fake", calibrated: false, latencyMs: 0, answers: {
    authorization: { kind: "choice", choice: "allow", confidence: 1 }, model_0: { kind: "choice", choice: MODEL_CATALOG.luna.id, confidence: 1 }
  } });
  await assert.rejects(first, /model selection failed/);
  assert.equal((await h.service.getRoom("ws")).workItems.length, 1); assert.equal(h.starts.length, 1);
  await h.service.settled();
});
function event(type: string, sessionId: string, turnId: string, eventId = type, timestamp = "2026-10-22T22:00:00Z"): Omit<RingEvent, "pos"> {
  return { type, workspaceId: "ws", sessionId, turnId, eventId, timestamp, payload: {} };
}

test("a fork of an actor task session stays bound to the source actor without dispatching new work", async () => {
  const h = harness();
  await h.create("a");
  const round = await h.service.submit({ ...request, namedActorIds: ["a"] });
  const source = (await h.service.getRoom("ws")).workItems[0];
  const startsBefore = h.starts.length;

  const turnFork = await h.service.inheritForkedSessionActor({ workspaceId: "ws", sourceSessionId: source.taskSessionId, forkSessionId: "tx_turn_fork" });
  assert.ok(turnFork);
  assert.equal(turnFork.ownerActorId, source.ownerActorId);
  assert.equal(turnFork.executorActorId, source.executorActorId);
  assert.equal(turnFork.model, source.model);
  assert.equal(turnFork.preparedPrompt, source.preparedPrompt);
  assert.deepEqual(turnFork.canonicalUserMessages, source.canonicalUserMessages);
  assert.equal(turnFork.roundId, round.id);
  assert.equal(turnFork.taskSessionId, "tx_turn_fork");
  assert.deepEqual(turnFork.forkedFrom, { workItemId: source.id, sessionId: source.taskSessionId });
  assert.equal(turnFork.sessionTakeover, true);
  assert.equal(turnFork.dispatched, true);
  assert.equal(turnFork.status, "completed", "a turn fork holds only completed history until prompted");
  assert.equal(await h.service.inheritForkedSessionActor({ workspaceId: "ws", sourceSessionId: source.taskSessionId, forkSessionId: "tx_turn_fork" }), null,
    "retrying the same fork keeps one binding");

  const contextFork = await h.service.inheritForkedSessionActor({ workspaceId: "ws", sourceSessionId: source.taskSessionId, forkSessionId: "tx_context_fork", forkTurnId: "fork-turn" });
  assert.equal(contextFork?.taskTurnId, "fork-turn");
  assert.equal(contextFork?.status, "assigned");
  // A fork of a fork follows the same actor too.
  const nested = await h.service.inheritForkedSessionActor({ workspaceId: "ws", sourceSessionId: "tx_turn_fork", forkSessionId: "tx_nested_fork" });
  assert.equal(nested?.ownerActorId, source.ownerActorId);
  assert.deepEqual(nested?.forkedFrom, { workItemId: turnFork.id, sessionId: "tx_turn_fork" });

  let room = await h.service.getRoom("ws");
  assert.equal(h.starts.length, startsBefore, "forks never dispatch a task");
  assert.deepEqual(room.rounds.find(item => item.id === round.id)!.workItemIds, round.workItemIds, "forks join no round assignment");

  await h.service.observe(event("runner.runner.started", "tx_context_fork", "fork-turn", "fork-start", "2026-10-22T22:10:00Z"));
  await h.service.observe(event("runner.result", "tx_context_fork", "fork-turn", "fork-result", "2026-10-22T22:11:00Z"));
  room = await h.service.getRoom("ws");
  assert.equal(room.workItems.find(work => work.id === contextFork!.id)!.status, "completed", "fork turns update the fork's own work");
  assert.equal(room.workItems.find(work => work.id === source.id)!.status, source.status, "the source task is untouched by fork turns");
  assert.ok(room.events.some(item => item.workItemId === contextFork!.id && item.type === "task.turn_completed" && item.actorIds.includes("a")));
  await h.service.settled();
});

test("forks of ordinary sessions and @mention turns stay unbound", async () => {
  const h = harness();
  await h.create("a");
  await h.service.submit({ ...request, namedActorIds: ["a"] });
  assert.equal(await h.service.inheritForkedSessionActor({ workspaceId: "ws", sourceSessionId: "tx_ordinary", forkSessionId: "tx_ordinary_fork" }), null);
  await h.store.change("ws", room => { room.workItems[0].sessionScope = "turn"; });
  const mentioned = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(await h.service.inheritForkedSessionActor({ workspaceId: "ws", sourceSessionId: mentioned.taskSessionId, forkSessionId: "tx_mention_fork" }), null,
    "an @mention binds only its own turns, so a fork of that session is not the actor's session");
  assert.equal((await h.service.getRoom("ws")).workItems.length, 1);
  await h.service.settled();
});

test("automatic routing uses roots, freezes role versions, captures baseline before inference and creates one selected task", async () => {
  const h = harness();
  await h.create("a"); await h.create("b"); await h.create("sub", { parentActorId: "a" });
  const original = h.deps.respond;
  h.deps.respond = async input => {
    assert.ok((await h.service.getRoom("ws")).costBaseline);
    assert.equal(input.actor.memory.version, 0);
    return original(input);
  };
  const round = await h.service.submit(request);
  assert.deepEqual(round.stakeholderIds, ["a", "b"]);
  assert.equal(round.ownerActorId, "a");
  assert.equal(round.routingDecisions.owner?.ok, true);
  assert.deepEqual(h.decisions.map(req => req.purpose), ["sh_pick", "claim_tiebreak", "model_select"]);
  assert.equal(h.starts.length, 1);
  assert.equal(h.starts[0].userPrompt, request.userPrompt);
  const winnerBrief = round.replies.find(reply => reply.actorId === "a")!.preparedPrompt!;
  assert.ok(h.starts[0].workItem.preparedPrompt!.startsWith(`${winnerBrief}\n\nOther actors also claimed this request.`), "the losing full claim is listed for the owner");
  assert.equal(h.starts[0].workItem.ownerLed, true);
  assert.equal(JSON.parse(h.decisions.find(decision => decision.purpose === "model_select")!.state).preparedPrompt, winnerBrief,
    "execution model selection evaluates the prepared workload, even for a short original request");
  assert.deepEqual(h.starts[0].advisories, [
    { actorId: "a", text: "I can do this", untrusted: true },
    { actorId: "b", text: "I can do this", untrusted: true }
  ], "execution retains its own current claim as well as peer replies");
  assert.equal((await h.service.getRoom("ws")).workItems[0].status, "assigned");
  assert.equal(h.captures(), 1);
  const reopened = new DomainActorService(h.store, h.deps);
  const replay = await reopened.submit(request);
  assert.equal(replay.workItemId, round.workItemId);
  assert.equal(h.starts.length, 1);
  assert.equal(h.decisions.length, 3);
  await h.service.settled();
});

test("single named sub bypasses selection, opinion never dispatches; multiple named retain arbitration", async () => {
  const h = harness({ respond: async () => ({ text: "Advice", claim: false }) });
  await h.create("root"); await h.create("sub", { parentActorId: "root" });
  const opinion = await h.service.submit({ ...request, namedActorIds: ["sub"] });
  assert.equal(opinion.status, "no_claims"); assert.equal(h.starts.length, 0); assert.equal(h.decisions.length, 0);
  h.deps.respond = async () => ({ text: "Claim", claim: true, preparedPrompt: "Implement the requested change.", model: MODEL_CATALOG.luna.id });
  const single = await h.service.submit({ ...request, requestId: "single", namedActorIds: ["sub"] });
  assert.equal(single.ownerActorId, "sub"); assert.equal(h.decisions.length, 0);
  const multiple = await h.service.submit({ ...request, requestId: "multi", namedActorIds: ["root", "sub"] });
  assert.equal(multiple.status, "awaiting_pickup");
  assert.deepEqual(h.decisions.map(req => req.purpose), ["claim_tiebreak", "model_select"]);
  await h.service.settled();
});

test("zero and one claim need no arbitration and backend failure cannot invent work", async () => {
  const h = harness({ respond: async ({ actor }) => ({ text: "Reply", claim: actor.id === "b", preparedPrompt: "Implement the requested change." }) });
  await h.create("a"); await h.create("b");
  const round = await h.service.submit(request);
  assert.equal(round.ownerActorId, "b"); assert.equal(h.decisions.length, 2);
  const failed = harness({ decide: async () => ({ ok: false, attempts: [{ backend: "fake", reason: "timeout" }] }) });
  await failed.create("a");
  assert.equal((await failed.service.submit(request)).status, "routing_failed"); assert.equal(failed.starts.length, 0);
  const noActors = harness();
  assert.equal((await noActors.service.submit(request)).status, "routing_failed");
  await h.service.settled();
});

test("stakeholder routing failures identify backend remedies without dispatching work", async () => {
  for (const [reason, explanation] of [
    ["not_configured", "Codex/Claude helper runner is unavailable"], ["http_error", "request failed"],
    ["timeout", "request timed out"], ["invalid_response", "response was invalid"], ["unsupported", "request is unsupported"]
  ] as const) {
    const failure = { ok: false as const, attempts: [{ backend: "llm" as const, reason }] };
    const h = harness({ decide: async () => failure });
    await h.create("a");
    const round = await h.service.submit(request);
    assert.equal(round.status, "routing_failed");
    assert.ok(round.error?.includes(`LLM simulation: ${explanation}`));
    assert.match(round.error!, /Actor selection in Decision backends settings/);
    assert.match(round.error!, /send a new request/);
    assert.match(round.error!, /Naming an actor bypasses stakeholder selection\.$/);
    assert.deepEqual(round.routingDecisions.selection, failure);
    assert.deepEqual(round.replies, []);
    assert.equal(h.starts.length, 0);
  }
  const noActors = harness({ decide: async () => { throw new Error("No inference without candidates"); } });
  const round = await noActors.service.submit(request);
  assert.match(round.error!, /No root actors are available\. Create a root actor/);
  assert.equal(noActors.starts.length, 0);
});

test("slow stakeholder selection does not spend the actor reply deadline", async () => {
  let now = Date.parse("2026-10-22T22:00:00Z");
  const h = harness({ now: () => now, replyTimeoutMs: 1_000 });
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    if (req.purpose === "sh_pick") now += 35_000;
    return decide(req);
  };
  h.deps.respond = async ({ round }) => {
    assert.equal(Date.parse(round.deadline) - now, 1_000);
    return { text: "Opinion after slow selection", claim: false };
  };
  await h.create("a");
  const round = await h.service.submit(request);
  assert.equal(round.status, "no_claims");
  assert.equal(round.replies[0].status, "opinion");
});

test("actors complete selection, claim model decisions and arbitration through CLI LLM simulation", async () => {
  let calls = 0;
  const llm = llmBackend(async ({ outputSchema }) => {
    calls++;
    const properties = outputSchema.properties as Record<string, { properties: { kind: { const: string }; choice?: { enum: string[] } } }>;
    return { model: "gpt-6-luna", responseText: JSON.stringify(Object.fromEntries(Object.entries(properties).map(([id, schema]) => [id,
      schema.properties.kind.const === "predicate" ? { kind: "predicate", probability: 0.9 }
        : { kind: "choice", choice: schema.properties.choice!.enum[0], confidence: 0.9 }])))};
  });
  const policy = { order: ["llm" as const], threshold: { llm: 0.7 } };
  const h = harness({ policy: () => policy, decide: createDecisionPolicy({ backends: [llm], policy: () => policy }) });
  await h.create("a"); await h.create("b");
  const round = await h.service.submit(request);
  assert.equal(round.status, "awaiting_pickup");
  assert.equal(h.starts.length, 1);
  assert.equal(calls, 3);
  assert.equal(round.routingDecisions.selection?.ok, true);
  assert.equal(round.routingDecisions.owner?.ok, true);
  assert.equal(round.replies.find(reply => reply.actorId === round.ownerActorId)?.modelDecision?.ok, true);
  assert.ok(round.replies.filter(reply => reply.actorId !== round.ownerActorId).every(reply => reply.modelDecision === undefined));
  await h.service.settled();
});

test("default actor deadline admits slow helper replies and leaves a live lease for routing", async () => {
  for (const responseProfile of [undefined, { model: MODEL_CATALOG.luna.id, effort: "high" }]) {
    let clock = Date.now();
    const h = harness({ now: () => clock });
    await h.create("a");
    h.deps.respond = async ({ round }) => {
      assert.equal(Date.parse(round.deadline) - clock, 120_000);
      assert.ok(round.lease!.until > Date.parse(round.deadline));
      clock += 119_000;
      return { text: "I can do this", claim: true, preparedPrompt: "Implement the original request." };
    };
    const decide = h.deps.decide;
    h.deps.decide = async req => { clock += 40_000; return decide(req); };
    const round = await h.service.submit({ ...request, namedActorIds: ["a"], responseProfile });
    assert.equal(round.status, "awaiting_pickup");
    assert.equal(round.replies[0].status, "claimed");
    assert.equal(h.starts.length, 1);
    await h.service.settled();
  }
});

test("inactivity excludes late claims permanently and response errors remain errors", async () => {
  let release!: (value: { text: string; claim: boolean }) => void;
  const h = harness({ replyTimeoutMs: 5, respond: () => new Promise(resolve => { release = resolve; }) });
  await h.create("a");
  const round = await h.service.submit({ ...request, namedActorIds: ["a"] });
  assert.equal(round.replies[0].status, "timeout"); assert.equal(round.status, "no_claims");
  release({ text: "Late claim", claim: true }); await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(h.starts.length, 0);
  h.deps.respond = async () => { throw new Error("Provider error"); };
  const error = await h.service.submit({ ...request, requestId: "error", namedActorIds: ["a"] });
  assert.equal(error.replies[0].status, "error");
});

test("events keep a reply and its lease alive beyond both limits without keeping a silent peer alive", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const controls = new Map<string, { signal: AbortSignal; event: () => void; finish: () => void }>();
  const h = harness({ respond: ({ actor, signal, onEvent }) => new Promise(resolve => {
    controls.set(actor.id, { signal, event: () => onEvent?.({ method: "item/reasoning/summaryTextDelta" }),
      finish: () => resolve({ text: "Still working", claim: false }) });
  }) });
  await h.create("active"); await h.create("silent");
  const input = { ...request, namedActorIds: ["active", "silent"] };
  const pending = h.service.submit(input);
  while (controls.size < 2) await new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(20_000);
    controls.get("active")!.event();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(controls.get("active")!.signal.aborted, false);
  }
  assert.equal(controls.get("silent")!.signal.aborted, true);
  const live = await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(live.status, "responding");
  assert.ok(live.lease!.until > Date.now(), "events renew the original 120-second lease");
  controls.get("active")!.finish();
  const round = await pending;
  assert.deepEqual(round.replies.map(reply => [reply.actorId, reply.status]).sort(), [["active", "opinion"], ["silent", "timeout"]]);
  assert.match(round.replies.find(reply => reply.actorId === "silent")!.error!, /without events/);
  controls.get("silent")!.event(); controls.get("silent")!.finish();
  await h.service.settled();
  const revision = (await h.service.getRoom("ws")).revision;
  t.mock.timers.tick(200_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.service.getRoom("ws")).revision, revision, "late events cannot renew a finished round");
});

test("selection, model choice and arbitration events keep the round lease valid for long Decisions", async () => {
  let clock = Date.now();
  const h = harness({ now: () => clock });
  await h.create("a"); await h.create("b");
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    for (let i = 0; i < 6; i++) {
      clock += 40_000;
      req.onEvent?.({ method: "item/reasoning/summaryTextDelta" });
      await new Promise(resolve => setImmediate(resolve));
    }
    return decide(req);
  };
  const round = await h.service.submit(request);
  assert.equal(round.status, "awaiting_pickup");
  assert.equal(h.starts.length, 1);
  assert.ok(h.decisions.some(decision => decision.purpose === "sh_pick"));
  assert.ok(h.decisions.some(decision => decision.purpose === "claim_tiebreak"));
  await h.service.settled();
});

test("cross-service round lease, uncertain launch and restart all recover the same reserved session", async () => {
  let release!: () => void;
  const h = harness({ respond: async () => { await new Promise<void>(resolve => { release = resolve; }); return { text: "Claim", claim: true, preparedPrompt: "Implement the requested change." }; } });
  await h.create("a");
  const first = h.service.submit({ ...request, namedActorIds: ["a"] });
  while (!release) await new Promise(resolve => setTimeout(resolve, 1));
  const other = new DomainActorService(h.store, h.deps);
  assert.equal((await other.submit({ ...request, namedActorIds: ["a"] })).status, "responding");
  let attempt = 0;
  const identities: string[] = [];
  h.deps.startTask = async input => {
    identities.push(`${input.sessionId}:${input.turnId}:${input.requestId}`);
    assert.equal((await h.service.getRoom("ws")).workItems[0].taskSessionId, input.sessionId);
    if (++attempt === 1) throw new Error("Receipt lost after queue accepted");
    return { sessionId: input.sessionId, turnId: input.turnId };
  };
  release(); await first;
  assert.match((await other.getRoom("ws")).workItems[0].dispatchError!, /not confirmed/);
  await other.submit({ ...request, namedActorIds: ["a"] });
  assert.equal(identities.length, 2); assert.equal(identities[0], identities[1]);
  assert.equal((await other.getRoom("ws")).workItems.length, 1);
  await h.service.settled();
});

test("root can select sub executor before reservation without transferring work ownership", async () => {
  const h = harness({ respond: async () => ({ text: "Delegate", claim: true, preparedPrompt: "Implement the requested change as the assigned sub-actor.", executorActorId: "sub", model: MODEL_CATALOG.claudeHaiku.id }) });
  await h.create("root"); await h.create("sub", { parentActorId: "root", model: MODEL_CATALOG.claudeHaiku.id });
  await h.service.submit({ ...request, namedActorIds: ["root"] });
  const work = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(work.ownerActorId, "root"); assert.equal(work.executorActorId, "sub");
  assert.equal(h.starts[0].executor.id, "sub");
  assert.equal(h.starts[0].workItem.preparedPrompt, "Implement the requested change as the assigned sub-actor.");
  await h.service.settled();
});

test("a selected sub executor starts directly and retries never launch its parent or select again", async () => {
  let responses = 0;
  const h = harness({ respond: async () => { responses++; return {
    text: "Worker will execute", claim: true, preparedPrompt: "Implement and verify the change.", executorActorId: "sub", model: MODEL_CATALOG.luna.id
  }; } });
  await h.create("root"); await h.create("sub", { parentActorId: "root" });
  const input = { ...request, namedActorIds: ["root"] };
  const first = await h.service.submit(input);
  await new DomainActorService(h.store, h.deps).submit(input);
  assert.equal(responses, 1);
  assert.deepEqual(h.decisions, []);
  assert.equal(h.starts.length, 1); assert.equal(h.starts[0].executor.id, "sub");
  const work = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(work.id, first.workItemId); assert.equal(work.executionHistory.length, 0);
  assert.equal(work.assignmentRequests.length, 0);
  await h.service.settled();
});

test("omitted executor uses the claimant; unavailable or foreign executors fail without a parent run", async () => {
  for (const executorActorId of [undefined, "missing", "foreign"]) {
    const h = harness({ respond: async () => ({ text: "Execute", claim: true, preparedPrompt: "Implement it.", executorActorId }) });
    await h.create("root"); await h.create("foreign");
    const round = await h.service.submit({ ...request, namedActorIds: ["root"] });
    if (executorActorId === undefined) {
      assert.equal(h.starts.length, 1); assert.equal(h.starts[0].executor.id, "root");
    } else {
      assert.equal(h.starts.length, 0); assert.equal(h.decisions.length, 0);
      assert.equal(round.replies[0].status, "error"); assert.match(round.replies[0].error!, /executor/);
    }
    await h.service.settled();
  }
});

test("a losing claim needs no model decision and cannot block the selected executor", async () => {
  const h = harness(); await h.create("a"); await h.create("b");
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    if (req.purpose === "model_select") assert.equal(JSON.parse(req.state).owner.id, "a");
    return decide(req);
  };
  const round = await h.service.submit({ ...request, namedActorIds: ["a", "b"] });
  assert.equal(round.ownerActorId, "a"); assert.equal(h.starts.length, 1);
  assert.deepEqual(h.decisions.map(req => req.purpose), ["claim_tiebreak", "model_select"]);
  assert.equal(round.replies.find(reply => reply.actorId === "b")!.modelDecision, undefined);
  await h.service.settled();
});

test("failed ownership arbitration still selects one deterministic owner and starts only that executor", async () => {
  const h = harness(); await h.create("a"); await h.create("b");
  const purposes: string[] = [];
  const decide = h.deps.decide;
  h.deps.decide = async req => {
    purposes.push(req.purpose);
    return req.purpose === "claim_tiebreak" ? { ok: false, attempts: [{ backend: "fake", reason: "timeout" }] } : decide(req);
  };
  const round = await h.service.submit({ ...request, namedActorIds: ["a", "b"] });
  assert.notEqual(round.status, "routing_failed");
  assert.equal(round.ownerActorId, "a"); assert.equal(round.ownerFallback, "decision_failed");
  assert.equal(purposes[0], "claim_tiebreak"); assert.equal(h.starts.length, 1);
  assert.equal(round.routingDecisions.owner?.ok, false);
  assert.equal(round.replies.find(reply => reply.actorId === "b")!.modelDecision, undefined);
  await h.service.settled();
});

test("registry prevents third layer and foreign actors; model Decision constrains stakeholder proposals", async () => {
  const h = harness({ respond: async () => ({ text: "Claim", claim: true, preparedPrompt: "Implement the requested change.", model: MODEL_CATALOG.astra.id }) });
  await h.create("root", { allowedModels: [MODEL_CATALOG.luna.id] });
  await h.create("sub", { parentActorId: "root" });
  await assert.rejects(h.create("third", { parentActorId: "sub" }), /one sub-actor level/);
  await assert.rejects(h.service.submit({ ...request, workspaceId: "other", namedActorIds: ["root"] }), /not found/);
  const round = await h.service.submit({ ...request, namedActorIds: ["root"] });
  assert.equal(round.replies[0].status, "claimed"); assert.equal(h.starts.length, 1);
  assert.equal(round.replies[0].proposedModel, MODEL_CATALOG.astra.id);
  assert.equal(round.replies[0].model, MODEL_CATALOG.luna.id);
  await assert.rejects(h.service.updateActor("other", "root", { name: "other" }), /not found/);
});

test("memory CAS deduplicates source events and cannot mutate system permissions", async () => {
  const h = harness(); await h.create("a");
  const original = (await h.service.listActors("ws"))[0];
  const update = { workspaceId: "ws", actorId: "a", sourceEventId: "event", baseVersion: 0,
    memory: { ...memory, rolling: "Updated", allowedModels: ["forged"] } };
  const written = await h.store.updateMemory(update);
  assert.equal(written.memory.version, 1); assert.deepEqual(written.allowedModelTiers, original.allowedModelTiers);
  assert.equal((await h.store.updateMemory(update)).memory.version, 1);
  const results = await Promise.allSettled(["one", "two"].map(sourceEventId => h.store.updateMemory({ ...update, sourceEventId, baseVersion: 1 })));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const rejected = results.find(result => result.status === "rejected");
  assert.ok(rejected?.status === "rejected" && rejected.reason instanceof ActorMemoryConflict);
});

test("task start is event-driven; completion notifies original SH, maintains once, and later turns remain bound", async () => {
  let maintenance = 0;
  const h = harness({ maintain: async ({ actor, event }) => { maintenance++; return { ...actor.memory, rolling: event.type }; } });
  await h.create("a");
  await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  const work = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(work.status, "assigned");
  await h.service.observe(event("runner.runner.started", work.taskSessionId, work.taskTurnId));
  assert.equal((await h.service.getRoom("ws")).workItems[0].status, "started");
  const completed = event("runner.result", work.taskSessionId, work.taskTurnId, "completed", "2026-10-22T22:01:00Z");
  await h.service.observe(completed); await h.service.observe(completed); await h.service.settled();
  assert.equal(maintenance, 2); assert.equal(h.starts.length, 1);
  await h.service.observe(event("runner.runner.started", work.taskSessionId, work.taskTurnId, "late-start", "2026-10-22T22:00:00Z"));
  assert.equal((await h.service.getRoom("ws")).workItems[0].status, "completed");
  await h.service.observe(event("runner.runner.started", work.taskSessionId, "next-turn", "next-start", "2026-10-22T22:02:00Z"));
  assert.equal((await h.service.getRoom("ws")).workItems[0].status, "started");
});

test("later follow-up results feed owner, executor and engaged stakeholders, and replay does not duplicate feedback", async () => {
  const received: Array<{ actorId: string; summary: string }> = [];
  const h = harness({ respond: async ({ actor }) => actor.id === "owner"
    ? { text: "Delegate implementation", claim: true, preparedPrompt: "Implement the requested change.", executorActorId: "worker" } : { text: "Advice", claim: false },
    maintain: async ({ actor, event }) => {
      if (event.type === "task.turn_completed") received.push({ actorId: actor.id, summary: event.summary });
      return { ...actor.memory, rolling: event.summary };
    } });
  await h.create("owner"); await h.create("worker", { parentActorId: "owner" }); await h.create("reviewer");
  await h.service.submit({ ...request, namedActorIds: ["owner", "reviewer"] }); await h.service.settled();
  const work = (await h.service.getRoom("ws")).workItems[0];
  for (const [turnId, userPrompt, result] of [
    ["followup-1", "Keep other actors' last two rounds", "Implemented history retention; tests passed"],
    ["followup-2", "Do not give complex tasks to Luna medium", "Updated selection prompts; live model quality remains unverified"]
  ]) {
    h.store.persistence.getSessionTurn = async id => id === turnId ? {
      id, sessionId: work.taskSessionId, userInput: userPrompt, agentResponse: result, status: "done", runnerExitCode: 0
    } as Awaited<ReturnType<ActorPersistence["getSessionTurn"]>> : null;
    const completed = event("runner.result", work.taskSessionId, turnId, `result-${turnId}`);
    const reopened = new DomainActorService(h.store, h.deps);
    await reopened.observe(completed); await reopened.settled();
    await reopened.observe(completed); await reopened.settled();
    const matching = received.filter(row => JSON.parse(row.summary).turnId === turnId);
    assert.deepEqual(matching.map(row => row.actorId).sort(), ["owner", "reviewer", "worker"]);
    for (const row of matching) assert.deepEqual(JSON.parse(row.summary), { userPrompt, result, status: "done", runnerExitCode: 0,
      originalRequest: request.userPrompt, followUp: true, sessionId: work.taskSessionId, turnId });
    const room = await h.service.getRoom("ws");
    for (const actor of room.actors) {
      const fed = actor.memory.rolling.includes(userPrompt) && actor.memory.rolling.includes(result);
      assert.ok(fed, actor.id);
    }
    assert.equal(room.memoryErrors.length, 0);
  }
  assert.equal(h.starts.length, 1, "feedback updates memory without creating another task");
});

test("memory maintenance writes once through Codex or its same-tier fallback", async t => {
  const scenarios = [
    { name: "Codex signed in", models: [MODEL_CATALOG.luna.id], saved: MODEL_CATALOG.luna.id },
    { name: "Codex has no local login", models: [MODEL_CATALOG.luna.id, MODEL_CATALOG.claudeHaiku.id], saved: MODEL_CATALOG.claudeHaiku.id },
    { name: "Codex and Claude have no login", models: [MODEL_CATALOG.luna.id, MODEL_CATALOG.claudeHaiku.id, MODEL_CATALOG.gemini4Hydrogen.id], saved: MODEL_CATALOG.gemini4Hydrogen.id },
    { name: "No helper can authenticate", models: [MODEL_CATALOG.luna.id, MODEL_CATALOG.claudeHaiku.id, MODEL_CATALOG.gemini4Hydrogen.id], error: /same-tier fallback failed.*claude-haiku.*gemini-4-hydrogen/ },
    { name: "Codex quota error", models: [MODEL_CATALOG.luna.id], error: /usage limit reached/ }
  ];
  for (const scenario of scenarios) await t.test(scenario.name, async context => {
    const calls: string[] = [];
    const store = {
      getWorkspace: async (workspaceId: string) => {
        assert.equal(workspaceId, "ws");
        return { id: workspaceId, codexHome: null };
      },
      listAccounts: async () => []
    } as unknown as SessionStore;
    const summarizer = new SessionSummarizer(store, {
      model: MODEL_CATALOG.luna.id, idleMs: 60_000, sweepMs: 60_000, pendingRetryMs: 60_000,
      maxInputChars: 5_000, timeoutMs: 5_000, runnerMaxRuns: 10, runnerMaxAgeMs: 60_000,
      reasoningEffort: "low", provider: "luna-runner", mockResponse: null, promptDumpDir: null
    });
    const runBackgroundJsonTask = summarizer.runBackgroundJsonTask.bind(summarizer);
    context.mock.method(summarizer, "runBackgroundJsonTask", (...args: Parameters<typeof runBackgroundJsonTask>) => {
      assert.equal(args[0], "ws");
      assert.equal(args[1], "actor_memory");
      assert.equal(args[3]?.lane, "actor-memory:a");
      calls.push(args[3]!.model!);
      return runBackgroundJsonTask(...args);
    });
    const providerRunners = summarizer as unknown as Record<string, Function>;
    const providerResult = (model: string) => {
      if (model !== scenario.saved) throw new Error("Not logged in.");
      return { responseText: JSON.stringify({ ...memory, rolling: `Updated by ${model}` }), usage: null, accountId: null };
    };
    for (const [method, expectedModel] of [
      ["runSummarizerClaude", MODEL_CATALOG.claudeHaiku.id],
      ["runSummarizerAgy", MODEL_CATALOG.gemini4Hydrogen.id]
    ] as const) {
      context.mock.method(providerRunners, method, async (_prompt: string, model: string, scope: { workspaceId: string }) => {
        assert.deepEqual(scope, { workspaceId: "ws" });
        assert.equal(model, expectedModel);
        return providerResult(model);
      });
    }
    if (scenario.saved === MODEL_CATALOG.luna.id || scenario.models.length === 1) {
      context.mock.method(providerRunners, "runSummarizerLunaExclusive", async (_prompt: string, _home: null, model: string) => {
        if (!scenario.saved) throw new Error("usage limit reached");
        return providerResult(model);
      });
    }
    try {
      const h = harness({ maintain: actorModelHooks(store, summarizer, "http://localhost").maintain });
      await h.create("a");
      const input = { ...request, namedActorIds: ["a"] };
      await h.service.submit(input); await h.service.settled();
      await h.service.submit(input); await h.service.settled();
      const room = await h.service.getRoom("ws");
      const savedMemory = room.actors[0].memory;
      assert.deepEqual(calls, scenario.models);
      assert.equal(room.actors[0].model, MODEL_CATALOG.luna.id);
      assert.equal(savedMemory.rolling, scenario.saved ? `Updated by ${scenario.saved}` : memory.rolling);
      assert.equal(savedMemory.version, scenario.saved ? 1 : 0);
      assert.equal(savedMemory.sourceEventIds.length, scenario.saved ? 1 : 0);
      assert.equal(room.memoryErrors.length, scenario.saved ? 0 : 1);
      if (scenario.error) assert.match(room.memoryErrors[0].error, scenario.error);
    } finally { summarizer.close(); }
  });
});

test("invalid memory JSON preserves every stored memory field and records failure without consuming the event", async () => {
  const valid = JSON.stringify(memory);
  for (const response of [valid + " extra", valid + valid, valid.slice(0, -1), JSON.stringify({ ...memory, rolling: 7 }), "The source says not logged in."]) {
    let calls = 0;
    const hooks = actorModelHooks({} as SessionStore, { runBackgroundJsonTask: async () => { calls++; return response; } } as unknown as SessionSummarizer, "http://localhost");
    const h = harness({ maintain: hooks.maintain });
    await h.create("a");
    const before = structuredClone((await h.service.getRoom("ws")).actors[0].memory);
    await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
    const room = await h.service.getRoom("ws");
    assert.equal(calls, 1);
    assert.deepEqual(room.actors[0].memory, before);
    assert.equal(room.memoryErrors.length, 1);
    assert.ok(room.memoryErrors[0].error);
    assert.ok(!room.actors[0].memory.sourceEventIds.includes(room.memoryErrors[0].eventId));
  }
});

test("memory maintenance rereads and merges a concurrent newer memory instead of overwriting it", async () => {
  let calls = 0;
  const h = harness({ maintain: async ({ actor }) => {
    if (++calls === 1) await h.store.updateMemory({ workspaceId: "ws", actorId: actor.id, sourceEventId: "newer",
      baseVersion: actor.memory.version, memory: { ...memory, longTerm: "Latest correction" } });
    return { ...actor.memory, rolling: "Merged progress" };
  } });
  await h.create("a");
  await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  const room = await h.service.getRoom("ws");
  assert.equal(calls, 2);
  assert.equal(room.actors[0].memory.longTerm, "Latest correction");
  assert.equal(room.actors[0].memory.rolling, "Merged progress");
  assert.equal(room.actors[0].memory.version, 2);
  assert.equal(room.memoryErrors.length, 0);
});

test("maintenance failure keeps old memory and records an error without background retries", async () => {
  let calls = 0;
  const h = harness({ maintain: async () => { calls++; throw new Error("failure"); } });
  await h.create("a"); await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  const room = await h.service.getRoom("ws");
  assert.equal(room.actors[0].memory.version, 0); assert.equal(room.memoryErrors.length, 1); assert.equal(calls, 1);
  assert.equal(room.memoryErrors[0].error, "failure", "the cause is recorded for diagnosis");
  assert.equal(room.workItems[0].dispatched, true);
  await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  assert.equal(calls, 1, "replaying a recorded failure does not trigger a background retry");
  const { actorId, eventId } = room.memoryErrors[0];
  const dismissed = await h.store.dismissMemoryError("ws", actorId, eventId);
  assert.ok(dismissed.memoryErrors[0].dismissedAt);
  await assert.rejects(h.store.dismissMemoryError("ws", actorId, "missing"), /not found/);
  await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  assert.equal(calls, 1, "a dismissed failure stays final");
});

test("naming a new actor starts independent work, explicit references update only the existing task", async () => {
  const updates: string[] = [];
  const h = harness({ updateTask: async input => { updates.push(input.workItem.id); assert.equal(input.sourceNote, undefined, "explicit references are not chat continuations"); } });
  await h.create("a"); await h.create("b");
  const first = await h.service.submit({ ...request, namedActorIds: ["a"] });
  await h.service.submit({ ...request, requestId: "new", namedActorIds: ["b"] });
  assert.equal(h.starts.length, 2);
  await h.service.submit({ ...request, requestId: "update", taskReference: first.workItemId! });
  await h.service.submit({ ...request, requestId: "update", taskReference: first.workItemId! });
  assert.deepEqual(updates, [first.workItemId]); assert.equal(h.starts.length, 2);
  await assert.rejects(h.service.submit({ ...request, requestId: "update" }), /task reference/);
  await assert.rejects(h.service.submit({ ...request, requestId: "update", taskReference: "missing" }), /not found/);
  await h.service.settled();
});

test("restart resumes a persisted assigned reservation without repeating owner selection", async () => {
  const h = harness(); await h.create("a"); await h.create("b");
  const round = await h.service.submit(request); await h.service.settled();
  const first = h.starts[0];
  await h.store.change("ws", room => { const work = room.workItems[0]; work.dispatched = false; work.dispatchLease = { owner: "crashed", until: 1 }; });
  const calls = h.decisions.length;
  await new DomainActorService(h.store, h.deps).submit(request);
  assert.equal(h.decisions.length, calls); assert.equal(h.starts.length, 2);
  assert.equal(h.starts[1].sessionId, first.sessionId); assert.equal(h.starts[1].requestId, first.requestId);
  assert.equal(h.starts[1].workItem.preparedPrompt, first.workItem.preparedPrompt);
  assert.equal((await h.service.getRoom("ws")).rounds[0].ownerActorId, round.ownerActorId);
});

test("responding crash recovery retains saved replies and the original expired deadline", async () => {
  const h = harness({ respond: async () => ({ text: "Saved opinion", claim: false }) });
  await h.create("a"); await h.create("b");
  await h.service.submit({ ...request, namedActorIds: ["a", "b"] }); await h.service.settled();
  await h.store.change("ws", room => {
    const round = room.rounds[0]; round.status = "responding"; round.replies = round.replies.filter(reply => reply.actorId === "a");
    round.deadline = "2020-01-01T00:00:00Z"; round.lease = { owner: "crashed", until: 1 };
  });
  h.deps.respond = async () => { throw new Error("Must not extend expired SH window"); };
  const round = await new DomainActorService(h.store, h.deps).submit({ ...request, namedActorIds: ["a", "b"] });
  assert.equal(round.deadline, "2020-01-01T00:00:00Z");
  assert.deepEqual(round.replies.map(reply => [reply.actorId, reply.status, reply.text]), [["a", "opinion", "Saved opinion"], ["b", "timeout", ""]]);
});

test("legacy persisted work freezes an explicit fallback and retries never regenerate the brief", async () => {
  const h = harness(); await h.create("a");
  await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  await h.store.change("ws", room => {
    delete room.workItems[0].preparedPrompt;
    delete room.rounds[0].replies[0].preparedPrompt;
    room.workItems[0].dispatched = false;
  });
  h.deps.respond = async () => { throw new Error("Do not ask a model to rewrite old persisted claims"); };
  await new DomainActorService(h.store, h.deps).submit({ ...request, namedActorIds: ["a"] });
  const recovered = h.starts[1].workItem.preparedPrompt!;
  assert.match(recovered, /Legacy task: no actor-prepared execution brief was saved/);
  assert.ok(recovered.includes(request.userPrompt)); assert.ok(recovered.includes("I can do this"));
  await h.store.change("ws", room => {
    room.workItems[0].dispatched = false;
    room.rounds[0].replies[0].preparedPrompt = "A newer plan must not replace the reserved fallback";
  });
  await new DomainActorService(h.store, h.deps).submit({ ...request, namedActorIds: ["a"] });
  assert.equal(h.starts[2].workItem.preparedPrompt, recovered);
});

test("legacy persisted claims without a work item recover without pretending an actor prepared a prompt", async () => {
  const h = harness(); await h.create("a");
  await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  await h.store.change("ws", room => {
    const round = room.rounds[0];
    delete round.replies[0].preparedPrompt;
    round.status = "responding"; round.workItemId = null; round.ownerActorId = null; round.lease = null;
    room.workItems = [];
  });
  h.deps.respond = async () => { throw new Error("Saved replies must be reused"); };
  await new DomainActorService(h.store, h.deps).submit({ ...request, namedActorIds: ["a"] });
  assert.equal(h.starts.length, 2);
  assert.match(h.starts[1].workItem.preparedPrompt!, /Legacy task: no actor-prepared execution brief was saved/);
});

test("new claims with missing, blank or oversized prepared prompts fail before creating executable work", async () => {
  for (const preparedPrompt of [undefined, "   ", "x".repeat(12001)]) {
    const h = harness({ respond: async () => ({ text: "Just open a task", claim: true, preparedPrompt }) }); await h.create("a");
    const round = await h.service.submit({ ...request, namedActorIds: ["a"] });
    assert.equal(round.replies[0].status, "error"); assert.equal(h.starts.length, 0);
    assert.equal((await h.service.getRoom("ws")).workItems.length, 0);
  }
});

test("running root delegation preserves history and only the latest executor can complete the work", async () => {
  const h = harness(); await h.create("root"); await h.create("sub", { parentActorId: "root" });
  const round = await h.service.submit({ ...request, namedActorIds: ["root"] }); await h.service.settled();
  const original = (await h.service.getRoom("ws")).workItems[0];
  await h.service.observe(event("runner.runner.started", original.taskSessionId, original.taskTurnId, "root-start"));
  const input = { workspaceId: "ws", workItemId: round.workItemId!, executorActorId: "sub", requestId: "delegate" };
  const delegated = await h.service.assign(input); await h.service.assign(input);
  assert.equal(delegated.ownerActorId, "root"); assert.equal(delegated.id, original.id);
  assert.equal(delegated.executionHistory[0].taskSessionId, original.taskSessionId);
  assert.equal(delegated.preparedPrompt, original.preparedPrompt, "serial delegation preserves the frozen execution brief");
  assert.notEqual(delegated.taskSessionId, original.taskSessionId); assert.equal(h.starts.length, 2);
  await h.service.observe(event("runner.result", original.taskSessionId, original.taskTurnId, "old-root-done", "2026-10-22T22:03:00Z"));
  assert.equal((await h.service.getRoom("ws")).workItems[0].status, "assigned");
  await h.service.observe(event("runner.result", delegated.taskSessionId, delegated.taskTurnId, "sub-done", "2026-10-22T22:04:00Z"));
  assert.equal((await h.service.getRoom("ws")).workItems[0].status, "completed");
  await h.service.settled();
});

test("persisted completion replay resumes unfinished maintenance without retrying recorded failures", async () => {
  let calls = 0;
  const h = harness({ maintain: async ({ actor }) => { calls++; return actor.memory; } });
  await h.create("a"); await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  const work = (await h.service.getRoom("ws")).workItems[0];
  await h.store.change("ws", room => { room.events.push({ id: "task:crash-event", workspaceId: "ws", actorIds: ["a"],
    type: "task.turn_completed", workItemId: work.id, summary: "Completed", created: "2026-10-22T22:05:00Z" }); });
  const replay = event("runner.result", work.taskSessionId, work.taskTurnId, "crash-event", "2026-10-22T22:05:00Z");
  await h.service.observe(replay); await h.service.settled();
  assert.equal(calls, 2);
  await h.service.observe(replay); await h.service.settled(); assert.equal(calls, 2);
});

test("startup memory recovery maintains stale unwritten events once and skips recent or failed ones", async () => {
  const maintained: string[] = [];
  const h = harness({ now: () => Date.parse("2026-10-23T12:00:00Z"),
    maintain: async ({ actor, event }) => { maintained.push(`${actor.id}:${event.id}`); return actor.memory; } });
  await h.create("a"); await h.create("b");
  await h.store.change("ws", room => {
    for (const [id, created] of [["sh:lost", "2026-10-23T11:00:00Z"], ["sh:failed", "2026-10-23T11:00:00Z"], ["sh:recent", "2026-10-23T11:58:00Z"]])
      room.events.push({ id, workspaceId: "ws", actorIds: ["a", "b"], type: "sh.completed", summary: "Reply", created });
    room.events.push({ id: "task:started", workspaceId: "ws", actorIds: ["a"], type: "task.started", summary: "Started", created: "2026-10-23T11:00:00Z" });
    room.memoryErrors.push({ actorId: "a", eventId: "sh:failed", error: "Memory maintenance failed; previous memory retained.", created: "2026-10-23T11:01:00Z" });
  });
  assert.equal(await h.service.recoverMemory("ws"), 3);
  assert.deepEqual(maintained.sort(), ["a:sh:lost", "b:sh:failed", "b:sh:lost"]);
  assert.equal(await h.service.recoverMemory("ws"), 0);
});

test("memory maintenance receives tree and relation, and task results cannot rewrite role definitions", async () => {
  const contexts: Record<string, unknown> = {};
  const h = harness({ respond: async ({ actor }) => actor.id === "owner"
    ? { text: "Delegate", claim: true, preparedPrompt: "Implement this", executorActorId: "worker" } : { text: "Advice", claim: false },
    maintain: async ({ actor, event, context }) => {
      contexts[`${actor.id}:${event.type}`] = context;
      return { rolePrompt: `${event.type} role`, roleSummary: `${event.type} summary`, longTerm: actor.memory.longTerm, rolling: event.type,
        roleChangeQuote: request.userPrompt };
    } });
  await h.create("owner"); await h.create("worker", { parentActorId: "owner" }); await h.create("reviewer");
  await h.service.submit({ ...request, namedActorIds: ["owner", "reviewer"] }); await h.service.settled();
  const work = (await h.service.getRoom("ws")).workItems[0];
  await h.service.observe(event("runner.result", work.taskSessionId, work.taskTurnId, "done")); await h.service.settled();
  const entry = (id: string) => ({ id, name: id, roleSummary: "sh.completed summary" });
  assert.deepEqual(contexts["owner:sh.completed"], { relation: "self", request: request.userPrompt,
    tree: { parent: null, subActors: [{ id: "worker", name: "worker", roleSummary: memory.roleSummary }] } });
  assert.deepEqual(contexts["owner:task.turn_completed"], { relation: "owner", tree: { parent: null, subActors: [{ id: "worker", name: "worker", roleSummary: memory.roleSummary }] } });
  assert.deepEqual(contexts["worker:task.turn_completed"], { relation: "executor", tree: { parent: entry("owner"), subActors: [] } });
  assert.deepEqual(contexts["reviewer:task.turn_completed"], { relation: "stakeholder", tree: { parent: null, subActors: [] } },
    "a stakeholder that offered an opinion receives the task result");
  for (const actor of (await h.service.getRoom("ws")).actors) {
    assert.equal(actor.memory.rolling, "task.turn_completed");
    assert.equal(actor.memory.rolePrompt, actor.id === "worker" ? memory.rolePrompt : "sh.completed role");
    assert.equal(actor.memory.roleSummary, actor.id === "worker" ? memory.roleSummary : "sh.completed summary");
  }
});

test("memory maintenance keeps a field the model replaced with a placeholder, a collapse or another language", async () => {
  const knowledge = "standingDecisions\n- Group chat 取消須逐個 response 處理，只停止指定回覆，唔影響其他 actors。".repeat(12);
  assert.equal(rejectedMemoryField("longTerm", knowledge, knowledge + "\n- 新決定"), null);
  assert.equal(rejectedMemoryField("rolling", "Pending: verify retry", ""), null, "rolling may be cleared");
  assert.equal(rejectedMemoryField("longTerm", "", "不變。"), null, "nothing to protect");
  for (const placeholder of ["不變。", "保持不變", "（不變）", "Unchanged.", "no changes", "同上"])
    assert.match(rejectedMemoryField("longTerm", knowledge, placeholder) ?? "", /placeholder/, placeholder);
  assert.match(rejectedMemoryField("rolling", "Pending: verify retry", "不變") ?? "", /placeholder/);
  assert.match(rejectedMemoryField("longTerm", knowledge, knowledge.slice(0, 60)) ?? "", /collapsed/);
  assert.equal(rejectedMemoryField("rolling", knowledge, knowledge.slice(0, 60)), null, "rolling is compressed by design");
  // Self-compaction of an oversized longTerm may shrink below 20%, but not below half its budget.
  const oversized = knowledge.repeat(30);
  assert.equal(rejectedMemoryField("longTerm", oversized, oversized.slice(0, 3500)), null, "compaction within budget");
  assert.match(rejectedMemoryField("longTerm", oversized, oversized.slice(0, 2000)) ?? "", /collapsed/);
  const bashkir = "Group chat-ты ғәмәлдән сығарыу һәр response өсөн айырым башҡарылырға тейеш, башҡа actors-ҡа йоғонто яһамай.";
  assert.match(rejectedMemoryField("longTerm", knowledge, bashkir.repeat(3)) ?? "", /switched language.*Cyrillic/);
  assert.equal(rejectedMemoryField("longTerm", bashkir.repeat(3), bashkir.repeat(3) + " ещё"), null, "an existing script is not new");

  const h = harness({ maintain: async ({ actor, event }) => ({ ...actor.memory, longTerm: "不變。", rolling: event.type }) });
  await h.create("a");
  await h.service.updateMemory({ workspaceId: "ws", actorId: "a", sourceEventId: "seed", baseVersion: 0, memory: { ...memory, longTerm: knowledge } });
  await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  const actor = (await h.service.getRoom("ws")).actors[0];
  assert.equal(actor.memory.longTerm, knowledge, "the placeholder never replaces saved knowledge");
  assert.notEqual(actor.memory.rolling, memory.rolling, "the other fields of the same update still apply");
});

test("role changes need a verbatim request quote and no progress references", () => {
  const previous = { rolePrompt: "Build products", roleSummary: "Product" };
  const userPrompt = "從今以後\n  billing   交俾你負責，順手修 checkout";
  const next = { rolePrompt: "Own billing", roleSummary: "Billing" };
  assert.deepEqual(acceptedRoleChange({ previous, next: previous, userPrompt }), { accepted: true }, "an unchanged role needs no quote");
  assert.deepEqual(acceptedRoleChange({ previous, next, roleChangeQuote: "billing 交俾你負責", userPrompt }), { accepted: true });
  assert.deepEqual(acceptedRoleChange({ previous, next, roleChangeQuote: " billing\n交俾你負責 ", userPrompt }), { accepted: true }, "whitespace is collapsed on both sides");
  for (const roleChangeQuote of [undefined, "", "   ", "交俾你"]) {
    const result = acceptedRoleChange({ previous, next, roleChangeQuote, userPrompt });
    assert.ok(!result.accepted && /no roleChangeQuote/.test(result.reason), String(roleChangeQuote));
  }
  for (const [roleChangeQuote, prompt] of [["billing 交俾佢負責", userPrompt], ["billing 交俾你負責", undefined]] as const) {
    const result = acceptedRoleChange({ previous, next, roleChangeQuote, userPrompt: prompt });
    assert.ok(!result.accepted && /not quoted/.test(result.reason), roleChangeQuote);
  }
  for (const tainted of ["近期承諾 tx_8f2c follow-up", "See task:abc", "sh:actor_round_1:a", "actor_followup_2", "Run 123e4567-e89b-12d3-a456-426614174000"]) {
    for (const key of ["rolePrompt", "roleSummary"] as const) {
      const result = acceptedRoleChange({ previous, next: { ...next, [key]: tainted }, roleChangeQuote: "billing 交俾你負責", userPrompt });
      assert.ok(!result.accepted && result.reason.includes(key), `${key}: ${tainted}`);
    }
  }
  assert.deepEqual(acceptedRoleChange({ previous: { ...previous, roleSummary: "Old tx_1" }, next: { ...next, roleSummary: "Old tx_1" },
    roleChangeQuote: "billing 交俾你負責", userPrompt }), { accepted: true }, "only changed fields are checked");
});

test("reply maintenance keeps the saved role unless the request backs the change, while task results never change it", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const userPrompt = "從今以後\n  billing   交俾你負責，順手修 checkout";
  for (const item of [
    { quote: "billing 交俾你負責", rolePrompt: "Own billing", accepted: true },
    { quote: "", rolePrompt: "Own billing", accepted: false },
    { quote: "billing 交俾佢負責", rolePrompt: "Own billing", accepted: false },
    { quote: "billing 交俾你負責", rolePrompt: "Own billing; 近期承諾 tx_abc123 ECONNREFUSED", accepted: false }
  ]) {
    warn.mock.resetCalls();
    const h = harness({ maintain: async ({ actor, event }) => ({ rolePrompt: event.type === "sh.completed" ? item.rolePrompt : "Task role",
      roleSummary: event.type === "sh.completed" ? "Billing" : "Task summary", longTerm: "Learned", rolling: event.type, roleChangeQuote: event.type === "sh.completed" ? item.quote : "billing 交俾你負責" }) });
    await h.create("a");
    await h.service.submit({ ...request, userPrompt, namedActorIds: ["a"] }); await h.service.settled();
    let actor = (await h.service.getRoom("ws")).actors[0];
    const label = JSON.stringify(item);
    assert.equal(actor.memory.rolling, "sh.completed", label); assert.equal(actor.memory.longTerm, "Learned", label);
    assert.equal(actor.memory.rolePrompt, item.accepted ? item.rolePrompt : memory.rolePrompt, label);
    assert.equal(actor.memory.roleSummary, item.accepted ? "Billing" : memory.roleSummary, label);
    assert.equal(warn.mock.calls.filter(call => String(call.arguments[0]).includes("role change rejected")).length, item.accepted ? 0 : 1, label);
    const work = (await h.service.getRoom("ws")).workItems[0];
    await h.service.observe(event("runner.result", work.taskSessionId, work.taskTurnId, "done")); await h.service.settled();
    actor = (await h.service.getRoom("ws")).actors[0];
    assert.equal(actor.memory.rolling, "task.turn_completed", label);
    assert.equal(actor.memory.rolePrompt, item.accepted ? item.rolePrompt : memory.rolePrompt, `${label} after task result`);
    assert.equal((await h.service.getRoom("ws")).memoryErrors.length, 0, label);
  }
});

test("out-of-role stakeholders skip task results and their own reply, live and in startup recovery; engaged stakeholders receive results", async () => {
  const maintained: string[] = [];
  let clock = Date.parse("2026-10-23T12:00:00Z");
  const h = harness({ now: () => clock,
    respond: async ({ actor }) => actor.id === "owner" ? { text: "Mine", claim: true, preparedPrompt: "Implement this" }
      : actor.id === "outsider" ? { text: "Not my area", claim: false, intent: "work", inRole: false } : { text: "Consider caching", claim: false },
    maintain: async ({ actor, event }) => { maintained.push(`${actor.id}:${event.type}`); return { ...actor.memory, rolling: event.type }; } });
  await h.create("owner"); await h.create("outsider"); await h.create("advisor");
  await h.service.submit({ ...request, namedActorIds: ["owner", "outsider", "advisor"] }); await h.service.settled();
  const work = (await h.service.getRoom("ws")).workItems[0];
  await h.service.observe(event("runner.result", work.taskSessionId, work.taskTurnId, "done")); await h.service.settled();
  const room = await h.service.getRoom("ws");
  const task = room.events.find(item => item.type === "task.turn_completed")!;
  assert.deepEqual([...task.actorIds].sort(), ["advisor", "owner"], "only engaged stakeholders receive the task on their timeline");
  assert.deepEqual(maintained.sort(), ["advisor:sh.completed", "advisor:task.turn_completed", "owner:sh.completed", "owner:task.turn_completed"]);
  assert.equal(room.memoryErrors.length, 0, "skipped events are not failures");
  const byId = (id: string) => room.actors.find(actor => actor.id === id)!.memory;
  assert.deepEqual(byId("outsider").sourceEventIds, []); assert.equal(byId("outsider").version, 0);
  assert.ok(byId("advisor").sourceEventIds.includes(task.id), "an in-role opinion keeps the stakeholder informed of the result");
  clock += 10 * 60_000;
  assert.equal(await h.service.recoverMemory("ws"), 0);
  assert.equal(maintained.length, 4, "recovery does not retry skipped events");
});

test("concurrent maintenance across services rereads and merges after stale CAS", async () => {
  let calls = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const h = harness({ maintain: async ({ actor, event }) => {
    if (event.type !== "task.turn_completed") return actor.memory;
    calls++; if (calls <= 2) { if (calls === 2) release(); await barrier; }
    return { ...actor.memory, rolling: `${actor.memory.rolling} ${event.id}` };
  } });
  await h.create("a"); await h.service.submit({ ...request, namedActorIds: ["a"] }); await h.service.settled();
  const work = (await h.service.getRoom("ws")).workItems[0];
  const other = new DomainActorService(h.store, h.deps);
  await Promise.all([h.service.observe(event("runner.result", work.taskSessionId, work.taskTurnId, "one")),
    other.observe(event("runner.result", work.taskSessionId, work.taskTurnId, "two"))]);
  await Promise.all([h.service.settled(), other.settled()]);
  const actor = (await h.service.getRoom("ws")).actors[0];
  assert.equal(calls, 3); assert.match(actor.memory.rolling, /task:one/); assert.match(actor.memory.rolling, /task:two/);
  assert.equal(actor.memory.version, 3);
});

test("uncertain explicit updates retain their original task target across later delegation", async () => {
  const targets: string[] = [];
  let attempts = 0;
  const h = harness({ updateTask: async ({ workItem }) => { targets.push(workItem.taskSessionId); if (++attempts === 1) throw new Error("Receipt lost"); } });
  await h.create("root"); await h.create("sub", { parentActorId: "root" });
  const round = await h.service.submit({ ...request, namedActorIds: ["root"] }); await h.service.settled();
  const update = { ...request, requestId: "followup", taskReference: round.workItemId! };
  await assert.rejects(h.service.submit(update), /Receipt lost/);
  await h.service.assign({ workspaceId: "ws", workItemId: round.workItemId!, executorActorId: "sub", requestId: "delegate" });
  await h.service.submit(update);
  assert.equal(targets.length, 2); assert.equal(targets[0], targets[1]);
  assert.notEqual(targets[0], (await h.service.getRoom("ws")).workItems[0].taskSessionId);
});

test("single full claim uses model-only Decision for a forbidden proposal", async () => {
  const h = harness({ respond: async () => ({ text: "I recommend Astra", claim: true, preparedPrompt: "Implement the requested change.", model: MODEL_CATALOG.astra.id }) });
  await h.create("a", { allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.sol61.id] });
  const round = await h.service.submit({ ...request, namedActorIds: ["a"] });
  assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.luna.id);
  assert.equal(round.replies[0].proposedModel, MODEL_CATALOG.astra.id);
  assert.equal(round.replies[0].model, MODEL_CATALOG.luna.id);
  assert.equal(round.replies[0].modelDecision?.ok, true);
  assert.match(round.replies[0].modelSelectionReason!, /Claim proposal gpt-6-astra.*outside the permitted execution models/);
  assert.deepEqual(h.decisions.map(req => req.questions.map(q => q.id)), [["model", "workload_kind"]]);
  await h.service.settled();
});

test("AGY group routing offers the same gear candidates regardless of actor tiers", async () => {
  // Replay the recorded gear, proposals and owner arbitration from actor_round_7494c934.
  // Vary permissions because the historical permission snapshot is not exposed in the room view.
  for (const allowAgy of [false, true]) {
    const h = harness({ respond: async () => ({ ...partialReply, model: MODEL_CATALOG.luna.id }) });
    const owner = "threadex-workspace-security";
    const otherClaimant = "threadex-model-analytics";
    const sharedModels = [MODEL_CATALOG.luna.id, MODEL_CATALOG.claudeOpus.id];
    await h.create(otherClaimant, { allowedModels: sharedModels });
    await h.create(owner, { allowedModels: allowAgy ? [...sharedModels, MODEL_CATALOG.gemini4Neon.id] : sharedModels });
    const decide = h.deps.decide;
    h.deps.decide = async input => input.purpose === "claim_tiebreak"
      ? { ok: true, backend: "fake", model: "fake", calibrated: false, latencyMs: 0,
        answers: { owner: { kind: "choice", choice: owner, confidence: 0.26, probabilities: { [otherClaimant]: 0.37, [owner]: 0.63 } } } }
      : decide(input);
    const round = await h.service.submit({ ...request,
      userPrompt: "無拎到usage remaining? agy 我睇 google model 就夠, account dropdown 都要顯示",
      responseProfile: { model: MODEL_CATALOG.gemini4Neon.id, effort: "high" } });
    await h.service.settled();
    const winner = round.replies.find(reply => reply.actorId === owner)!;
    const selectionCalls = h.decisions.filter(decision => decision.purpose === "model_select");
    assert.equal(winner.proposedModel, MODEL_CATALOG.luna.id);
    assert.equal(h.starts.length, 1);
    assert.equal(h.starts[0].workItem.ownerActorId, owner);
    const question = selectionCalls[0].questions.find(question => question.id === "model");
    assert.equal(winner.modelSource, "decision");
    assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.gemini4Hydrogen.id);
    assert.deepEqual(question?.kind === "choice" && Object.keys(question.options),
      [MODEL_CATALOG.gemini4Hydrogen.id, MODEL_CATALOG.gemini4Neon.id, MODEL_CATALOG.gemini4Carbon.id]);
    assert.equal(winner.executionProviderFallback, undefined);
  }
});

test("the AGY group retry can dispatch Model Analytics on Neon despite its Codex and Claude actor tiers", async () => {
  // Replay actor_round_f6fd2866: a single partial claimant with a Luna default and no AGY permission.
  const h = harness({ respond: async () => partialReply });
  const owner = "threadex-model-analytics";
  await h.create(owner, { allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.sol62.id, MODEL_CATALOG.claudeOpus.id] });
  const decide = h.deps.decide;
  h.deps.decide = async input => {
    const result = await decide(input);
    if (!result.ok || input.purpose !== "model_select") return result;
    const question = input.questions.find(question => question.id === "model");
    if (question?.kind !== "choice") return result;
    assert.ok(Object.hasOwn(question.options, MODEL_CATALOG.gemini4Neon.id));
    return { ...result, answers: { ...result.answers, model: { kind: "choice", choice: MODEL_CATALOG.gemini4Neon.id, confidence: 1 } } };
  };
  const input = { ...request, requestId: "retry:actor_round_f6fd2866-860d-4b2c-a521-86f5faa83f0b",
    userPrompt: "無拎到usage remaining? agy 我睇 google model 就夠, account dropdown 都要顯示",
    responseProfile: { model: MODEL_CATALOG.gemini4Neon.id, effort: "high" } };
  const round = await h.service.submit(input);
  assert.equal(round.responseProfile?.model, MODEL_CATALOG.gemini4Neon.id);
  assert.equal(round.replies[0].executionProviderFallback, undefined);
  assert.equal(round.replies[0].model, MODEL_CATALOG.gemini4Neon.id);
  assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.gemini4Neon.id);
  await h.service.submit(input);
  assert.equal(h.starts.length, 1);
  await h.service.settled();
});

test("an AGY model alias resolves to its permitted catalog ID before opening a claimed task", async () => {
  const h = harness({ respond: async () => ({ text: "I can do it", claim: true, preparedPrompt: "Apply the stated change.", model: "gemini-4-neon-high" }) });
  await h.create("a", { allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.gemini4Neon.id] });
  const round = await h.service.submit({ ...request, namedActorIds: ["a"], responseProfile: { model: MODEL_CATALOG.gemini4Neon.id, effort: "high" } });
  assert.equal(round.replies[0].proposedModel, "gemini-4-neon-high");
  assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.gemini4Neon.id);
  assert.deepEqual(h.decisions, []);
  await h.service.settled();
});

test("AGY group splits open distinct sessions when actors have only Codex tiers", async () => {
  const h = harness({ respond: async () => partialReply, planClaims: async () => partialPlan([]) });
  await h.create("a", { allowedModels: [MODEL_CATALOG.luna.id] });
  await h.create("b", { allowedModels: [MODEL_CATALOG.luna.id] });
  await h.service.submit({ ...request, userPrompt: "API and UI all!", namedActorIds: ["a", "b"],
    responseProfile: { model: MODEL_CATALOG.gemini4Neon.id, effort: "high" } });
  assert.equal(h.starts.length, 2);
  assert.equal(new Set(h.starts.map(start => start.sessionId)).size, 2);
  assert.ok(h.starts.every(start => start.workItem.model === MODEL_CATALOG.gemini4Hydrogen.id && !start.workItem.hostWorkItemId));
  await h.service.settled();
});

test("an explicitly named AGY model must be permitted even when the gear has a permitted alternative", async () => {
  const h = harness();
  await h.create("a", { allowedModels: [MODEL_CATALOG.luna.id] });
  const round = await h.service.submit({ ...request, namedActorIds: ["a"], userPrompt: "Implement using gemini-4-neon high",
    responseProfile: { model: MODEL_CATALOG.gemini4Neon.id, effort: "high" } });
  assert.equal(round.status, "routing_failed");
  assert.match(round.error!, /Requested execution profile gemini-4-neon high.*no silent downgrade/);
  assert.equal(h.starts.length, 0);
  await h.service.settled();
});

test("an AGY group request can explicitly choose a permitted Codex model", async () => {
  const h = harness();
  await h.create("a", { allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.sol62.id] });
  const round = await h.service.submit({ ...request, namedActorIds: ["a"], userPrompt: "修正，用 gpt-6.2-sol high",
    responseProfile: { model: MODEL_CATALOG.gemini4Neon.id, effort: "high" } });
  assert.equal(round.replies[0].model, MODEL_CATALOG.sol62.id);
  assert.equal(h.starts[0].workItem.executionEffort, "high");
  assert.deepEqual(h.decisions, []);
  await h.service.settled();
});

test("single full claim uses the actor's explicit allowed model without workflow Decision", async () => {
  const model = MODEL_CATALOG.sol61.id;
  for (const [workloadKind, expectedEffort] of [["mechanical", "medium"], ["reasoning", "high"], ["deep_reasoning", "xhigh"], [undefined, "high"]] as const) {
    const h = harness({ respond: async () => ({ text: "Apply the stated mapping", claim: true,
      preparedPrompt: "Apply the stated project mapping.", model, workloadKind }) });
    await h.create("a", { effort: "medium", allowedModels: [MODEL_CATALOG.luna.id, model, MODEL_CATALOG.astra.id] });
    const round = await h.service.submit({ ...request, namedActorIds: ["a"] });
    assert.equal(h.starts[0].workItem.model, model);
    assert.equal(h.starts[0].workItem.executionEffort, expectedEffort);
    assert.equal(round.replies[0].modelSource, "actor");
    assert.equal(round.replies[0].proposedWorkloadKind, workloadKind);
    assert.deepEqual(h.decisions, []);
    await h.service.settled();
  }
});

test("a failed workflow Decision does not block an actor-chosen model", async () => {
  const h = harness({ respond: async () => ({ text: "Rename it", claim: true, preparedPrompt: "Rename the setting.", model: MODEL_CATALOG.luna.id }) });
  await h.create("a", { allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.sol61.id] });
  h.deps.decide = async () => { throw new Error("Decision backend unavailable"); };
  await h.service.submit({ ...request, namedActorIds: ["a"] });
  assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.luna.id);
  await h.service.settled();
});

test("a sole full claimant's Luna default never decides the model for design work", async () => {
  // Replay actor_round_942426de: 雷姆 (default gpt-6-luna) was the only claimant of an A/B-testing design under a
  // gpt-6.2-sol gear, returned no model, and the executor default was dispatched without any model Decision.
  const userPrompt = "想use case 支持ab testing, json define 好 version 再綁version switching script 做？";
  const h = harness({ respond: async () => ({ text: "評估 A/B testing 設計", claim: true, claimKind: "full", preparedPrompt: "評估並設計 A/B testing 支援。" }) });
  await h.create("rem", { allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.sol62.id] });
  const round = await h.service.submit({ ...request, userPrompt, namedActorIds: ["rem"], responseProfile: { model: MODEL_CATALOG.sol62.id, effort: "xhigh" } });
  assert.equal(round.replies[0].model, MODEL_CATALOG.sol62.id, "without a claimed model the group chat gear model runs");
  assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.sol62.id);
  assert.deepEqual(h.decisions.filter(decision => decision.purpose === "model_select"), []);
  await h.service.settled();
});

test("a sole full claimant without a model asks Decision when the gear model is not permitted, never presenting its default as a proposal", async () => {
  const h = harness({ respond: async () => ({ text: "評估 A/B testing 設計", claim: true, claimKind: "full", preparedPrompt: "評估並設計 A/B testing 支援。" }) });
  await h.create("rem", { allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.sol62.id] });
  const decide = h.deps.decide;
  h.deps.decide = async input => {
    const result = await decide(input);
    if (!result.ok || input.purpose !== "model_select") return result;
    return { ...result, answers: { ...result.answers, model: { kind: "choice", choice: MODEL_CATALOG.sol62.id, confidence: 1 } } };
  };
  const round = await h.service.submit({ ...request, namedActorIds: ["rem"], responseProfile: { model: MODEL_CATALOG.astra62.id, effort: "xhigh" } });
  const selection = h.decisions.find(decision => decision.purpose === "model_select")!;
  assert.deepEqual(selection.questions.map(question => question.id), ["model", "workload_kind"]);
  assert.equal(JSON.parse(selection.state).proposedModel, undefined, "an executor default is not presented as the claimant's proposal");
  assert.equal(round.replies[0].modelSource, "decision");
  assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.sol62.id);
  await h.service.settled();
});

test("a failed model Decision for a sole claimant without a model falls back to the strongest permitted tier, not its default", async () => {
  const h = harness();
  await h.create("a", { allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.sol62.id] });
  const decide = h.deps.decide;
  h.deps.decide = async input => input.purpose === "model_select" ? { ok: false, attempts: [{ backend: "fake", reason: "timeout" }] } : decide(input);
  const round = await h.service.submit({ ...request, namedActorIds: ["a"] });
  assert.equal(round.replies[0].modelFallback, "decision_failed");
  assert.equal(h.starts[0].workItem.model, MODEL_CATALOG.sol62.id);
  await h.service.settled();
});

test("an assigning actor's explicit allowed model is final", async () => {
  const h = harness();
  await h.create("root", { allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.sol61.id] });
  await h.create("sub", { parentActorId: "root", allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.sol61.id] });
  const round = await h.service.submit({ ...request, namedActorIds: ["root"] }); await h.service.settled();
  const before = h.decisions.length;
  const work = await h.service.assign({ workspaceId: "ws", workItemId: round.workItemId!, executorActorId: "sub", model: MODEL_CATALOG.sol61.id, requestId: "delegate" });
  assert.equal(work.model, MODEL_CATALOG.sol61.id);
  assert.deepEqual(h.decisions.slice(before).map(req => req.questions.map(question => question.id)), [["workflow", "workload_kind"]]);
  await h.service.settled();
});

test("a failed winning claim model Decision dispatches the winner with a permitted fallback model, never a loser's", async () => {
  const h = harness(); await h.create("a"); await h.create("b");
  const decide = h.deps.decide;
  let failedCalls = 0;
  h.deps.decide = async req => {
    if (req.purpose === "model_select" && JSON.parse(req.state).owner?.id === "a") {
      failedCalls++; return { ok: false, attempts: [{ backend: "fake", reason: "timeout" }] };
    }
    return decide(req);
  };
  const round = await h.service.submit({ ...request, namedActorIds: ["a", "b"] });
  assert.notEqual(round.status, "routing_failed", round.error ?? undefined); assert.equal(round.ownerActorId, "a");
  assert.deepEqual(round.replies.map(reply => reply.text), ["I can do this", "I can do this"]);
  assert.equal(round.routingDecisions.models?.a.ok, false); assert.equal(round.routingDecisions.models?.b, undefined);
  const winner = round.replies.find(reply => reply.actorId === "a")!;
  assert.equal(winner.modelFallback, "decision_failed");
  const actor = (await h.service.getRoom("ws")).actors.find(actor => actor.id === "a")!;
  assert.ok(actorAllowedModels(actor).includes(winner.model!));
  assert.equal(h.starts.length, 1); assert.equal(h.starts[0].workItem.model, winner.model);
  assert.ok(h.decisions.some(req => req.purpose === "claim_tiebreak"));
  await new DomainActorService(h.store, h.deps).submit({ ...request, namedActorIds: ["a", "b"] });
  assert.equal(failedCalls, 1); assert.equal(h.starts.length, 1);
  await h.service.settled();
});

test("a failed sole-partial coverage check treats the claim as gaps instead of blocking it", async () => {
  const h = harness({ respond: async () => ({ text: "API only", claim: true, claimKind: "partial", claimScope: "API", preparedPrompt: "Build the API" }) });
  await h.create("a");
  const decide = h.deps.decide;
  h.deps.decide = async req => req.questions.some(q => q.id === "coverage") ? { ok: false, attempts: [{ backend: "fake", reason: "timeout" }] } : decide(req);
  const round = await h.service.submit(request);
  assert.notEqual(round.status, "routing_failed", round.error ?? undefined);
  assert.equal(round.routingDecisions.coverage?.ok, false);
  assert.equal(round.coverageGap?.uncovered, true);
  assert.equal(h.starts.length, 1); assert.match(h.starts[0].workItem.preparedPrompt!, /Execute ONLY your claimed scope/);
  await h.service.settled();
});

test("crash after durable model Decision reuses its result without collecting SH replies again", async () => {
  const h = harness(); await h.create("a", { allowedModels: [MODEL_CATALOG.luna.id] });
  await h.create("b");
  const decide = h.deps.decide;
  let crash = true;
  h.deps.decide = async req => {
    const result = await decide(req);
    if (req.purpose === "model_select" && crash) { crash = false; throw new Error("Crash after durable model result"); }
    return result;
  };
  await assert.rejects(h.service.submit({ ...request, namedActorIds: ["a", "b"] }), /Crash after durable/);
  h.deps.respond = async () => { throw new Error("Saved SH response must be reused"); };
  const resumed = await new DomainActorService(h.store, h.deps).submit({ ...request, namedActorIds: ["a", "b"] });
  assert.equal(resumed.replies[0].text, "I can do this"); assert.equal(resumed.replies[0].model, MODEL_CATALOG.luna.id);
  assert.equal(h.decisions.filter(req => req.purpose === "model_select").length, 1); assert.equal(h.starts.length, 1);
});

test("claim model choices use owner/executor permission intersection and an empty intersection never dispatches", async () => {
  const h = harness({ respond: async () => ({ text: "Sub should execute", claim: true, preparedPrompt: "Implement the requested change as the assigned sub-actor.", executorActorId: "sub", model: MODEL_CATALOG.claudeHaiku.id }) });
  await h.create("root", { allowedModels: [MODEL_CATALOG.luna.id, MODEL_CATALOG.sol61.id] });
  await h.create("sub", { parentActorId: "root", model: MODEL_CATALOG.sol61.id, allowedModels: [MODEL_CATALOG.sol61.id, MODEL_CATALOG.claudeHaiku.id] });
  const round = await h.service.submit({ ...request, namedActorIds: ["root"] });
  assert.equal(round.replies[0].model, CURRENT_CODEX_TIER_MODELS.sol);
  assert.deepEqual(h.decisions.map(req => req.questions.map(q => q.id)), [["model", "workload_kind"]]);
  await h.service.updateActor("ws", "root", { allowedModels: [MODEL_CATALOG.luna.id] });
  const empty = await h.service.submit({ ...request, requestId: "empty-intersection", namedActorIds: ["root"] });
  assert.equal(empty.status, "routing_failed"); assert.equal(empty.replies[0].text, "Sub should execute"); assert.equal(h.starts.length, 1);
  await h.service.settled();
});

test("legacy Sol permission follows the current tier, while an explicit old version still works", async () => {
  const h = harness();
  const actor = await h.create("a");
  assert.equal(actor.allowedModelTiers, null, "new root workers default to all tiers");
  await h.store.change("ws", room => {
    const existing = room.actors[0];
    delete existing.allowedModelTiers;
    existing.allowedModels = [MODEL_CATALOG.sol61.id];
    existing.model = MODEL_CATALOG.sol61.id;
  });
  for (const [index, [requested, expected]] of [
    ["Sol", CURRENT_CODEX_TIER_MODELS.sol],
    [MODEL_CATALOG.sol61.id, MODEL_CATALOG.sol61.id]
  ].entries()) {
    await h.service.submit({ ...request, requestId: `version-${index}`, userPrompt: `Implement this using ${requested}`, namedActorIds: ["a"] });
    assert.equal(h.starts.at(-1)?.workItem.model, expected);
  }
  await h.service.submit({ ...request, requestId: "other-tier", userPrompt: "Implement using Astra", namedActorIds: ["a"] });
  assert.equal(h.starts.length, 2);
  assert.equal((await h.service.listActors("ws"))[0].model, MODEL_CATALOG.sol61.id);
  await h.service.settled();
});

test("runtime assignment treats model as a proposal and restricts its Decision to both actors", async () => {
  const h = harness(); await h.create("root", { allowedModels: [MODEL_CATALOG.luna.id] }); await h.create("sub", { parentActorId: "root" });
  const round = await h.service.submit({ ...request, namedActorIds: ["root"] });
  const input = { workspaceId: "ws", workItemId: round.workItemId!, executorActorId: "sub", model: MODEL_CATALOG.astra.id, requestId: "assignment" };
  const work = await h.service.assign(input);
  assert.equal(work.model, MODEL_CATALOG.luna.id); assert.equal(work.assignmentRequests[0].proposedModel, MODEL_CATALOG.astra.id);
  assert.equal(work.assignmentRequests[0].modelDecision?.ok, true);
  const calls = h.decisions.length;
  await new DomainActorService(h.store, h.deps).assign(input);
  assert.equal(h.decisions.length, calls); assert.equal(h.starts.length, 2);
  const question = h.decisions.find(req => req.audit.workItemId?.includes(":assignment:"))!.questions[0];
  assert.ok(question.kind === "choice"); assert.deepEqual(Object.keys(question.options), [MODEL_CATALOG.luna.id]);
  await assert.rejects(h.service.assign({ ...input, model: MODEL_CATALOG.sol61.id }), /reused with different input/);
  await h.service.settled();
});

test("failed assignment model Decision persists failure and preserves the current executor session", async () => {
  const h = harness(); await h.create("root"); await h.create("sub", { parentActorId: "root" });
  const round = await h.service.submit({ ...request, namedActorIds: ["root"] });
  const original = (await h.service.getRoom("ws")).workItems[0];
  let calls = 0;
  h.deps.decide = async () => { calls++; return { ok: false, attempts: [{ backend: "fake", reason: "http_error" }] }; };
  const input = { workspaceId: "ws", workItemId: round.workItemId!, executorActorId: "sub", requestId: "assignment" };
  await assert.rejects(h.service.assign(input), /existing work was preserved/);
  await assert.rejects(new DomainActorService(h.store, h.deps).assign(input), /existing work was preserved/);
  const work = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(work.taskSessionId, original.taskSessionId); assert.equal(work.executorActorId, "root"); assert.equal(work.executionHistory.length, 0);
  assert.equal(h.starts.length, 1); assert.equal(calls, 1); assert.equal(work.assignmentRequests[0].modelDecision?.ok, false);
  await h.service.settled();
});

test("a cancelled approval clears needs_user, but another pending approval keeps it", async () => {
  const h = harness(); await h.create("a"); await h.service.submit(request);
  const work = (await h.service.getRoom("ws")).workItems[0];
  let n = 0;
  const emit = (type: string, approvalId: string, extra: object = {}) => h.service.observe({ eventId: `e${++n}`, type, workspaceId: "ws",
    sessionId: work.taskSessionId, turnId: work.taskTurnId, payload: { approvalId, ...extra }, timestamp: new Date(Date.now() + n).toISOString() } as never);
  const status = async () => (await h.service.getRoom("ws")).workItems[0].status;
  await emit("runner.approval.requested", "x"); await emit("runner.approval.requested", "y");
  assert.equal(await status(), "needs_user");
  await emit("runner.approval.resolved", "x", { decision: "cancel" });
  assert.equal(await status(), "needs_user");
  await emit("runner.approval.resolved", "y", { decision: "cancel" });
  assert.equal(await status(), "started");
  assert.deepEqual((await h.service.getRoom("ws")).workItems[0].pendingApprovalIds, []);
});

test("an approval request arriving after its turn's result neither revives needs_user nor reverts the result to started", async () => {
  const h = harness(); await h.create("a"); await h.service.submit(request);
  const work = (await h.service.getRoom("ws")).workItems[0];
  let n = 0;
  const emit = (type: string, payload: object = {}) => h.service.observe({ eventId: `e${++n}`, type, workspaceId: "ws",
    sessionId: work.taskSessionId, turnId: work.taskTurnId, payload, timestamp: new Date(Date.now() + n * 1000).toISOString() } as never);
  await emit("runner.runner.started");
  await emit("runner.result");
  assert.equal((await h.service.getRoom("ws")).workItems[0].status, "completed");
  await emit("runner.approval.requested", { approvalId: "late" });
  let current = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(current.status, "completed", "a late or replayed request of an ended turn is not waiting on the user");
  assert.deepEqual(current.pendingApprovalIds ?? [], []);
  assert.equal(actorSummary(await h.service.getRoom("ws"), []).actors[0].counts.attention, 0);
  await emit("runner.approval.resolved", { approvalId: "late", decision: "cancel" });
  current = (await h.service.getRoom("ws")).workItems[0];
  assert.equal(current.status, "completed", "resolving the late request does not invent progress");
  await h.service.settled();
});

test("Cancel ends only the targeted failed launch: retry, restart recovery and references never relaunch it", async () => {
  let fail = true;
  const stops: string[] = [], updates: string[] = [];
  const h = harness({ stopTaskSession: async sessionId => { stops.push(sessionId); }, updateTask: async input => { updates.push(input.workItem.id); },
    startTask: async input => { h.starts.push(input); if (fail) throw new Error("queue unavailable"); return { sessionId: input.sessionId, turnId: input.turnId }; } });
  await h.create("a"); await h.create("b");
  const first = { ...request, namedActorIds: ["a"] }, second = { ...request, requestId: "other", namedActorIds: ["b"] };
  await h.service.submit(first); await h.service.submit(second);
  let [target, other] = (await h.service.getRoom("ws")).workItems;
  assert.equal(target.status, "failed"); assert.equal(other.status, "failed");
  assert.deepEqual(actorSummary(await h.service.getRoom("ws"), []).actors.map(actor => actor.counts), [{ open: 0, attention: 1 }, { open: 0, attention: 1 }]);

  const cancelled = await h.service.cancelWork("ws", target.id);
  assert.ok(cancelled.cancelledAt); assert.equal(cancelled.status, "failed");
  assert.match(cancelled.dispatchError!, /queue unavailable/, "the launch error is kept for history");
  assert.deepEqual(stops, [target.taskSessionId], "an unconfirmed launch may have queued a turn, so its session is stopped");
  assert.equal((await h.service.cancelWork("ws", target.id)).cancelledAt, cancelled.cancelledAt, "repeating Cancel is idempotent");
  assert.deepEqual(stops, [target.taskSessionId, target.taskSessionId], "a repeated Cancel re-attempts the leftover stop");
  await assert.rejects(h.service.cancelWork("ws", "missing"), /not found/);

  [target, other] = (await h.service.getRoom("ws")).workItems;
  assert.equal(other.cancelledAt, undefined, "another actor's failed task is untouched");
  assert.deepEqual(actorSummary(await h.service.getRoom("ws"), []).actors.map(actor => actor.counts), [{ open: 0, attention: 0 }, { open: 0, attention: 1 }]);

  fail = false;
  const starts = h.starts.length;
  const restarted = new DomainActorService(h.store, h.deps);
  await restarted.submit(first); await restarted.submit(second);
  assert.equal(await restarted.resumeBlockedWork("ws"), 0);
  assert.deepEqual(h.starts.slice(starts).map(start => start.workItem.id), [other.id], "only the other task relaunches");
  await assert.rejects(restarted.submit({ ...request, requestId: "reference", userPrompt: "Continue", taskReference: target.id }), /cancelled/);
  assert.deepEqual(updates, []);
  const room = await restarted.getRoom("ws");
  assert.equal(room.workItems.length, 2); assert.equal(room.rounds.length, 2, "rounds and work items are preserved");
  assert.equal(room.workItems[0].dispatched, false); assert.ok(room.workItems[0].cancelledAt);
});

test("Cancel of a runner-failed task stops its session turns, survives later events and is never a continuation target", async () => {
  const stops: string[] = [], deliveries: string[] = [];
  const h = harness({ stopTaskSession: async sessionId => { stops.push(sessionId); }, updateTask: async input => { deliveries.push(input.workItem.id); } });
  await h.create("a");
  await h.service.submit({ ...request, namedActorIds: ["a"] });
  let work = (await h.service.getRoom("ws")).workItems[0];
  await h.service.observe(event("runner.runner.started", work.taskSessionId, work.taskTurnId, "started"));
  h.store.persistence.getDomainActorRunningSessions = async () => [{ actorId: "a", workItemId: work.id, sessionId: work.taskSessionId, turnId: work.taskTurnId, status: "running" }];
  await assert.rejects(h.service.cancelWork("ws", work.id), /running, queued or loop/, "a running task is stopped, not cancelled");
  assert.deepEqual(stops, []);
  await h.service.observe(event("runner.error", work.taskSessionId, work.taskTurnId, "failed", "2026-10-22T22:01:00Z"));
  assert.equal((await h.service.getRoom("ws")).workItems[0].status, "failed");
  await h.store.change("ws", room => { delete room.workItems[0].pickedUpAt; });
  await h.service.cancelWork("ws", work.id);
  assert.deepEqual(stops, [work.taskSessionId]);
  // A leftover retry of the same turn reports in later; history records it but the task stays cancelled.
  await h.service.observe(event("runner.runner.started", work.taskSessionId, work.taskTurnId, "late-retry", "2026-10-22T22:02:00Z"));
  const room = await h.service.getRoom("ws");
  work = room.workItems[0];
  assert.ok(work.cancelledAt); assert.ok(room.events.some(event => event.id === "task:late-retry"));
  assert.equal(room.rounds[0].status, "assigned", "late retry cannot reopen cancelled pickup");
  assert.deepEqual(actorSummary(room, []).actors[0].counts, { open: 0, attention: 0 });
  await h.service.submit({ ...request, requestId: "follow-up", userPrompt: "Remove another Composer hint", namedActorIds: ["a"] });
  assert.deepEqual(deliveries, [], "a cancelled task is never continued");
  assert.equal(h.starts.length, 2, "the follow-up starts a new task");
});

test("a cross-workspace handoff uses the target's binding and approval and honors the user's catalog model", async () => {
  const h = harness({ resolveTaskBinding: async input => ({ workspaceId: input.workspaceId, cwd: `/cwd/${input.workspaceId}`, projectId: `project-${input.workspaceId}`, source: "workspace" }) });
  await h.create("a");
  await h.service.createActor("other", { id: "dev", name: "貓貓 · dev-env", model: MODEL_CATALOG.luna.id, allowedModels: [MODEL_CATALOG.luna.id], memory });
  await h.service.submit({ ...request, namedActorIds: ["a"], approvalPolicy: "never" });
  const source = (await h.service.getRoom("ws")).workItems[0];
  const unrelatedUserMessage = "Change the rules for opening tasks in single-actor chat";
  const authorization = "請叫貓貓補 dev-env 嘅 bucket";
  const correction = `係，用 local-staging，用 ${MODEL_CATALOG.gemini4Neon.id} high`;
  const generatedEnvelope = "Execution brief containing the old actor chat request";
  await h.store.change("ws", room => {
    room.workItems[0].canonicalUserMessages = [unrelatedUserMessage, generatedEnvelope, request.userPrompt];
  });
  const input = { workspaceId: "ws", workspaceName: "Threadex", workItemId: source.id, sourceActorId: "a", sourceSessionId: source.taskSessionId, sourceTurnId: "turn-2",
    userMessages: [unrelatedUserMessage, authorization, correction].map(text => ({ text })),
    requestId: "xws-1", targetWorkspaceId: "other", targetWorkspaceName: "Default", targetActorId: "dev", task: "Create bucket local-staging" };
  const record = async () => (await h.service.getRoom("ws")).workItems[0].crossWorkspaceHandoffs?.find(item => item.requestId === input.requestId);
  const settle = async () => { for (let i = 0; i < 200 && (await record())?.status === "pending"; i++) await new Promise(resolve => setTimeout(resolve, 5)); };

  await assert.rejects(h.service.handoffAcrossWorkspaces(input), /not authorized/, "the handoff authorization check still applies");
  assert.equal((await h.service.getRoom("other")).rounds.length, 0, "a denied handoff creates no target round");
  assert.match(h.decisions.at(-1)!.questions[0].instructions, /another workspace/);
  assert.match(h.decisions.at(-1)!.questions[0].instructions, /exactly as a handoff within one workspace/);
  assert.match(h.decisions.at(-1)!.questions[0].instructions, /need not name it or the target actor/, "the destination needs no user naming");
  assert.match(String(h.decisions.at(-1)!.state), /"targetWorkspaceId":"other"/);

  const decide = h.deps.decide;
  h.deps.decide = async request => {
    const result = await decide(request);
    if (result.ok && result.answers.authorization) {
      result.answers.authorization = { kind: "choice", choice: "allow", confidence: 1 };
      if (request.audit.workItemId?.endsWith(":xws-2")) {
        assert.deepEqual(JSON.parse(request.state).userMessages, input.userMessages, "the service does not add the canonical snapshot");
        result.answers.evidence_1 = { kind: "choice", choice: "forward", confidence: 1 };
        result.answers.evidence_2 = { kind: "choice", choice: "forward", confidence: 1 };
      }
      if (request.audit.workItemId?.endsWith(":uncertain-correction")) {
        result.answers.evidence_1 = { kind: "choice", choice: "forward", confidence: 1 };
        result.answers.evidence_2 = { kind: "choice", choice: "forward", confidence: 0.1 };
      }
      if (request.audit.workItemId?.endsWith(":uncertain-omission")) {
        result.answers.evidence_1 = { kind: "choice", choice: "forward", confidence: 1 };
        result.answers.evidence_2 = { kind: "choice", choice: "omit", confidence: 0.1 };
      }
      if (request.audit.workItemId?.includes(":long-history:")) {
        assert.ok(request.questions.length <= 400);
        assert.equal(JSON.parse(request.state).userMessages.at(-1).text, correction);
        for (const [index, value] of [[0, authorization], [399, correction]] as const) {
          const id = `evidence_${index}`;
          if (Object.hasOwn(result.answers, id)) {
            assert.equal(JSON.parse(request.state).userMessages[index].text, value);
            result.answers[id] = { kind: "choice", choice: "forward", confidence: 1 };
          }
        }
      }
      if (request.audit.workItemId?.endsWith(":later-refusal")) {
        const messages = JSON.parse(request.state).userMessages;
        assert.deepEqual(messages.at(-1), { text: "唔好建立 bucket", question: "Create the bucket?" });
        result.answers.authorization = { kind: "choice", choice: "deny", confidence: 1 };
      }
    }
    return result;
  };
  const allowed = { ...input, requestId: "xws-2" };
  const result = await h.service.handoffAcrossWorkspaces(allowed);
  assert.equal(result.status, "submitted"); assert.equal(result.crossWorkspace, true); assert.equal(result.targetWorkspaceId, "other");
  input.requestId = allowed.requestId; await settle();
  const target = await h.service.getRoom("other");
  assert.equal(target.rounds.length, 1);
  const round = target.rounds[0];
  assert.equal(round.userPrompt, [authorization, correction].join("\n\n"), "only scoped user evidence is carried verbatim, oldest first");
  assert.deepEqual(round.namedActorIds, ["dev"]);
  assert.deepEqual(round.crossWorkspaceOrigin, { sourceWorkspaceId: "ws", sourceWorkspaceName: "Threadex", sourceSessionId: source.taskSessionId, sourceTurnId: "turn-2",
    sourceActorId: "a", sourceActorName: "a", sourceRequestId: "xws-2", task: input.task, userMessages: [authorization, correction] });
  assert.equal(round.approvalPolicy, undefined, "the source session's approval policy is never inherited");
  const start = h.starts.find(start => start.workspaceId === "other")!;
  assert.equal(start.executor.id, "dev");
  assert.equal(start.workItem.model, MODEL_CATALOG.gemini4Neon.id);
  assert.deepEqual(start.taskBinding, { workspaceId: "other", cwd: "/cwd/other", projectId: "project-other", source: "workspace" });
  assert.equal(start.approvalPolicy, undefined);
  assert.equal(h.starts.find(start => start.workspaceId === "ws")!.approvalPolicy, "never");
  const saved = (await record())!;
  assert.equal(saved.status, "submitted"); assert.equal(saved.targetRoundId, round.id);
  assert.deepEqual(saved.forwardedUserMessages, [authorization, correction]);
  assert.equal(saved.authorizationEvidenceDigest, undefined, "the pending Decision fingerprint is cleared after settlement");
  assert.equal(saved.sourceActorId, "a"); assert.equal(saved.targetActorId, "dev"); assert.equal(saved.targetActorName, "貓貓 · dev-env"); assert.equal(saved.targetWorkspaceId, "other");

  const retried = await h.service.handoffAcrossWorkspaces(allowed);
  assert.equal(retried.targetRoundId, round.id); assert.equal((await h.service.getRoom("other")).rounds.length, 1, "a retry never creates a second round");
  // An allow vote that selects no message as evidence forwards all of the task's user messages; none needs to name the destination.
  input.requestId = "no-evidence";
  assert.equal((await h.service.handoffAcrossWorkspaces({ ...allowed, requestId: input.requestId })).status, "submitted");
  await settle();
  assert.deepEqual((await record())?.forwardedUserMessages, allowed.userMessages.map(message => message.text));
  assert.equal((await h.service.getRoom("other")).rounds.length, 2);
  await assert.rejects(h.service.handoffAcrossWorkspaces({ ...allowed, requestId: "uncertain-correction" }), /uncertain which user instructions/);
  await assert.rejects(h.service.handoffAcrossWorkspaces({ ...allowed, requestId: "uncertain-omission" }), /uncertain which user instructions/);
  await assert.rejects(h.service.handoffAcrossWorkspaces({ ...allowed, requestId: "later-refusal", userMessages: [
    ...allowed.userMessages, { text: "唔好建立 bucket", question: "Create the bucket?" }
  ] }), /Decision chose deny/);
  assert.equal((await h.service.getRoom("other")).rounds.length, 2, "an uncertain correction or later refusal creates no target round");
  input.requestId = "long-history";
  await h.service.handoffAcrossWorkspaces({ ...allowed, requestId: input.requestId, userMessages: [
    { text: authorization }, ...Array.from({ length: 398 }, () => ({ text: unrelatedUserMessage })), { text: correction }
  ] });
  await settle();
  assert.deepEqual((await record())?.forwardedUserMessages, [authorization, correction]);
  assert.equal(h.decisions.filter(item => item.audit.workItemId?.includes(":long-history:")).length, 2);
  await assert.rejects(h.service.handoffAcrossWorkspaces({ ...allowed, task: "Something else" }), /reused/);
  await assert.rejects(h.service.handoffAcrossWorkspaces({ ...allowed, requestId: "same-ws", targetWorkspaceId: "ws", targetActorId: "a" }), /Choose one actor/);
  await assert.rejects(h.service.handoffAcrossWorkspaces({ ...allowed, requestId: "forged", sourceActorId: "dev" }), /bound work item/);
});

test("unmentioned group-chat rounds with a responseProfile run picked stakeholders in parallel", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let releaseBoth!: () => void;
  const bothStarted = new Promise<void>(resolve => { releaseBoth = resolve; });
  let startedCount = 0;
  const h = harness({
    respond: async ({ actor }) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      startedCount++;
      if (startedCount === 2) releaseBoth();
      await bothStarted;
      inFlight--;
      return { text: `Opinion from ${actor.id}`, claim: false };
    }
  });
  await h.create("first");
  await h.create("second");
  const round = await h.service.submit({
    ...request,
    requestId: "parallel-group-gear",
    namedActorIds: [],
    responseProfile: { model: MODEL_CATALOG.gemini4Neon.id, effort: "high" }
  });
  assert.equal(maxInFlight, 2, "unmentioned group-chat stakeholders respond concurrently even with a responseProfile");
  assert.equal(round.replies.length, 2);
});
