import { AUTO_MODEL_ORDER, modelProvider, modelTier } from "./modelCatalog";
/** Ordered by routing capability; legacy model ids are accepted only during migration. */
export const AUTO_MODEL_CHOICES = {
  [AUTO_MODEL_ORDER[0]]: "Use for explicit, mechanical tasks with a known target and desired outcome: change specified text or simple CSS at a location supplied by Browser Bridge JSON; execute routine terminal or log-extraction commands. Routine Git status, diff, add, commit and push belong here, including a plain 'commit and push' request: the user need not supply exact shell commands, file names or a commit message. Normal preflight checks, inspecting the diff to identify the requested changes, and writing a commit message are part of this routine workflow. Do not inherit complexity from the changes being committed or the earlier thread. Resolving merge/rebase conflicts, deciding how to reconcile code, substantive code review or debugging requires reassessment at a higher tier. Creating or changing prompt or model-instruction text is never a Luna task, however small.",
  [AUTO_MODEL_ORDER[1]]: "Use for everyday small development, code/content lookup, investigation and routine debugging when no Astra criterion applies. This is the default when the task requires finding the target or deciding how to implement it rather than following fully mechanical instructions. Also use at minimum for moderate reviews/audits, planning, performance optimization, any prompt design/writing/editing/evaluation/optimization (even a small wording change), investigating logs for clues or root causes, and reasoning over large datasets or many records. Escalate to Astra for large scope or when an Astra criterion applies.",
  [AUTO_MODEL_ORDER[2]]: "Use for 3D model/scene creation, editing and manipulation; all security or safety work; large reviews/audits spanning a codebase or multiple subsystems; and large plans involving architecture, migrations or substantial cross-system coordination. Also use for the hardest problems and repeated failures or stalled attempts at lower tiers. Unrelated historical mentions or terminology-only translation do not trigger this criterion; active continuations do."
} as const;

export const AUTO_EFFORT_CHOICES = {
  low: "Direct, simple work with little reasoning needed.",
  medium: "Routine work requiring a few reasoning steps.",
  high: "Substantial analysis, implementation or debugging.",
  xhigh: "Difficult work with many interacting constraints or subtle failure modes.",
  max: "Maximum reasoning effort for tasks explicitly requiring max effort.",
  ultra: "Exceptional reasoning depth for the hardest problems; use sparingly."
} as const;

export type AutoModel = keyof typeof AUTO_MODEL_CHOICES;
export type AutoEffort = keyof typeof AUTO_EFFORT_CHOICES;
export type AutoCustomRule = { enabled: boolean; efforts: AutoEffort[]; condition: string };
export type AutoCustomRules = Partial<Record<AutoModel, AutoCustomRule>>;
export function isAutoModel(value: unknown): value is AutoModel {
  return typeof value === "string" && Object.hasOwn(AUTO_MODEL_CHOICES, value);
}
export function isAutoEffort(value: unknown): value is AutoEffort {
  return typeof value === "string" && Object.hasOwn(AUTO_EFFORT_CHOICES, value);
}

export function normalizeAutoModel(value: unknown): AutoModel | undefined {
  if (typeof value !== "string" || modelProvider(value) !== "codex") return undefined;
  const tier = modelTier(value);
  return tier ? AUTO_MODEL_ORDER.find(model => modelTier(model) === tier) : undefined;
}
