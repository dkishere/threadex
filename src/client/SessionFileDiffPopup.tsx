import { Copy, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MonacoDiffEditor } from "./MonacoDiffEditor";
import { MarkdownContent } from "./MarkdownContent";
import { isMarkdownFilePath } from "./markdownUrls";

export type SessionFileDiffSource = {
  path: string;
  kind: string;
};

type SessionFileDiffChange = SessionFileDiffSource & {
  before?: string;
  after?: string;
  beforeText?: string;
  afterText?: string;
  beforeContent?: string;
  afterContent?: string;
  oldContent?: string;
  newContent?: string;
  previousContent?: string;
  currentContent?: string;
  original?: string;
  updated?: string;
  diff?: string;
  patch?: string;
  unifiedDiff?: string;
};

type SessionFileDiffPayload = { change?: SessionFileDiffChange };

function firstText(change: SessionFileDiffChange, keys: Array<keyof SessionFileDiffChange>) {
  for (const key of keys) {
    const value = change[key];
    if (typeof value === "string") return value;
  }
  return undefined;
}

function diffTextPair(value: string) {
  const before: string[] = [];
  const after: string[] = [];
  let hasContent = false;
  for (const line of value.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("@@") || line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("---") || line.startsWith("+++") || line.startsWith("*** ") || line === "\\ No newline at end of file") continue;
    if (line.startsWith("-")) {
      before.push(line.slice(1));
      hasContent = true;
    } else if (line.startsWith("+")) {
      after.push(line.slice(1));
      hasContent = true;
    } else if (line.startsWith(" ")) {
      const text = line.slice(1);
      before.push(text);
      after.push(text);
      hasContent = true;
    }
  }
  return hasContent ? { before: before.join("\n"), after: after.join("\n") } : null;
}

function buildDiffTextPair(change: SessionFileDiffChange) {
  const before = firstText(change, ["before", "beforeText", "beforeContent", "oldContent", "previousContent", "original"]);
  const after = firstText(change, ["after", "afterText", "afterContent", "newContent", "currentContent", "updated"]);
  if (before !== undefined || after !== undefined) return { before: before ?? "", after: after ?? "" };
  const patch = firstText(change, ["diff", "patch", "unifiedDiff"]);
  return patch ? diffTextPair(patch) : null;
}

function fileChangeLabel(kind: string) {
  if (kind === "add") return "Added";
  if (kind === "delete") return "Deleted";
  if (kind === "move") return "Moved";
  return "Edited";
}

function fileName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

export function SessionFileDiffPopup({
  sessionId,
  file,
  onClose
}: {
  sessionId: string;
  file: SessionFileDiffSource;
  onClose: () => void;
}) {
  const [change, setChange] = useState<SessionFileDiffChange>(file);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [markdownView, setMarkdownView] = useState<"code" | "rendered">("code");
  const textPair = useMemo(() => buildDiffTextPair(change), [change]);

  useEffect(() => setMarkdownView("code"), [file.path, sessionId]);

  useEffect(() => {
    const controller = new AbortController();
    setChange(file);
    setStatus("loading");
    void fetch(`/api/sessions/${encodeURIComponent(sessionId)}/file-change?path=${encodeURIComponent(file.path)}`, { signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => null) as SessionFileDiffPayload | null;
        if (!response.ok || !payload?.change || typeof payload.change.path !== "string") throw new Error("Could not load file diff.");
        return payload.change;
      })
      .then((nextChange) => {
        if (controller.signal.aborted) return;
        setChange(nextChange);
        setStatus("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("error");
      });
    return () => controller.abort();
  }, [file, sessionId]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div className="file-diff-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="file-diff-popup" role="dialog" aria-modal="true" aria-label={`Diff for ${fileName(change.path)}`} onMouseDown={(event) => event.stopPropagation()}>
        <header className="file-diff-header">
          <div className="file-diff-title">
            <span className="file-change-badge" data-operation={change.kind === "add" || change.kind === "delete" ? change.kind : "update"}>{fileChangeLabel(change.kind)}</span>
            <div>
              <strong>{fileName(change.path)}</strong>
              <div className="file-diff-path-row">
                <button
                  className="file-diff-copy-path"
                  type="button"
                  title={copiedPath === change.path ? "Copied path" : "Copy path"}
                  aria-label={copiedPath === change.path ? "Copied path" : "Copy path"}
                  onClick={async () => {
                    if (!navigator.clipboard) return;
                    try {
                      await navigator.clipboard.writeText(change.path);
                      setCopiedPath(change.path);
                    } catch {
                      setCopiedPath(null);
                    }
                  }}
                >
                  <Copy aria-hidden="true" />
                </button>
                <code>{change.path}</code>
              </div>
            </div>
          </div>
          <div className="file-diff-actions">
          {isMarkdownFilePath(change.path) && status === "ready" && textPair && (
            <div className="file-diff-view-toggle" role="group" aria-label="Markdown view">
              <button type="button" aria-pressed={markdownView === "code"} onClick={() => setMarkdownView("code")}>Code</button>
              <button type="button" aria-pressed={markdownView === "rendered"} onClick={() => setMarkdownView("rendered")}>Rendered</button>
            </div>
          )}
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close diff">
            <X aria-hidden="true" />
          </button>
          </div>
        </header>
        {status === "loading" ? (
          <div className="file-diff-state">Loading diff…</div>
        ) : status === "error" ? (
          <div className="file-diff-state">Could not load this file’s diff.</div>
        ) : textPair ? (
          isMarkdownFilePath(change.path) && markdownView === "rendered" ? (
            <div className="file-diff-rendered-columns">
              <section aria-label="Before"><strong>Before</strong><MarkdownContent sourcePath={change.path}>{textPair.before}</MarkdownContent></section>
              <section aria-label="After"><strong>After</strong><MarkdownContent sourcePath={change.path}>{textPair.after}</MarkdownContent></section>
            </div>
          ) : <MonacoDiffEditor before={textPair.before} after={textPair.after} filePath={change.path} />
        ) : (
          <div className="file-diff-state">No comparable text was recorded for this file change.</div>
        )}
      </section>
    </div>
  );
}
