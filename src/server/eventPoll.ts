import { createHash } from "node:crypto";
import { CLIENT_EVENT_TYPES, EVENT_STATE_FIELDS, encodeEventStateVersions, normalizeSubagentActivity, type EventStateVersions } from "../eventProtocol";
import type { RingEvent } from "./eventRingLog";

const clientTypes = new Set<string>(CLIENT_EVENT_TYPES);
type EventPollState = Record<typeof EVENT_STATE_FIELDS[number], unknown[]>;

export function versionEventState<T extends EventPollState>(workspaceId: string, state: T) {
  const versions = Object.fromEntries(EVENT_STATE_FIELDS.map((field) => [field,
    createHash("sha256").update(workspaceId).update("\0").update(JSON.stringify(state[field])).digest("hex").slice(0, 16)
  ])) as EventStateVersions;
  return { ...state, versions };
}

export function changedEventState(state: EventPollState & { versions: EventStateVersions }, known = ""): Partial<EventPollState> & { stateVersion: string } {
  const previous = known.split(".");
  return {
    ...Object.fromEntries(EVENT_STATE_FIELDS.filter((field, index) => state.versions[field] !== previous[index])
      .map((field) => [field, state[field]])),
    stateVersion: encodeEventStateVersions(state.versions)
  };
}

export function isClientEventType(type: string) {
  return clientTypes.has(type);
}

export function clientEvent(event: RingEvent): RingEvent | null {
  if (!clientTypes.has(event.type)) return null;
  const data = event.payload && typeof event.payload === "object" ? event.payload as Record<string, unknown> : {};
  let payload: unknown = null;
  switch (event.type) {
    // These are displayed directly; do not truncate approval questions,
    // instructions or Todo state. Resolutions retain the final decision for
    // transcript cards; the remaining types only invalidate local state.
    case "runner.approval.requested":
    case "runner.developer_instructions":
    case "runner.steer":
    case "todo.changed":
      payload = event.payload;
      break;
    case "runner.approval.resolved": payload = { approvalId: data.approvalId,
      ...(data.decision !== undefined ? { decision: data.decision } : {}),
      ...(data.expired === true ? { expired: true } : {}),
      ...(typeof data.error === "string" ? { error: data.error } : {}) }; break;
    case "runner.runner.callback_error": payload = { event: data.event }; break;
    case "session.title.updated": payload = { title: data.title }; break;
    case "runner.subagent_activity": {
      // Liveness for list/status views; text and tool detail stay on runner SSE.
      const activity = normalizeSubagentActivity(event.payload, event.timestamp);
      if (activity) payload = Object.fromEntries(Object.entries({ agentId: activity.agentId, kind: activity.kind, seq: activity.seq, at: activity.at,
        status: activity.status, elapsedMs: activity.elapsedMs, lastActivityAt: activity.lastActivityAt,
        processAlive: activity.processAlive, waiting: activity.waiting }).filter(([, value]) => value !== undefined));
      break;
    }
  }
  return { ...event, payload };
}

// Held /api/events requests. A ring publish wakes every waiter so it can
// re-read its own page; waiters also time out to re-check polled state.
export class EventWaiters {
  private wakers = new Set<() => void>();

  get size() {
    return this.wakers.size;
  }

  // Resolves true when woken by notify(), false on timeout or abort.
  wait(ms: number, signal?: AbortSignal) {
    return new Promise<boolean>((resolve) => {
      if (signal?.aborted) { resolve(false); return; }
      const finish = (woken: boolean) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.wakers.delete(onWake);
        resolve(woken);
      };
      const onWake = () => finish(true);
      const onAbort = () => finish(false);
      const timer = setTimeout(() => finish(false), Math.max(0, ms));
      signal?.addEventListener("abort", onAbort, { once: true });
      this.wakers.add(onWake);
    });
  }

  notify() {
    for (const wake of [...this.wakers]) wake();
  }
}

// Client events a reader may trail by before it is told to reload the
// snapshot instead of replaying each one. The ring keeps every event.
export function clientEventBacklog(entries: readonly RingEvent[], workspaceId: string, after: number) {
  let backlog = 0;
  for (let index = entries.length - 1; index >= 0 && entries[index]!.pos > after; index--) {
    const entry = entries[index]!;
    if ((!entry.workspaceId || entry.workspaceId === workspaceId) && clientTypes.has(entry.type)) backlog++;
  }
  return backlog;
}

export function clientEventPage(entries: readonly RingEvent[], workspaceId: string, after: number,
  limits = { count: 128, bytes: 128 * 1024 }, maxBacklog = 0) {
  const latestPos = entries.at(-1)?.pos ?? 0;
  const oldestPos = entries[0]?.pos ?? 0;
  const resetRequired = after > 0 && (latestPos === 0 || after > latestPos || after < oldestPos - 1);
  const events: RingEvent[] = [];
  if (resetRequired) return { workspaceId, events, nextPos: latestPos, resetRequired, resetReason: "evicted" as const, hasMore: false };
  if (after > 0 && maxBacklog > 0) {
    const backlog = clientEventBacklog(entries, workspaceId, after);
    if (backlog > maxBacklog) return { workspaceId, events, nextPos: latestPos, resetRequired: true, resetReason: "backlog" as const, backlog, hasMore: false };
  }
  let nextPos = after;
  let bytes = 0;
  for (const entry of entries) {
    if (entry.pos <= after) continue;
    const event = !entry.workspaceId || entry.workspaceId === workspaceId ? clientEvent(entry) : null;
    if (event) {
      const size = Buffer.byteLength(JSON.stringify(event));
      // Deliver at least one event even if a required approval/instruction is
      // larger than the page budget. Never truncate it or skip its cursor.
      if (events.length && (events.length >= limits.count || bytes + size > limits.bytes)) {
        return { workspaceId, events, nextPos, resetRequired, hasMore: true };
      }
      events.push(event);
      bytes += size;
    }
    nextPos = entry.pos;
  }
  return { workspaceId, events, nextPos: latestPos, resetRequired, hasMore: false };
}
