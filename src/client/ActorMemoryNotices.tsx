import { useState } from "react";
import { AlertTriangle, ListX, X } from "lucide-react";
import type { ActorRoom } from "../domainActors";
import { apiJson } from "./apiClient";
import { notifyActorRoomChanged } from "./actorRoomState";

type MemoryError = ActorRoom["memoryErrors"][number];

/** The server dismisses every entry sharing this key, so it identifies one visible notice. */
export function memoryNoticeKey(entry: MemoryError) { return `${entry.actorId}:${entry.eventId}`; }

/** Undismissed notices, one per key; `actorId` limits them to one actor's dialog. */
export function visibleMemoryNotices(room: ActorRoom, actorId?: string): MemoryError[] {
  const seenKeys = new Set<string>();
  return room.memoryErrors.filter(entry => {
    if (entry.dismissedAt || (actorId && entry.actorId !== actorId)) return false;
    const key = memoryNoticeKey(entry);
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    return true;
  });
}

export type MemoryNoticeDismissFailure = { entry: MemoryError; message: string };

/**
 * Dismisses notices one at a time through the single-notice endpoint so the room document
 * is never written concurrently. A failure leaves that notice visible and the rest continue.
 */
export async function dismissMemoryNoticesInSequence(entries: MemoryError[],
  dismissMemoryNotice: (entry: MemoryError) => Promise<ActorRoom>, onRoom: (room: ActorRoom) => void): Promise<MemoryNoticeDismissFailure[]> {
  const failures: MemoryNoticeDismissFailure[] = [];
  for (const entry of entries) {
    try { onRoom(await dismissMemoryNotice(entry)); }
    catch (cause) { failures.push({ entry, message: cause instanceof Error ? cause.message : String(cause) }); }
  }
  return failures;
}

/** Undismissed memory maintenance failures; `actorId` limits them to one actor's dialog. */
export function ActorMemoryNotices({ workspaceId, room, actorId, actorName, onRoom }: {
  workspaceId: string; room: ActorRoom; actorId?: string; actorName: (id: string) => string; onRoom: (room: ActorRoom) => void;
}) {
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [error, setError] = useState("");
  const notices = visibleMemoryNotices(room, actorId);
  if (!notices.length && !error) return null;
  const clearingAll = dismissing === "all";
  function requestDismiss(entry: MemoryError) {
    return apiJson<ActorRoom>(`/api/domain-actors/${encodeURIComponent(workspaceId)}/actors/${encodeURIComponent(entry.actorId)}/memory-errors/${encodeURIComponent(entry.eventId)}/dismiss`,
      { method: "POST", body: {} });
  }
  async function dismiss(entry: MemoryError) {
    if (dismissing) return;
    setDismissing(memoryNoticeKey(entry)); setError("");
    try {
      onRoom(await requestDismiss(entry));
      notifyActorRoomChanged(workspaceId);
    } catch (cause) { setError(`Could not dismiss notice. ${cause instanceof Error ? cause.message : String(cause)}`); }
    finally { setDismissing(null); }
  }
  async function dismissAll() {
    if (dismissing) return;
    setDismissing("all"); setError("");
    try {
      const failures = await dismissMemoryNoticesInSequence(notices, requestDismiss, onRoom);
      if (failures.length < notices.length) notifyActorRoomChanged(workspaceId);
      if (failures.length) setError(`Could not clear ${failures.length} of ${notices.length} notices. ${failures[0].message}`);
    } finally { setDismissing(null); }
  }
  return <section className="actor-memory-notices" aria-label="Memory update notices">
    {notices.length > 1 && <div className="actor-memory-notices-header">
      <span>{notices.length} memory notices</span>
      <button type="button" className="secondary" disabled={dismissing !== null} onClick={() => void dismissAll()}
        aria-label={`Clear all ${notices.length} memory notices`} title="Clear all memory notices"><ListX aria-hidden="true" />{clearingAll ? "Clearing…" : "Clear all"}</button>
    </div>}
    {notices.map(entry => {
      const key = memoryNoticeKey(entry);
      return <div className="actor-memory-notice" key={key}>
        <AlertTriangle aria-hidden="true" />
        <div className="actor-memory-notice-body">
          <strong>{actorName(entry.actorId)} memory was not updated</strong>
          <p>{entry.error}</p>
          <small>{new Date(entry.created).toLocaleString()} · Previous memory retained</small>
        </div>
        <button type="button" className="ghost-icon" disabled={dismissing !== null} onClick={() => void dismiss(entry)}
          aria-label={`Dismiss memory notice for ${actorName(entry.actorId)}`} title="Dismiss"><X aria-hidden="true" /></button>
      </div>;
    })}
    {error && <p role="alert" className="actor-room-error">{error}</p>}
  </section>;
}
