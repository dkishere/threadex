import { CODEX_ROUTING_TIERS, CODEX_TIER_MODEL_LINEUPS, MODEL_GROUP_TIERS, MODEL_CATALOG, automaticTaskEffort, isAgyModel, isClaudeModel, isKiroModel, modelLabel, modelProvider, modelTier, modelWorkTier, normalizeModelId, type ModelWorkTier } from "./modelCatalog";

/** Actor turns in these workload tiers always run in Managed mode. */
export const ACTOR_MANAGED_MODE_TIERS: readonly ModelWorkTier[] = ["sol", "astra"];

/** Judge the final execution model, after Auto routing and queued model changes. */
export function actorRequiresManagedMode(model: string | null | undefined): boolean {
  const tier = modelWorkTier(model);
  return tier !== null && ACTOR_MANAGED_MODE_TIERS.includes(tier);
}

/** Per-turn mode for the runner. The actor tier policy overrides an OFF request,
 * never structural exclusions (context fork, Manager, collaboration, synthesis). */
export function resolveTurnManagedMode(input: { requested: boolean; domainActor: boolean; model: string | null | undefined; excluded: boolean }): { enabled: boolean; forced: boolean } {
  const forced = input.domainActor && !input.requested && !input.excluded && actorRequiresManagedMode(input.model);
  return { enabled: !input.excluded && (input.requested || forced), forced };
}

// Auto classifies the whole user request. Route workers by their assigned work
// after supervisor planning, throughout execution and verification.
const managedCodexGuidance = {
  luna: "mechanical work with explicit targets, methods and outcomes; routine commands, known checks and specified lookups.",
  terra: "Terra-class routine small development, lookups and ordinary debugging.",
  sol: "default implementation worker for substantive implementation, regression tests, specified migrations, security fixes whose rules have already been decided, bounded analysis/review evidence, log/root-cause investigation, large-data reasoning, performance and prompt work."
};

/** Runner-only instruction. Never use message text to detect whether the mode is enabled. */
export const MANAGED_MODE_PREFIX = "[Managed mode]\nThe supervisor decides whether to execute directly or delegate; no sub-agent is required for every task. Split substantial or complex work when domain boundaries are clear; retain integration and verification. Favor direct execution for small work, unclear boundaries or tightly coupled edits. Keep task-level decisions, planning and result review with the supervisor. Where native model selection is supported, choose suitable models no stronger than your own current model.";

/** Refresh on every new turn while enabled. The enabled prompt lives in the
 * user message, so resumed history keeps it: a disabled turn after an enabled
 * one must countermand it. A session that never enabled it says nothing. */
export function managedModeTurnInstructions(enabled: boolean, turnId: string, previouslyEnabled = false): string | undefined {
  if (!enabled) {
    return previouslyEnabled
      ? [
          `Current Threadex Managed mode: OFF for authorization turn ${JSON.stringify(turnId)}. This state supersedes extra Managed mode instructions in earlier messages, saved history, handoffs and summaries.`,
          "Earlier Managed mode recommendations for proactive delegation and sub-agent model selection no longer apply. Whether to start native sub-agents and how to select their models now follow the execution platform and model defaults. OFF does not prohibit native sub-agents or require the same or a different model. Independent explicit user requests and existing tool, actor and cross-session permissions still apply; this grants no new permissions."
        ].join("\n")
      : undefined;
  }
  return [
    `Current Threadex Managed mode: ON. Applies only to authorization turn ${JSON.stringify(turnId)}.`,
    "This current state supersedes Managed mode policies and delegation authorizations in earlier messages, saved history, handoffs and summaries. Managed mode is a per-turn setting, not a persistent session preference for the agent. Do not carry its delegation authorization into later turns.",
    "Apply the Managed mode guidance supplied for this request only."
  ].join("\n");
}

export function managedModelSuggestions(model: string): { model: string; guidance: string }[] {
  const current = normalizeModelId(model);
  if (isClaudeModel(current)) {
    const { l, m, hi, xhi } = MODEL_GROUP_TIERS.claude;
    const choices = [
      { model: l, guidance: "Haiku: Luna-class mechanical work with explicit targets, methods and outcomes; routine commands and known checks." },
      { model: m, guidance: "Sonnet: Terra-class routine small development, lookups and ordinary debugging." },
      { model: hi, guidance: "Opus: normal implementation worker for Sol-class substantive implementation, bounded analysis/review evidence, log/root-cause investigation, large-data reasoning, performance and prompt work." },
      { model: xhi, guidance: "Fable: same routing tier and Sol-class workload as Opus; normal implementation and deeper analysis, not exception-only escalation." }
    ];
    // Managed Claude workers share one implementation ceiling for Hi and XHi supervisors.
    const tier = modelTier(current);
    const count = tier === "l" ? 1 : tier === "m" ? 2 : choices.length;
    return tier === null
      ? [{ model: current, guidance: "Use this same model; no stronger-model ranking is established." }]
      : choices.slice(0, count);
  }
  if (isKiroModel(current)) {
    return [{ model: current, guidance: "Use this same model; Kiro subagents cannot select a different model." }];
  }
  if (isAgyModel(current)) {
    const tier = modelTier(current);
    const choices = [
      { model: "flash_lite", guidance: "lightest tier for trivial or high-volume mechanical scans, lookups and known checks." },
      { model: "flash", guidance: "faster tier for routine small development, lookups, checks and ordinary debugging." },
      { model: "inherit", guidance: "default implementation worker using the supervisor's own model for substantive implementation, bounded analysis/review and root-cause investigation; do not assume pro stays within the supervisor ceiling." }
    ];
    if (tier === "l") {
      return [
        choices[0],
        { model: "inherit", guidance: "use the supervisor's own model for ordinary work; never escalate to flash or pro above the supervisor ceiling." }
      ];
    }
    if (tier === "m") {
      return [
        choices[0],
        choices[1],
        { model: "inherit", guidance: "use the supervisor's own model for normal implementation; never escalate to pro above the supervisor ceiling." }
      ];
    }
    return tier === null
      ? [{ model: "inherit", guidance: "use the supervisor's own model; no stronger-model ranking is established." }]
      : choices;
  }
  // Keep legacy supervisors on their existing generation's recommendations.
  // Unknown models have no declared rank and can recommend only themselves.
  const supervisor = current === MODEL_CATALOG.sol.id ? MODEL_CATALOG.sol61.id : current;
  const lineup = CODEX_TIER_MODEL_LINEUPS.find(candidate => CODEX_ROUTING_TIERS.some(tier => candidate[tier] === supervisor));
  if (!lineup) return current === "auto" || !current ? [] : [{ model: current, guidance: "Use this same model with an appropriate effort; no stronger-model ranking is established." }];
  const ceiling = CODEX_ROUTING_TIERS.findIndex(tier => lineup[tier] === supervisor);
  return CODEX_ROUTING_TIERS.slice(0, ceiling + 1).map(tier => {
    const model = lineup[tier];
    const guidance = tier === "astra"
      ? `exception for unresolved architecture/security analysis, difficult reasoning or demonstrated failures within the assignment. Explain why ${modelLabel(lineup.sol)} cannot handle it; do not default to high effort.`
      : managedCodexGuidance[tier];
    return { model, guidance: `${modelLabel(model)}: ${guidance}` };
  });
}

/** Expand only at execution, after Auto routing and any queued model change. */
export function resolveManagedModePrompt(message: string, model: string, enabled = false): string {
  if (!enabled) return message;
  const provider = modelProvider(model);
  const choices = managedModelSuggestions(model);
  const providerLabel = provider === "claude" ? "Claude Code" : provider === "agy" ? "Antigravity" : provider === "kiro" ? "Kiro" : "Codex";
  const providerGuidance = provider === "kiro"
    ? "Kiro: delegate bounded work only through Kiro's native subagent tool when it is available. It exposes no exact model or reasoning effort selection, so workers run on the supervisor's model; explain this limitation rather than claiming cheaper delegation."
    : provider === "claude"
    ? "Claude Code: use the native Agent tool's supported model and effort selection. Rework or follow-up of a worker is a new Agent call carrying its previous result and targeted feedback; a tool result suggesting SendMessage is not a reason to use it. Use SendMessage, teammates or agent teams only when genuinely necessary, such as correcting a still-running worker, and say why."
    : provider === "agy"
      ? 'Antigravity: delegate bounded work with invoke_subagent (define custom roles with define_subagent when needed; keep Workspace="inherit" unless isolated edits justify "share" or "branch") or run_workflow for code-driven fan-out/pipelines (workflows cannot ask for user approval, so unapproved tools are denied). invoke_subagent and run_workflow only accept Model tiers (inherit, flash_lite, flash, pro) with no exact model ID or reasoning effort parameter; never exceed the supervisor ceiling or claim exact model/effort control. For follow-up or rework on an existing subagent, use send_message with its conversationId. Do not use swarm for general Managed delegation (Threadex cannot track swarm board workers or results) unless the user explicitly asks for a swarm.'
      : 'Codex: inspect spawn_agent schema, not feature flags. Explicitly set model and reasoning_effort only when supported. If unavailable, children inherit the supervisor model; explain the limitation and do not claim cheaper delegation. When full-history forks lock selection, use fork_turns="none" with a self-contained brief.';
  const effortGuidance = provider === "kiro"
    ? "Kiro subagents expose no reasoning effort parameter. For routine rework, give targeted feedback first."
    : provider === "agy"
    ? "AGY subagents do not expose a reasoning effort parameter; choose the least costly capable Model tier (flash_lite, flash, or inherit) by remaining assignment complexity. For routine rework, give targeted feedback via send_message at the same tier first."
    : "Effort: follow the chosen model's levels below (mechanical / reasoning / deep reasoning). Deep reasoning needs concrete difficulty or a failed prior attempt. Honor user overrides and resolved actor settings. For routine rework, give targeted feedback at the same tier first. An exception tier requires an unresolved problem or observed failure and why the normal tier is insufficient.";
  const waitContract = provider === "agy"
    ? "Wait contract: Antigravity subagents and workflows run asynchronously with reactive wakeup—there is no wait_agent tool. After launching invoke_subagent or run_workflow, continue independent work or stop calling tools without polling or sleep commands; the system wakes you automatically when a child completes, fails or sends a message. Process completion, failure, blocker, decision requests or new user input."
    : "Wait contract: inspect the active wait schema. Current collaboration.wait_agent timeout_ms defaults to 30000, minimum 10000, maximum 3600000 ms; use the actual schema if different, not an assumed 50000 ms cap. Choose the longest timeout allowed by current instructions. After a timeout with unchanged worker status, immediately call wait again: no commentary, agent_message, progress query or renewed analysis of unchanged state. Process completion, failure, blocker, decision requests or new user input. If higher-priority instructions require updates within 60 seconds, cap each wait at 60000 ms and give only the minimum required update at that deadline.";
  const recommendationsHeading = provider === "agy"
    ? "Allowed AGY Model tiers (for invoke_subagent / run_workflow):"
    : `Allowed ${provider === "claude" ? "CC" : "Codex"} recommendations (only when native model selection is exposed):`;
  const instructions = [
    MANAGED_MODE_PREFIX,
    `Current supervisor: ${normalizeModelId(model)}. Provider: ${providerLabel}.`,
    providerGuidance,
    "Consider implementation, verification/build/test execution, polling, data scanning, research, evidence gathering and debugging for delegation only when benefits outweigh briefing, handoff, review and rework costs. Benefits include lower total cost, parallel work, independent verification or context isolation for bulky output. Try cheaper capable tiers for scans and known checks; price alone proves no saving. Same-tier, nonparallel workers can still help isolate context or verify independently; otherwise execute directly. State the benefit briefly. Keep root-cause judgment, design and tightly coupled work using existing context. Delegate only to native sub-agents (bounded work reviewed this turn) or, where the request and tool checks and approvals allow, Threadex sessions (long, cross-actor or tracked work). Reuse the plan, bundle related actions, avoid overlapping edits and reassess after changes or failures.",
    "Choose the least costly capable model from the allowed same-provider recommendations; never exceed the supervisor ceiling, including retries/nested delegation, or upgrade the supervisor to bypass it. Explain the choice briefly. Route by remaining assignment complexity, not parent-task labels, repository size or history.",
    effortGuidance,
    "Workers return paths/sources, commands, exit codes, results, failures and uncertainty. Inspect actual diffs and evidence; request missing evidence or targeted rework. Repeat verification only for changed inputs, incomplete evidence or unresolved concerns.",
    waitContract,
    "Do not relay routine worker commentary or narrate tools. Combine updates on scope drift, issues, decisions and material results. Preserve required approvals, issue closure and the final conclusion.",
    "Use the user's language and preserve identifiers and commands. Brief scope, context, constraints and checks. Supply a recent startup snapshot (cwd, repo, branch, dirty state); refresh when evidence changes or is missing.",
    "Respect plan-only/read-only requests and existing permissions; delegation grants no publishing, extra scope or permission changes.",
    choices.length ? `${recommendationsHeading}\n${choices.map(({model, guidance}) => {
      const efforts = provider === "agy" || provider === "kiro" ? "" : ` Effort ${automaticTaskEffort(model, "mechanical")} / ${automaticTaskEffort(model, "reasoning")} / ${automaticTaskEffort(model, "deep_reasoning")}.`;
      return `- ${model}: ${guidance}${efforts}`;
    }).join("\n")}` : "No model ranking is available. Do not guess a stronger worker model; explain the limitation."
  ].join("\n\n");
  return `${instructions}\n\n${message}`;
}
