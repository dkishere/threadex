import type { ClipboardEvent } from "react";
import { nextPastedTextFileName, shouldCompactPastedText } from "./attachments";
import { browserBridgeContextAttachmentName, parseBrowserBridgeContext, type BrowserBridgeContext } from "./browserBridgeContext";
import { parseTurnIssueContext, turnIssueContextAttachmentName } from "./turnIssueCopy";

type TurnIssueContext = NonNullable<ReturnType<typeof parseTurnIssueContext>>;

export type PasteData = Pick<DataTransfer, "files" | "items" | "getData">;

export type ClassifiedComposerPaste =
  | { kind: "files"; files: File[] }
  | { kind: "browser-bridge-context"; context: BrowserBridgeContext }
  | { kind: "turn-issue-context"; context: TurnIssueContext }
  | { kind: "pasted-text"; text: string };

type ClassifyComposerPasteOptions = {
  imagesOnly?: boolean;
  parseBrowserBridgeContext?: (value: string) => BrowserBridgeContext | null;
  parseTurnIssueContext?: (value: string) => TurnIssueContext | null;
  shouldCompactPastedText?: (value: string) => boolean;
};

export function createBrowserBridgeContextFile(context: BrowserBridgeContext): File {
  return new File(
    [JSON.stringify(context, null, 2)],
    browserBridgeContextAttachmentName(context),
    { type: "application/json" }
  );
}

export function createTurnIssueContextFile(context: TurnIssueContext): File {
  return new File(
    [JSON.stringify(context, null, 2)],
    turnIssueContextAttachmentName(context),
    { type: "application/json" }
  );
}

/**
 * Shared paste classification for every attachment-capable composer: pasted
 * images/files, Browser Bridge context, Threadex issue context, and long text.
 * Returns null when the paste should fall through to normal editor text.
 */
export function classifyComposerPaste(
  data: PasteData,
  options: ClassifyComposerPasteOptions = {}
): ClassifiedComposerPaste | null {
  const clipboardFiles = Array.from(data.files);
  const itemFiles = clipboardFiles.length === 0
    ? Array.from(data.items ?? [])
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null)
    : [];
  const allFiles = [...clipboardFiles, ...itemFiles];
  const files = options.imagesOnly ? allFiles.filter((file) => file.type.startsWith("image/")) : allFiles;
  if (files.length > 0) {
    return { kind: "files", files };
  }

  const text = data.getData("text/plain");
  const parseBrowserContext = options.parseBrowserBridgeContext ?? parseBrowserBridgeContext;
  const browserContext = parseBrowserContext(text);
  if (browserContext) {
    return { kind: "browser-bridge-context", context: browserContext };
  }

  const parseIssueContext = options.parseTurnIssueContext ?? parseTurnIssueContext;
  const issueContext = parseIssueContext(text);
  if (issueContext) {
    return { kind: "turn-issue-context", context: issueContext };
  }

  const shouldCompact = options.shouldCompactPastedText ?? shouldCompactPastedText;
  if (shouldCompact(text)) {
    return { kind: "pasted-text", text };
  }

  return null;
}

/**
 * Shared paste-to-files conversion for composers that attach pasted files,
 * Browser Bridge context, Threadex issue context, and long text via one add handler.
 */
export function attachmentFilesFromPaste(data: PasteData, existingNames: readonly string[] = []): File[] | null {
  const classified = classifyComposerPaste(data);
  if (!classified) return null;
  if (classified.kind === "files") return classified.files;
  if (classified.kind === "browser-bridge-context") return [createBrowserBridgeContextFile(classified.context)];
  if (classified.kind === "turn-issue-context") return [createTurnIssueContextFile(classified.context)];
  const name = nextPastedTextFileName(existingNames.map((existingName) => ({
    id: existingName,
    name: existingName,
    type: "text/plain",
    size: 0
  })));
  return [new File([classified.text], name, { type: "text/plain" })];
}

export function handleComposerAttachmentPaste(
  event: Pick<ClipboardEvent, "clipboardData" | "preventDefault">,
  options: {
    existingNames: readonly string[];
    disabled?: boolean;
    onFiles: (files: File[]) => void | Promise<void>;
  }
): boolean {
  const pasted = attachmentFilesFromPaste(event.clipboardData, options.existingNames);
  if (!pasted) return false;
  event.preventDefault();
  if (!options.disabled) {
    void options.onFiles(pasted);
  }
  return true;
}
