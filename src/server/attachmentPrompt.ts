import { closeSync, openSync, readSync } from "node:fs";
import type { SavedAttachment } from "./attachmentUploads";

export function buildAttachmentPrompt(message: string, attachments: SavedAttachment[], includeBrowserBridgeGuidance = true) {
  const textBlocks = attachments
    .filter((attachment) => !isImageAttachment(attachment) && isTextLikeAttachment(attachment))
    .map((attachment) => {
      const content = readAttachmentText(attachment);
      return `<attached_file name="${escapePromptAttribute(attachment.name)}" mime="${escapePromptAttribute(attachment.mimeType)}">\n${content}\n</attached_file>`;
    });

  const fileSummary = attachments
    .map((attachment) => `- ${attachment.name} (${attachment.mimeType}, ${attachment.size} bytes, ${attachment.path})`)
    .join("\n");

  const browserContextGuidance = includeBrowserBridgeGuidance && hasBrowserBridgeContextAttachment(attachments)
    ? "\n\n[Browser Bridge context]\nA Browser Bridge JSON attachment is direct context for the page the user means and may already include the exact React component and source locations, as well as its URL, selected element, selector, page values, and snapshot key. Read and use the attachment first. When it supplies source metadata or another precise code-search term, inspect that source directly before calling Browser Bridge; do not inspect the live tab merely to rediscover information already present in the attachment. Use Browser Bridge only when the request depends on current runtime state or visual appearance, when the attachment plus a focused code lookup leaves the target ambiguous, or after the change when live verification is useful. If a live call is needed, use the supplied tab ID directly."
    : "";
  const textContext = textBlocks.length > 0 ? `\n\nAttached text file contents:\n${textBlocks.join("\n\n")}` : "";
  return `${message}\n\nAttached files:\n${fileSummary}${browserContextGuidance}${textContext}`;
}

function hasBrowserBridgeContextAttachment(attachments: SavedAttachment[]) {
  return attachments.some((attachment) => {
    if (attachment.mimeType !== "application/json") return false;
    try {
      const context = JSON.parse(readAttachmentText(attachment));
      return context?.kind === "browser-bridge-context" && Number.isInteger(context.tabId);
    } catch {
      return false;
    }
  });
}

function readAttachmentText(attachment: SavedAttachment) {
  try {
    const descriptor = openSync(attachment.path, "r");
    try {
      const buffer = Buffer.alloc(320_000);
      const length = readSync(descriptor, buffer, 0, buffer.length, 0);
      return buffer.toString("utf8", 0, length).slice(0, 80_000);
    } finally {
      closeSync(descriptor);
    }
  } catch {
    return "[Could not read attachment as text]";
  }
}

export function isImageAttachment(attachment: SavedAttachment) {
  return attachment.mimeType.startsWith("image/");
}

function isTextLikeAttachment(attachment: SavedAttachment) {
  return (
    attachment.mimeType.startsWith("text/") ||
    attachment.mimeType === "application/json" ||
    attachment.mimeType === "application/javascript" ||
    attachment.mimeType === "application/typescript" ||
    attachment.name.endsWith(".md") ||
    attachment.name.endsWith(".csv") ||
    attachment.name.endsWith(".tsv") ||
    attachment.name.endsWith(".txt") ||
    attachment.name.endsWith(".json")
  );
}

function escapePromptAttribute(value: string) {
  return value.replace(/[<>"&]/g, (char) => {
    if (char === "<") return "&lt;";
    if (char === ">") return "&gt;";
    if (char === "\"") return "&quot;";
    return "&amp;";
  });
}
