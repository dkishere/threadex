import { tmpdir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { inspectorApprovalGate, inspectorInstructions, type InspectorCliConfig } from "./sessionInspectorCommand";
import { approvedBrowserBridgeCommand, browserBridgeEnvironment, browserBridgeInstructions, type BrowserBridgeCliConfig } from "./browserBridgeCommand";
import { approvedGitHubReadCommand, githubReadEnvironment, githubReadInstructions, type GitHubReadCliConfig } from "./githubReadCommand";
import { extractAgyCommandLine, extractAgyFilePath, isAgyEditTool } from "./agyEvents";
import {
  buildAgyPromptContent,
  type AgyAcpTransportFactory,
  type AgyInputPart,
  type AgyMcpServerSpec,
  type AgyPermissionOutcome,
  type AgyPermissionRequestParams
} from "./agyRunner";
import { KiroStreamMapper } from "./kiroEvents";
import { kiroEnvironment, resolveKiroModelId, selectKiroModel, spawnKiroAcpTransport } from "./kiroRunner";
import type { ModelTokenUsage } from "./modelTokenUsage";

/**
 * One isolated, non-interactive Kiro (`kiro-cli acp`) request for background helpers
 * (session summarizer, turn griller, side chat, round table, actor rooms).
 *
 * `--trust-tools=` trusts no tool, so the user's own Kiro trust settings cannot let a helper
 * change the host: every mutating tool asks, and this module answers from the helper's scope
 * (scratch writes, approved inspector/Browser Bridge/GitHub commands). Kiro reads files
 * without asking. That flag selects Kiro's v2 engine, so helper sessions resume on v2 only.
 */
export type KiroOneShotOptions = {
  model: string;
  prompt: string;
  images?: Extract<AgyInputPart, { type: "image" }>[];
  systemPrompt: string;
  /** Isolated Kiro account home; null/empty uses the computer's login. */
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
  /** Private writable scratch directory (also used as cwd). File writes outside it are denied. */
  scratchDir?: string;
  /** Existing Kiro ACP session ID to continue (persistent side chats or multi-step helpers). */
  resume?: string | null;
};

export type KiroOneShotResult = {
  responseText: string;
  usage: ModelTokenUsage;
  sessionId: string | null;
};

export const KIRO_ONE_SHOT_ARGS = ["acp", "--trust-tools="];

function isWithin(root: string, target: string) {
  const path = relative(root, target);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

export async function runKiroOneShot(
  options: KiroOneShotOptions,
  transportFactory: AgyAcpTransportFactory = spawnKiroAcpTransport
): Promise<KiroOneShotResult> {
  options.signal?.throwIfAborted();
  const scratch = options.scratchDir ? resolve(options.scratchDir) : null;
  const cwd = scratch ?? (options.cwd ? resolve(options.cwd) : tmpdir());
  const approveInspector = options.inspectorCli ? inspectorApprovalGate(options.inspectorCli) : () => false;
  const mapper = new KiroStreamMapper();
  const resumeSessionId = options.resume?.trim() || null;
  let activeSessionId: string | null = resumeSessionId;
  let replaying = false;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const extraEnv: Record<string, string> = {
    ...(options.inspectorCli?.env ?? {}),
    ...(options.browserBridgeCli ? browserBridgeEnvironment(options.browserBridgeCli) : {}),
    ...(options.githubReadCli ? githubReadEnvironment(options.githubReadCli) : {})
  };

  const handlePermission = async (rawParams: AgyPermissionRequestParams): Promise<AgyPermissionOutcome> => {
    const toolCall = mapper.enrichToolCall(rawParams.toolCall ?? {});
    const permOptions = Array.isArray(rawParams.options) ? rawParams.options : [];
    const name = typeof toolCall.name === "string" ? toolCall.name : "";
    const kind = typeof toolCall.kind === "string" ? toolCall.kind : "";
    const command = extractAgyCommandLine(toolCall);
    const pick = (preferred: string[]) => preferred
      .map((wanted) => permOptions.find((opt) => opt.kind === wanted)?.optionId)
      .find((id): id is string => Boolean(id)) ?? null;
    const allow = (): AgyPermissionOutcome => {
      const id = pick(["allow_once", "allow_always"]) ?? permOptions[0]?.optionId;
      return id ? { outcome: "selected", optionId: id } : { outcome: "cancelled" };
    };
    const deny = (): AgyPermissionOutcome => {
      const id = pick(["reject_once", "reject_always"]);
      return id ? { outcome: "selected", optionId: id } : { outcome: "cancelled" };
    };

    if (kind === "execute" || name === "shell" || name === "run_command" || name === "bash") {
      if (approveInspector(command)
        || Boolean(options.browserBridgeCli && approvedBrowserBridgeCommand(command, options.browserBridgeCli, scratch))
        || Boolean(options.githubReadCli && approvedGitHubReadCommand(command, options.githubReadCli))) {
        return allow();
      }
      return scratch ? allow() : deny();
    }
    if (isAgyEditTool(name, kind) || name === "write") {
      if (!scratch) return deny();
      const target = extractAgyFilePath(toolCall);
      return target && isWithin(scratch, resolve(scratch, target)) ? allow() : deny();
    }
    if (kind === "read" || kind === "search" || kind === "fetch") return allow();
    return deny();
  };

  const client = transportFactory({
    cwd,
    args: KIRO_ONE_SHOT_ARGS,
    env: kiroEnvironment(process.env, extraEnv, options.configDir),
    onUpdate: (sid, update) => {
      if (replaying) return;
      if (activeSessionId && sid && sid !== activeSessionId) return;
      if (options.idleTimeout) resetTimer();
      options.onEvent?.({ method: "session/update", params: { sessionId: sid, update } });
      mapper.handleUpdate(update);
    },
    onPermissionRequest: handlePermission,
    onStderr: () => undefined
  });

  function resetTimer() {
    if (!options.timeoutMs) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      if (activeSessionId) client.notify("session/cancel", { sessionId: activeSessionId });
      void client.close();
    }, options.timeoutMs);
    timer.unref();
  }

  const onAbort = () => {
    if (activeSessionId) client.notify("session/cancel", { sessionId: activeSessionId });
    void client.close();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  resetTimer();

  try {
    await client.request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "threadex-helper", version: "0.1.0" },
      clientCapabilities: {}
    });
    const systemPrompt = [
      options.inspectorCli ? inspectorInstructions : undefined,
      options.browserBridgeCli ? browserBridgeInstructions(options.browserBridgeCli) : undefined,
      options.githubReadCli ? githubReadInstructions(options.githubReadCli) : undefined,
      options.systemPrompt
    ].filter(Boolean).join("\n\n");

    let sessionResult: Record<string, unknown>;
    if (resumeSessionId) {
      replaying = true;
      try {
        sessionResult = await client.request("session/load", { sessionId: resumeSessionId, cwd, mcpServers: options.mcpServers ?? [] });
      } finally {
        replaying = false;
      }
    } else {
      sessionResult = await client.request("session/new", { cwd, mcpServers: options.mcpServers ?? [] });
    }
    activeSessionId = typeof sessionResult.sessionId === "string" && sessionResult.sessionId ? sessionResult.sessionId : resumeSessionId;
    if (!activeSessionId) throw new Error("Kiro ACP did not return a session ID.");

    const selected = await selectKiroModel({
      client, sessionId: activeSessionId, sessionResult, model: options.model, reasoningEffort: options.reasoningEffort
    });
    if (!selected) {
      const models = sessionResult.models as { availableModels?: Array<{ modelId?: string }>; currentModelId?: string } | undefined;
      const modelId = resolveKiroModelId(options.model, undefined, models?.availableModels);
      if (modelId && modelId !== models?.currentModelId) {
        await client.request("session/set_model", { sessionId: activeSessionId, modelId });
      }
    }

    // Kiro has no system prompt channel; a new helper session gets the instructions ahead of its prompt.
    const parts: AgyInputPart[] = [
      ...(systemPrompt && !resumeSessionId ? [{ type: "text" as const, text: `Operating instructions for this session:\n${systemPrompt}` }] : []),
      { type: "text", text: options.prompt },
      ...(options.images ?? [])
    ];
    const promptResult = await client.request("session/prompt", { sessionId: activeSessionId, prompt: buildAgyPromptContent(parts) });
    mapper.finishTurn(true);
    const stopReason = typeof promptResult.stopReason === "string" ? promptResult.stopReason : "end_turn";
    if (stopReason !== "end_turn" && stopReason !== "max_turn_requests") {
      throw new Error(`Kiro helper stopped early (${stopReason}).`);
    }
  } catch (error) {
    if (options.signal?.aborted) options.signal.throwIfAborted();
    if (timedOut) throw new Error(`Kiro helper timed out after ${options.timeoutMs}ms.`);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    await client.close();
  }

  // Kiro meters credits, not tokens, so token usage stays zero.
  return {
    responseText: mapper.lastAgentText,
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 },
    sessionId: activeSessionId
  };
}
