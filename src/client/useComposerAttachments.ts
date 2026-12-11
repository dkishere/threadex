import { useCallback, useRef, useState } from "react";
import type { MessageAttachment } from "./appTypes";

type UseComposerAttachmentsOptions = {
  scopeKey: string;
  readFile: (file: File) => Promise<MessageAttachment>;
  formatError?: (file: File, error: unknown) => string;
  errorSeparator?: string;
  blockConcurrentReads?: boolean;
};

/**
 * Shared attachment draft state for composers. Keeps drafts, errors and in-flight
 * reads isolated per scopeKey so switching chats/sessions never leaks attachments.
 */
export function useComposerAttachments({
  scopeKey,
  readFile,
  formatError,
  errorSeparator = "; ",
  blockConcurrentReads = false
}: UseComposerAttachmentsOptions) {
  const [drafts, setDrafts] = useState<Record<string, MessageAttachment[]>>({});
  const [loading, setLoading] = useState<Record<string, number>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const generations = useRef<Record<string, number>>({});
  const activeReads = useRef<Record<string, number>>({});

  const clearScope = useCallback((targetKey: string) => {
    generations.current[targetKey] = (generations.current[targetKey] ?? 0) + 1;
    activeReads.current[targetKey] = 0;
    setDrafts((current) => (current[targetKey]?.length ? { ...current, [targetKey]: [] } : current));
    setErrors((current) => (current[targetKey] ? { ...current, [targetKey]: "" } : current));
    setLoading((current) => (current[targetKey] ? { ...current, [targetKey]: 0 } : current));
  }, []);

  const clear = useCallback(() => {
    clearScope(scopeKey);
  }, [clearScope, scopeKey]);

  const add = useCallback(async (files: FileList | readonly File[] | null) => {
    const selected = files ? Array.from(files) : [];
    const key = scopeKey;
    if (!selected.length) return;
    if (blockConcurrentReads && (activeReads.current[key] ?? 0) > 0) return;

    const generation = generations.current[key] ?? 0;
    activeReads.current[key] = (activeReads.current[key] ?? 0) + 1;
    setErrors((current) => ({ ...current, [key]: "" }));
    setLoading((current) => ({ ...current, [key]: (current[key] ?? 0) + 1 }));
    try {
      const results = await Promise.allSettled(selected.map(async (file) => {
        try {
          return await readFile(file);
        } catch (error) {
          if (formatError) {
            throw new Error(formatError(file, error));
          }
          throw error;
        }
      }));
      if ((generations.current[key] ?? 0) !== generation) return;
      const attachments = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
      const failures = results.flatMap((result) =>
        result.status === "rejected"
          ? [String(result.reason instanceof Error ? result.reason.message : result.reason)]
          : []
      );
      setDrafts((current) => ({ ...current, [key]: [...(current[key] ?? []), ...attachments] }));
      setErrors((current) => ({ ...current, [key]: failures.join(errorSeparator) }));
    } finally {
      if ((generations.current[key] ?? 0) === generation) {
        activeReads.current[key] = Math.max(0, (activeReads.current[key] ?? 1) - 1);
        setLoading((current) => ({ ...current, [key]: Math.max(0, (current[key] ?? 1) - 1) }));
      }
    }
  }, [blockConcurrentReads, errorSeparator, formatError, readFile, scopeKey]);

  const remove = useCallback((id: string) => {
    setDrafts((current) => ({
      ...current,
      [scopeKey]: (current[scopeKey] ?? []).filter((file) => file.id !== id)
    }));
  }, [scopeKey]);

  const isReadingNow = useCallback(() => (activeReads.current[scopeKey] ?? 0) > 0, [scopeKey]);

  return {
    attachments: drafts[scopeKey] ?? [],
    reading: Boolean(loading[scopeKey]),
    error: errors[scopeKey] ?? "",
    add,
    remove,
    clear,
    clearScope,
    isReadingNow
  };
}
