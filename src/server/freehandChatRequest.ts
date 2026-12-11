import { FREEHAND_PREVIEW_DISABLED_REASON } from "../freehandPreview";
import type { SessionTurnRecord } from "./sessionStore";

export function validateFreehandChatRequest(request: {
  chatgptHarness?: string; model?: string; autoModel?: boolean; managedMode?: boolean;
  executionMode?: string; forcePlan?: boolean; lightweightTodo?: boolean; contextFork?: boolean;
  skills?: unknown[]; attachments?: unknown[]; promptOrigin?: unknown; developerInstructions?: string;
  workspaceManagerModelSelection?: boolean; todoItemId?: string; grillOrigin?: unknown;
}) {
  if (request.chatgptHarness === undefined) return;
  if (request.chatgptHarness !== "freehand") throw new Error("Unknown ChatGPT harness.");
  if (FREEHAND_PREVIEW_DISABLED_REASON) throw new Error(FREEHAND_PREVIEW_DISABLED_REASON);
  if (request.autoModel || !request.model?.startsWith("gpt-")) {
    throw new Error("Choose a specific GPT model to use FreeHand.");
  }
  if (request.managedMode || request.forcePlan || request.lightweightTodo || request.contextFork ||
      request.executionMode && request.executionMode !== "default") {
    throw new Error("FreeHand preview supports ordinary chat. Turn off Managed, Todo, Plan, Loop and Goal modes.");
  }
  if (request.attachments?.length || request.skills?.length) {
    throw new Error("FreeHand preview accepts text only. Remove attachments and skills to send.");
  }
  if (request.promptOrigin || request.developerInstructions || request.workspaceManagerModelSelection ||
      request.todoItemId || request.grillOrigin) {
    throw new Error("FreeHand preview only accepts manual chat messages.");
  }
}

/** Skipped, queued turns have never contributed to either native conversation. */
export function previousFreehandTurn(turns: SessionTurnRecord[], currentTurnId: string, model?: string, effort?: string) {
  const previous = turns.filter(turn => turn.id !== currentTurnId && (turn.status === "done" || turn.runnerStarted))
    .sort((a, b) => Date.parse(b.runnerStarted ?? b.created) - Date.parse(a.runnerStarted ?? a.created) || b.id.localeCompare(a.id))[0];
  if (previous?.status === "done" && previous.runnerExitCode === 0 &&
      previous.requestMetadata?.chatgptHarness === "freehand" &&
      (previous.model ?? previous.requestMetadata.model) === model &&
      (previous.reasoningEffort ?? previous.requestMetadata.modelReasoningEffort) === effort) return previous.id;
}
