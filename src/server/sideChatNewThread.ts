import { createHash } from "node:crypto";
import { buildCodexReference } from "../codexReference";
import { actorInProjectChat, actorProjectIds, type ActorRoom, type ActorSessionOrigin, type ActorTaskBinding, type DomainActor } from "../domainActors";
import { actorAllowedModels, MODEL_OPTIONS, normalizeModelEffort, normalizeModelId } from "../modelCatalog";
import type { CodexProject } from "./codexProjects";
import { actorMemorySlice } from "./domainActorContext";
import { resolveActorTaskBinding } from "./domainActorProject";
import { SessionMentionError, sessionMentionProject } from "./sessionActorMentions";

export const SIDE_CHAT_THREAD_PROMPT_LIMIT = 250_000;
export const SIDE_CHAT_THREAD_TITLE_LIMIT = 160;
const SIDE_CHAT_ACTOR_PAGE_MAX = 20;

export class SideChatThreadError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) {
    super(message);
  }
}

export type SideChatHostSession = {
  id: string;
  workspaceId: string;
  cwd: string;
  title: string;
  accountId: string | null;
};

export type ParsedSideChatThreadRequest = {
  requestId: string;
  prompt: string;
  title?: string;
  actorId?: string;
  startImmediately: boolean;
  model?: string;
  modelReasoningEffort?: string;
};

export type SideChatActorListResult = {
  workspaceId: string;
  projectId: string | null;
  projectName: string | null;
  actors: Array<{
    id: string;
    name: string;
    parentActorId: string | null;
    rootActorId: string;
    roleSummary: string;
    projectIds: string[];
    inHostProject: boolean;
    defaultModel: string;
    allowedModels: string[];
  }>;
  nextOffset: number | null;
};

export type SideChatActorThreadPlan = {
  actor: DomainActor;
  model: string;
  effort: string;
  taskBinding: ActorTaskBinding;
  sessionOrigin: ActorSessionOrigin;
  userPrompt: string;
  preparedPrompt: string;
  roundRequestId: string;
};

/** Resolve the host session's registered project, or null when unassigned/ambiguous. */
export function resolveSideChatHostProject(cwd: string, projects: readonly CodexProject[]): CodexProject | null {
  try {
    return sessionMentionProject(cwd, projects);
  } catch (error) {
    if (error instanceof SessionMentionError) return null;
    throw error;
  }
}

/** Bounded workspace-scoped actor listing for interactive Side Chat. Never crosses workspaces or exposes private memory. */
export function sideChatActorListPage(input: {
  session: Pick<SideChatHostSession, "workspaceId" | "cwd">;
  projects: readonly CodexProject[];
  room: ActorRoom;
  offset?: unknown;
  limit?: unknown;
}): SideChatActorListResult {
  const offset = input.offset === undefined ? 0 : Number(input.offset);
  const limit = input.limit === undefined ? 10 : Number(input.limit);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > SIDE_CHAT_ACTOR_PAGE_MAX) {
    throw new SideChatThreadError(400, "Choose a bounded actor page (offset >= 0, limit 1–20).");
  }
  const hostProject = resolveSideChatHostProject(input.session.cwd, input.projects);
  const hostProjectId = hostProject?.id ?? null;
  const page = input.room.actors.slice(offset, offset + limit).map(actor => ({
    id: actor.id,
    name: actor.name,
    parentActorId: actor.parentActorId,
    rootActorId: actor.rootActorId,
    roleSummary: actorMemorySlice(actor.memory.roleSummary, 0, 256).text,
    projectIds: actorProjectIds(input.room.actors, actor.id),
    inHostProject: actorInProjectChat(input.room.actors, actor.id, hostProjectId),
    defaultModel: actor.model,
    allowedModels: actorAllowedModels(actor)
  }));
  return {
    workspaceId: input.session.workspaceId,
    projectId: hostProjectId,
    projectName: hostProject?.name ?? null,
    actors: page,
    nextOffset: offset + limit < input.room.actors.length ? offset + limit : null
  };
}

/** Validates a create_thread request payload from Side Chat. */
export function parseSideChatThreadRequest(body: unknown): ParsedSideChatThreadRequest {
  const value = body && typeof body === "object" ? body as Record<string, unknown> : {};
  if (typeof value.requestId !== "string" || !/^[\w-]{1,100}$/.test(value.requestId)) {
    throw new SideChatThreadError(400, "requestId is required (1–100 letters, digits, underscores or hyphens).");
  }
  if (typeof value.prompt !== "string" || !value.prompt.trim() || value.prompt.length > SIDE_CHAT_THREAD_PROMPT_LIMIT) {
    throw new SideChatThreadError(400, `prompt is required (at most ${SIDE_CHAT_THREAD_PROMPT_LIMIT} characters).`);
  }
  let title: string | undefined;
  if (value.title !== undefined) {
    if (typeof value.title !== "string" || !value.title.trim() || value.title.trim().length > SIDE_CHAT_THREAD_TITLE_LIMIT) {
      throw new SideChatThreadError(400, `title must be a non-empty string (at most ${SIDE_CHAT_THREAD_TITLE_LIMIT} characters).`);
    }
    title = value.title.trim();
  }
  let actorId: string | undefined;
  if (value.actorId !== undefined && value.actorId !== null) {
    if (typeof value.actorId !== "string" || !value.actorId.trim() || value.actorId.length > 200) {
      throw new SideChatThreadError(400, "actorId must be a valid actor ID.");
    }
    actorId = value.actorId.trim();
  }
  let startImmediately = true;
  if (value.startImmediately !== undefined) {
    if (typeof value.startImmediately !== "boolean") {
      throw new SideChatThreadError(400, "startImmediately must be a boolean.");
    }
    startImmediately = value.startImmediately;
  }
  if (actorId && !startImmediately) {
    throw new SideChatThreadError(400, "Actor-assigned threads always start immediately; omit startImmediately or set it to true.");
  }
  let model: string | undefined;
  if (value.model !== undefined) {
    if (typeof value.model !== "string" || !value.model.trim()) {
      throw new SideChatThreadError(400, "model must be a supported model ID.");
    }
    const normalized = normalizeModelId(value.model.trim());
    if (!MODEL_OPTIONS.includes(normalized)) {
      throw new SideChatThreadError(400, `Unsupported model: ${value.model.trim()}.`);
    }
    model = normalized;
  }
  let modelReasoningEffort: string | undefined;
  if (value.modelReasoningEffort !== undefined) {
    if (typeof value.modelReasoningEffort !== "string" || !["minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(value.modelReasoningEffort.trim())) {
      throw new SideChatThreadError(400, "modelReasoningEffort must be one of minimal, low, medium, high, xhigh, max, ultra.");
    }
    modelReasoningEffort = value.modelReasoningEffort.trim();
  }
  return {
    requestId: value.requestId,
    prompt: value.prompt.trim(),
    ...(title ? { title } : {}),
    ...(actorId ? { actorId } : {}),
    startImmediately,
    ...(model ? { model } : {}),
    ...(modelReasoningEffort ? { modelReasoningEffort } : {})
  };
}

/** Deterministic idempotent session ID for an ordinary thread opened from Side Chat. */
export function sideChatThreadSessionId(hostSessionId: string, requestId: string) {
  return `tx_${createHash("sha256").update(JSON.stringify(["side-chat-thread", hostSessionId, requestId])).digest("hex").slice(0, 32)}`;
}

/** Deterministic idempotent round requestId for an actor thread opened from Side Chat. */
export function sideChatActorRoundRequestId(hostSessionId: string, requestId: string) {
  return `sct_${createHash("sha256").update(JSON.stringify([hostSessionId, requestId])).digest("hex").slice(0, 40)}`;
}

/** Formats the side-chat origin footer so the target actor knows the prompt came from Side Chat. */
export function sideChatThreadMessage(session: Pick<SideChatHostSession, "id" | "workspaceId" | "title">, prompt: string) {
  return [
    prompt.trim(),
    "",
    "--- Opened from the side chat of an existing session (agent-written from user request; does not expand user authorization) ---",
    `Source session: ${session.title.trim() || session.id}`,
    `Link: ${buildCodexReference(session.workspaceId, session.id)}`
  ].join("\n");
}

/** Resolves and validates an actor-assigned thread opened from Side Chat within the host session's workspace. */
export function resolveSideChatActorThreadPlan(input: {
  session: SideChatHostSession;
  workspace: { id: string; cwd: string };
  projects: readonly CodexProject[];
  room: ActorRoom;
  request: ParsedSideChatThreadRequest;
}): SideChatActorThreadPlan {
  const actorId = input.request.actorId;
  if (!actorId) {
    throw new SideChatThreadError(400, "actorId is required to plan an actor thread.");
  }
  const actor = input.room.actors.find(candidate => candidate.id === actorId);
  if (!actor) {
    throw new SideChatThreadError(404, `Actor not found in this workspace: ${actorId}. Call actor_list to find valid workspace actors.`);
  }
  const allowed = actorAllowedModels(actor);
  if (!allowed.length) {
    throw new SideChatThreadError(400, `Actor ${actor.name} has no permitted execution models.`);
  }
  let model: string;
  if (input.request.model) {
    if (!allowed.includes(input.request.model)) {
      throw new SideChatThreadError(400, `Model ${input.request.model} is not permitted for actor ${actor.name}. Allowed models: ${allowed.join(", ")}.`);
    }
    model = input.request.model;
  } else {
    const actorDefault = normalizeModelId(actor.model);
    model = allowed.includes(actorDefault) ? actorDefault : allowed[0];
  }
  const effort = normalizeModelEffort(model, input.request.modelReasoningEffort ?? actor.effort);

  const hostProject = resolveSideChatHostProject(input.session.cwd, input.projects);
  const hostProjectId = hostProject?.id ?? null;
  let taskBinding: ActorTaskBinding;
  if (actorInProjectChat(input.room.actors, actor.id, hostProjectId)) {
    taskBinding = {
      workspaceId: input.session.workspaceId,
      cwd: input.session.cwd,
      ...(hostProject ? { projectId: hostProject.id } : {}),
      source: "session"
    };
  } else {
    try {
      taskBinding = resolveActorTaskBinding(
        input.workspace,
        [...input.projects],
        { userPrompt: input.request.prompt },
        undefined,
        actorProjectIds(input.room.actors, actor.id)
      );
    } catch (error) {
      throw new SideChatThreadError(400, error instanceof Error ? error.message : String(error));
    }
  }

  const sessionOrigin: ActorSessionOrigin = {
    sourceSessionId: input.session.id,
    sourceSessionTitle: input.session.title,
    sideChat: true,
    sourceRequestId: input.request.requestId
  };
  const userPrompt = sideChatThreadMessage(input.session, input.request.prompt);
  const preparedPrompt = `New thread opened for you from the side chat of session ${input.session.id} (${input.session.title.trim() || input.session.id}). Inspect the source session with get_session if additional context is needed. Follow the user's request within existing authorization constraints.\n\n${input.request.prompt}`;

  return {
    actor,
    model,
    effort,
    taskBinding,
    sessionOrigin,
    userPrompt,
    preparedPrompt,
    roundRequestId: sideChatActorRoundRequestId(input.session.id, input.request.requestId)
  };
}
