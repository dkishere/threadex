import type { MessageAttachment } from "./appTypes";
import { AttachmentList, extractInlineContextAttachments } from "./attachments";
import { MarkdownContent } from "./MarkdownContent";
import { parseResponseAnnotations } from "./responseAnnotations";
import { ResponseAnnotationList } from "./ResponseAnnotationList";

type UserPromptContentProps = {
  text: string;
  attachments?: MessageAttachment[];
  idPrefix?: string;
  emptyFallback?: string;
  attachmentPosition?: "before" | "after";
};

/**
 * Shared user-prompt renderer for chat dialogs: extracts response annotations
 * and any inline Browser Bridge / Threadex issue context JSON blocks so they
 * render via AttachmentList instead of raw JSON text.
 */
export function UserPromptContent({
  text,
  attachments,
  idPrefix = "prompt",
  emptyFallback,
  attachmentPosition = "before"
}: UserPromptContentProps) {
  const annotations = parseResponseAnnotations(text);
  const requestText = annotations ? annotations.request : text;
  const extracted = extractInlineContextAttachments(requestText, idPrefix);
  const visibleText = extracted.text || emptyFallback || "";
  const allAttachments = extracted.attachments.length
    ? [...extracted.attachments, ...(attachments ?? [])]
    : (attachments ?? []);

  return (
    <>
      {attachmentPosition === "before" && allAttachments.length > 0 && <AttachmentList attachments={allAttachments} />}
      {annotations && <ResponseAnnotationList annotations={annotations.annotations} />}
      {visibleText && <MarkdownContent>{visibleText}</MarkdownContent>}
      {attachmentPosition === "after" && allAttachments.length > 0 && <AttachmentList attachments={allAttachments} />}
    </>
  );
}
