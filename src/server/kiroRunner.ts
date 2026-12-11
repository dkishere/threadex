import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { normalizeModelId } from "../modelCatalog";
import {
  runAcpTurn,
  spawnAcpStdioTransport,
  type AcpAgentProfile,
  type AgyAcpClient,
  type AgyAcpTransportFactory,
  type AgyRunnerContext
} from "./agyRunner";
import { KiroStreamMapper, fromKiroThreadId, toKiroThreadId } from "./kiroEvents";

/**
 * Runs one Threadex turn on Kiro through `kiro-cli acp` (ACP v1 JSON-RPC over stdio).
 *
 * The turn loop (approvals, steering, background waits, recovery) is shared with Antigravity
 * in `runAcpTurn`; this module only describes how Kiro differs.
 */

export type KiroRunnerContext = AgyRunnerContext;

/**
 * Kiro streams every assistant text chunk between tool calls as a Threadex commentary card,
 * which the commentary headline summarizer then condenses. Kiro mostly serves Claude models,
 * so this follows the Claude Code guidance: one intent sentence per group of related tool
 * calls, rather than per-call narration or silence until the final answer.
 */
export const KIRO_PROGRESS_INSTRUCTIONS =
  "Progress updates: before each group of tool calls that share one intent (for example reading related files, searching for a symbol, or running a test suite), write one short sentence in the user's language saying what you are about to do and why. Cover the whole group with that single sentence; do not comment on every individual call or tool round, and write a new one only when the intent changes or a material finding changes the direction.";

export const KIRO_MODEL_PREFIX = "kiro-";

export function kiroExecutable(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.THREADEX_KIRO_PATH?.trim();
  if (override) return override;
  const candidates = [
    resolve(homedir(), ".local/bin/kiro-cli"),
    "/opt/homebrew/bin/kiro-cli",
    "/usr/local/bin/kiro-cli"
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? "kiro-cli";
}

/**
 * `HOME` points at the account directory so every Kiro account keeps its own login database
 * (`~/Library/Application Support/kiro-cli` on macOS, `~/.local/share/kiro-cli` elsewhere).
 * An empty `configDir` uses the computer's own login.
 */
export function kiroEnvironment(
  base: NodeJS.ProcessEnv,
  extra: Record<string, string>,
  configDir?: string | null
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...extra };
  const trimmed = configDir?.trim();
  if (trimmed) {
    if (!env.GIT_CONFIG_GLOBAL) {
      const hostGitConfig = resolve(homedir(), ".gitconfig");
      if (existsSync(hostGitConfig)) env.GIT_CONFIG_GLOBAL = hostGitConfig;
    }
    env.HOME = trimmed;
  }
  return env;
}

/**
 * Maps a Threadex catalog model onto a `kiro-cli acp` model id (`kiro-claude-opus-5.5` ->
 * `claude-opus-5.5`, `kiro-auto` -> `auto`). Effort is set separately (see `selectKiroModel`). An empty
 * result keeps the session's current model when Kiro does not offer the requested one.
 */
export function resolveKiroModelId(
  model: string,
  _reasoningEffort?: string,
  availableModels?: Array<{ modelId?: string }>
): string {
  const normalized = normalizeModelId(model.trim());
  const acpModelId = normalized.startsWith(KIRO_MODEL_PREFIX) ? normalized.slice(KIRO_MODEL_PREFIX.length) : normalized;
  const ids = (availableModels ?? []).map((entry) => entry.modelId).filter((id): id is string => typeof id === "string" && Boolean(id));
  if (ids.length && !ids.includes(acpModelId)) return "";
  return acpModelId;
}

type KiroConfigOption = { id?: unknown; currentValue?: unknown; options?: Array<{ value?: unknown }> };

/**
 * Kiro's v3 engine (the `kiro-cli acp` default) has no `session/set_model`; it reports
 * `configOptions` and takes `session/set_config_option` for `model` and `effortLevel`.
 * The v2 engine returns `models` instead, so this returns false and `session/set_model` is used.
 */
export async function selectKiroModel(input: {
  client: AgyAcpClient;
  sessionId: string;
  sessionResult: Record<string, unknown>;
  model: string;
  reasoningEffort: string | undefined;
}): Promise<boolean> {
  const configOptions = input.sessionResult.configOptions;
  if (!Array.isArray(configOptions)) return false;
  const options = configOptions as KiroConfigOption[];
  const modelOption = options.find((option) => option.id === "model");
  const available = Array.isArray(modelOption?.options)
    ? modelOption.options.flatMap((entry) => typeof entry.value === "string" ? [{ modelId: entry.value }] : [])
    : undefined;
  const modelId = resolveKiroModelId(input.model, undefined, available);
  if (modelId && modelId !== modelOption?.currentValue) {
    await input.client.request("session/set_config_option", { sessionId: input.sessionId, configId: "model", value: modelId });
  }
  if (input.reasoningEffort && modelId !== "auto") {
    // Effort support depends on the model; an unsupported level keeps Kiro's default.
    await input.client.request("session/set_config_option", { sessionId: input.sessionId, configId: "effortLevel", value: input.reasoningEffort })
      .catch(() => undefined);
  }
  return true;
}

export function spawnKiroAcpTransport(options: Parameters<AgyAcpTransportFactory>[0]): AgyAcpClient {
  return spawnAcpStdioTransport({
    ...options,
    command: kiroExecutable(options.env),
    agentName: "Kiro",
    installHint: "Install Kiro CLI (https://kiro.dev/cli) or set THREADEX_KIRO_PATH."
  });
}

export function isKiroRateLimitError(message: string) {
  return /rate.?limit|too many requests|throttl|429\b|usage limit|limit exceeded|out of credits|insufficient credits|quota/i.test(message);
}

export function isKiroAuthError(message: string) {
  return /not logged in|log ?in required|please log ?in|authentication required|unauthenticated|unauthorized|401\b|expired.*token|invalid.*token|token.*expired/i.test(message);
}

export const KIRO_PROFILE: AcpAgentProfile = {
  label: "Kiro",
  logPrefix: "kiro",
  loginHint: 'Log in from Accounts → Kiro or run "kiro-cli login".',
  fromThreadId: fromKiroThreadId,
  toThreadId: toKiroThreadId,
  createMapper: () => new KiroStreamMapper(),
  // Kiro asks for permission over ACP, which runAcpTurn answers from the Threadex approval policy.
  acpArgs: () => ["acp"],
  environment: kiroEnvironment,
  defaultTransport: spawnKiroAcpTransport,
  clientCapabilities: {},
  systemPromptMeta: null,
  // Resumed Kiro turns would otherwise lose the progress guidance given only on the first message.
  resumedTurnReminder: KIRO_PROGRESS_INSTRUCTIONS,
  resumeMethod: "session/load",
  resolveModelId: resolveKiroModelId,
  selectModel: selectKiroModel,
  supportsModes: false,
  isRateLimitError: isKiroRateLimitError,
  isAuthError: isKiroAuthError
};

export function runKiroTurn(
  ctx: KiroRunnerContext,
  transportFactory: AgyAcpTransportFactory = spawnKiroAcpTransport
): Promise<void> {
  return runAcpTurn(ctx, KIRO_PROFILE, transportFactory);
}
