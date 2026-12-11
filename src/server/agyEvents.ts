import { structureAgentComment, truncateCommandOutput, type FileChange, type StreamItem } from "./codexEvents";

/**
 * Antigravity CLI (`agy acp`) -> Threadex stream translation.
 *
 * `agy acp` emits ACP v1 `session/update` notifications (`agent_message_chunk`,
 * `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `usage_update`).
 * This module maps them into the same `StreamItem` shape Codex and Claude produce.
 */

export const AGY_THREAD_PREFIX = "agy:";
export const AGY_TODO_ITEM_ID = "agy-todo-list";

export function toAgyThreadId(sessionId: string) {
  return `${AGY_THREAD_PREFIX}${sessionId}`;
}

export function fromAgyThreadId(threadId: string | null | undefined): string | null {
  const value = threadId?.trim();
  if (!value?.startsWith(AGY_THREAD_PREFIX)) return null;
  return value.slice(AGY_THREAD_PREFIX.length) || null;
}

export function isAgyThreadId(threadId: string | null | undefined) {
  return Boolean(threadId?.trim().startsWith(AGY_THREAD_PREFIX));
}

export type AgyUsage = {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
  thoughtTokens: number;
  totalTokens: number;
};

export type AgyMapperOutput =
  | { kind: "item"; item: StreamItem }
  | { kind: "usage_update"; used: number; size?: number }
  | { kind: "session_info"; title?: string };

type ToolState = {
  id: string;
  name: string;
  title: string;
  kind: string;
  input: Record<string, unknown>;
  isDaemon: boolean;
  started: boolean;
  finished: boolean;
};

const EDIT_TOOL_NAMES = new Set([
  "edit_file",
  "write_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "delete_file",
  "apply_patch"
]);
const WEB_TOOL_NAMES = new Set(["search_web", "web_search", "read_url_content", "web_fetch"]);
const SUBAGENT_TOOL_NAMES = new Set(["invoke_subagent", "swarm", "browser_subagent"]);
const READ_TOOL_NAMES = new Set(["read_file", "view_file", "view_file_outline", "view_code_item", "list_dir"]);
const SEARCH_TOOL_NAMES = new Set(["grep_search", "find_by_name", "find_files", "glob"]);
const EXEC_TOOL_NAMES = new Set(["run_command", "bash", "execute_command", "command_status", "send_command_input"]);
const SILENT_TOOL_NAMES = new Set(["ask_question"]);

const READ_OUTPUT_LIMIT = 0;
const SEARCH_OUTPUT_LIMIT = 8 * 1024;
const GENERIC_OUTPUT_LIMIT = 8 * 1024;

export function isAgyEditTool(name: string, kind?: string) {
  return kind === "edit" || kind === "delete" || kind === "move" || EDIT_TOOL_NAMES.has(name);
}

export function isAgyMutatingTool(name: string, kind?: string) {
  return isAgyEditTool(name, kind) || kind === "execute" || EXEC_TOOL_NAMES.has(name);
}

function isSilentAgyTool(tool: ToolState) {
  if (SILENT_TOOL_NAMES.has(tool.name)) return true;
  const normalizedTitle = tool.title.trim().toLowerCase();
  return normalizedTitle === "ask_question" || normalizedTitle === "run ask_question";
}

export function readAgyUsage(value: unknown): AgyUsage | null {
  const record = readObject(value);
  if (!record) return null;
  const inputTokens = readNumber(record.inputTokens ?? record.input_tokens) ?? 0;
  const outputTokens = readNumber(record.outputTokens ?? record.output_tokens) ?? 0;
  const cachedReadTokens = readNumber(record.cachedReadTokens ?? record.cached_read_tokens) ?? 0;
  const cachedWriteTokens = readNumber(record.cachedWriteTokens ?? record.cached_write_tokens) ?? 0;
  const thoughtTokens = readNumber(record.thoughtTokens ?? record.thought_tokens) ?? 0;
  const totalTokens = readNumber(record.totalTokens ?? record.total_tokens)
    ?? (inputTokens + cachedReadTokens + cachedWriteTokens + outputTokens);
  if (inputTokens === 0 && outputTokens === 0 && cachedReadTokens === 0 && cachedWriteTokens === 0 && totalTokens === 0) {
    return null;
  }
  return { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens };
}

export class AgyStreamMapper {
  private seq = 0;
  private activeMessageId: string | null = null;
  private activeThoughtId: string | null = null;
  private readonly texts = new Map<string, string>();
  private readonly pendingTextIds = new Set<string>();
  private readonly tools = new Map<string, ToolState>();
  private readonly declinedTools = new Set<string>();
  lastAgentText = "";

  markDeclined(toolCallId: string) {
    this.declinedTools.add(toolCallId);
  }

  /** Lets agents whose permission requests omit tool metadata borrow it from earlier updates. */
  enrichToolCall(toolCall: Record<string, unknown>): Record<string, unknown> {
    return toolCall;
  }

  /** Returns in-progress non-daemon, non-silent tool call IDs that may trigger ACP reactive wakeup. */
  activeBackgroundToolCallIds(): string[] {
    const ids: string[] = [];
    for (const tool of this.tools.values()) {
      if (tool.finished || tool.isDaemon || isSilentAgyTool(tool) || this.declinedTools.has(tool.id)) continue;
      ids.push(tool.id);
    }
    return ids;
  }

  handleUpdate(update: unknown): AgyMapperOutput[] {
    const record = readObject(update);
    if (!record) return [];
    const kind = readString(record.sessionUpdate);
    if (!kind) return [];

    if (kind === "agent_thought_chunk") {
      const text = extractChunkText(record.content);
      if (!text) return [];
      const outputs: AgyMapperOutput[] = [];
      if (this.activeMessageId) outputs.push(...this.flushActiveMessage());
      if (!this.activeThoughtId) {
        this.seq += 1;
        this.activeThoughtId = `agy-thought:${this.seq}`;
        this.texts.set(this.activeThoughtId, "");
      }
      const next = (this.texts.get(this.activeThoughtId) ?? "") + text;
      this.texts.set(this.activeThoughtId, next);
      outputs.push({ kind: "item", item: { id: this.activeThoughtId, eventType: "item.updated", itemType: "reasoning", text: next } });
      return outputs;
    }

    if (kind === "agent_message_chunk") {
      const text = extractChunkText(record.content);
      if (!text) return [];
      const outputs: AgyMapperOutput[] = [];
      if (this.activeThoughtId) outputs.push(...this.flushActiveThought());
      if (!this.activeMessageId) {
        this.seq += 1;
        this.activeMessageId = `agy-message:${this.seq}`;
        this.texts.set(this.activeMessageId, "");
      }
      const next = (this.texts.get(this.activeMessageId) ?? "") + text;
      this.texts.set(this.activeMessageId, next);
      if (next.trim()) this.lastAgentText = next;
      outputs.push({ kind: "item", item: { id: this.activeMessageId, eventType: "item.updated", itemType: "agent_message", text: next } });
      return outputs;
    }

    if (kind === "tool_call" || kind === "tool_call_update") {
      const outputs: AgyMapperOutput[] = [];
      if (this.activeThoughtId) outputs.push(...this.flushActiveThought());
      if (this.activeMessageId) outputs.push(...this.flushActiveMessage());
      outputs.push(...this.classifyPendingText("commentary"));
      const toolOutput = this.handleToolUpdate(record);
      if (toolOutput) outputs.push({ kind: "item", item: toolOutput });
      return outputs;
    }

    if (kind === "plan") {
      const entries = Array.isArray(record.entries) ? record.entries : [];
      const items = entries.flatMap((entry) => {
        const obj = readObject(entry);
        const text = readString(obj?.content) ?? readString(obj?.title);
        if (!text) return [];
        const rawStatus = readString(obj?.status);
        const status: "completed" | "in_progress" | "pending" = rawStatus === "completed" ? "completed"
          : rawStatus === "in_progress" ? "in_progress" : "pending";
        return [{ text, completed: status === "completed", status }];
      });
      return items.length
        ? [{ kind: "item", item: { id: AGY_TODO_ITEM_ID, eventType: "item.completed", itemType: "todo_list", items } }]
        : [];
    }

    if (kind === "usage_update") {
      const used = readNumber(record.used);
      const size = readNumber(record.size);
      if (used !== null) return [{ kind: "usage_update", used, ...(size !== null && size > 0 ? { size } : {}) }];
      return [];
    }

    if (kind === "session_info_update") {
      const title = readString(record.title);
      return title ? [{ kind: "session_info", title }] : [];
    }

    return [];
  }

  /** Closes any open streaming message/thought at the end of a prompt before a steered follow-up begins. */
  endPrompt(): AgyMapperOutput[] {
    const outputs: AgyMapperOutput[] = [];
    if (this.activeThoughtId) outputs.push(...this.flushActiveThought());
    if (this.activeMessageId) outputs.push(...this.flushActiveMessage());
    return outputs;
  }

  finishTurn(ok: boolean): AgyMapperOutput[] {
    const outputs = this.endPrompt();
    outputs.push(...this.classifyPendingText(ok ? "final_answer" : "commentary"));
    return outputs;
  }

  private flushActiveThought(): AgyMapperOutput[] {
    const id = this.activeThoughtId;
    this.activeThoughtId = null;
    if (!id) return [];
    const text = this.texts.get(id) ?? "";
    if (!text.trim()) return [];
    return [{ kind: "item", item: { id, eventType: "item.completed", itemType: "reasoning", text } }];
  }

  private flushActiveMessage(): AgyMapperOutput[] {
    const id = this.activeMessageId;
    this.activeMessageId = null;
    if (!id) return [];
    const text = this.texts.get(id) ?? "";
    if (!text.trim()) return [];
    this.lastAgentText = text;
    this.pendingTextIds.add(id);
    return [{ kind: "item", item: { id, eventType: "item.completed", itemType: "agent_message", text } }];
  }

  private classifyPendingText(phase: "commentary" | "final_answer"): AgyMapperOutput[] {
    const outputs: AgyMapperOutput[] = [];
    for (const id of this.pendingTextIds) {
      const text = this.texts.get(id) ?? "";
      const comment = phase === "commentary" ? structureAgentComment(text) : undefined;
      outputs.push({
        kind: "item",
        item: {
          id,
          eventType: "item.completed",
          itemType: "agent_message",
          text,
          phase,
          ...(comment ? { comment } : {})
        }
      });
    }
    this.pendingTextIds.clear();
    return outputs;
  }

  private handleToolUpdate(record: Record<string, unknown>): StreamItem | null {
    const id = readString(record.toolCallId);
    if (!id) return null;
    const existing = this.tools.get(id);
    const input = readObject(record.rawInput) ?? readObject(record.args) ?? existing?.input ?? {};
    const tool: ToolState = {
      id,
      name: readString(record.name) ?? existing?.name ?? "tool",
      title: readString(record.title) ?? existing?.title ?? "",
      kind: readString(record.kind) ?? existing?.kind ?? "other",
      input,
      isDaemon: input.IsDaemon === true || input.isDaemon === true || existing?.isDaemon === true,
      started: existing?.started ?? false,
      finished: existing?.finished ?? false
    };
    this.tools.set(id, tool);
    if (isSilentAgyTool(tool)) return null;

    const rawStatus = readString(record.status) ?? "in_progress";
    const isTerminal = rawStatus === "completed" || rawStatus === "failed" || rawStatus === "error" || rawStatus === "cancelled";
    if (!isTerminal) {
      if (tool.started) return null;
      tool.started = true;
      return toolStartItem(tool, record);
    }
    if (tool.finished) return null;
    tool.started = true;
    tool.finished = true;
    const declined = this.declinedTools.has(id);
    const status = declined ? "declined" : rawStatus === "completed" ? "completed" : "failed";
    return toolCompletedItem(tool, record, status, declined);
  }
}

function toolStartItem(tool: ToolState, record: Record<string, unknown>): StreamItem {
  if (WEB_TOOL_NAMES.has(tool.name) || tool.kind === "fetch") {
    return { id: tool.id, eventType: "item.started", itemType: "web_search", query: webQuery(tool) };
  }
  if (SUBAGENT_TOOL_NAMES.has(tool.name)) {
    return subagentItem(tool, "item.started", "inProgress");
  }
  if (isAgyEditTool(tool.name, tool.kind) || hasDiffContent(record.content)) {
    return { id: tool.id, eventType: "item.started", itemType: "file_change", changes: fileChangesFromUpdate(tool, record), status: "inProgress" };
  }
  return {
    id: tool.id,
    eventType: "item.started",
    itemType: "command_execution",
    command: commandLabel(tool),
    aggregatedOutput: "",
    status: "inProgress"
  };
}

function toolCompletedItem(
  tool: ToolState,
  record: Record<string, unknown>,
  status: "completed" | "failed" | "declined",
  declined: boolean
): StreamItem {
  if (WEB_TOOL_NAMES.has(tool.name) || tool.kind === "fetch") {
    return { id: tool.id, eventType: "item.completed", itemType: "web_search", query: webQuery(tool) };
  }
  if (SUBAGENT_TOOL_NAMES.has(tool.name)) {
    return subagentItem(tool, "item.completed", status, extractToolOutput(record));
  }
  if (isAgyEditTool(tool.name, tool.kind) || hasDiffContent(record.content)) {
    return { id: tool.id, eventType: "item.completed", itemType: "file_change", changes: fileChangesFromUpdate(tool, record), status };
  }

  const rawText = extractToolOutput(record);
  const isExec = tool.kind === "execute" || EXEC_TOOL_NAMES.has(tool.name);
  const limit = tool.kind === "read" || READ_TOOL_NAMES.has(tool.name) ? READ_OUTPUT_LIMIT
    : tool.kind === "search" || SEARCH_TOOL_NAMES.has(tool.name) ? SEARCH_OUTPUT_LIMIT
    : isExec ? undefined
    : GENERIC_OUTPUT_LIMIT;
  const bounded = limit === undefined ? rawText : clip(rawText, limit);
  const output = truncateCommandOutput(bounded);
  const rawOutputObj = readObject(record.rawOutput);
  const exitCode = readNumber(rawOutputObj?.exit_code ?? rawOutputObj?.exitCode);
  return {
    id: tool.id,
    eventType: "item.completed",
    itemType: "command_execution",
    command: commandLabel(tool),
    aggregatedOutput: output.text,
    ...(output.truncated ? { outputTruncated: true, omittedOutputChars: output.omittedChars } : {}),
    ...(isExec && !declined ? { exitCode: exitCode ?? (status === "failed" ? 1 : 0) } : {}),
    status
  };
}

function subagentItem(tool: ToolState, eventType: StreamItem["eventType"], status: string, output?: string): StreamItem {
  const label = readString(tool.input.Role) ?? readString(tool.input.description) ?? (tool.title || undefined);
  const agentStatus = status === "inProgress" ? "running" : status;
  return {
    id: tool.id,
    eventType,
    itemType: "subagent",
    tool: "spawn_agent",
    status,
    ...(label ? { label } : {}),
    receiverThreadIds: [],
    ...(readString(tool.input.Prompt) ?? readString(tool.input.prompt) ? { prompt: (readString(tool.input.Prompt) ?? readString(tool.input.prompt))! } : {}),
    ...(readString(tool.input.Model) ?? readString(tool.input.model) ? { model: (readString(tool.input.Model) ?? readString(tool.input.model))! } : {}),
    agents: [{
      id: tool.id,
      name: readString(tool.input.TypeName) ?? readString(tool.input.name) ?? tool.name,
      status: agentStatus,
      ...(output?.trim() ? { message: clip(output.trim(), 4000) } : {})
    }]
  };
}

function fileChangesFromUpdate(tool: ToolState, record: Record<string, unknown>): FileChange[] {
  const content = Array.isArray(record.content) ? record.content : [];
  const diffs: FileChange[] = [];
  for (const item of content) {
    const obj = readObject(item);
    if (readString(obj?.type) !== "diff") continue;
    const path = readString(obj?.path) ?? filePathFromInput(tool.input) ?? "";
    const oldText = readString(obj?.oldText);
    const newText = readString(obj?.newText) ?? "";
    diffs.push({
      path,
      kind: oldText === null ? "add" : "update",
      ...(oldText !== null ? { before: oldText } : {}),
      after: newText
    });
  }
  if (diffs.length) return diffs;

  const path = filePathFromInput(tool.input) ?? extractLocationPath(record.locations) ?? "";
  if (tool.name === "delete_file" || tool.kind === "delete") {
    return [{ path, kind: "delete" }];
  }
  if (tool.name === "write_file" || tool.name === "write_to_file") {
    const contentText = readString(tool.input.Content ?? tool.input.CodeContent ?? tool.input.content) ?? "";
    return [{ path, kind: tool.input.Overwrite === true ? "update" : "add", after: contentText }];
  }
  const before = readString(tool.input.Target ?? tool.input.TargetContent ?? tool.input.old_string);
  const after = readString(tool.input.Replacement ?? tool.input.ReplacementContent ?? tool.input.new_string);
  return [{
    path,
    kind: "update",
    ...(before !== null ? { before } : {}),
    ...(after !== null ? { after } : {})
  }];
}

function hasDiffContent(content: unknown) {
  return Array.isArray(content) && content.some(item => readString(readObject(item)?.type) === "diff");
}

function extractLocationPath(locations: unknown): string | null {
  if (!Array.isArray(locations)) return null;
  for (const loc of locations) {
    const path = readString(readObject(loc)?.path);
    if (path) return path;
  }
  return null;
}

export function extractAgyCommandLine(toolCall: Record<string, unknown>): string {
  const input = readObject(toolCall.rawInput) ?? readObject(toolCall.args) ?? {};
  return readString(input.CommandLine)
    ?? readString(input.command)
    ?? readString(input.cmd)
    ?? readString(toolCall.title)
    ?? "";
}

export function extractAgyFilePath(toolCall: Record<string, unknown>): string {
  const input = readObject(toolCall.rawInput) ?? readObject(toolCall.args) ?? {};
  return filePathFromInput(input) ?? extractLocationPath(toolCall.locations) ?? readString(toolCall.title) ?? "";
}

export function summarizeAgyToolForApproval(toolCall: Record<string, unknown>): string {
  const name = readString(toolCall.name) ?? "tool";
  const title = readString(toolCall.title) ?? "";
  const input = readObject(toolCall.rawInput) ?? readObject(toolCall.args) ?? {};
  const cmd = readString(input.CommandLine) ?? readString(input.command);
  if (cmd) return cmd;
  if (title) return title;
  const serialized = JSON.stringify(input);
  return serialized === "{}" ? name : `${name} ${clip(serialized, 400)}`;
}

function commandLabel(tool: ToolState): string {
  const { name, title, input } = tool;
  if (tool.kind === "execute" || EXEC_TOOL_NAMES.has(name)) {
    return readString(input.CommandLine) ?? readString(input.command) ?? (title || name);
  }
  const path = filePathFromInput(input);
  if (READ_TOOL_NAMES.has(name) || tool.kind === "read") {
    return path ? `Read ${path}` : title || name;
  }
  if (SEARCH_TOOL_NAMES.has(name) || tool.kind === "search") {
    const pattern = readString(input.Query ?? input.Pattern ?? input.pattern ?? input.query);
    if (pattern) return `${name} ${pattern}${path ? ` in ${path}` : ""}`;
  }
  if (title) return title;
  const serialized = JSON.stringify(input);
  return serialized === "{}" ? name : `${name} ${clip(serialized, 200)}`;
}

function webQuery(tool: ToolState): string {
  return readString(tool.input.query)
    ?? readString(tool.input.Query)
    ?? readString(tool.input.Url)
    ?? readString(tool.input.url)
    ?? tool.title
    ?? "";
}

function filePathFromInput(input: Record<string, unknown>): string | null {
  return readString(input.Path)
    ?? readString(input.TargetFile)
    ?? readString(input.AbsolutePath)
    ?? readString(input.SearchPath)
    ?? readString(input.SearchDirectory)
    ?? readString(input.file_path)
    ?? readString(input.path);
}

function extractChunkText(content: unknown): string {
  const obj = readObject(content);
  if (readString(obj?.type) === "text") return readString(obj?.text) ?? "";
  return typeof content === "string" ? content : "";
}

function extractToolOutput(record: Record<string, unknown>): string {
  const parts: string[] = [];
  if (Array.isArray(record.content)) {
    for (const item of record.content) {
      const obj = readObject(item);
      if (!obj) continue;
      if (readString(obj.type) === "content") {
        const inner = readObject(obj.content);
        const text = readString(inner?.text);
        if (text) parts.push(text);
      } else if (readString(obj.type) === "text") {
        const text = readString(obj.text);
        if (text) parts.push(text);
      }
    }
  }
  if (parts.length) return parts.join("\n");
  const rawOutput = record.rawOutput;
  if (typeof rawOutput === "string") return rawOutput;
  const obj = readObject(rawOutput);
  if (obj) {
    return readString(obj.output) ?? readString(obj.stdout) ?? readString(obj.result) ?? readString(obj.error) ?? "";
  }
  return "";
}

function clip(text: string, limit: number) {
  if (limit <= 0) return "";
  return text.length > limit ? `${text.slice(0, limit)}\n… [${text.length - limit} chars omitted]` : text;
}

function readObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
