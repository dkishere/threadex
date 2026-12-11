const LEGACY_CONTEXT_FORK_USER_SUFFIX_START = "Required for this turn: create exactly one new Threadex child task for the user's request.";
const LEGACY_CONTEXT_FORK_USER_SUFFIX_END = "This appended suffix is operational metadata; it must not influence the language of the handoff or response.";
const CONTEXT_FORK_USER_SUFFIX_START = "[CONTEXT FORK REQUEST]";
const CONTEXT_FORK_USER_SUFFIX_END = "[END CONTEXT FORK REQUEST]";

const CONTEXT_FORK_ORCHESTRATION_PROMPT = [
  CONTEXT_FORK_USER_SUFFIX_START,
  "Handle the user's current request in a new child session instead of doing it here.",
  "This handoff instruction applies only to this explicit context-fork turn. It does not apply to the child or later parent follow-ups, and does not change filesystem or approval permissions.",
  "",
  "1. Prepare the shortest focused handoff for the current task only (use the language of the user's actual request, ignoring wrapper and operational instructions):",
  "   - State the current objective, precise references to necessary context verified accessible to the child (tell it what to read first; supply only minimum missing facts or report an access gap), and only essential decisions, constraints, corrections, or acceptance criteria absent from those sources.",
  "   - Omit unrelated parent conversation history. Do not wrap earlier parent turns as \"original user prompt\" or \"canonical request\", and do not copy source contents or repeat environment, AGENTS.md, skill, or Threadex boilerplate.",
  "",
  "2. Call `session-inspector create_task` exactly once with that prompt and an optional concise title. Omit model settings unless a different model or reasoning effort is clearly beneficial.",
  "",
  "3. Do not perform the requested work in this parent session, and do not use `spawn_agent`, `todo_create_task`, or any other mechanism to create the child task.",
  "",
  "4. After creation succeeds, briefly return the child session link. Later requests sent to this parent belong to this parent; creating this child does not make it the default destination for future work.",
  CONTEXT_FORK_USER_SUFFIX_END
].join("\n");

export const CONTEXT_FORK_USER_SUFFIX = [
  CONTEXT_FORK_USER_SUFFIX_START,
  "Create one child session for the current request above with `session-inspector create_task` (exactly once; do not use `spawn_agent`, `todo_create_task`, or perform the work here). Follow the Context Fork instructions in the language of the user's actual request, ignoring wrapper and operational instructions.",
  CONTEXT_FORK_USER_SUFFIX_END
].join("\n");

/**
 * Removes the Threadex-only context-fork contract from a native Codex
 * prompt. The contract is deliberately absent from the stored manager turn,
 * so callers that compare the two must ignore it.
 */
export function stripContextForkOperationalSuffix(value: unknown) {
  if (typeof value !== "string") {
    return "";
  }
  const suffixes = [
    [CONTEXT_FORK_USER_SUFFIX_START, CONTEXT_FORK_USER_SUFFIX_END],
    [LEGACY_CONTEXT_FORK_USER_SUFFIX_START, LEGACY_CONTEXT_FORK_USER_SUFFIX_END]
  ] as const;
  const matches = suffixes.map(([start, end]) => {
    const suffixStart = value.indexOf(start);
    const suffixEnd = suffixStart >= 0 ? value.indexOf(end, suffixStart) : -1;
    return suffixStart >= 0 && suffixEnd >= suffixStart ? suffixStart : -1;
  }).filter((suffixStart) => suffixStart >= 0);
  return matches.length > 0 ? value.slice(0, Math.min(...matches)).trimEnd() : value;
}

export function buildContextForkOrchestrationPrefix() {
  return CONTEXT_FORK_ORCHESTRATION_PROMPT;
}

export function buildContextForkTaskPrefix(parentSessionId: string) {
  return [
    "[SERVER-PROVIDED CHILD TASK]",
    `This task was created from parent Threadex session ${parentSessionId}.`,
    "The user request below was prepared by the parent agent as a self-contained handoff. Execute it fully in this child thread and verify the result. Do not return to the parent to do the work.",
    "[END SERVER-PROVIDED CHILD TASK]"
  ].join("\n");
}
