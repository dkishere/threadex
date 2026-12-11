import { tmpdir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { inspectorApprovalGate, inspectorInstructions, type InspectorCliConfig } from "./sessionInspectorCommand";
import { approvedBrowserBridgeCommand, browserBridgeEnvironment, browserBridgeInstructions, type BrowserBridgeCliConfig } from "./browserBridgeCommand";
import { approvedGitHubReadCommand, githubReadEnvironment, githubReadInstructions, type GitHubReadCliConfig } from "./githubReadCommand";
import {
  AgyStreamMapper,
  extractAgyCommandLine,
  extractAgyFilePath,
  isAgyEditTool,
  readAgyUsage,
  type AgyUsage
} from "./agyEvents";
import {
  agyEnvironment,
  buildAgyPromptContent,
  resolveAgyModelId,
  spawnAgyAcpTransport,
  type AgyAcpClient,
  type AgyAcpTransportFactory,
  type AgyInputPart,
  type AgyMcpServerSpec,
  type AgyPermissionOutcome,
  type AgyPermissionRequestParams
} from "./agyRunner";
import type { ModelTokenUsage } from "./modelTokenUsage";

/**
 * One isolated, non-interactive Antigravity (`agy acp`) request for background helpers
 * (session summarizer, turn griller, side chat, roundtable).
 */
export type AgyOneShotOptions = {
  model: string;
  prompt: string;
  images?: Extract<AgyInputPart, { type: "image" }>[];
  systemPrompt: string;
  /** Isolated Antigravity account home; null/empty uses the machine's default login. */
  configDir?: string | null;
  cwd?: string;
  reasoningEffort?: string;
  timeoutMs?: number;
  idleTimeout?: boolean;
  signal?: AbortSignal;
  onEvent?: (event: unknown) => void;
  mcpServers?: AgyMcpServerSpec[];
  inspectorCli?: InspectorCliConfig;
  browserBridgeCli?: BrowserBridgeCliConfig;
  githubReadCli?: GitHubReadCliConfig;
  /** Allow read-only inspection tools (read/search/web). Defaults to false for pure text helpers. */
  allowReadTools?: boolean;
  /** Private writable scratch directory (also used as cwd). File writes outside it are denied. */
  scratchDir?: string;
  /** Existing Antigravity ACP session ID to resume (for persistent side chats or multi-step helpers). */
  resume?: string | null;
  /** Reuse a warm multiplexed `agy acp` process for stateless background helpers. Defaults to true for the default transport when isolated/stateless. */
  usePool?: boolean;
};

export type AgyOneShotResult = {
  responseText: string;
  usage: ModelTokenUsage;
  sessionId: string | null;
};

const AGY_POOL_IDLE_TTL_MS = 5 * 60 * 1000;
const AGY_POOL_MAX_RUNS = 40;

type PooledSessionListener = {
  onUpdate: (update: Record<string, unknown>) => void;
  onPermissionRequest: (params: AgyPermissionRequestParams) => Promise<AgyPermissionOutcome>;
};

type PooledAgyAcpEntry = {
  key: string;
  client: AgyAcpClient;
  ready: Promise<void>;
  listeners: Map<string, PooledSessionListener>;
  liveSessions: Set<string>;
  sessionModels: Map<string, string>;
  sessionModes: Map<string, string>;
  inFlight: number;
  totalRuns: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
};

const agyAcpPool = new Map<string, PooledAgyAcpEntry>();

function denyPermission(params: AgyPermissionRequestParams): AgyPermissionOutcome {
  const permOptions = Array.isArray(params.options) ? params.options : [];
  const reject = permOptions.find((opt) => opt.kind === "reject_once" || opt.kind === "reject_always");
  return reject?.optionId ? { outcome: "selected", optionId: reject.optionId } : { outcome: "cancelled" };
}

function disposePooledEntry(entry: PooledAgyAcpEntry) {
  if (entry.closed) return;
  entry.closed = true;
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  if (agyAcpPool.get(entry.key) === entry) agyAcpPool.delete(entry.key);
  void entry.client.close().catch(() => undefined);
}

function acquirePooledAgyAcpEntry(
  key: string,
  cwd: string,
  configDir: string | null | undefined,
  transportFactory: AgyAcpTransportFactory
): PooledAgyAcpEntry {
  const existing = agyAcpPool.get(key);
  if (existing && !existing.closed && existing.totalRuns < AGY_POOL_MAX_RUNS) {
    if (existing.idleTimer) {
      clearTimeout(existing.idleTimer);
      existing.idleTimer = null;
    }
    return existing;
  }
  if (existing && existing.inFlight === 0) disposePooledEntry(existing);

  const listeners = new Map<string, PooledSessionListener>();
  const client = transportFactory({
    cwd,
    args: ["acp", "--sandbox"],
    env: agyEnvironment(process.env, {}, configDir),
    onUpdate: (sid, update) => {
      if (!sid) return;
      listeners.get(sid)?.onUpdate(update);
    },
    onPermissionRequest: async (params) => {
      const sid = typeof params.sessionId === "string" ? params.sessionId : "";
      const listener = sid ? listeners.get(sid) : undefined;
      return listener ? listener.onPermissionRequest(params) : denyPermission(params);
    },
    onStderr: () => undefined
  });

  const entry: PooledAgyAcpEntry = {
    key,
    client,
    ready: Promise.resolve(),
    listeners,
    liveSessions: new Set(),
    sessionModels: new Map(),
    sessionModes: new Map(),
    inFlight: 0,
    totalRuns: 0,
    idleTimer: null,
    closed: false
  };

  entry.ready = client.request("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "threadex-helper", version: "0.1.0" },
    clientCapabilities: {}
  }).then(() => undefined, (error) => {
    disposePooledEntry(entry);
    throw error;
  });

  agyAcpPool.set(key, entry);
  return entry;
}

function releasePooledAgyAcpEntry(entry: PooledAgyAcpEntry) {
  entry.inFlight = Math.max(0, entry.inFlight - 1);
  if (entry.closed) return;
  if (entry.inFlight === 0) {
    if (entry.totalRuns >= AGY_POOL_MAX_RUNS || agyAcpPool.get(entry.key) !== entry) {
      disposePooledEntry(entry);
      return;
    }
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      if (entry.inFlight === 0) disposePooledEntry(entry);
    }, AGY_POOL_IDLE_TTL_MS);
    entry.idleTimer.unref();
  }
}

/** Closes all warm pooled `agy acp` helper processes (for server shutdown and tests). */
export async function closeAgyOneShotPool(): Promise<void> {
  const entries = [...agyAcpPool.values()];
  agyAcpPool.clear();
  await Promise.all(entries.map(async (entry) => {
    entry.closed = true;
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    await entry.client.close().catch(() => undefined);
  }));
}

function isWithin(root: string, target: string) {
  const path = relative(root, target);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

export async function runAgyOneShot(
  options: AgyOneShotOptions,
  transportFactory: AgyAcpTransportFactory = spawnAgyAcpTransport
): Promise<AgyOneShotResult> {
  options.signal?.throwIfAborted();
  const scratch = options.scratchDir ? resolve(options.scratchDir) : null;
  const cwd = scratch ?? (options.cwd ? resolve(options.cwd) : tmpdir());
  const approveInspector = options.inspectorCli ? inspectorApprovalGate(options.inspectorCli) : () => false;
  const allowRead = options.allowReadTools === true || Boolean(scratch);
  const mapper = new AgyStreamMapper();

  let activeSessionId: string | null = options.resume?.trim() || null;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const extraEnv: Record<string, string> = {
    ...(options.inspectorCli?.env ?? {}),
    ...(options.browserBridgeCli ? browserBridgeEnvironment(options.browserBridgeCli) : {}),
    ...(options.githubReadCli ? githubReadEnvironment(options.githubReadCli) : {})
  };

  const canPool = (options.usePool ?? (transportFactory === spawnAgyAcpTransport))
    && !scratch
    && !allowRead
    && Object.keys(extraEnv).length === 0
    && !(options.mcpServers && options.mcpServers.length > 0);

  const handlePermission = async (params: AgyPermissionRequestParams): Promise<AgyPermissionOutcome> => {
    const toolCall = params.toolCall ?? {};
    const permOptions = Array.isArray(params.options) ? params.options : [];
    const name = typeof toolCall.name === "string" ? toolCall.name : "";
    const kind = typeof toolCall.kind === "string" ? toolCall.kind : "";
    const command = extractAgyCommandLine(toolCall);

    const pick = (preferred: string[]) => {
      for (const wanted of preferred) {
        const match = permOptions.find((opt) => opt.kind === wanted);
        if (match?.optionId) return match.optionId;
      }
      return null;
    };
    const allow = () => {
      const id = pick(["allow_once", "allow_always"]) ?? permOptions[0]?.optionId;
      return id ? { outcome: "selected" as const, optionId: id } : { outcome: "cancelled" as const };
    };
    const deny = () => {
      const id = pick(["reject_once", "reject_always"]);
      return id ? { outcome: "selected" as const, optionId: id } : { outcome: "cancelled" as const };
    };

    if (kind === "execute" || name === "run_command" || name === "bash") {
      if (approveInspector(command)
        || Boolean(options.browserBridgeCli && approvedBrowserBridgeCommand(command, options.browserBridgeCli, scratch))
        || Boolean(options.githubReadCli && approvedGitHubReadCommand(command, options.githubReadCli))) {
        return allow();
      }
      return scratch ? allow() : deny();
    }
    if (isAgyEditTool(name, kind)) {
      if (!scratch) return deny();
      const target = extractAgyFilePath(toolCall);
      return target && isWithin(scratch, resolve(scratch, target)) ? allow() : deny();
    }
    if (allowRead && (kind === "read" || kind === "search" || kind === "fetch" || name === "search_web" || name === "read_file")) {
      return allow();
    }
    return deny();
  };

  let rejectInterrupt: ((error: Error) => void) | null = null;
  const interruptPromise = new Promise<never>((_, reject) => { rejectInterrupt = reject; });

  const pooledEntry = canPool
    ? acquirePooledAgyAcpEntry(JSON.stringify([cwd, options.configDir?.trim() || ""]), cwd, options.configDir, transportFactory)
    : null;
  if (pooledEntry) {
    pooledEntry.inFlight += 1;
    pooledEntry.totalRuns += 1;
  }

  let registeredSessionId: string | null = null;
  const resetTimer = () => {
    if (!options.timeoutMs) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      if (activeSessionId) client.notify("session/cancel", { sessionId: activeSessionId });
      if (pooledEntry) {
        rejectInterrupt?.(new Error(`Antigravity helper timed out after ${options.timeoutMs}ms.`));
      } else {
        void client.close();
      }
    }, options.timeoutMs);
    timer.unref();
  };

  const client: AgyAcpClient = pooledEntry
    ? pooledEntry.client
    : transportFactory({
      cwd,
      args: ["acp", "--sandbox"],
      env: agyEnvironment(process.env, extraEnv, options.configDir),
      onUpdate: (sid, update) => {
        if (activeSessionId && sid && sid !== activeSessionId) return;
        if (options.idleTimeout) resetTimer();
        options.onEvent?.({ method: "session/update", params: { sessionId: sid, update } });
        mapper.handleUpdate(update);
      },
      onPermissionRequest: handlePermission,
      onStderr: () => undefined
    });

  const onAbort = () => {
    if (activeSessionId) client.notify("session/cancel", { sessionId: activeSessionId });
    if (pooledEntry) {
      rejectInterrupt?.(options.signal?.reason instanceof Error ? options.signal.reason : new Error("Antigravity helper aborted."));
    } else {
      void client.close();
    }
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  resetTimer();

  const usage: AgyUsage = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 0 };

  const execute = async () => {
    if (options.signal?.aborted) {
      onAbort();
      options.signal.throwIfAborted();
    }
    if (pooledEntry) {
      await pooledEntry.ready;
    } else {
      await client.request("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "threadex-helper", version: "0.1.0" },
        clientCapabilities: {}
      });
    }

    const systemAppend = [
      options.inspectorCli ? inspectorInstructions : undefined,
      options.browserBridgeCli ? browserBridgeInstructions(options.browserBridgeCli) : undefined,
      options.githubReadCli ? githubReadInstructions(options.githubReadCli) : undefined,
      options.systemPrompt
    ].filter(Boolean).join("\n\n");
    const sessionMeta = systemAppend ? { _meta: { antigravity: { systemPrompt: { append: systemAppend } } } } : {};

    const reuseLiveSession = Boolean(pooledEntry && activeSessionId && pooledEntry.liveSessions.has(activeSessionId));
    const targetMode = scratch ? "default" : "plan";

    if (!reuseLiveSession) {
      const sessionResult = activeSessionId
        ? await client.request("session/resume", {
          sessionId: activeSessionId,
          cwd,
          mcpServers: options.mcpServers ?? [],
          ...sessionMeta
        })
        : await client.request("session/new", {
          cwd,
          mcpServers: options.mcpServers ?? [],
          ...sessionMeta
        });

      const returnedSessionId = typeof sessionResult.sessionId === "string" && sessionResult.sessionId
        ? sessionResult.sessionId : activeSessionId;
      activeSessionId = returnedSessionId;
      if (!activeSessionId) throw new Error("Antigravity ACP did not return a session ID.");

      const modelsObj = sessionResult.models as { availableModels?: Array<{ modelId?: string }>; currentModelId?: string } | undefined;
      const targetModelId = resolveAgyModelId(options.model, options.reasoningEffort, modelsObj?.availableModels);
      if (targetModelId && targetModelId !== modelsObj?.currentModelId) {
        await client.request("session/set_model", { sessionId: activeSessionId, modelId: targetModelId });
      }
      const modesObj = sessionResult.modes as { currentModeId?: string } | undefined;
      if (targetMode !== modesObj?.currentModeId) {
        await client.request("session/set_mode", { sessionId: activeSessionId, modeId: targetMode });
      }
      if (pooledEntry) {
        pooledEntry.liveSessions.add(activeSessionId);
        if (targetModelId) pooledEntry.sessionModels.set(activeSessionId, targetModelId);
        pooledEntry.sessionModes.set(activeSessionId, targetMode);
      }
    } else if (pooledEntry && activeSessionId) {
      const targetModelId = resolveAgyModelId(options.model, options.reasoningEffort);
      if (targetModelId && targetModelId !== pooledEntry.sessionModels.get(activeSessionId)) {
        await client.request("session/set_model", { sessionId: activeSessionId, modelId: targetModelId });
        pooledEntry.sessionModels.set(activeSessionId, targetModelId);
      }
      if (targetMode !== pooledEntry.sessionModes.get(activeSessionId)) {
        await client.request("session/set_mode", { sessionId: activeSessionId, modeId: targetMode });
        pooledEntry.sessionModes.set(activeSessionId, targetMode);
      }
    }

    if (pooledEntry && activeSessionId) {
      registeredSessionId = activeSessionId;
      pooledEntry.listeners.set(activeSessionId, {
        onUpdate: (update) => {
          if (options.idleTimeout) resetTimer();
          options.onEvent?.({ method: "session/update", params: { sessionId: activeSessionId, update } });
          mapper.handleUpdate(update);
        },
        onPermissionRequest: handlePermission
      });
    }

    const promptResult = await client.request("session/prompt", {
      sessionId: activeSessionId!,
      prompt: buildAgyPromptContent([{ type: "text", text: options.prompt }, ...(options.images ?? [])])
    });
    const promptUsage = readAgyUsage(promptResult.usage);
    if (promptUsage) {
      usage.inputTokens += promptUsage.inputTokens;
      usage.outputTokens += promptUsage.outputTokens;
      usage.cachedReadTokens += promptUsage.cachedReadTokens;
      usage.cachedWriteTokens += promptUsage.cachedWriteTokens;
      usage.thoughtTokens += promptUsage.thoughtTokens;
      usage.totalTokens += promptUsage.totalTokens;
    }
    mapper.finishTurn(true);
    const stopReason = typeof promptResult.stopReason === "string" ? promptResult.stopReason : "end_turn";
    if (stopReason !== "end_turn" && stopReason !== "max_turn_requests") {
      throw new Error(`Antigravity helper stopped early (${stopReason}).`);
    }
  };

  try {
    await (pooledEntry ? Promise.race([execute(), interruptPromise]) : execute());
  } catch (error) {
    if (pooledEntry && !options.signal?.aborted && !timedOut) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/exited unexpectedly|connection closed|Cannot start Antigravity/i.test(msg)) {
        disposePooledEntry(pooledEntry);
      }
    }
    if (options.signal?.aborted) options.signal.throwIfAborted();
    if (timedOut) throw new Error(`Antigravity helper timed out after ${options.timeoutMs}ms.`);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    if (pooledEntry) {
      if (registeredSessionId) pooledEntry.listeners.delete(registeredSessionId);
      releasePooledAgyAcpEntry(pooledEntry);
    } else {
      await client.close();
    }
  }

  const inputTokens = usage.inputTokens + usage.cachedReadTokens + usage.cachedWriteTokens;
  return {
    responseText: mapper.lastAgentText,
    usage: {
      inputTokens,
      cachedInputTokens: usage.cachedReadTokens,
      outputTokens: usage.outputTokens,
      reasoningOutputTokens: usage.thoughtTokens,
      totalTokens: inputTokens + usage.outputTokens
    },
    sessionId: activeSessionId
  };
}
