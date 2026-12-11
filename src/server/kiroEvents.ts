import { AgyStreamMapper, type AgyMapperOutput } from "./agyEvents";

/**
 * Kiro CLI (`kiro-cli acp`) -> Threadex stream translation.
 *
 * Kiro speaks standard ACP v1, so `AgyStreamMapper` already maps its `session/update`
 * notifications. Kiro differs in how it describes tools: the tool name lives in
 * `_meta.kiro.toolName`, command output arrives in an earlier non-terminal update than the
 * `completed` one, and `session/request_permission` carries neither `kind` nor `name`.
 * `KiroStreamMapper` fills those gaps before delegating.
 */

export const KIRO_THREAD_PREFIX = "kiro:";

export function toKiroThreadId(sessionId: string) {
  return `${KIRO_THREAD_PREFIX}${sessionId}`;
}

export function fromKiroThreadId(threadId: string | null | undefined): string | null {
  const value = threadId?.trim();
  if (!value?.startsWith(KIRO_THREAD_PREFIX)) return null;
  return value.slice(KIRO_THREAD_PREFIX.length) || null;
}

export function isKiroThreadId(threadId: string | null | undefined) {
  return Boolean(threadId?.trim().startsWith(KIRO_THREAD_PREFIX));
}

type KnownTool = {
  name?: string;
  kind?: string;
  content?: unknown[];
};

const TERMINAL_STATUSES = new Set(["completed", "failed", "error", "cancelled"]);

export class KiroStreamMapper extends AgyStreamMapper {
  private readonly knownTools = new Map<string, KnownTool>();

  override handleUpdate(update: unknown): AgyMapperOutput[] {
    return super.handleUpdate(this.normalize(update));
  }

  override enrichToolCall(toolCall: Record<string, unknown>): Record<string, unknown> {
    const id = typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : "";
    const known = id ? this.knownTools.get(id) : undefined;
    if (!known) return toolCall;
    return {
      ...toolCall,
      ...(typeof toolCall.name !== "string" && known.name ? { name: known.name } : {}),
      ...(typeof toolCall.kind !== "string" && known.kind ? { kind: known.kind } : {})
    };
  }

  private normalize(update: unknown): unknown {
    const record = asRecord(update);
    const kind = record?.sessionUpdate;
    if (!record || (kind !== "tool_call" && kind !== "tool_call_update")) return update;
    const id = typeof record.toolCallId === "string" ? record.toolCallId : "";
    if (!id) return update;

    const known = this.knownTools.get(id) ?? {};
    const toolName = asString(asRecord(asRecord(record._meta)?.kiro)?.toolName);
    if (toolName) known.name = toolName;
    if (typeof record.kind === "string") known.kind = record.kind;
    if (Array.isArray(record.content) && record.content.length) known.content = record.content;
    this.knownTools.set(id, known);

    const normalized: Record<string, unknown> = {
      ...record,
      ...(known.name ? { name: known.name } : {}),
      ...(known.kind ? { kind: known.kind } : {})
    };
    const status = typeof record.status === "string" ? record.status : "";
    if (!TERMINAL_STATUSES.has(status)) return normalized;

    const output = readKiroRawOutput(record.rawOutput);
    if (!Array.isArray(record.content) || record.content.length === 0) {
      if (known.content) normalized.content = known.content;
      else if (output.text) normalized.content = [{ type: "content", content: { type: "text", text: output.text } }];
    }
    if (output.exitCode !== null) {
      normalized.rawOutput = { ...(asRecord(record.rawOutput) ?? {}), exit_code: output.exitCode };
    }
    return normalized;
  }
}

/** Kiro reports results as `rawOutput.items`: `{ Text }` or `{ Json: { stdout, stderr, exit_status } }`. */
export function readKiroRawOutput(rawOutput: unknown): { text: string; exitCode: number | null } {
  const items = asRecord(rawOutput)?.items;
  if (!Array.isArray(items)) return { text: "", exitCode: null };
  const parts: string[] = [];
  let exitCode: number | null = null;
  for (const item of items) {
    const entry = asRecord(item);
    if (!entry) continue;
    const text = asString(entry.Text);
    if (text) {
      parts.push(text);
      continue;
    }
    const json = asRecord(entry.Json);
    if (!json) continue;
    const status = asString(json.exit_status);
    const match = status ? /(-?\d+)/.exec(status) : null;
    if (match) exitCode = Number(match[1]);
    const stdout = asString(json.stdout);
    const stderr = asString(json.stderr);
    if (stdout || stderr) parts.push([stdout, stderr].filter(Boolean).join("\n"));
    else if (!status) parts.push(JSON.stringify(json));
  }
  return { text: parts.join("\n"), exitCode };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}
