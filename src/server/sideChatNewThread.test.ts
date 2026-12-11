import assert from "node:assert/strict";
import test from "node:test";
import { emptyActorRoom, type ActorRoom, type CreateDomainActor } from "../domainActors";
import { MODEL_CATALOG } from "../modelCatalog";
import { DomainActorStore, type ActorPersistence } from "./domainActorStore";
import { DomainActorService, type ActorTaskStart, type DomainActorDependencies } from "./domainActorService";
import { actorSessionWork } from "./actorNativeAgents";
import { createDecisionPolicy } from "./decision/policy";
import { durableDecision } from "./decision/service";
import { fakeBackend } from "./decision/fake";
import type { DecisionRequest, DecisionResult } from "./decision/types";
import {
  SideChatThreadError,
  parseSideChatThreadRequest,
  resolveSideChatActorThreadPlan,
  sideChatActorListPage,
  sideChatThreadSessionId
} from "./sideChatNewThread";

const memory = { rolePrompt: "Secret role prompt", roleSummary: "Builds web features", longTerm: "Private long term", rolling: "Private rolling" };
const policy = { order: ["fake" as const], threshold: { fake: 0.5 } };
const projects = [{ id: "web", name: "Web", roots: ["/repo"] }, { id: "ops", name: "Ops", roots: ["/ops"] }];
const workspace = { id: "ws", cwd: "/repo" };
const hostSession = { id: "tx_host", workspaceId: "ws", cwd: "/repo/ui", title: "Host thread", accountId: null };

function harness() {
  const rooms = new Map<string, ActorRoom>();
  const persistence: ActorPersistence = {
    getWorkspace: async id => id === "ws" ? { id } as Awaited<ReturnType<ActorPersistence["getWorkspace"]>> : null,
    getDomainActorRoom: async id => structuredClone(rooms.get(id) ?? emptyActorRoom(id)),
    changeDomainActorRoom: async (id, mutate) => {
      const room = structuredClone(rooms.get(id) ?? emptyActorRoom(id));
      const result = mutate(room);
      room.revision++;
      rooms.set(id, room);
      return result;
    },
    captureActorCostBaseline: async () => ({ capturedAt: "2026-11-30T00:00:00Z", usage: [{ model: MODEL_CATALOG.luna.id, input_tokens: 10, model_context_window: 100_000 }] }),
    getDomainActorRunningSessions: async () => [],
    getSessionTurn: async () => null
  };
  const starts: ActorTaskStart[] = [];
  const decision = (req: DecisionRequest): DecisionResult => ({
    ok: true,
    backend: "fake",
    model: "fake",
    calibrated: false,
    latencyMs: 0,
    answers: Object.fromEntries(req.questions.map(q => [q.id, q.kind === "predicate" ? { kind: "predicate", probability: 0.8 }
      : { kind: "choice", choice: Object.keys(q.kind === "choice" ? q.options : {})[0], confidence: 0.9 }]))
  });
  const deps: DomainActorDependencies = {
    policy: () => policy,
    decide: durableDecision(audit => createDecisionPolicy({ backends: [fakeBackend(decision)], policy: () => policy, audit }), {
      load: async () => null, save: async (_key, entry) => entry, usage: async () => {}
    }),
    respond: async () => ({ text: "unused", claim: false }),
    maintain: async ({ actor }) => actor.memory,
    listProjects: async () => projects.map(({ id, name }) => ({ id, name })),
    startTask: async input => {
      starts.push(input);
      return { sessionId: input.sessionId, turnId: input.turnId };
    },
    updateTask: async () => {}
  };
  const service = new DomainActorService(new DomainActorStore(persistence), deps);
  const create = async (id: string, projectIds: string[] = ["web"], extra: Partial<CreateDomainActor> = {}) => {
    await service.createActor("ws", { id, name: `Actor ${id}`, model: MODEL_CATALOG.luna.id, memory, ...extra });
    if (projectIds.length) await service.updateActor("ws", id, { projectIds });
  };
  return { service, starts, create };
}

const rejects = (fn: () => unknown, status: number) =>
  assert.throws(fn, (error: unknown) => error instanceof SideChatThreadError && error.status === status);

test("sideChatActorListPage returns bounded workspace-scoped actors without private memory", async () => {
  const h = harness();
  await h.create("web-actor", ["web"]);
  await h.create("ops-actor", ["ops"]);
  const room = await h.service.getRoom("ws");
  const page1 = sideChatActorListPage({ session: hostSession, projects, room, offset: 0, limit: 1 });
  assert.equal(page1.workspaceId, "ws");
  assert.equal(page1.projectId, "web");
  assert.equal(page1.projectName, "Web");
  assert.equal(page1.actors.length, 1);
  assert.equal(page1.actors[0].id, "web-actor");
  assert.equal(page1.actors[0].inHostProject, true);
  assert.equal(page1.actors[0].roleSummary, "Builds web features");
  assert.equal("memory" in page1.actors[0], false);
  assert.equal(page1.nextOffset, 1);

  const page2 = sideChatActorListPage({ session: hostSession, projects, room, offset: 1, limit: 10 });
  assert.equal(page2.actors.length, 1);
  assert.equal(page2.actors[0].id, "ops-actor");
  assert.equal(page2.actors[0].inHostProject, false);
  assert.equal(page2.nextOffset, null);

  rejects(() => sideChatActorListPage({ session: hostSession, projects, room, offset: -1 }), 400);
  rejects(() => sideChatActorListPage({ session: hostSession, projects, room, limit: 25 }), 400);
});

test("parseSideChatThreadRequest validates ordinary and actor thread inputs", () => {
  rejects(() => parseSideChatThreadRequest({}), 400);
  rejects(() => parseSideChatThreadRequest({ requestId: "bad id", prompt: "Do X" }), 400);
  rejects(() => parseSideChatThreadRequest({ requestId: "r1", prompt: "   " }), 400);
  rejects(() => parseSideChatThreadRequest({ requestId: "r1", prompt: "Do X", actorId: "a1", startImmediately: false }), 400);
  rejects(() => parseSideChatThreadRequest({ requestId: "r1", prompt: "Do X", model: "not-a-model" }), 400);
  rejects(() => parseSideChatThreadRequest({ requestId: "r1", prompt: "Do X", modelReasoningEffort: "turbo" }), 400);

  const ordinary = parseSideChatThreadRequest({ requestId: "r1", prompt: "Investigate bug", title: "Bug hunt" });
  assert.deepEqual(ordinary, { requestId: "r1", prompt: "Investigate bug", title: "Bug hunt", startImmediately: true });
  assert.equal(sideChatThreadSessionId("tx_host", "r1"), sideChatThreadSessionId("tx_host", "r1"));
  assert.notEqual(sideChatThreadSessionId("tx_host", "r1"), sideChatThreadSessionId("tx_other", "r1"));

  const paused = parseSideChatThreadRequest({ requestId: "r2", prompt: "Draft", startImmediately: false });
  assert.equal(paused.startImmediately, false);
});

test("createSideChatActorThread opens and dispatches a bound actor thread with idempotency and isolation", async () => {
  const h = harness();
  await h.create("web-actor", ["web"], { allowedModelTiers: ["codex-luna"] });
  await h.create("ops-actor", ["ops"]);
  const room = await h.service.getRoom("ws");

  // Unknown actor (e.g. another workspace) is rejected with 404.
  rejects(() => resolveSideChatActorThreadPlan({
    session: hostSession, workspace, projects, room,
    request: parseSideChatThreadRequest({ requestId: "r-missing", prompt: "Do X", actorId: "foreign-actor" })
  }), 404);

  // Unpermitted model for the actor is rejected with 400.
  rejects(() => resolveSideChatActorThreadPlan({
    session: hostSession, workspace, projects, room,
    request: parseSideChatThreadRequest({ requestId: "r-denied-model", prompt: "Do X", actorId: "web-actor", model: MODEL_CATALOG.sol.id })
  }), 400);

  // Host-project actor uses host session cwd/project and dispatches immediately.
  const request = parseSideChatThreadRequest({ requestId: "r-web", prompt: "Fix the sidebar layout", title: "Sidebar fix", actorId: "web-actor" });
  const plan = resolveSideChatActorThreadPlan({ session: hostSession, workspace, projects, room, request });
  assert.equal(plan.taskBinding.cwd, "/repo/ui");
  assert.equal(plan.taskBinding.projectId, "web");
  assert.equal(plan.model, MODEL_CATALOG.luna.id);
  assert.equal(plan.sessionOrigin.sideChat, true);
  assert.equal(plan.sessionOrigin.sourceSessionId, "tx_host");
  assert.match(plan.userPrompt, /Opened from the side chat of an existing session/);
  assert.match(plan.userPrompt, /threadex:\/\/ws\/tx_host/);

  const first = await h.service.createSideChatActorThread({
    workspaceId: "ws",
    actorId: plan.actor.id,
    roundRequestId: plan.roundRequestId,
    userPrompt: plan.userPrompt,
    preparedPrompt: plan.preparedPrompt,
    title: request.title,
    model: plan.model,
    effort: plan.effort,
    taskBinding: plan.taskBinding,
    sessionOrigin: plan.sessionOrigin
  });
  assert.equal(h.starts.length, 1);
  assert.equal(h.starts[0].parentSessionId, "tx_host");
  assert.equal(h.starts[0].executor.id, "web-actor");
  assert.equal(h.starts[0].sessionId, first.work.taskSessionId);
  assert.equal(first.work.dispatched, true);
  assert.equal(first.work.allocationId, "side-chat-thread");

  const updatedRoom = await h.service.getRoom("ws");
  const bound = actorSessionWork(updatedRoom, first.work.taskSessionId);
  assert.equal(bound?.id, first.work.id);
  assert.equal(bound?.executorActorId, "web-actor");

  // Retry with the same requestId is idempotent and does not dispatch twice.
  const retry = await h.service.createSideChatActorThread({
    workspaceId: "ws",
    actorId: plan.actor.id,
    roundRequestId: plan.roundRequestId,
    userPrompt: plan.userPrompt,
    preparedPrompt: plan.preparedPrompt,
    title: request.title,
    model: plan.model,
    effort: plan.effort,
    taskBinding: plan.taskBinding,
    sessionOrigin: plan.sessionOrigin
  });
  assert.equal(retry.work.taskSessionId, first.work.taskSessionId);
  assert.equal(h.starts.length, 1);

  // Reusing the same requestId with different prompt is rejected.
  await assert.rejects(() => h.service.createSideChatActorThread({
    workspaceId: "ws",
    actorId: plan.actor.id,
    roundRequestId: plan.roundRequestId,
    userPrompt: "Different prompt",
    preparedPrompt: plan.preparedPrompt,
    title: request.title,
    model: plan.model,
    effort: plan.effort,
    taskBinding: plan.taskBinding,
    sessionOrigin: plan.sessionOrigin
  }), /reused with different input/);

  // Another-project actor in the same workspace resolves to its registered project root.
  const opsPlan = resolveSideChatActorThreadPlan({
    session: hostSession, workspace, projects, room: updatedRoom,
    request: parseSideChatThreadRequest({ requestId: "r-ops", prompt: "Check deploy logs", actorId: "ops-actor" })
  });
  assert.equal(opsPlan.taskBinding.projectId, "ops");
  assert.equal(opsPlan.taskBinding.cwd, "/ops");
});
