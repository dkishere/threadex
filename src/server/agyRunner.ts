import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { normalizeModelEffort, normalizeModelId } from "../modelCatalog";
import { USER_INPUT_METHOD, type InputQuestion } from "../userInputRequest";
import { approvedInspectorCommand } from "./sessionInspectorCommand";
import { jsonLines } from "./codexImageMcp";
import {
  AgyStreamMapper,
  extractAgyCommandLine,
  extractAgyFilePath,
  fromAgyThreadId,
  isAgyEditTool,
  isAgyMutatingTool,
  readAgyUsage,
  summarizeAgyToolForApproval,
  toAgyThreadId,
  type AgyUsage
} from "./agyEvents";
import { providerSwitchNote } from "./claudeRunner";
import { NO_SOUND_NOTIFICATION_INSTRUCTIONS, REPLY_LANGUAGE_INSTRUCTIONS } from "./replyLanguage";

/**
 * Runs one Threadex turn on Antigravity (`agy`) through `agy acp` (ACP v1 JSON-RPC over stdio).
 *
 * promptRunner.ts owns job parsing, instructions, approvals and the runner log;
 * this module drives the ACP subprocess and emits the same runner events as Codex and Claude.
 */

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_MEDIA_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
// Non-daemon background tasks (background commands, subagents, workflows, timers) live inside
// `agy acp` and wake the agent up via `session/update` notifications after `session/prompt` returns.
// Keep the ACP process alive until those tasks settle and the woken turn finishes, bounded by a cap.
const BACKGROUND_WAIT_MAX_MS = Number(process.env.THREADEX_AGY_BACKGROUND_WAIT_MS ?? 60 * 60_000);
const BACKGROUND_HEARTBEAT_MS = 60_000;
const BACKGROUND_IDLE_GRACE_MS = 30_000;
const BACKGROUND_POST_MESSAGE_SETTLE_MS = 2_500;

export type AgyInputPart =
  | { type: "text"; text: string }
  | { type: "image"; path: string; mimeType: string };

export type AgyPermissionMode = "default" | "accept-edits" | "auto" | "plan";

export type AgyMcpServerSpec =
  | { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }
  | { type: "http"; name: string; url: string; headers?: Array<{ name: string; value: string }> };

export type AgySteerCommand = {
  id: string;
  message: string;
  buildInput: () => AgyInputPart[];
};

export type AgySteerResult = {
  ok: boolean;
  notSent?: boolean;
  commandId: string;
  turnId: string;
  appTurnId?: string | null;
  error?: string;
};

export type AgyPermissionOption = {
  optionId: string;
  name?: string;
  kind?: string;
};

export type AgyPermissionRequestParams = {
  sessionId?: string;
  toolCall?: Record<string, unknown>;
  options?: AgyPermissionOption[];
};

export type AgyPermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export type AgyElicitationOption = {
  const: string;
  title?: string;
  description?: string;
};

export type AgyElicitationProperty = {
  type?: string;
  title?: string;
  description?: string;
  oneOf?: AgyElicitationOption[];
  enum?: string[];
  items?: {
    anyOf?: AgyElicitationOption[];
    oneOf?: AgyElicitationOption[];
    enum?: string[];
  };
};

export type AgyElicitationCreateParams = {
  sessionId?: string;
  toolCallId?: string;
  mode?: string;
  message?: string;
  requestedSchema?: {
    type?: string;
    properties?: Record<string, AgyElicitationProperty>;
    required?: string[];
  };
};

export type AgyElicitationCreateResult = {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, string | string[]>;
};

export type AgyElicitationQuestionBinding = {
  questionId: string;
  selectKey?: string;
  writeInKey?: string;
  multiSelect: boolean;
  labelToConst: Map<string, string>;
  constValues: Set<string>;
};

export type AgyAcpClient = {
  request: (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;
  notify: (method: string, params: Record<string, unknown>) => void;
  close: () => Promise<void>;
};

export type AgyAcpTransportFactory = (options: {
  cwd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  onUpdate: (sessionId: string, update: Record<string, unknown>) => void;
  onPermissionRequest: (params: AgyPermissionRequestParams) => Promise<AgyPermissionOutcome>;
  onElicitationRequest?: (params: AgyElicitationCreateParams) => Promise<AgyElicitationCreateResult>;
  onStderr: (text: string) => void;
  onExit?: (error: Error) => void;
}) => AgyAcpClient;

export type AgyRunnerContext = {
  sessionId: string;
  turnId: string;
  threadId: string | null;
  previousProviderLabel?: string;
  model: string;
  reasoningEffort?: string;
  cwd: string;
  input: AgyInputPart[];
  recoveryInput?: AgyInputPart[];
  appendSystemPrompt: string;
  modeId: AgyPermissionMode;
  autoApproveAll: boolean;
  readOnly: boolean;
  sandboxMode?: "read-only" | "workspace-write" | "danger-full-access";
  mcpServers: AgyMcpServerSpec[];
  approvedInspectorCommands?: string[];
  configDir?: string | null;
  accountLabel?: string | null;
  reportAccountEvent?: (kind: "rate_limit" | "auth_failed" | "turn_completed", info: Record<string, unknown>) => Promise<void>;
  extraEnv: Record<string, string>;
  emitEvent: (event: string, data: unknown, options?: { waitForCallback?: boolean }) => Promise<unknown>;
  appendInternalLog: (event: string, data: unknown) => void;
  requestApproval: (input: {
    approvalId: string;
    requestId: string;
    method: string;
    params: unknown;
    isCanceled?: () => boolean;
  }) => Promise<unknown>;
  pendingSteerCommands: () => AgySteerCommand[];
  writeSteerResult: (result: AgySteerResult) => void;
  backgroundWaitMaxMs?: number;
  backgroundHeartbeatMs?: number;
  backgroundIdleGraceMs?: number;
  backgroundPostMessageSettleMs?: number;
};

export function agyExecutable(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.THREADEX_AGY_PATH?.trim();
  if (override) return override;
  const candidates = [
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
    resolve(homedir(), ".local/bin/agy")
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? "agy";
}

/** Maps a Threadex approval policy onto `agy acp` mode and approval behavior. */
export function agyPermissions(input: { policy: string | undefined; readOnly: boolean }): {
  modeId: AgyPermissionMode;
  autoApproveAll: boolean;
} {
  if (input.readOnly) return { modeId: "plan", autoApproveAll: false };
  if (input.policy === "granular") return { modeId: "auto", autoApproveAll: false };
  if (input.policy === "never") return { modeId: "accept-edits", autoApproveAll: true };
  return { modeId: "default", autoApproveAll: false };
}

/**
 * Resolves a Threadex catalog model + effort to the exact `agy acp` modelId
 * (e.g. `gemini-4-neon` + `xhigh` -> `gemini-4-neon-xhigh`).
 */
export function resolveAgyModelId(
  model: string,
  reasoningEffort?: string,
  availableModels?: Array<{ modelId?: string }>
): string {
  const normalized = normalizeModelId(model.trim());
  const effort = reasoningEffort ? normalizeModelEffort(normalized, reasoningEffort) : undefined;
  // Threadex-only `agy-` prefix (e.g. agy-claude-opus-5-5) separates AGY-served Claude from Claude Code.
  const acpModelId = normalized.startsWith("agy-") ? normalized.slice("agy-".length) : normalized;
  const hasEffortSuffix = !acpModelId.includes("orchestrator");
  const candidates = [
    ...(effort && hasEffortSuffix ? [`${acpModelId}-${effort}`] : []),
    acpModelId,
    ...(acpModelId === "gemini-pro-orchestrator-g1-pro" ? ["gemini-pro-orchestrator-argon"] : []),
    ...(hasEffortSuffix ? [`${acpModelId}-high`, `${acpModelId}-medium`, `${acpModelId}-low`] : [])
  ];
  const ids = (availableModels ?? []).map((entry) => entry.modelId).filter((id): id is string => typeof id === "string" && Boolean(id));
  if (ids.length) {
    const exact = candidates.find((candidate) => ids.includes(candidate));
    if (exact) return exact;
    const prefixMatch = ids.find((id) => id === acpModelId || id.startsWith(`${acpModelId}-`));
    if (prefixMatch) return prefixMatch;
  }
  return candidates[0];
}

/**
 * AGY models (e.g. Gemini 4 Neon) follow per-batch progress instructions literally and emit
 * a new commentary card before every tool round. Limit updates to stage-level transitions so
 * the timeline summarizes phase intentions instead of repeating step-by-step tool reports.
 */
export const AGY_PROGRESS_INSTRUCTIONS =
  "Progress updates: write one short sentence in the user's language only when entering a new work stage (for example investigation, implementation, verification, or a material finding/direction change), stating the stage-level intention rather than reporting files, searches, or tool batches one by one. Stay silent across consecutive tool rounds that continue the same stage (including follow-up reads, greps, tool fallbacks such as switching search commands, or incremental edits/checks); do not repeat or rephrase an already stated intention.";

export function agySystemPromptAppend(appendSystemPrompt: string) {
  const missing = [REPLY_LANGUAGE_INSTRUCTIONS, NO_SOUND_NOTIFICATION_INSTRUCTIONS].filter(
    (rule) => !appendSystemPrompt.includes(rule)
  );
  return [appendSystemPrompt, ...missing].filter(Boolean).join("\n\n");
}

const MACOS_ISOLATED_HOME_SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 22";

export function agyEnvironment(
  base: NodeJS.ProcessEnv,
  extra: Record<string, string>,
  configDir?: string | null,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    ...extra,
    AGY_CLI_HIDE_LOGO: "1"
  };
  const trimmed = configDir?.trim();
  if (trimmed) {
    if (!env.GIT_CONFIG_GLOBAL) {
      const hostGitConfig = resolve(homedir(), ".gitconfig");
      if (existsSync(hostGitConfig)) env.GIT_CONFIG_GLOBAL = hostGitConfig;
    }
    env.HOME = trimmed;
    // On macOS, pointing HOME at an isolated directory without Library/Keychains causes
    // Security.framework to pop up "Keychain Not Found" whenever `agy` saves or refreshes
    // an OAuth token, blocking for 5s before falling back to file storage. Signaling an
    // SSH session makes `agy`'s keyring detector use file-based token storage directly.
    if (platform === "darwin" && !env.SSH_CONNECTION) {
      env.SSH_CONNECTION = MACOS_ISOLATED_HOME_SSH_CONNECTION;
    }
  }
  return env;
}

export function buildAgyPromptContent(parts: AgyInputPart[]): Array<Record<string, unknown>> {
  const content: Array<Record<string, unknown>> = [];
  for (const part of parts) {
    if (part.type === "text") {
      if (part.text) content.push({ type: "text", text: part.text });
      continue;
    }
    content.push(readImageBlock(part));
  }
  if (content.length === 0) content.push({ type: "text", text: "(empty message)" });
  return content;
}

export function spawnAgyAcpTransport(options: Parameters<AgyAcpTransportFactory>[0]): AgyAcpClient {
  return spawnAcpStdioTransport({
    ...options,
    command: agyExecutable(options.env),
    agentName: "Antigravity",
    installHint: 'Install it with "brew install --cask antigravity-cli" or set THREADEX_AGY_PATH.'
  });
}

export function spawnAcpStdioTransport(options: Parameters<AgyAcpTransportFactory>[0] & {
  command: string;
  agentName: string;
  installHint: string;
}): AgyAcpClient {
  const { command, agentName } = options;
  const child: ChildProcessWithoutNullStreams = spawn(command, options.args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32"
  });
  const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  let nextId = 0;
  let closed = false;
  let failure: Error | null = null;
  let exitNotified = false;

  const send = (value: Record<string, unknown>) => {
    if (closed || child.stdin.destroyed) return;
    child.stdin.write(`${JSON.stringify(value)}\n`);
  };

  const failAll = (error: Error, notifyExit = false) => {
    failure ??= error;
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
    if (notifyExit && !closed && !exitNotified) {
      exitNotified = true;
      options.onExit?.(error);
    }
  };

  child.stdout.on("data", jsonLines((message) => {
    if (message.method && message.id !== undefined) {
      if (message.method === "session/request_permission") {
        void options.onPermissionRequest((message.params ?? {}) as AgyPermissionRequestParams)
          .then((outcome) => send({ jsonrpc: "2.0", id: message.id, result: { outcome } }))
          .catch(() => send({ jsonrpc: "2.0", id: message.id, result: { outcome: { outcome: "cancelled" } } }));
      } else if (message.method === "elicitation/create" && options.onElicitationRequest) {
        void options.onElicitationRequest((message.params ?? {}) as AgyElicitationCreateParams)
          .then((result) => send({ jsonrpc: "2.0", id: message.id, result }))
          .catch(() => send({ jsonrpc: "2.0", id: message.id, result: { action: "cancel" } }));
      } else {
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `Unsupported client method: ${message.method}` } });
      }
      return;
    }
    if (message.id !== undefined) {
      const waiter = pending.get(Number(message.id));
      pending.delete(Number(message.id));
      if (message.error) {
        const errObj = message.error as { message?: string; code?: number };
        waiter?.reject(new Error(`${agentName} ACP error: ${errObj.message ?? JSON.stringify(message.error)}`));
      } else {
        waiter?.resolve((message.result ?? {}) as Record<string, unknown>);
      }
      return;
    }
    if (message.method === "session/update" && message.params?.update) {
      options.onUpdate(String(message.params.sessionId ?? ""), message.params.update as Record<string, unknown>);
    }
  }, (error) => failAll(error)));

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => options.onStderr(String(chunk)));
  child.stdin.on("error", (error) => failAll(error));
  child.on("error", (error) => {
    const code = (error as NodeJS.ErrnoException).code;
    failAll(new Error(code === "ENOENT"
      ? `${agentName} CLI ("${command}") was not found. ${options.installHint}`
      : `Cannot start ${agentName} CLI ("${command}"): ${error.message}`), true);
  });
  child.on("exit", (code, signal) => {
    if (!closed) failAll(new Error(`${agentName} ACP exited unexpectedly (${signal ?? code ?? "unknown"}).`), true);
  });

  return {
    request(method, params) {
      if (closed || failure) return Promise.reject(failure ?? new Error(`${agentName} ACP connection closed.`));
      const id = ++nextId;
      return new Promise((resolveReq, rejectReq) => {
        pending.set(id, { resolve: resolveReq, reject: rejectReq });
        send({ jsonrpc: "2.0", id, method, params });
      });
    },
    notify(method, params) {
      send({ jsonrpc: "2.0", method, params });
    },
    async close() {
      if (closed) return;
      closed = true;
      failAll(new Error(`${agentName} ACP connection closed.`));
      try { child.stdin.end(); } catch { /* ignore */ }
      const kill = (signal: NodeJS.Signals) => {
        try {
          if (process.platform === "win32" || !child.pid) child.kill(signal);
          else process.kill(-child.pid, signal);
        } catch { /* already gone */ }
      };
      await new Promise<void>((done) => {
        if (child.exitCode !== null || child.signalCode !== null) { done(); return; }
        const timer = setTimeout(() => { kill("SIGTERM"); done(); }, 2000);
        timer.unref();
        child.once("exit", () => { clearTimeout(timer); done(); });
      });
      if (child.exitCode === null && child.signalCode === null) kill("SIGKILL");
    }
  };
}

/**
 * Everything that differs between ACP agents driven by `runAcpTurn`. Antigravity (`agy acp`) is the
 * reference profile; kiroRunner.ts supplies the Kiro (`kiro-cli acp`) one.
 */
export type AcpAgentProfile = {
  /** Display name used in errors and approval prompts, e.g. "Antigravity". */
  label: string;
  /** Prefix of internal log events, e.g. "agy" -> "agy.usage". */
  logPrefix: string;
  /** Where the user fixes a login failure. */
  loginHint: string;
  fromThreadId: (threadId: string | null | undefined) => string | null;
  toThreadId: (sessionId: string) => string;
  createMapper: () => AgyStreamMapper;
  acpArgs: (input: { sandboxMode: "read-only" | "workspace-write" | "danger-full-access"; autoApproveAll: boolean; readOnly: boolean }) => string[];
  environment: (base: NodeJS.ProcessEnv, extra: Record<string, string>, configDir?: string | null) => NodeJS.ProcessEnv;
  defaultTransport: AgyAcpTransportFactory;
  clientCapabilities: Record<string, unknown>;
  /** `_meta` carrying the system prompt; null when the agent has no such channel (the prompt is prepended to the first message). */
  systemPromptMeta: ((append: string) => Record<string, unknown>) | null;
  /**
   * Agents without a system prompt channel only see the instructions on the first message of a session.
   * This short reminder is prepended to each resumed turn so per-turn behaviour (such as progress updates) persists.
   */
  resumedTurnReminder?: string;
  /** ACP method that reattaches a stored session. `session/load` replays history, so its updates are dropped. */
  resumeMethod: "session/resume" | "session/load";
  /** Maps a Threadex model to the ACP model id; an empty string keeps the session's current model. */
  resolveModelId: (model: string, reasoningEffort: string | undefined, availableModels: Array<{ modelId?: string }> | undefined) => string;
  /** Agent-specific model selection; returns false to fall back to `session/set_model`. */
  selectModel?: (input: {
    client: AgyAcpClient;
    sessionId: string;
    sessionResult: Record<string, unknown>;
    model: string;
    reasoningEffort: string | undefined;
  }) => Promise<boolean>;
  /** Whether Threadex permission modes map onto ACP `session/set_mode`. */
  supportsModes: boolean;
  isRateLimitError: (message: string) => boolean;
  isAuthError: (message: string) => boolean;
};

export const AGY_PROFILE: AcpAgentProfile = {
  label: "Antigravity",
  logPrefix: "agy",
  loginHint: 'Log in from Accounts → Antigravity or run "agy acp --login".',
  fromThreadId: fromAgyThreadId,
  toThreadId: toAgyThreadId,
  createMapper: () => new AgyStreamMapper(),
  acpArgs: ({ sandboxMode, autoApproveAll, readOnly }) => [
    "acp",
    ...(sandboxMode !== "danger-full-access" ? ["--sandbox"] : []),
    ...(autoApproveAll && !readOnly ? ["--dangerously-skip-permissions"] : [])
  ],
  environment: agyEnvironment,
  defaultTransport: (options) => spawnAgyAcpTransport(options),
  clientCapabilities: { elicitation: { form: {} } },
  systemPromptMeta: (append) => ({ _meta: { antigravity: { systemPrompt: { append } } } }),
  resumeMethod: "session/resume",
  resolveModelId: resolveAgyModelId,
  supportsModes: true,
  isRateLimitError: isAgyRateLimitError,
  isAuthError: isAgyAuthError
};

export function runAgyTurn(
  ctx: AgyRunnerContext,
  transportFactory: AgyAcpTransportFactory = spawnAgyAcpTransport
): Promise<void> {
  return runAcpTurn(ctx, AGY_PROFILE, transportFactory);
}

export async function runAcpTurn(
  ctx: AgyRunnerContext,
  profile: AcpAgentProfile,
  transportFactory: AgyAcpTransportFactory = profile.defaultTransport
): Promise<void> {
  const startedAt = Date.now();
  const resumeSessionId = profile.fromThreadId(ctx.threadId);
  const providerSwitched = Boolean(ctx.threadId && !resumeSessionId);
  const initialInput = providerSwitched
    ? [{ type: "text" as const, text: providerSwitchNote(ctx.previousProviderLabel ?? "another provider") }, ...ctx.input]
    : ctx.input;

  const mapper = profile.createMapper();
  const sandboxMode = ctx.readOnly ? "read-only" : ctx.sandboxMode ?? "workspace-write";
  const acpArgs = profile.acpArgs({ sandboxMode, autoApproveAll: ctx.autoApproveAll, readOnly: ctx.readOnly });
  // `session/load` replays the stored conversation as session/update notifications; those are not new output.
  let replayingHistory = false;

  let activeSessionId: string | null = resumeSessionId;
  let threadId: string | null = resumeSessionId ? ctx.threadId : null;
  let nativeActivity = false;
  let finished = false;
  let contextUsage: { totalTokens: number; modelContextWindow?: number } | null = null;
  const usage: AgyUsage = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 0 };
  const sessionApprovedTools = new Set<string>();
  const pendingUpdates: Promise<unknown>[] = [];
  const processedSteers = new Set<string>();
  const queuedSteers: AgySteerCommand[] = [];
  let pendingInteractions = 0;
  const backgroundWaiterRef: {
    current: {
      onUpdate: (update: Record<string, unknown>) => void;
      onInteractionChange: () => void;
      onExit: (error: Error) => void;
      cancel: () => void;
    } | null;
  } = { current: null };

  const trackInteraction = async <T>(run: () => Promise<T>): Promise<T> => {
    pendingInteractions += 1;
    backgroundWaiterRef.current?.onInteractionChange();
    try {
      return await run();
    } finally {
      pendingInteractions = Math.max(0, pendingInteractions - 1);
      backgroundWaiterRef.current?.onInteractionChange();
    }
  };

  const emitMapped = (outputs: ReturnType<AgyStreamMapper["handleUpdate"]>) => {
    for (const output of outputs) {
      if (output.kind === "item") {
        nativeActivity = true;
        pendingUpdates.push(ctx.emitEvent("item", output.item));
      } else if (output.kind === "usage_update") {
        contextUsage = { totalTokens: output.used, ...(output.size ? { modelContextWindow: output.size } : {}) };
      }
    }
  };

  const handlePermission = async (rawParams: AgyPermissionRequestParams): Promise<AgyPermissionOutcome> => {
    const params = { ...rawParams, toolCall: mapper.enrichToolCall(rawParams.toolCall ?? {}) };
    const toolCall = params.toolCall ?? {};
    const options = Array.isArray(params.options) ? params.options : [];
    const toolCallId = typeof toolCall.toolCallId === "string" && toolCall.toolCallId ? toolCall.toolCallId : randomUUID();
    const name = typeof toolCall.name === "string" ? toolCall.name : "tool";
    const kind = typeof toolCall.kind === "string" ? toolCall.kind : "other";
    const command = extractAgyCommandLine(toolCall);

    const pickOption = (preferredKinds: string[]) => {
      for (const wanted of preferredKinds) {
        const match = options.find((opt) => opt.kind === wanted);
        if (match?.optionId) return match.optionId;
      }
      return null;
    };
    const allowOnce = () => {
      const id = pickOption(["allow_once", "allow_always"]) ?? options[0]?.optionId;
      return id ? { outcome: "selected" as const, optionId: id } : { outcome: "cancelled" as const };
    };
    const allowAlways = () => {
      const id = pickOption(["allow_always", "allow_once"]) ?? options[0]?.optionId;
      return id ? { outcome: "selected" as const, optionId: id } : { outcome: "cancelled" as const };
    };
    const rejectOnce = () => {
      const id = pickOption(["reject_once", "reject_always"]);
      return id ? { outcome: "selected" as const, optionId: id } : { outcome: "cancelled" as const };
    };

    if ((kind === "execute" || name === "run_command" || name === "bash") &&
      approvedInspectorCommand(command, ctx.approvedInspectorCommands ?? [])) {
      return allowOnce();
    }
    if (ctx.readOnly && isAgyMutatingTool(name, kind)) {
      mapper.markDeclined(toolCallId);
      return rejectOnce();
    }
    if (ctx.autoApproveAll) return allowOnce();

    const approvalKey = `${name}:${kind}`;
    if (sessionApprovedTools.has(approvalKey)) return allowOnce();

    const request = approvalRequestFor(ctx, profile.label, toolCall, toolCallId, name, kind, command);
    const decision = await trackInteraction(() => ctx.requestApproval({
      approvalId: randomUUID(),
      requestId: toolCallId,
      method: request.method,
      params: request.params
    }));
    if (decision === "accept") return allowOnce();
    if (decision === "acceptForSession" || (decision && typeof decision === "object")) {
      sessionApprovedTools.add(approvalKey);
      return allowAlways();
    }
    mapper.markDeclined(toolCallId);
    if (decision === "decline") return rejectOnce();
    return { outcome: "cancelled" };
  };

  const handleElicitation = async (params: AgyElicitationCreateParams): Promise<AgyElicitationCreateResult> => {
    const translated = buildUserInputParamsFromAgyElicitation(params);
    if (!translated) return { action: "cancel" };
    const requestId = typeof params.toolCallId === "string" && params.toolCallId ? params.toolCallId : randomUUID();
    // Always surface user-input questions to the user even when autoApproveAll is enabled.
    const decision = await trackInteraction(() => ctx.requestApproval({
      approvalId: randomUUID(),
      requestId,
      method: USER_INPUT_METHOD,
      params: {
        threadId: ctx.threadId,
        turnId: ctx.turnId,
        itemId: requestId,
        ...translated.params
      }
    }));
    return buildAgyElicitationResultFromDecision(decision, translated.bindings);
  };

  const client = transportFactory({
    cwd: ctx.cwd,
    args: acpArgs,
    env: profile.environment(process.env, ctx.extraEnv, ctx.configDir),
    onUpdate: (sid, update) => {
      if (replayingHistory) return;
      if (activeSessionId && sid && sid !== activeSessionId) return;
      emitMapped(mapper.handleUpdate(update));
      backgroundWaiterRef.current?.onUpdate(update);
    },
    onPermissionRequest: handlePermission,
    onElicitationRequest: handleElicitation,
    onStderr: (message) => ctx.appendInternalLog(`runner.${profile.logPrefix}_stderr`, { message }),
    onExit: (error) => backgroundWaiterRef.current?.onExit(error)
  });

  const onSigterm = () => {
    if (activeSessionId) client.notify("session/cancel", { sessionId: activeSessionId });
    void client.close().finally(() => process.exit(143));
  };
  process.once("SIGTERM", onSigterm);

  const pollSteers = () => {
    for (const command of ctx.pendingSteerCommands()) {
      if (processedSteers.has(command.id)) continue;
      processedSteers.add(command.id);
      if (finished) {
        const result: AgySteerResult = {
          ok: false, notSent: true, commandId: command.id, turnId: ctx.turnId, appTurnId: null,
          error: "The target turn has already finished; steer was not sent."
        };
        void ctx.emitEvent("steer.rejected", result);
        ctx.writeSteerResult(result);
        continue;
      }
      queuedSteers.push(command);
      void ctx.emitEvent("steer.accepted", { commandId: command.id, appTurnId: null, message: command.message });
      ctx.writeSteerResult({ ok: true, commandId: command.id, turnId: ctx.turnId, appTurnId: null });
    }
  };
  const steerTimer = setInterval(pollSteers, 200);

  let failure: string | null = null;
  let limitReached = false;
  let needsRecovery = false;

  try {
    const initialized = await client.request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "threadex", version: "0.1.0" },
      clientCapabilities: profile.clientCapabilities
    });
    if (initialized.protocolVersion !== 1) {
      throw new Error(`${profile.label} ACP negotiated unsupported protocol version: ${String(initialized.protocolVersion)}`);
    }

    const systemAppend = agySystemPromptAppend(ctx.appendSystemPrompt);
    const sessionMeta = systemAppend && profile.systemPromptMeta ? profile.systemPromptMeta(systemAppend) : {};
    // Agents without a system prompt channel get the instructions ahead of the first message of a new session.
    const promptPreamble: AgyInputPart[] = systemAppend && !profile.systemPromptMeta && !resumeSessionId
      ? [{ type: "text", text: `Operating instructions for this session:\n${systemAppend}` }]
      : !profile.systemPromptMeta && resumeSessionId && profile.resumedTurnReminder
        ? [{ type: "text", text: `Reminder for this turn:\n${profile.resumedTurnReminder}` }]
        : [];
    let sessionResult: Record<string, unknown>;
    if (resumeSessionId) {
      try {
        replayingHistory = profile.resumeMethod === "session/load";
        sessionResult = await client.request(profile.resumeMethod, {
          sessionId: resumeSessionId,
          cwd: ctx.cwd,
          mcpServers: ctx.mcpServers,
          ...sessionMeta
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (ctx.recoveryInput && isSessionNotFoundError(msg)) {
          needsRecovery = true;
          failure = msg;
          throw error;
        }
        throw error;
      } finally {
        replayingHistory = false;
      }
    } else {
      sessionResult = await client.request("session/new", {
        cwd: ctx.cwd,
        mcpServers: ctx.mcpServers,
        ...sessionMeta
      });
    }

    const returnedSessionId = typeof sessionResult.sessionId === "string" && sessionResult.sessionId
      ? sessionResult.sessionId : resumeSessionId;
    if (!returnedSessionId) throw new Error(`${profile.label} ACP did not return a session ID.`);
    activeSessionId = returnedSessionId;
    threadId = profile.toThreadId(returnedSessionId);
    await ctx.emitEvent("session", { sessionId: ctx.sessionId, turnId: ctx.turnId, threadId, message: `${profile.label} session ready` });

    const modelsObj = sessionResult.models as { availableModels?: Array<{ modelId?: string }>; currentModelId?: string } | undefined;
    const modelSelected = await profile.selectModel?.({
      client, sessionId: activeSessionId, sessionResult, model: ctx.model, reasoningEffort: ctx.reasoningEffort
    }) ?? false;
    const targetModelId = modelSelected ? "" : profile.resolveModelId(ctx.model, ctx.reasoningEffort, modelsObj?.availableModels);
    if (targetModelId && targetModelId !== modelsObj?.currentModelId) {
      await client.request("session/set_model", { sessionId: activeSessionId, modelId: targetModelId });
    }
    const modesObj = sessionResult.modes as { currentModeId?: string } | undefined;
    if (profile.supportsModes && ctx.modeId && ctx.modeId !== modesObj?.currentModeId) {
      await client.request("session/set_mode", { sessionId: activeSessionId, modeId: ctx.modeId });
    }

    const awaitBackgroundTasks = async () => {
      const initialTasks = mapper.activeBackgroundToolCallIds();
      if (!initialTasks.length) return;

      const maxMs = ctx.backgroundWaitMaxMs ?? BACKGROUND_WAIT_MAX_MS;
      const heartbeatMs = ctx.backgroundHeartbeatMs ?? BACKGROUND_HEARTBEAT_MS;
      const idleGraceMs = ctx.backgroundIdleGraceMs ?? BACKGROUND_IDLE_GRACE_MS;
      const postMessageSettleMs = ctx.backgroundPostMessageSettleMs ?? BACKGROUND_POST_MESSAGE_SETTLE_MS;
      const waitStartedAt = Date.now();
      ctx.appendInternalLog(`${profile.logPrefix}.awaiting_background_tasks`, { tasks: initialTasks, maxMs });

      await new Promise<void>((resolveWait, rejectWait) => {
        let settled = false;
        let sawPostTaskMessage = false;
        let idleTimer: ReturnType<typeof setTimeout> | undefined;

        const clearTimers = () => {
          clearTimeout(maxTimer);
          clearInterval(heartbeatTimer);
          clearTimeout(idleTimer);
          idleTimer = undefined;
        };

        const done = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearTimers();
          backgroundWaiterRef.current = null;
          if (error) rejectWait(error);
          else resolveWait();
        };

        const scheduleIdle = (delayMs: number) => {
          clearTimeout(idleTimer);
          idleTimer = undefined;
          if (settled || pendingInteractions > 0 || mapper.activeBackgroundToolCallIds().length > 0) return;
          idleTimer = setTimeout(() => {
            ctx.appendInternalLog(`${profile.logPrefix}.background_wait_settled`, {
              elapsedMs: Date.now() - waitStartedAt,
              sawPostTaskMessage
            });
            done();
          }, delayMs);
        };

        const heartbeatTimer = setInterval(() => {
          ctx.appendInternalLog(`${profile.logPrefix}.background_tasks_heartbeat`, {
            tasks: mapper.activeBackgroundToolCallIds(),
            elapsedMs: Date.now() - waitStartedAt,
            pendingInteractions
          });
        }, heartbeatMs);

        const maxTimer = setTimeout(() => {
          ctx.appendInternalLog(`${profile.logPrefix}.background_wait_expired`, {
            tasks: mapper.activeBackgroundToolCallIds(),
            maxMs
          });
          done();
        }, maxMs);

        backgroundWaiterRef.current = {
          onUpdate(update) {
            const active = mapper.activeBackgroundToolCallIds();
            if (active.length > 0) {
              clearTimeout(idleTimer);
              idleTimer = undefined;
              sawPostTaskMessage = false;
              return;
            }
            const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
            if (kind === "agent_message_chunk") {
              sawPostTaskMessage = true;
              scheduleIdle(idleGraceMs);
              return;
            }
            if (kind === "usage_update" && sawPostTaskMessage) {
              scheduleIdle(postMessageSettleMs);
              return;
            }
            scheduleIdle(idleGraceMs);
          },
          onInteractionChange() {
            if (pendingInteractions > 0) {
              clearTimeout(idleTimer);
              idleTimer = undefined;
              return;
            }
            if (mapper.activeBackgroundToolCallIds().length === 0) {
              scheduleIdle(sawPostTaskMessage ? postMessageSettleMs : idleGraceMs);
            }
          },
          onExit(error) {
            done(error);
          },
          cancel() {
            done();
          }
        };

        // Re-check in case the last background task completed synchronously before waiter registration.
        if (mapper.activeBackgroundToolCallIds().length === 0) {
          scheduleIdle(idleGraceMs);
        }
      });

      emitMapped(mapper.endPrompt());
      await Promise.all(pendingUpdates.splice(0));
    };

    const runPrompt = async (parts: AgyInputPart[]) => {
      const promptResult = await client.request("session/prompt", {
        sessionId: activeSessionId!,
        prompt: buildAgyPromptContent(parts)
      });
      emitMapped(mapper.endPrompt());
      await Promise.all(pendingUpdates.splice(0));
      const promptUsage = readAgyUsage(promptResult.usage);
      if (promptUsage) {
        usage.inputTokens += promptUsage.inputTokens;
        usage.outputTokens += promptUsage.outputTokens;
        usage.cachedReadTokens += promptUsage.cachedReadTokens;
        usage.cachedWriteTokens += promptUsage.cachedWriteTokens;
        usage.thoughtTokens += promptUsage.thoughtTokens;
        usage.totalTokens += promptUsage.totalTokens;
      }
      const stopReason = typeof promptResult.stopReason === "string" ? promptResult.stopReason : "end_turn";
      if (stopReason !== "end_turn" && stopReason !== "max_turn_requests") {
        throw new Error(`${profile.label} turn stopped early (${stopReason}).`);
      }
      await awaitBackgroundTasks();
    };

    await runPrompt([...promptPreamble, ...initialInput]);
    pollSteers();
    while (queuedSteers.length > 0) {
      const nextSteer = queuedSteers.shift()!;
      await runPrompt(nextSteer.buildInput());
      pollSteers();
    }

    emitMapped(mapper.finishTurn(true));
    await Promise.all(pendingUpdates.splice(0));
    // Lets the server re-read this account's usage; failures never affect the turn.
    await ctx.reportAccountEvent?.("turn_completed", {}).catch(() => undefined);
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    emitMapped(mapper.finishTurn(false));
    await Promise.all(pendingUpdates.splice(0)).catch(() => undefined);
    if (profile.isRateLimitError(rawMessage)) {
      limitReached = true;
      failure = `${profile.label} quota or rate limit reached${ctx.accountLabel ? ` for ${ctx.accountLabel}` : ""}. ${rawMessage}`;
      await ctx.reportAccountEvent?.("rate_limit", { message: rawMessage }).catch(() => undefined);
    } else if (profile.isAuthError(rawMessage)) {
      failure = `${profile.label} login required${ctx.accountLabel ? ` for ${ctx.accountLabel}` : ""}. ${profile.loginHint} (${rawMessage})`;
      await ctx.reportAccountEvent?.("auth_failed", { error: "authentication_required", text: rawMessage }).catch(() => undefined);
    } else {
      failure = rawMessage.startsWith(profile.label) ? rawMessage : `${profile.label} error: ${rawMessage}`;
    }
  } finally {
    finished = true;
    backgroundWaiterRef.current?.cancel();
    clearInterval(steerTimer);
    process.removeListener("SIGTERM", onSigterm);
    await client.close();
  }

  if (needsRecovery && resumeSessionId && ctx.recoveryInput && !nativeActivity && !processedSteers.size) {
    await ctx.emitEvent("context_recovery", {
      sessionId: ctx.sessionId,
      turnId: ctx.turnId,
      sourceThreadId: ctx.threadId,
      reason: failure ?? "session_not_found"
    }, { waitForCallback: true });
    await runAcpTurn({ ...ctx, threadId: null, input: ctx.recoveryInput, recoveryInput: undefined }, profile, transportFactory);
    return;
  }

  // Reject any steer commands that arrived after completion.
  pollSteers();

  ctx.appendInternalLog(`${profile.logPrefix}.usage`, { ...usage, model: ctx.model, elapsedMs: Date.now() - startedAt });

  if (limitReached) {
    await ctx.emitEvent("pending", {
      sessionId: ctx.sessionId,
      turnId: ctx.turnId,
      threadId,
      message: `${failure ?? `${profile.label} rate limit reached.`} The turn is saved and will retry after the reset.`,
      queued: true,
      reason: "rate_limit",
      needsLogin: false,
      accountId: null
    }, { waitForCallback: true });
    await ctx.emitEvent("done", { ok: true }, { waitForCallback: true });
    return;
  }

  if (failure) {
    await ctx.emitEvent("error", { message: failure }, { waitForCallback: true });
    await ctx.emitEvent("done", { ok: true }, { waitForCallback: true });
    process.exitCode = 1;
    return;
  }

  await ctx.emitEvent("result", {
    sessionId: ctx.sessionId,
    threadId,
    appTurnId: null,
    elapsedMs: Date.now() - startedAt,
    reply: mapper.lastAgentText || "Turn completed without a final agent message.",
    tokenIn: usage.inputTokens + usage.cachedReadTokens + usage.cachedWriteTokens,
    cachedInputTokens: usage.cachedReadTokens,
    tokenOut: usage.outputTokens,
    ...(contextUsage ? { contextUsage } : {})
  }, { waitForCallback: true });
  await ctx.emitEvent("done", { ok: true }, { waitForCallback: true });
}

function approvalRequestFor(
  ctx: AgyRunnerContext,
  label: string,
  toolCall: Record<string, unknown>,
  toolCallId: string,
  name: string,
  kind: string,
  command: string
) {
  const base = { threadId: ctx.threadId, turnId: ctx.turnId, itemId: toolCallId, tool: name };
  if (kind === "execute" || name === "run_command" || name === "bash") {
    return {
      method: "item/commandExecution/requestApproval",
      params: { ...base, command: command || summarizeAgyToolForApproval(toolCall), cwd: ctx.cwd }
    };
  }
  if (isAgyEditTool(name, kind)) {
    const path = extractAgyFilePath(toolCall);
    return {
      method: "item/fileChange/requestApproval",
      params: { ...base, reason: `${label} wants to ${name} ${path || "a file"}` }
    };
  }
  return {
    method: "item/commandExecution/requestApproval",
    params: { ...base, command: summarizeAgyToolForApproval(toolCall), reason: `${label} wants to use ${name}.` }
  };
}

function readElicitationOptions(property: AgyElicitationProperty, multiSelect: boolean): AgyElicitationOption[] {
  const rawOptions = multiSelect
    ? (Array.isArray(property.items?.anyOf) ? property.items.anyOf : Array.isArray(property.items?.oneOf) ? property.items.oneOf : null)
    : (Array.isArray(property.oneOf) ? property.oneOf : null);
  if (rawOptions) {
    return rawOptions.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const constValue = typeof entry.const === "string" ? entry.const : "";
      if (!constValue) return [];
      return [{
        const: constValue,
        ...(typeof entry.title === "string" ? { title: entry.title } : {}),
        ...(typeof entry.description === "string" ? { description: entry.description } : {})
      }];
    });
  }
  const enumValues = multiSelect ? property.items?.enum : property.enum;
  if (Array.isArray(enumValues)) {
    return enumValues.flatMap((value) => typeof value === "string" && value ? [{ const: value, title: value }] : []);
  }
  return [];
}

/**
 * Translates an Antigravity ACP `elicitation/create` form schema into Threadex's
 * `item/tool/requestUserInput` question list plus bindings for mapping answers back.
 */
export function buildUserInputParamsFromAgyElicitation(
  params: AgyElicitationCreateParams
): { params: { questions: InputQuestion[] }; bindings: AgyElicitationQuestionBinding[] } | null {
  const rawProperties = params.requestedSchema?.properties;
  if (!rawProperties || typeof rawProperties !== "object" || Array.isArray(rawProperties)) return null;

  const numberedGroups = new Map<number, { selectKey?: string; writeInKey?: string }>();
  const standaloneKeys: string[] = [];

  for (const key of Object.keys(rawProperties)) {
    const match = /^q(\d+)(_other)?$/.exec(key);
    if (match) {
      const index = Number(match[1]);
      const group = numberedGroups.get(index) ?? {};
      if (match[2]) group.writeInKey = key;
      else group.selectKey = key;
      numberedGroups.set(index, group);
    } else {
      standaloneKeys.push(key);
    }
  }

  const orderedEntries: Array<{ selectKey?: string; writeInKey?: string }> = [
    ...[...numberedGroups.entries()].sort((a, b) => a[0] - b[0]).map(([, group]) => group),
    ...standaloneKeys.map((key) => {
      const prop = rawProperties[key];
      const isChoice = Boolean(
        prop && typeof prop === "object" && (
          prop.type === "array" ||
          Array.isArray(prop.oneOf) ||
          Array.isArray(prop.enum) ||
          Array.isArray(prop.items?.anyOf) ||
          Array.isArray(prop.items?.oneOf) ||
          Array.isArray(prop.items?.enum)
        )
      );
      return isChoice ? { selectKey: key } : { writeInKey: key };
    })
  ];

  const questions: InputQuestion[] = [];
  const bindings: AgyElicitationQuestionBinding[] = [];
  const fallbackMessage = typeof params.message === "string" ? params.message.trim() : "";

  for (const entry of orderedEntries) {
    const displayIndex = questions.length + 1;
    const questionId = entry.selectKey ?? entry.writeInKey ?? String(displayIndex);
    const selectProp = entry.selectKey ? rawProperties[entry.selectKey] : undefined;
    const writeInProp = entry.writeInKey ? rawProperties[entry.writeInKey] : undefined;

    if (selectProp && typeof selectProp === "object") {
      const multiSelect = selectProp.type === "array" ||
        Boolean(selectProp.items?.anyOf?.length || selectProp.items?.oneOf?.length || selectProp.items?.enum?.length);
      const rawOptions = readElicitationOptions(selectProp, multiSelect);
      const labelToConst = new Map<string, string>();
      const constValues = new Set<string>();
      const usedLabels = new Set<string>();
      const uiOptions = rawOptions.map((option) => {
        const baseLabel = option.title?.trim() || option.const;
        let label = baseLabel;
        if (usedLabels.has(label)) {
          label = !usedLabels.has(option.const) ? option.const : `${baseLabel} (${option.const})`;
        }
        usedLabels.add(label);
        labelToConst.set(label, option.const);
        constValues.add(option.const);
        return { label, description: option.description ?? "" };
      });
      const questionText = selectProp.title?.trim()
        || selectProp.description?.trim()
        || fallbackMessage
        || `Question ${displayIndex}`;
      const isOther = Boolean(entry.writeInKey);
      questions.push({
        id: questionId,
        header: `Question ${displayIndex}`,
        question: questionText,
        isOther,
        ...(multiSelect && uiOptions.length ? { multiSelect: true } : {}),
        ...(uiOptions.length ? { options: uiOptions } : {})
      });
      bindings.push({
        questionId,
        selectKey: entry.selectKey,
        writeInKey: entry.writeInKey,
        multiSelect: multiSelect && uiOptions.length > 0,
        labelToConst,
        constValues
      });
      continue;
    }

    if (writeInProp && typeof writeInProp === "object") {
      const questionText = writeInProp.title?.trim()
        || writeInProp.description?.trim()
        || fallbackMessage
        || `Question ${displayIndex}`;
      questions.push({
        id: questionId,
        header: `Question ${displayIndex}`,
        question: questionText,
        isOther: true
      });
      bindings.push({
        questionId,
        writeInKey: entry.writeInKey,
        multiSelect: false,
        labelToConst: new Map(),
        constValues: new Set()
      });
    }
  }

  if (!questions.length) return null;
  return { params: { questions }, bindings };
}

/**
 * Translates Threadex's `item/tool/requestUserInput` decision back into an ACP
 * `elicitation/create` response (`accept` + `content`, `decline`, or `cancel`).
 */
export function buildAgyElicitationResultFromDecision(
  decision: unknown,
  bindings: AgyElicitationQuestionBinding[]
): AgyElicitationCreateResult {
  if (decision === "decline") return { action: "decline" };
  const answers = decision && typeof decision === "object"
    ? (decision as { answers?: Record<string, { answers?: unknown }> }).answers
    : undefined;
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
    return { action: "cancel" };
  }

  const content: Record<string, string | string[]> = {};
  for (const binding of bindings) {
    const rawList = answers[binding.questionId]?.answers;
    const answerList = Array.isArray(rawList)
      ? rawList.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
    if (!answerList.length) continue;

    if (binding.selectKey) {
      const selectedConsts: string[] = [];
      const customAnswers: string[] = [];
      for (const answer of answerList) {
        const mapped = binding.labelToConst.get(answer);
        if (mapped !== undefined) {
          selectedConsts.push(mapped);
        } else if (binding.constValues.has(answer)) {
          selectedConsts.push(answer);
        } else {
          customAnswers.push(answer);
        }
      }
      if (selectedConsts.length) {
        content[binding.selectKey] = binding.multiSelect ? selectedConsts : selectedConsts[0];
      }
      if (customAnswers.length && binding.writeInKey) {
        content[binding.writeInKey] = customAnswers.join(", ");
      }
      continue;
    }

    if (binding.writeInKey) {
      content[binding.writeInKey] = answerList.join(", ");
    }
  }

  return { action: "accept", content };
}

function readImageBlock(part: { path: string; mimeType: string }): Record<string, unknown> {
  if (!IMAGE_MEDIA_TYPES.has(part.mimeType)) {
    return { type: "text", text: `[Attached image ${part.path} has an unsupported type ${part.mimeType}.]` };
  }
  try {
    if (statSync(part.path).size > MAX_IMAGE_BYTES) {
      return { type: "text", text: `[Attached image ${part.path} is larger than 5 MB; read it from disk if needed.]` };
    }
    return { type: "image", mimeType: part.mimeType, data: readFileSync(part.path).toString("base64") };
  } catch {
    return { type: "text", text: `[Attached image ${part.path} could not be read.]` };
  }
}

function isSessionNotFoundError(message: string) {
  return /(?:session|conversation)\b[^\n]*\bnot found\b|no (?:session|conversation) found|unknown session/i.test(message);
}

function isAgyRateLimitError(message: string) {
  return /rate.?limit|quota exceeded|resource.?exhausted|429\b|too many requests/i.test(message);
}

function isAgyAuthError(message: string) {
  return /unauthenticated|authentication required|not logged in|login required|401\b|invalid credentials|oauth/i.test(message);
}
