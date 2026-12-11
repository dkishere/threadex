import { readAttachment } from "./attachments";
import { useComposerAttachments } from "./useComposerAttachments";

/** Keep uploads with their original dialog even when selection changes mid-read. */
export function useActorAttachments(dialogId: string) {
  return useComposerAttachments({
    scopeKey: dialogId,
    readFile: readAttachment
  });
}
