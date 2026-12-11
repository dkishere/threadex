import { accessSync, constants, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { normalizeModelId } from "../modelCatalog";
import { FREEHAND_PREVIEW_DISABLED_REASON } from "../freehandPreview";
import { AgyStreamMapper } from "./agyEvents";
import { spawnAcpStdioTransport, type AgyAcpTransportFactory } from "./agyRunner";
import type { StreamItem } from "./codexEvents";

type FreeHandTurn = {
  sessionId: string;
  turnId: string;
  nativeSessionId?: string;
  workspaceCwd: string;
  fullAccess: boolean;
  model: string;
  reasoningEffort?: string;
  message: string;
  unsupportedRequest?: boolean;
  signal: AbortSignal;
  emitEvent: (event: string, data: unknown, options?: { waitForCallback?: boolean }) => Promise<unknown>;
};

export function freeHandPreviewTransport(turn: Pick<FreeHandTurn, "workspaceCwd" | "model" | "reasoningEffort">) {
  if (FREEHAND_PREVIEW_DISABLED_REASON) throw new Error(FREEHAND_PREVIEW_DISABLED_REASON);
  const installation = resolve(homedir(), "Library", "Application Support", "Threadex", "FreeHandPreview");
  const bin = resolve(installation, "venv", "bin");
  const command = resolve(bin, "freehand");
  const installHint = "Set up the dedicated Threadex FreeHand preview installation first.";
  try {
    accessSync(command, constants.X_OK);
  } catch {
    throw new Error(`FreeHand preview is unavailable. ${installHint}`);
  }
  const cwd = realpathSync(turn.workspaceCwd);
  const args = ["--provider", "openai-responses", "--model", turn.model, "--effort", turn.reasoningEffort ?? "medium", "acp"];
  const env = { FREEHAND_HOME: resolve(installation, "profile"), HOME: homedir(),
    PATH: bin + ":" + (process.env.PATH || "/usr/bin:/bin"), LANG: process.env.LANG || "en_US.UTF-8" };
  const spawn: AgyAcpTransportFactory = options =>
    spawnAcpStdioTransport({ ...options, command, agentName: "FreeHand", installHint, args, env });
  return { cwd, spawn };
}

export async function runFreeHandTurn(
  turn: FreeHandTurn,
  openTransport = freeHandPreviewTransport
): Promise<0 | 1 | 143> {
  const startedAt = Date.now();
  let activeNativeSessionId: string | undefined;
  const model = normalizeModelId(turn.model);
  const reasoningEffort = turn.reasoningEffort ?? "medium";
  let prompting = false;
  let cancelled = false;
  let failure: string | undefined;
  let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  const streamingItems = new Map<"agent_message" | "reasoning", { id: string; text: string }>();
  const publish = (item: StreamItem) => { void turn.emitEvent("item", item); };

  try {
    if (turn.signal.aborted) {
      cancelled = true;
    } else {
      if (!turn.fullAccess) throw new Error("Native FreeHand requires a writable Full access turn.");
      if (turn.unsupportedRequest) {
        throw new Error("Use a plain workspace prompt for FreeHand. Attachments, selected skills, plan and goal modes, and Concurrent forks require a different harness.");
      }
      if (!/^gpt-[a-z0-9][a-z0-9.-]*$/i.test(model)) {
        throw new Error("FreeHand preview supports ChatGPT models only.");
      }
      if (!["none", "low", "medium", "high", "xhigh", "max"].includes(reasoningEffort)) {
        throw new Error("FreeHand preview cannot use the selected reasoning effort.");
      }
      if (!turn.message.trim()) {
        throw new Error("FreeHand preview requires a text message.");
      }
      if (turn.nativeSessionId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(turn.nativeSessionId)) {
        throw new Error("FreeHand preview cannot resume the saved session ID.");
      }

      const { cwd, spawn } = openTransport({ ...turn, model, reasoningEffort });
      const toolEvents = new AgyStreamMapper();
      const client = spawn({
        cwd, args: [], env: {},
        onUpdate: (nativeSessionId, update) => {
          if (!prompting || cancelled || nativeSessionId !== activeNativeSessionId) return;
          if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
            for (const entry of toolEvents.handleUpdate(update)) if (entry.kind === "item") publish(entry.item);
            return;
          }
          const itemType = update.sessionUpdate === "agent_message_chunk" ? "agent_message"
            : update.sessionUpdate === "agent_thought_chunk" ? "reasoning" : undefined;
          const content = update.content as { type?: string; text?: unknown } | undefined;
          if (!itemType || content?.type !== "text" || typeof content.text !== "string" || !content.text) return;
          const existing = streamingItems.get(itemType);
          const item = {
            id: `freehand-${turn.turnId}-${itemType}`,
            text: (existing?.text ?? "") + content.text
          };
          streamingItems.set(itemType, item);
          publish({ ...item, itemType, eventType: existing ? "item.updated" : "item.started" });
        },
        onPermissionRequest: async () => ({ outcome: "cancelled" }),
        onStderr: () => {}
      });
      const cancel = () => {
        cancelled = true;
        if (activeNativeSessionId) client.notify("session/cancel", { sessionId: activeNativeSessionId });
        shutdownTimer = setTimeout(() => { void client.close(); }, 750);
        shutdownTimer.unref();
      };
      turn.signal.addEventListener("abort", cancel, { once: true });
      try {
        const initialized = await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
        if (initialized.protocolVersion !== 1) throw new Error("FreeHand preview requires ACP protocol version 1.");
        if (!cancelled) {
          const setup = { cwd, mcpServers: [] };
          if (turn.nativeSessionId) {
            await client.request("session/load", { ...setup, sessionId: turn.nativeSessionId });
            activeNativeSessionId = turn.nativeSessionId;
          } else {
            const session = await client.request("session/new", setup);
            if (typeof session.sessionId !== "string" || !session.sessionId) {
              throw new Error("FreeHand preview did not return a session ID.");
            }
            activeNativeSessionId = session.sessionId;
          }
        }
        if (activeNativeSessionId && !cancelled) {
          await turn.emitEvent("freehand.session", { nativeSessionId: activeNativeSessionId, transport: "native-acp" });
          if (!cancelled) {
            prompting = true;
            const response = await client.request("session/prompt", {
              sessionId: activeNativeSessionId,
              prompt: [{ type: "text", text: turn.message }]
            });
            cancelled ||= response.stopReason === "cancelled";
            if (!cancelled && response.stopReason !== "end_turn") {
              throw new Error(`FreeHand preview stopped before completing the reply (${String(response.stopReason ?? "unknown")}).`);
            }
          }
        }
      } finally {
        prompting = false;
        clearTimeout(shutdownTimer);
        try {
          await client.close();
        } finally {
          turn.signal.removeEventListener("abort", cancel);
          clearTimeout(shutdownTimer);
        }
      }
    }
  } catch (error) {
    if (!cancelled) failure = freeHandErrorMessage(error);
  }

  for (const [itemType, item] of streamingItems) {
    publish({ ...item, itemType, eventType: "item.completed" });
  }
  if (failure) {
    await turn.emitEvent("error", { message: failure, chatgptHarness: "freehand" }, { waitForCallback: true });
  } else {
    await turn.emitEvent("result", {
      sessionId: turn.sessionId,
      chatgptHarness: "freehand",
      elapsedMs: Date.now() - startedAt,
      reply: streamingItems.get("agent_message")?.text ??
        (cancelled ? "FreeHand turn stopped." : "Turn completed without a final agent message."),
      ...(cancelled ? { aborted: true } : {})
    }, { waitForCallback: true });
  }
  await turn.emitEvent("done", { ok: true }, { waitForCallback: true });
  return failure ? 1 : cancelled ? 143 : 0;
}

function freeHandErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "FreeHand preview failed.";
  if (message.startsWith("FreeHand ACP error: Authentication required.")) {
    return "Sign in to ChatGPT in the dedicated FreeHand preview profile to use this harness.";
  }
  return message;
}
