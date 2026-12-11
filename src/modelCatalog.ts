/** Shared model metadata for client selectors, server defaults and Auto routing. */
export const MODEL_CATALOG = {
  luna: { id: "gpt-6-luna", label: "6 Luna", ultra: true, autoLowEffort: false, tier: "l", preferredActorReasoningEfforts: ["xhigh"], aliases: ["gpt-5.6-luna", "gpt-5.6 Luna", "gpt-5.6-terra", "gpt-5.6 Terra"] },
  sol: { id: "gpt-6-sol", label: "6 Sol", ultra: true, autoLowEffort: false, tier: "hi", preferredActorReasoningEfforts: ["xhigh"], aliases: ["gpt-5.6-sol", "gpt-5.6 Sol"] },
  sol61: { id: "gpt-6.1-sol", label: "6.1 Sol", ultra: true, autoLowEffort: false, tier: "hi", preferredActorReasoningEfforts: ["high", "xhigh"], aliases: [] },
  sol62: { id: "gpt-6.2-sol", label: "6.2 Sol", ultra: true, autoLowEffort: false, tier: "hi", preferredActorReasoningEfforts: ["medium", "high"], aliases: [] },
  // Sonnet-class Terra workload; legacy gpt-5.6-terra ids remain Luna aliases.
  terra61: { id: "gpt-6.1-terra", label: "6.1 Terra", ultra: true, autoLowEffort: false, tier: "m", preferredActorReasoningEfforts: ["xhigh", "max"], aliases: [] },
  astra: { id: "gpt-6-astra", label: "6 Astra", ultra: true, autoLowEffort: true, tier: "xhi", aliases: [] },
  astra62: { id: "gpt-6.2-astra", label: "6.2 Astra", ultra: true, autoLowEffort: true, tier: "xhi", preferredActorReasoningEfforts: ["high", "xhigh"], aliases: [] },
  gpt55: { id: "gpt-5.5", label: "5.5", ultra: false, autoLowEffort: false, tier: null, aliases: [] },
  gpt54: { id: "gpt-5.4", label: "5.4", ultra: false, autoLowEffort: false, tier: null, aliases: [] },
  mini: { id: "gpt-5.4-mini", label: "5.4-mini", ultra: false, autoLowEffort: false, tier: null, aliases: [] },
  // Claude models run through the Claude Agent SDK instead of Codex (see server/claudeRunner.ts).
  claudeOpus: { id: "claude-opus-5-5", label: "Opus 5.5", ultra: false, autoLowEffort: false, tier: "hi", preferredActorReasoningEfforts: ["high", "xhigh"], aliases: [] },
  claudeSonnet: { id: "claude-sonnet-5-5", label: "Sonnet 5.5", ultra: false, autoLowEffort: false, tier: "m", preferredActorReasoningEfforts: ["xhigh"], aliases: [] },
  claudeHaiku: { id: "claude-haiku-5-5", label: "Haiku 5.5", ultra: false, autoLowEffort: false, tier: "l", preferredActorReasoningEfforts: ["xhigh"], aliases: [] },
  claudeFable: { id: "claude-fable-5-2", label: "Fable 5.2", ultra: false, autoLowEffort: false, tier: "xhi", preferredActorReasoningEfforts: ["high", "xhigh"], aliases: [] },
  // Superseded by Fable 5.2 but kept so stored selections, actor allowedModels and history keep their label and tier.
  claudeFable51: { id: "claude-fable-5-1", label: "Fable 5.1", ultra: false, autoLowEffort: false, tier: "xhi", aliases: [] },
  // Antigravity (agy) models run through `agy acp` (see server/agyRunner.ts).
  gemini4Neon: { id: "gemini-4-neon", label: "Gemini 4 Neon", ultra: false, autoLowEffort: false, tier: "hi", preferredActorReasoningEfforts: ["medium", "high"], aliases: ["gemini-4-neon-high", "gemini-4-neon-xhigh", "gemini-4-neon-medium", "gemini-4-neon-low"] },
  gemini4Carbon: { id: "gemini-4-carbon", label: "Gemini 4 Carbon", ultra: false, autoLowEffort: false, tier: "xhi", aliases: ["gemini-4-carbon-high", "gemini-4-carbon-medium", "gemini-4-carbon-low"] },
  gemini4Argon: { id: "gemini-4-argon", label: "Gemini 4 Argon", ultra: false, autoLowEffort: false, tier: "xhi", aliases: ["gemini-4-argon-high", "gemini-4-argon-medium", "gemini-4-argon-low"] },
  gemini4Hydrogen: { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", ultra: false, autoLowEffort: false, tier: "l", preferredActorReasoningEfforts: ["xhigh"], aliases: ["gemini-4-hydrogen-high", "gemini-4-hydrogen-xhigh", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-low"] },
  gemini38Flash: { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", ultra: false, autoLowEffort: false, tier: "l", aliases: ["gemini-3.8-flash-high", "gemini-3.8-flash-medium", "gemini-3.8-flash-low"] },
  agyOrchestratorNeon: { id: "gemini-pro-orchestrator-neon", label: "AGY Orchestrator (Neon)", ultra: false, autoLowEffort: false, tier: "hi", aliases: [] },
  agyOrchestratorCarbon: { id: "gemini-pro-orchestrator", label: "AGY Orchestrator (Carbon)", ultra: false, autoLowEffort: false, tier: "xhi", aliases: [] },
  agyOrchestratorArgon: { id: "gemini-pro-orchestrator-g1-pro", label: "AGY Orchestrator (Argon)", ultra: false, autoLowEffort: false, tier: "xhi", aliases: ["gemini-pro-orchestrator-argon"] },
  // Claude models served by Antigravity. The `agy-` prefix keeps them apart from the Claude Code ids;
  // agyRunner strips it before `session/set_model` (e.g. agy-claude-opus-5-5 + high -> claude-opus-5-5-high).
  agyClaudeOpus: { id: "agy-claude-opus-5-5", label: "Opus 5.5 (AGY)", ultra: false, autoLowEffort: false, tier: "hi", aliases: [] },
  agyClaudeSonnet: { id: "agy-claude-sonnet-5-5", label: "Sonnet 5.5 (AGY)", ultra: false, autoLowEffort: false, tier: "m", aliases: [] },
  // Kiro models run through `kiro-cli acp` (see server/kiroRunner.ts). The `kiro-` prefix keeps them apart from
  // Claude Code ids; kiroRunner strips it before `session/set_model` (e.g. kiro-claude-opus-5.5 -> claude-opus-5.5).
  // Preferred efforts follow the matching Claude Code models.
  kiroAuto: { id: "kiro-auto", label: "Auto (Kiro)", ultra: false, autoLowEffort: false, tier: null, aliases: [] },
  kiroOpus: { id: "kiro-claude-opus-5.5", label: "Opus 5.5 (Kiro)", ultra: false, autoLowEffort: false, tier: "hi", preferredActorReasoningEfforts: ["high", "xhigh"], aliases: [] },
  kiroSonnet: { id: "kiro-claude-sonnet-5.5", label: "Sonnet 5.5 (Kiro)", ultra: false, autoLowEffort: false, tier: "m", preferredActorReasoningEfforts: ["xhigh"], aliases: [] },
  kiroHaiku: { id: "kiro-claude-haiku-5.5", label: "Haiku 5.5 (Kiro)", ultra: false, autoLowEffort: false, tier: "l", preferredActorReasoningEfforts: ["xhigh"], aliases: [] }
} as const;
export const MODEL_TIER_ORDER = ["l", "m", "hi", "xhi"] as const;
export type ModelTier = typeof MODEL_TIER_ORDER[number];
export function modelTier(value: string | null | undefined): ModelTier | null {
  const id = normalizeModelId(value?.trim() ?? "");
  return Object.values(MODEL_CATALOG).find(model => model.id === id)?.tier ?? null;
}

export type ModelWorkTier = "sol" | "astra";
export function modelWorkTier(value: string | null | undefined): ModelWorkTier | null {
  const tier = modelTier(value);
  return tier === "hi" ? "sol" : tier === "xhi" ? "astra" : null;
}

export type ModelProvider = "codex" | "claude" | "agy" | "kiro";
/** Which agent backend runs a model. Claude ids start with "claude-"; Antigravity ids start with "gemini-" or "agy-"; Kiro ids start with "kiro-". */
export function modelProvider(value: string | null | undefined): ModelProvider {
  const id = normalizeModelId(value?.trim() ?? "");
  if (id.startsWith("claude-")) return "claude";
  if (id.startsWith("gemini-") || id.startsWith("agy-")) return "agy";
  if (id.startsWith("kiro-")) return "kiro";
  return "codex";
}
/** True when moving a session from `previous` to `next` crosses provider groups (Codex / Claude Code / Antigravity / Kiro). */
export function crossesModelGroup(previous: string | null | undefined, next: string | null | undefined): boolean {
  return Boolean(previous && next) && modelProvider(previous) !== modelProvider(next);
}
export function isClaudeModel(value: string | null | undefined): boolean {
  return modelProvider(value) === "claude";
}
export function isAgyModel(value: string | null | undefined): boolean {
  return modelProvider(value) === "agy";
}
export function isKiroModel(value: string | null | undefined): boolean {
  return modelProvider(value) === "kiro";
}

const geminiMediumAndHighModel = MODEL_CATALOG.gemini4Neon.id;

/** Current recommendations. For a new generation, register the model above and update its slot here.
 * A group can share a model across slots or omit a slot if its provider does not offer a model. */
export const MODEL_GROUP_TIERS = {
  codex: { l: MODEL_CATALOG.luna.id, m: MODEL_CATALOG.terra61.id, hi: MODEL_CATALOG.sol62.id, xhi: MODEL_CATALOG.astra62.id },
  claude: { l: MODEL_CATALOG.claudeHaiku.id, m: MODEL_CATALOG.claudeSonnet.id, hi: MODEL_CATALOG.claudeOpus.id, xhi: MODEL_CATALOG.claudeFable.id },
  agyGemini: { l: MODEL_CATALOG.gemini4Hydrogen.id, m: geminiMediumAndHighModel, hi: geminiMediumAndHighModel, xhi: MODEL_CATALOG.gemini4Carbon.id },
  agyThirdParty: { l: null, m: MODEL_CATALOG.agyClaudeSonnet.id, hi: MODEL_CATALOG.agyClaudeOpus.id, xhi: null },
  kiro: { l: MODEL_CATALOG.kiroHaiku.id, m: MODEL_CATALOG.kiroSonnet.id, hi: MODEL_CATALOG.kiroOpus.id, xhi: null }
} as const satisfies Record<string, Record<ModelTier, string | null>>;
export type ModelGroup = keyof typeof MODEL_GROUP_TIERS;

// Session Auto uses three workload bands. The Actor and Manager ladders also use the medium slot.
export const AUTO_MODEL_ORDER = [MODEL_GROUP_TIERS.codex.l, MODEL_GROUP_TIERS.codex.hi, MODEL_GROUP_TIERS.codex.xhi] as const;

const LEGACY_CODEX_TIER_MODELS = {
  luna: MODEL_CATALOG.luna.id,
  terra: MODEL_CATALOG.terra61.id,
  sol: MODEL_CATALOG.sol61.id,
  astra: MODEL_CATALOG.astra.id
} as const;
export const CODEX_TIER_MODEL_LINEUPS = [
  // When changing generations, keep the outgoing lineup here for existing Managed supervisors.
  { luna: MODEL_GROUP_TIERS.codex.l, terra: MODEL_GROUP_TIERS.codex.m, sol: MODEL_GROUP_TIERS.codex.hi, astra: MODEL_GROUP_TIERS.codex.xhi },
  LEGACY_CODEX_TIER_MODELS
] as const;
export const CURRENT_CODEX_TIER_MODELS = CODEX_TIER_MODEL_LINEUPS[0];
/** Current Claude recommendations and the targets of the unversioned family names. */
export const CURRENT_CLAUDE_TIER_MODELS = {
  haiku: MODEL_GROUP_TIERS.claude.l,
  sonnet: MODEL_GROUP_TIERS.claude.m,
  opus: MODEL_GROUP_TIERS.claude.hi,
  fable: MODEL_GROUP_TIERS.claude.xhi
} as const;
/** Recommended Gemini models for AGY Auto. Each model's catalog entry defines its tier. */
export const CURRENT_AGY_TIER_MODELS = {
  hydrogen: MODEL_GROUP_TIERS.agyGemini.l,
  neon: MODEL_GROUP_TIERS.agyGemini.hi,
  carbon: MODEL_GROUP_TIERS.agyGemini.xhi
} as const;

/** Group catalog models in workload order, preserving preference within each tier. */
export function modelsByTier(catalogModelIds: readonly string[]): string[][] {
  const models = [...new Set(catalogModelIds)];
  return MODEL_TIER_ORDER.map(tier => models.filter(model => modelTier(model) === tier));
}

export function recommendedModelsByTier(group: ModelGroup): string[][] {
  return modelsByTier(Object.values(MODEL_GROUP_TIERS[group]).filter(model => model !== null));
}

export type CodexRoutingTier = keyof typeof CURRENT_CODEX_TIER_MODELS;
export const CODEX_ROUTING_TIERS = ["luna", "terra", "sol", "astra"] as const;

/** Models within a tier, from the current recommendation to older choices. */
export function codexTierModels(tier: CodexRoutingTier): string[] {
  const slot = MODEL_TIER_ORDER[CODEX_ROUTING_TIERS.indexOf(tier)];
  return [...new Set([...CODEX_TIER_MODEL_LINEUPS.map(lineup => lineup[tier]),
    ...Object.values(MODEL_CATALOG).filter(model => model.tier === slot && model.id.startsWith("gpt-")).map(model => model.id)])];
}

export const CODEX_ACTOR_EXECUTION_TIERS = [
  [...codexTierModels("luna"), MODEL_CATALOG.mini.id],
  codexTierModels("terra"),
  [...codexTierModels("sol"), MODEL_CATALOG.gpt55.id, MODEL_CATALOG.gpt54.id],
  codexTierModels("astra")
];

export const WORKSPACE_MANAGER_MODEL_ORDER = CODEX_ROUTING_TIERS.map(tier => CURRENT_CODEX_TIER_MODELS[tier]);
export const WORKSPACE_MANAGER_SUPPORTED_MODELS = [...new Set([
  ...WORKSPACE_MANAGER_MODEL_ORDER, ...CODEX_ROUTING_TIERS.flatMap(codexTierModels)
])];
export const MODEL_OPTIONS: readonly string[] = [...[...AUTO_MODEL_ORDER].reverse(), ...Object.values(MODEL_CATALOG).filter(model => !(AUTO_MODEL_ORDER as readonly string[]).includes(model.id)).map(model => model.id)];

// Actor permissions distinguish providers even when their workload tiers match.
// Retired standalone models retain separate permissions.
export const ACTOR_MODEL_TIER_LABELS = {
  "codex-luna": "Codex Luna", "codex-terra": "Codex Terra", "codex-sol": "Codex Sol", "codex-astra": "Codex Astra",
  "claude-haiku": "Claude Haiku", "claude-sonnet": "Claude Sonnet", "claude-opus": "Claude Opus", "claude-fable": "Claude Fable",
  "agy-hydrogen": "AGY Hydrogen", "agy-neon": "AGY Neon", "agy-sonnet": "AGY Sonnet", "agy-opus": "AGY Opus",
  "kiro-haiku": "Kiro Haiku", "kiro-sonnet": "Kiro Sonnet", "kiro-opus": "Kiro Opus",
  "legacy-5.5": "GPT 5.5", "legacy-5.4": "GPT 5.4", "legacy-5.4-mini": "GPT 5.4-mini"
} as const;
export type ActorModelTier = keyof typeof ACTOR_MODEL_TIER_LABELS;
export const ACTOR_MODEL_TIERS = Object.keys(ACTOR_MODEL_TIER_LABELS) as ActorModelTier[];
const actorModelTiersById = new Map<string, ActorModelTier>([
  ...CODEX_ROUTING_TIERS.flatMap(tier => codexTierModels(tier).map(model => [model, `codex-${tier}`] as const)),
  ...Object.values(MODEL_CATALOG).flatMap(({ id }) => {
    const family = /^claude-(haiku|sonnet|opus|fable)-/.exec(id)?.[1];
    return family ? [[id, `claude-${family}` as ActorModelTier] as const] : [];
  }),
  // Keep the existing permission buckets when new models join an AGY workload tier.
  ...Object.values(MODEL_CATALOG).flatMap(({ id, tier }): Array<[string, ActorModelTier]> => {
    if (id.startsWith("gemini-")) return [[id, tier === "l" ? "agy-hydrogen" : "agy-neon"]];
    if (id.startsWith("agy-claude-")) return [[id, tier === "m" ? "agy-sonnet" : "agy-opus"]];
    return [];
  }),
  ...Object.values(MODEL_CATALOG).flatMap(({ id }): Array<[string, ActorModelTier]> => {
    const family = /^kiro-claude-(haiku|sonnet|opus)-/.exec(id)?.[1];
    return family ? [[id, `kiro-${family}` as ActorModelTier]] : [];
  }),
  [MODEL_CATALOG.gpt55.id, "legacy-5.5"],
  [MODEL_CATALOG.gpt54.id, "legacy-5.4"],
  [MODEL_CATALOG.mini.id, "legacy-5.4-mini"]
]);
export function actorModelTier(model: string): ActorModelTier | undefined {
  return actorModelTiersById.get(normalizeModelId(model));
}
export type ActorModelPermissions = { allowedModelTiers?: ActorModelTier[] | null; allowedModels?: readonly string[] };
export function actorAllowedModelTiers(actor: ActorModelPermissions): ActorModelTier[] | null {
  if (actor.allowedModelTiers !== undefined) return actor.allowedModelTiers;
  if (actor.allowedModels === undefined) return null;
  return [...new Set(actor.allowedModels.map(actorModelTier).filter(tier => tier !== undefined))];
}
export function actorAllowedModels(actor: ActorModelPermissions): string[] {
  const allowedTiers = actorAllowedModelTiers(actor);
  return allowedTiers === null ? [...MODEL_OPTIONS] : MODEL_OPTIONS.filter(model => {
    const tier = actorModelTier(model);
    return tier !== undefined && allowedTiers.includes(tier);
  });
}
export function sharedActorAllowedModels(owner: ActorModelPermissions, executor: ActorModelPermissions): string[] {
  const executorModels = new Set(actorAllowedModels(executor));
  return actorAllowedModels(owner).filter(model => executorModels.has(model));
}

export const DEFAULT_MODEL = MODEL_GROUP_TIERS.codex.l;
export const REVIEW_MODEL = MODEL_CATALOG.sol.id;
export function normalizeModelId(value: string): string {
  if (Object.hasOwn(CURRENT_CLAUDE_TIER_MODELS, value)) {
    return CURRENT_CLAUDE_TIER_MODELS[value as keyof typeof CURRENT_CLAUDE_TIER_MODELS];
  }
  return Object.values(MODEL_CATALOG).find(model => model.id === value || (model.aliases as readonly string[]).includes(value))?.id ?? value;
}
export function modelLabel(value: string): string {
  return Object.values(MODEL_CATALOG).find(model => model.id === value)?.label ?? value.replace(/^gpt-/i, "");
}
export function supportsUltraEffort(value: string): boolean {
  return Object.values(MODEL_CATALOG).find(model => model.id === normalizeModelId(value))?.ultra ?? false;
}
export const CODEX_EFFORTS = ["minimal", "low", "medium", "high", "xhigh"] as const;
export const CODEX_ULTRA_EFFORTS = [...CODEX_EFFORTS, "max", "ultra"] as const;
// https://platform.claude.com/docs/en/build-with-claude/effort
// The catalog's Opus, Sonnet and Haiku 5.5 models support all five levels.
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const AGY_EFFORTS = ["low", "medium", "high"] as const;
export const AGY_XHIGH_EFFORTS = ["low", "medium", "high", "xhigh"] as const;
// Kiro's v3 ACP engine takes these effort levels; the v2 engine ignores effort.
export const KIRO_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const AGY_XHIGH_MODELS: ReadonlySet<string> = new Set([MODEL_CATALOG.gemini4Neon.id, MODEL_CATALOG.gemini4Hydrogen.id]);
export type ModelEffort = typeof CODEX_ULTRA_EFFORTS[number];

/** Preferred efforts in order for ordinary and deep actor reasoning. */
export function modelPreferredActorReasoningEfforts(model: string): readonly ModelEffort[] {
  const modelId = normalizeModelId(model);
  const definition = Object.values(MODEL_CATALOG).find(entry => entry.id === modelId);
  return definition && "preferredActorReasoningEfforts" in definition ? definition.preferredActorReasoningEfforts : [];
}

export function modelEfforts(model: string): readonly ModelEffort[] {
  if (isClaudeModel(model)) return CLAUDE_EFFORTS;
  if (isKiroModel(model)) return KIRO_EFFORTS;
  if (isAgyModel(model)) return AGY_XHIGH_MODELS.has(normalizeModelId(model)) ? AGY_XHIGH_EFFORTS : AGY_EFFORTS;
  return supportsUltraEffort(model) ? CODEX_ULTRA_EFFORTS : CODEX_EFFORTS;
}

/** Preserve supported choices; adapt old settings and cross-provider model switches. */
export function normalizeModelEffort(model: string, effort: string): ModelEffort {
  const options = modelEfforts(model);
  if (options.includes(effort as ModelEffort)) return effort as ModelEffort;
  if (effort === "minimal" || effort === "none") return "low";
  if (effort === "ultra" || effort === "max") return options[options.length - 1];
  return options.includes("high") ? "high" : options[options.length - 1];
}

export type TaskWorkloadKind = "mechanical" | "reasoning" | "deep_reasoning";
export function normalizeTaskWorkloadKind(value: unknown): TaskWorkloadKind | undefined {
  return value === "mechanical" || value === "reasoning" || value === "deep_reasoning" ? value : undefined;
}

export const LIGHT_TASK_REASONING_MIN_EFFORT = "xhigh";
const taskEffortOrder = ["minimal", "none", "low", "medium", "high", "xhigh", "max", "ultra"];
const higherTaskEffort = (first: string, second: string) =>
  taskEffortOrder.indexOf(second) > taskEffortOrder.indexOf(first) ? second : first;

/** Resolve automatic effort after the model is chosen. Callers handle explicit user overrides. */
export function automaticTaskEffort(model: string, workloadKind?: TaskWorkloadKind, configuredEffort?: string, proposedEffort?: string): ModelEffort {
  let effort = configuredEffort ?? (workloadKind === "mechanical" ? "low" : "medium");
  if (workloadKind !== "mechanical") {
    if (!modelWorkTier(model)) effort = higherTaskEffort(effort, LIGHT_TASK_REASONING_MIN_EFFORT);
    const [reasoningEffort, deepReasoningEffort] = modelPreferredActorReasoningEfforts(model);
    const preferredEffort = workloadKind === "deep_reasoning" ? deepReasoningEffort ?? reasoningEffort : reasoningEffort;
    if (preferredEffort) effort = higherTaskEffort(effort, preferredEffort);
  }
  return normalizeModelEffort(model, proposedEffort ? higherTaskEffort(effort, proposedEffort) : effort);
}
export function supportsAutoLowEffort(value: string): boolean {
  return Object.values(MODEL_CATALOG).find(model => model.id === value)?.autoLowEffort ?? false;
}
export function defaultGearProfiles() {
  return [
    { model: DEFAULT_MODEL, effort: "low" as const },
    { model: DEFAULT_MODEL, effort: "medium" as const },
    { model: MODEL_CATALOG.astra.id, effort: "high" as const },
    { model: DEFAULT_MODEL, effort: "xhigh" as const },
    { model: REVIEW_MODEL, effort: "high" as const },
    { model: MODEL_CATALOG.astra.id, effort: "xhigh" as const }
  ];
}
