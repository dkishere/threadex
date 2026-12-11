import { useSyncExternalStore } from "react";

/** A session attached to the group chat composer as a "Group follow-up" badge. */
export type GroupFollowUpDraft = { sessionId: string; title: string; workspaceId: string; projectId: string; projectName: string };

let current: GroupFollowUpDraft | null = null;
const listeners = new Set<() => void>();

function emit() { for (const listener of [...listeners]) listener(); }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

export function getGroupFollowUpDraft() { return current; }

/** A composer holds at most one session badge; a new one replaces the old one. */
export function setGroupFollowUpDraft(draft: GroupFollowUpDraft) {
  current = { ...draft, title: draft.title.trim() || draft.sessionId };
  emit();
}

/** Clears the badge; with `sessionId` only if that session is still the attached one. */
export function clearGroupFollowUpDraft(sessionId?: string) {
  if (!current || (sessionId !== undefined && current.sessionId !== sessionId)) return;
  current = null;
  emit();
}

export function useGroupFollowUpDraft() {
  return useSyncExternalStore(subscribe, getGroupFollowUpDraft, () => null);
}

export type GroupFollowUpGuardInput = {
  draft: GroupFollowUpDraft;
  workspaceId: string;
  /** The group chat this composer belongs to; null for the unassigned chat. */
  chatProjectId: string | null;
  hasPromptText: boolean;
  attachmentCount: number;
  roundtableMode: boolean;
  isPrivateChat: boolean;
  recipientLimitExceeded: boolean;
};
export type GroupFollowUpGuard = { ok: true } | { ok: false; reason: string | null };

/** Why a group follow-up cannot be sent yet. `reason: null` means blocked without an explanation (empty prompt). */
export function groupFollowUpGuard(input: GroupFollowUpGuardInput): GroupFollowUpGuard {
  if (input.workspaceId !== input.draft.workspaceId || input.chatProjectId !== input.draft.projectId) return { ok: false, reason: `This session belongs to ${input.draft.projectName}; open its group chat.` };
  if (input.attachmentCount > 0) return { ok: false, reason: "Files cannot be sent with a group follow-up yet." };
  if (input.roundtableMode) return { ok: false, reason: "Round table cannot be combined with a group follow-up. Turn off Round table." };
  if (input.isPrivateChat) return { ok: false, reason: "Open the session's project group chat to send its follow-up." };
  if (input.recipientLimitExceeded) return { ok: false, reason: "Address up to 8 actors per message." };
  if (!input.hasPromptText) return { ok: false, reason: null };
  return { ok: true };
}
