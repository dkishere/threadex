import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { isPathInsideOrEqual, safeFileName, saveUploadedAttachments, type SavedAttachment, type UploadedAttachment } from "./attachmentUploads";
import type { DiscussionJob, DiscussionJobs } from "./discussionJobs";
import { readJobJson } from "./discussionJobs";

export class SideChatAttachmentError extends Error {}

export function sideChatStagedAttachmentPath(sessionId: string, id: string, name: string) {
  return `${createHash("sha256").update(sessionId).digest("hex")}/${id}/01-${safeFileName(name)}`;
}

export const isSideChatUploadId = (id: string) => /^[a-f0-9-]{36}$/.test(id);

export function saveSideChatAttachments(stagingRoot: string, jobDirectory: string, sessionId: string, attachments: UploadedAttachment[]) {
  try {
    for (const attachment of attachments) {
      if (!attachment || typeof attachment !== "object") throw new Error("Invalid attachment.");
      if (attachment.path !== undefined) {
        // Only accept a staged upload issued to this session, never a saved file from another message.
        const { id, name, path } = attachment;
        if (typeof id !== "string" || !isSideChatUploadId(id) || typeof name !== "string"
          || path !== sideChatStagedAttachmentPath(sessionId, id, name)) {
          throw new Error("This upload does not belong to the current Side Chat.");
        }
      }
    }
    return saveUploadedAttachments(stagingRoot, "attachments", attachments, { preserveSource: true, destinationRoot: jobDirectory });
  } catch (error) {
    throw new SideChatAttachmentError(error instanceof Error ? error.message : "Could not save Side Chat attachments.");
  }
}

export function sideChatJobAttachments(jobs: DiscussionJobs, job: DiscussionJob): SavedAttachment[] {
  const sourceJobId = job.payload.attachmentSourceJobId ?? job.id;
  const sourceDirectory = jobs.path(job.sessionId, sourceJobId);
  const source = sourceJobId === job.id ? job : readJobJson<DiscussionJob>(resolve(sourceDirectory, "job.json"));
  if (source?.kind !== "side-chat" || source.sessionId !== job.sessionId) return [];
  const attachments = source.payload.attachments as SavedAttachment[] | undefined;
  return attachments?.filter(attachment => isPathInsideOrEqual(attachment.path, resolve(sourceDirectory, "attachments"))) ?? [];
}

export function sideChatAttachmentMetadata(jobs: DiscussionJobs, job: DiscussionJob) {
  return sideChatJobAttachments(jobs, job).map(({ id, name, mimeType, size }, index) => ({
    id, name, type: mimeType, size,
    fileUrl: `/api/sessions/${encodeURIComponent(job.sessionId)}/side-chats/${encodeURIComponent(job.id)}/attachments/${index}`
  }));
}
