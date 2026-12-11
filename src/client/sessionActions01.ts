// @ts-nocheck
import { sessionSnapshotUrl } from "./workspaceManagerHistory";
import { DEFAULT_MODEL } from "../modelCatalog";
import { savePendingSubmission, removePendingSubmission, beginSubmission, finishSubmission, isSubmissionSending, markSubmissionCheckingDelivery, readPendingSubmissions, recordSubmissionError } from "./pendingSubmissions";

function preserveSubmission(ctx, entry) {
    try {
        savePendingSubmission({ createdAt: new Date().toISOString(), ...entry });
        return true;
    } catch {
        ctx.setStatus("Prompt not sent: unable to save locally. Free browser storage and try again.");
        return false;
    }
}
export function currentClientLayout() {
    return window.matchMedia("(width < 768px)").matches ? "mobile"
        : window.matchMedia("(width < 1080px)").matches ? "tablet" : "desktop";
}

export function showToast(ctx, message, durationMs = 1800) {
    const { setToastMessage, toastTimerRef } = ctx;
        setToastMessage(message);
        if (toastTimerRef.current !== null) {
            window.clearTimeout(toastTimerRef.current);
        }
        toastTimerRef.current = window.setTimeout(() => {
            setToastMessage(null);
            toastTimerRef.current = null;
        }, durationMs);
    
}

export function toggleTodoPlanMode(ctx, ) {
    const { composerTodoPlanModeAvailable, forcePlanNextPrompt, setComposerForcePlanNextPrompt, setStatus, todoPlanClarificationPending } = ctx;
        if (!composerTodoPlanModeAvailable) {
            return;
        }
        const next = !forcePlanNextPrompt;
        setComposerForcePlanNextPrompt(next);
        const message = next ? "Outcome tracking on" : "Outcome tracking off";
        setStatus(message);
    
}

export async function copySessionReference(ctx, workspaceId, id) {
    const { buildCodexReference, showToast } = ctx;
        const reference = buildCodexReference(workspaceId, id);
        if (!navigator.clipboard) {
            showToast("Clipboard is unavailable");
            return;
        }
        try {
            await navigator.clipboard.writeText(reference);
            showToast(`Copied ${reference}`);
        }
        catch {
            showToast("Unable to copy session ID");
        }
    
}

export async function copyThreadexSessionUrl(ctx, workspaceId, id) {
    const { buildCodexReference, showToast } = ctx;
    const reference = buildCodexReference(workspaceId, id);
    if (!navigator.clipboard) {
        showToast("Clipboard is unavailable");
        return;
    }
    try {
        await navigator.clipboard.writeText(reference);
        showToast("Threadex URL copied");
    }
    catch {
        showToast("Could not copy Threadex URL");
    }
}

export function selectedSessionReferences(records, buildCodexReference) {
    return records
        .map((record) => buildCodexReference(record.workspaceId, record.id))
        .join("\n");
}

export function currentWorkspaceId(activeWorkspaceIdRef, activeWorkspace) {
    return activeWorkspaceIdRef?.current ?? activeWorkspace?.id ?? null;
}

export function resetEscStopPrompt(ctx, ) {
    const { escStopArmedRef, escStopTimerRef } = ctx;
        escStopArmedRef.current = false;
        if (escStopTimerRef.current !== null) {
            window.clearTimeout(escStopTimerRef.current);
            escStopTimerRef.current = null;
        }
    
}

export function markBackendConnection(ctx, state) {
    const { backendConnectionRef, setBackendConnection } = ctx;
        backendConnectionRef.current = state;
        setBackendConnection(state);
    
}

export function noteBackendDisconnect(ctx, ) {
    const { backendConnectionRef, markBackendConnection, setStatus } = ctx;
        if (backendConnectionRef.current !== "reconnecting") {
            markBackendConnection("reconnecting");
            setStatus("Backend offline; reconnecting");
        }
    
}

export function noteBackendRequestSucceeded(ctx, ) {
    const { backendConnectionRef, markBackendConnection } = ctx;
        if (backendConnectionRef.current !== "online") {
            markBackendConnection("online");
        }
    
}

export async function restoreBackendConnection(ctx, ) {
    const { backendRestoreInFlightRef, findReconnectTarget, loadContext, reconnectRunner, setStatus, streamTargetsRef, viewKeyRef } = ctx;
        if (backendRestoreInFlightRef.current) {
            return;
        }
        backendRestoreInFlightRef.current = true;
        try {
            setStatus("Backend reconnected");
            await loadContext();
            const target = findReconnectTarget();
            if (target) {
                // The original /api/chat stream can still be alive when an
                // unrelated backend request briefly reports a disconnect.
                // Do not attach a second reader to the same runner log; both
                // readers would append every item to the visible turn.
                if (streamTargetsRef.current[target.turnId]) {
                    return;
                }
                setStatus("Reconnecting to prompt runner");
                void reconnectRunner(target.turnId, target.assistantMessageId, target.sessionId, viewKeyRef.current);
            }
        }
        finally {
            backendRestoreInFlightRef.current = false;
        }
    
}

export function findReconnectTarget(ctx, ) {
    const { activeTurnIdRef, findAssistantMessageId, latestMessagesRef, sessionIdRef } = ctx;
        const messages = latestMessagesRef.current;
        const activeReconnectTurnId = activeTurnIdRef.current ??
            [...messages].reverse().find((message) => message.role === "assistant" && message.turnStatus === "running" && message.turnId)
                ?.turnId;
        if (!activeReconnectTurnId) {
            return null;
        }
        return {
            turnId: activeReconnectTurnId,
            assistantMessageId: findAssistantMessageId(messages, activeReconnectTurnId) ?? `${activeReconnectTurnId}:assistant`,
            sessionId: sessionIdRef.current
        };
    
}

export async function stopCurrentTurn(ctx, turnId) {
    const { isLikelyBackendDisconnect, loadSessions, markTurnStopped, noteBackendDisconnect, noteBackendRequestSucceeded, sessionIdRef, setStatus, setStoppingTurnIds, showToast, stoppingTurnIds } = ctx;
        if (!turnId || stoppingTurnIds.has(turnId)) {
            return;
        }
        setStoppingTurnIds((current) => new Set([...current, turnId]));
        setStatus("Stopping agent");
        try {
            const response = await fetch("/api/runner/stop", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    turnId,
                    sessionId: sessionIdRef.current ?? undefined
                })
            });
            const payload = (await response.json().catch(() => null));
            if (!response.ok) {
                throw new Error(typeof payload?.error === "string" ? payload.error : `API returned ${response.status}`);
            }
            noteBackendRequestSucceeded();
            const message = typeof payload?.message === "string" ? payload.message : "Agent stopped.";
            markTurnStopped(turnId, message);
            setStatus(message);
            void loadSessions();
        }
        catch (error) {
            if (isLikelyBackendDisconnect(error)) {
                noteBackendDisconnect();
            }
            else {
                const message = error instanceof Error ? `Stop failed: ${error.message}` : "Stop failed";
                setStatus(message);
                showToast(message);
            }
        }
        finally {
            setStoppingTurnIds((current) => {
                if (!current.has(turnId)) {
                    return current;
                }
                const next = new Set(current);
                next.delete(turnId);
                return next;
            });
        }
    
}

export function hasSelectedTextWithin(element: Element | null) {
    const selection = window.getSelection();
    return Boolean(element && selection?.toString().trim() &&
        element.contains(selection.anchorNode) && element.contains(selection.focusNode));
}

function responseQuoteSelectionContainer(element: Element | null) {
    if (!element || element.closest("button, input, textarea, select, [contenteditable], .actor-room-messages")) return null;

    const turnPreview = element.closest(".prompt-turn-card[data-turn-id] .prompt-turn-copy");
    if (turnPreview) return turnPreview;

    const plainText = element.closest(`
        [data-session-annotation-text],
        .message :is(.structured-comment-short, .plan-step-title, .todo-list li > span,
                     .command-label, .command-full-command code, .command-output,
                     .turn-issue-text, .turn-issue-solution)
    `);
    if (plainText) return plainText;

    const markdown = element.closest(".markdown-content");
    return markdown ? markdown.closest(".message") ?? markdown : null;
}

export function captureResponseQuoteSelection(ctx, event) {
    const { activeWorkspace, buildCodexReference, elementForSelectionNode, sessionId, setResponseQuotePopover, threadId } = ctx;
        // The document capture listener runs before the popover's mouseup handler.
        // Focusing its textarea can collapse the selection without dismissing it.
        if (event.target?.closest?.(".response-quote-popover")) return;
        // Actor conversations own their selection popup and composer draft.
        if (event.target?.closest?.(".actor-room-messages")) { setResponseQuotePopover(null); return; }
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
            setResponseQuotePopover(null);
            return;
        }
        const startElement = elementForSelectionNode(selection.anchorNode);
        const endElement = elementForSelectionNode(selection.focusNode);
        if (startElement?.closest(".response-quote-popover, .monaco-editor") || endElement?.closest(".response-quote-popover, .monaco-editor")) return;
        const selectedContent = responseQuoteSelectionContainer(startElement);
        if (!selectedContent || selectedContent !== responseQuoteSelectionContainer(endElement)) {
            setResponseQuotePopover(null);
            return;
        }
        const text = selection.toString().trim().slice(0, 4_000);
        if (!text) {
            setResponseQuotePopover(null);
            return;
        }
        const range = selection.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        const fallbackRect = range.getClientRects().item(range.getClientRects().length - 1);
        const selectionRect = rect.width || rect.height ? rect : fallbackRect;
        if (!selectionRect) {
            setResponseQuotePopover(null);
            return;
        }
        const sourceTarget = threadId ?? sessionId;
        const sourceWorkspaceId = activeWorkspace?.id;
        if (!sourceTarget || !sourceWorkspaceId) {
            setResponseQuotePopover(null);
            return;
        }
        const sourceTurn = selectedContent.closest(".message, .prompt-turn-card[data-turn-id]");
        const sourceTurnId = sourceTurn?.getAttribute("data-turn-id");
        const sourceTurnNumber = Number(sourceTurn?.getAttribute("data-turn-number"));
        setResponseQuotePopover({
            text,
            left: Math.min(window.innerWidth - Math.min(190, window.innerWidth / 2), Math.max(Math.min(190, window.innerWidth / 2), selectionRect.left + selectionRect.width / 2)),
            top: Math.max(160, selectionRect.top - 8),
            source: {
                type: "response",
                sessionUrl: buildCodexReference(sourceWorkspaceId, sourceTarget, sourceTurnId),
                ...(sourceTurnId ? { turnId: sourceTurnId } : {}),
                ...(Number.isInteger(sourceTurnNumber) && sourceTurnNumber > 0 ? { turnNumber: sourceTurnNumber } : {})
            }
        });
        event.stopPropagation();
    
}

export function askAboutResponseQuote(ctx, quote) {
    const { inputEditorRef, setComposerResponseQuote, setResponseQuotePopover } = ctx;
        setComposerResponseQuote((current) => [...(current ?? []), { text: quote.text, source: quote.source, annotation: quote.annotation?.trim() }]);
        setResponseQuotePopover(null);
        window.getSelection()?.removeAllRanges();
        window.requestAnimationFrame(() => inputEditorRef.current?.focus());
    
}

export async function submit(ctx, event, modeOverride?: string) {
    const { attachments, commitQueuedPromptEdit, composerLinkToken, composerMode, composerResponseQuote, composerSessionLinks, composerTodoPlanModeEnabled, currentSessionIsRunning, enqueuePrompt, executionMode, forkNextPrompt, formatComposerLinkMarkdown, formatResponseAnnotationsPrompt, input, queuePrompt, queuedPromptEditRef, replaceComposerLinkTokens, selectedSkills, sessionIdRef, setComposerExecutionMode, setComposerForkNextPrompt, startChatTurn, steerPrompt } = ctx;
        event?.preventDefault();
        if (isSubmissionSending(sessionIdRef.current)) return;
        if (queuedPromptEditRef?.current) {
            const editedMessage = input.trim();
            if (editedMessage) {
                commitQueuedPromptEdit(editedMessage);
            }
            return;
        }
        const inputMessage = replaceComposerLinkTokens(input, composerSessionLinks).trim();
        const linkReferences = composerSessionLinks
            .filter((link) => !input.includes(composerLinkToken(link.id)))
            .map((link) => formatComposerLinkMarkdown(link));
        const annotations = composerResponseQuote ?? [];
        const standaloneRequest = [inputMessage, ...linkReferences].filter(Boolean).join("\n");
        const plainMessage = standaloneRequest || (attachments.length > 0 ? "Review the attached file(s)." : "");
        if (!plainMessage && !annotations.length) {
            return;
        }
        const message = annotations.length
            ? formatResponseAnnotationsPrompt(annotations, plainMessage)
            : plainMessage;
        const turnSkills = selectedSkills.filter((skill) => message.includes(`$${skill.name}`));
        const forcePlan = composerTodoPlanModeEnabled;
        const submissionMode = modeOverride ?? composerMode;
        if (submissionMode === "steer") {
            if (currentSessionIsRunning) await steerPrompt(message, attachments, true, turnSkills, forcePlan);
            return;
        }
        if (ctx.roundtableEnabled) {
            await ctx.startRoundtable(message, attachments, turnSkills, forkNextPrompt && Boolean(sessionIdRef.current));
            return;
        }
        if (ctx.concurrentSourceTurnId) {
            await ctx.startConcurrent(message, attachments, turnSkills);
            return;
        }
        if (executionMode === "loop") {
            setComposerExecutionMode("default");
        }
        if (forkNextPrompt && sessionIdRef.current) {
            setComposerForkNextPrompt(false);
            if (currentSessionIsRunning) {
                await enqueuePrompt(message, "queue", executionMode, turnSkills, attachments, true, forcePlan);
            }
            else {
                await startChatTurn(message, attachments, executionMode, turnSkills, true, forcePlan);
            }
            return;
        }
        if (currentSessionIsRunning) {
            await queuePrompt(message, executionMode, turnSkills, forcePlan, ctx.chatgptHarness);
            return;
        }
        await startChatTurn(message, attachments, executionMode, turnSkills, false, forcePlan, true, undefined, undefined, ctx.chatgptHarness);
    
}

export async function startChatTurn(ctx, message, turnAttachments, turnExecutionMode, turnSkills, contextForkRequest, forcePlan, clearComposer, grillOrigin = undefined, submissionId: string | undefined = undefined) {
    const saved = submissionId ? readPendingSubmissions().find(entry => entry.id === submissionId) : undefined;
    if (saved) {
        if (saved.sessionId !== ctx.sessionIdRef.current) throw new Error("Return to the original session to retry this prompt.");
        message = saved.message;
        turnAttachments = saved.attachments;
        turnExecutionMode = saved.settings.executionMode ?? "default";
        turnSkills = saved.settings.skills ?? [];
        contextForkRequest = saved.settings.contextFork === true;
        forcePlan = saved.settings.forcePlan === true;
        grillOrigin = saved.settings.grillOrigin;
        clearComposer = false;
        const preferences = saved.settings.modelPreferences;
        ctx = { ...ctx,
            managedMode: saved.settings.managedMode === true,
            chatgptHarness: saved.settings.chatgptHarness === "freehand" ? "freehand" : undefined,
            ...(preferences ? { currentModelPreferences: () => preferences, selectedModel: preferences.selectedModel } : {}),
            ...(saved.settings.approvalPolicy ? { approvalPolicy: saved.settings.approvalPolicy } : {})
        };
    }
    const { AUTO_MODEL_VALUE, activeAccount, activeWorkspace, activeWorkspaceIdRef, approvalPolicy, clearComposerInputDraft, clearComposerSessionLinks, composerDraftSessionIdRef, currentModelPreferences, explicitNewSessionRef, handleStreamEvent, isLikelyBackendDisconnect, markTurnFinished, markTurnRunning, modelPreferencesWorkspaceIdRef, moveStoredComposerDraft, newSessionBaseSessionIdRef, newSessionProjectRef, noteBackendDisconnect, noteBackendRequestSucceeded, patchAssistantMessage, persistedModelPreferencesWorkspaceIdRef, readEventStream, reconnectRunner, registerStreamTarget, restoreKnownActiveSessionBeforeSend, resumeThreadId, scheduleLoadSessions, selectedModel, sessionAutoModel, sessionIdRef, setActiveSessionId, setActiveTurnId, setAttachments, setComposerResponseQuote, setMessages, setResponseQuotePopover, setSelectedSkills, setSessionId, setSlashTrigger, setStatus, stickToMessageBottomRef, streamTargetsRef, unregisterStreamTarget, updateNavigationUrl, useLoadBalanceInWorkspace, viewKeyRef } = ctx;
        const workspaceId = currentWorkspaceId(activeWorkspaceIdRef, activeWorkspace);
        if (isSubmissionSending(sessionIdRef.current)) return false;
        stickToMessageBottomRef.current = true;
        setStatus(contextForkRequest ? "Preparing child task handoff" : ctx.chatgptHarness === "freehand" ? "Connecting to FreeHand" : "Connecting to Codex");
        const turnId = submissionId ?? crypto.randomUUID();
        const provisionalSessionId = sessionIdRef.current ?? `tx_${crypto.randomUUID()}`;
        const submittedModelPreferences = currentModelPreferences();
        const submission = {
            id: turnId, turnId, sessionId: provisionalSessionId, workspaceId, kind: "prompt", message,
            attachments: turnAttachments,
            ...(saved ? { createdAt: saved.createdAt, lastError: saved.lastError } : {}),
            settings: { executionMode: turnExecutionMode, skills: turnSkills, contextFork: contextForkRequest,
                forcePlan, managedMode: ctx.managedMode === true, grillOrigin, modelPreferences: submittedModelPreferences, approvalPolicy,
                fastMode: submittedModelPreferences.fastMode === true, chatgptHarness: ctx.chatgptHarness }
        };
        // Even restoring the selected session can make a network request.
        // Preserve the input before the first await, then rebind it if necessary.
        if (!preserveSubmission(ctx, submission)) return false;
        beginSubmission(turnId, sessionIdRef.current);
        try {
        // Allocate the local session id before opening the stream. This keeps the
        // turn associated with a durable session even if the user switches views
        // before the runner's first SSE event arrives.
        const restoredSessionId = sessionIdRef.current ?? await restoreKnownActiveSessionBeforeSend();
        if (restoredSessionId === false) {
            return false;
        }
        const currentSessionId = restoredSessionId;
        const targetSessionId = currentSessionId ?? provisionalSessionId;
        if (targetSessionId !== provisionalSessionId &&
            !preserveSubmission(ctx, { ...submission, sessionId: targetSessionId })) return false;
        beginSubmission(turnId, targetSessionId);
        if (clearComposer) {
            clearComposerInputDraft();
            setAttachments([]);
            setComposerResponseQuote(null);
            setResponseQuotePopover(null);
            clearComposerSessionLinks();
            setSelectedSkills([]);
            setSlashTrigger(null);
        }
        if (!currentSessionId) {
            moveStoredComposerDraft(null, targetSessionId);
            composerDraftSessionIdRef.current = targetSessionId;
            modelPreferencesWorkspaceIdRef.current = workspaceId ?? null;
            persistedModelPreferencesWorkspaceIdRef.current = workspaceId ?? null;
            sessionIdRef.current = targetSessionId;
            explicitNewSessionRef.current = false;
            setSessionId(targetSessionId);
            setActiveSessionId(targetSessionId);
            // The sessionless route is only a placeholder for this first turn.
            // Replacing it prevents browser Back/Forward from landing on a stale
            // blank route and silently allocating another session on the next send.
            updateNavigationUrl({ workspaceId, sessionId: targetSessionId }, "replace");
        }
        setActiveTurnId(turnId);
        markTurnRunning(turnId);
        const displayExecutionMode = contextForkRequest ? "default" : turnExecutionMode;
        const modelPreferences = submittedModelPreferences;
        const turnModel = modelPreferences.selectedModel === AUTO_MODEL_VALUE
            ? sessionAutoModel?.model ?? DEFAULT_MODEL
            : modelPreferences.selectedModel;
        const turnReasoningEffort = modelPreferences.selectedModel === AUTO_MODEL_VALUE
            ? sessionAutoModel?.effort ?? "high"
            : modelPreferences.selectedEffort;
        const userMessage = {
            id: crypto.randomUUID(),
            role: "user",
            content: message,
            turnId,
            model: turnModel,
            reasoningEffort: turnReasoningEffort,
            autoModel: modelPreferences.selectedModel === AUTO_MODEL_VALUE,
            createdAt: new Date().toISOString(),
            attachments: turnAttachments,
            forcePlan,
            managedMode: ctx.managedMode === true,
            contextFork: contextForkRequest,
            executionMode: displayExecutionMode
        };
        const assistantMessage = {
            id: crypto.randomUUID(),
            role: "assistant",
            content: "",
            turnId,
            createdAt: new Date().toISOString(),
            pending: true,
            turnStatus: "running",
            runnerStarted: false,
            segments: []
        };
        const target = registerStreamTarget(turnId, assistantMessage.id, targetSessionId, viewKeyRef.current);
        setMessages((current) => [...current, userMessage, assistantMessage]);
        try {
            const selectedModel = modelPreferences.selectedModel;
            const selectedEffort = modelPreferences.selectedEffort;
            const response = await fetch("/api/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    message,
                    clientLayout: currentClientLayout(),
                    managedMode: ctx.managedMode === true,
                    chatgptHarness: ctx.chatgptHarness,
                    turnId,
                    grillOrigin,
                    model: selectedModel === AUTO_MODEL_VALUE ? DEFAULT_MODEL : selectedModel,
                    modelReasoningEffort: selectedModel === AUTO_MODEL_VALUE ? "high" : selectedEffort,
                    fastMode: modelPreferences.fastMode === true,
                    modelPreferences,
                    approvalPolicy,
                    autoModel: selectedModel === AUTO_MODEL_VALUE,
                    executionMode: turnExecutionMode,
                    skills: turnSkills.map(({ name, path }) => ({ name, path })),
                    attachments: turnAttachments,
                    forcePlan,
                    workspaceId: workspaceId ?? undefined,
                    accountId: useLoadBalanceInWorkspace ? undefined : activeAccount?.id ?? null,
                    loadBalanceInWorkspace: useLoadBalanceInWorkspace,
                    sessionId: targetSessionId,
                    baseSessionId: newSessionBaseSessionIdRef.current ?? undefined,
                    newSessionProjectId: currentSessionId ? undefined : newSessionProjectRef.current?.id ?? undefined,
                    contextFork: contextForkRequest,
                    // A new local session must never inherit the previous thread. Use
                    // the ref because New thread clears it synchronously while the
                    // React state update may still be pending.
                    resumeThreadId: currentSessionId ? resumeThreadId.trim() || undefined : undefined
                })
            });
            if (!response.ok) {
                const payload = await response.json().catch(() => null);
                throw new Error(payload?.error || `API returned ${response.status}`);
            }
            if (!response.body) throw new Error("The chat response was empty.");
            noteBackendRequestSucceeded();
            scheduleLoadSessions();
            await readEventStream(response.body, (streamEvent) => {
                if (streamEvent.type === "error") recordSubmissionError(turnId, streamEvent.data?.message ?? "Request failed before delivery was confirmed.");
                handleStreamEvent(streamEvent, target);
            });
        }
        catch (error) {
            recordSubmissionError(turnId, error instanceof Error ? error.message : String(error));
            // Expose the saved prompt while replay checks whether the original request arrived.
            markSubmissionCheckingDelivery(turnId);
            if (isLikelyBackendDisconnect(error)) {
                noteBackendDisconnect();
            }
            // This target is no longer owned by the failed /api/chat stream.
            // Remove it before opening the replay stream below.
            if (streamTargetsRef.current[turnId] === target) {
                delete streamTargetsRef.current[turnId];
            }
            setStatus("Reconnecting to prompt runner");
            const reconnected = await reconnectRunner(turnId, assistantMessage.id, target.sessionId, target.viewKey);
            if (reconnected) {
                return;
            }
            const content = error instanceof Error ? error.message : "Unknown request error";
            patchAssistantMessage(target, `Request failed: ${content}`, false, "done");
            setStatus("Error");
            markTurnFinished(turnId);
        }
        finally {
            unregisterStreamTarget(target, turnId);
        }
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            recordSubmissionError(turnId, detail);
            markTurnFinished(turnId);
            setStatus(`Prompt not sent: ${detail}`);
            return false;
        } finally {
            finishSubmission(turnId);
        }
    
}

export function queuePrompt(ctx, message, mode, skills, forcePlan, chatgptHarness?) {
    const { attachments, enqueuePrompt } = ctx;
        return enqueuePrompt(message, "queue", mode, skills, attachments, false, forcePlan, true, undefined, chatgptHarness);
    
}

export async function steerPrompt(ctx, message, steerAttachments, clearComposer, steerSkills, forcePlan) {
    const { addSteerMessage, clearComposerInputDraft, clearComposerSessionLinks, currentRunningTurnId, enqueuePrompt, executionMode, isInactiveSteerResponse, isLikelyBackendDisconnect, isSteering, noteBackendDisconnect, noteBackendRequestSucceeded, parseResponseAnnotations, refreshSelectedSessionSnapshot, sessionIdRef, setAttachments, setComposerForcePlanNextPrompt, setComposerInput, setComposerResponseQuote, setIsSteering, setResponseQuotePopover, setSelectedSkills, setSlashTrigger, setStatus, settleSteerMessage, showToast } = ctx;
        const roundtable = ctx.roundtableSteerTarget;
        const turnId = roundtable?.turnId ?? currentRunningTurnId;
        const targetSessionId = sessionIdRef.current;
        const targetViewKey = ctx.viewKeyRef?.current;
        if (!turnId || !targetSessionId || isSteering || isSubmissionSending(targetSessionId)) {
            if (!isSteering) {
                showToast("No active agent turn to steer.");
            }
            return false;
        }
        const submissionId = crypto.randomUUID();
        if (!preserveSubmission(ctx, {
            id: submissionId, turnId, sessionId: targetSessionId,
            workspaceId: ctx.activeWorkspaceIdRef?.current ?? null, kind: "steer", message,
            attachments: steerAttachments, settings: { skills: steerSkills, forcePlan }
        })) return false;
        beginSubmission(submissionId, targetSessionId);
        const clearDraft = () => {
            clearComposerInputDraft();
            setAttachments([]);
            setComposerResponseQuote(null);
            setResponseQuotePopover(null);
            clearComposerSessionLinks();
            setSelectedSkills([]);
            setSlashTrigger(null);
        };
        if (clearComposer && !roundtable) clearDraft();
        setIsSteering(true);
        setStatus(roundtable ? "Steering round table host" : "Steering agent");
        const steerCreatedAt = new Date().toISOString();
        // Show the steer at once; the runner can take seconds to accept it while the provider is busy.
        addSteerMessage(targetSessionId, turnId, message, steerAttachments, steerCreatedAt, forcePlan, submissionId, true,
            roundtable?.hostGuidance ? "roundtable-host" : undefined);
        try {
            const response = await fetch("/api/runner/steer", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    turnId,
                    sessionId: targetSessionId,
                    commandId: submissionId,
                    message,
                    clientLayout: currentClientLayout(),
                    ...(roundtable?.hostGuidance ? { roundtableHostGuidance: true } : {}),
                    forcePlan,
                    skills: steerSkills.map(({ name, path }) => ({ name, path })),
                    attachments: steerAttachments
                })
            });
            const payload = (await response.json().catch(() => null));
            if (!response.ok || payload?.ok !== true) {
                const detail = typeof payload?.error === "string" ? payload.error : `API returned ${response.status}`;
                if (isInactiveSteerResponse(response.status, detail)) {
                    noteBackendRequestSucceeded();
                    await refreshSelectedSessionSnapshot(targetSessionId, turnId);
                    throw new Error("The target turn has stopped or finished. Steer was not sent; resend it as a new prompt.");
                }
                throw new Error(detail);
            }
            noteBackendRequestSucceeded();
            if (clearComposer && roundtable && sessionIdRef.current === targetSessionId && ctx.viewKeyRef?.current === targetViewKey) clearDraft();
            const savedAttachments = Array.isArray(payload?.attachments) ? payload.attachments : steerAttachments;
            removePendingSubmission(submissionId);
            const commandId = typeof payload?.commandId === "string" ? payload.commandId : submissionId;
            if (commandId === submissionId) {
                settleSteerMessage(targetSessionId, turnId, submissionId, { attachments: savedAttachments });
            }
            else {
                settleSteerMessage(targetSessionId, turnId, submissionId, null);
                addSteerMessage(targetSessionId, turnId, message, savedAttachments, steerCreatedAt, forcePlan, commandId);
            }
            setStatus(typeof payload?.message === "string" ? payload.message : "Agent steered.");
            return "sent";
        }
        catch (error) {
            settleSteerMessage(targetSessionId, turnId, submissionId, null);
            if (clearComposer && !roundtable) {
                const restoredResponseAnnotations = parseResponseAnnotations(message);
                setComposerInput((current) => current || restoredResponseAnnotations?.content || message);
                setComposerResponseQuote((current) => current ?? restoredResponseAnnotations?.annotations ?? null);
                setAttachments((current) => current.length > 0 ? current : steerAttachments);
                setSelectedSkills((current) => current.length > 0 ? current : steerSkills);
                setComposerForcePlanNextPrompt((current) => current || forcePlan);
            }
            if (isLikelyBackendDisconnect(error)) {
                noteBackendDisconnect();
            }
            const detail = error instanceof Error ? error.message : "Unknown steer error";
            setStatus(`Steer failed: ${detail}`);
            showToast(`Steer failed: ${detail}`);
            return false;
        }
        finally {
            finishSubmission(submissionId);
            setIsSteering(false);
        }
    
}

export function addSteerMessage(ctx, sessionId, turnId, content, steerAttachments, createdAt = new Date().toISOString(), forcePlan = false, id = crypto.randomUUID(), pending = false, origin = undefined) {
    const { appendSteerSegment, sessionIdRef, setMessages } = ctx;
        if (sessionIdRef.current !== sessionId) {
            return;
        }
        const steerMessage = {
            id,
            role: "user",
            content,
            turnId,
            kind: "steer",
            createdAt,
            attachments: steerAttachments,
            forcePlan,
            ...(origin ? { origin } : {}),
            ...(pending ? { pending: true } : {})
        };
        setMessages((current) => {
            if (current.some((message) => message.role === "user" && message.kind === "steer" && message.id === id)) {
                return current;
            }
            const withTimelineSteer = current.map((message) => message.role === "assistant" && message.turnId === turnId
                ? { ...message, segments: appendSteerSegment(message.segments ?? [], steerMessage) }
                : message);
            const assistantIndex = current.findIndex((message) => message.role === "assistant" && message.turnId === turnId);
            if (assistantIndex < 0) {
                return [...withTimelineSteer, steerMessage];
            }
            const lastSteerIndex = withTimelineSteer.reduce((lastIndex, message, index) => message.role === "user" && message.kind === "steer" && message.turnId === turnId ? index : lastIndex, -1);
            const insertionIndex = lastSteerIndex > assistantIndex ? lastSteerIndex + 1 : assistantIndex + 1;
            return [...withTimelineSteer.slice(0, insertionIndex), steerMessage, ...withTimelineSteer.slice(insertionIndex)];
        });
    
}

/** Confirms an optimistic steer (clearing its pending state) or removes it when `patch` is null. */
export function settleSteerMessage(ctx, sessionId, turnId, id, patch) {
    const { sessionIdRef, setMessages } = ctx;
        if (sessionIdRef.current !== sessionId) {
            return;
        }
        const settle = (item) => {
            if (!patch) return null;
            const { pending: _pending, ...settled } = item;
            return { ...settled, ...patch };
        };
        setMessages((current) => current.flatMap((message) => {
            if (message.role === "user" && message.kind === "steer" && message.id === id) {
                const settled = settle(message);
                return settled ? [settled] : [];
            }
            if (message.role !== "assistant" || message.turnId !== turnId || !message.segments?.some((segment) => segment.id === `steer:${id}`)) {
                return [message];
            }
            return [{ ...message, segments: message.segments.flatMap((segment) => {
                if (segment.id !== `steer:${id}`) return [segment];
                const settled = settle(segment);
                return settled ? [settled] : [];
            }) }];
        }));

}

export function enqueuePrompt(ctx, message, kind, mode, skills, promptAttachments, contextFork, forcePlan, clearComposer = true, submissionId: string | undefined = undefined) {
    const saved = submissionId ? readPendingSubmissions().find(entry => entry.id === submissionId) : undefined;
    if (submissionId && !saved) throw new Error("This saved prompt is no longer available.");
    if (saved) {
        if (saved.sessionId !== ctx.sessionIdRef.current) throw new Error("Return to the original session to retry this prompt.");
        message = saved.message;
        promptAttachments = saved.attachments;
        mode = saved.settings.executionMode ?? "default";
        skills = saved.settings.skills ?? [];
        contextFork = saved.settings.contextFork === true;
        forcePlan = saved.settings.forcePlan === true;
        clearComposer = false;
        ctx = { ...ctx, requestSettings: saved.settings };
    }
    const {
        activeWorkspaceIdRef, clearComposerInputDraft, clearComposerSessionLinks,
        isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded,
        refreshSelectedSessionSnapshot, sessionIdRef, queueRetryRef, showQueuedPromptReceipt, hideQueuedPromptReceipt, setAttachments,
        setComposerResponseQuote, setResponseQuotePopover, setSelectedSkills,
        setSlashTrigger, setStatus
    } = ctx;
    const sessionId = sessionIdRef.current;
    if (isSubmissionSending(sessionId)) return false;
    const requestKey = JSON.stringify({ sessionId, message, kind, mode, skills, promptAttachments, contextFork, forcePlan, requestSettings: ctx.requestSettings });
    const id = saved?.id ?? (queueRetryRef.current?.key === requestKey ? queueRetryRef.current.id : crypto.randomUUID());
    if (!sessionId || !preserveSubmission(ctx, {
        id, turnId: id, sessionId,
        ...(saved ? { createdAt: saved.createdAt } : {}),
        workspaceId: saved?.workspaceId ?? activeWorkspaceIdRef.current, kind: "prompt", message,
        attachments: promptAttachments,
        settings: { queued: true, executionMode: mode, skills, contextFork, forcePlan, ...ctx.requestSettings }
    })) return false;

    queueRetryRef.current = { key: requestKey, id };

    beginSubmission(id, sessionId);
    // The durable backup above is the rollback copy, so show the queued item and
    // release the composer now instead of after the server round trip.
    const receipt = { id, sessionId, content: message, attachments: promptAttachments, kind, contextFork };
    showQueuedPromptReceipt({ ...receipt, pending: true });
    if (clearComposer) {
        clearComposerInputDraft();
        setAttachments([]);
        setComposerResponseQuote(null);
        setResponseQuotePopover(null);
        clearComposerSessionLinks();
        setSelectedSkills([]);
        setSlashTrigger(null);
    }
    setStatus(contextFork ? "Queueing child task handoff" : kind === "steer" ? "Queueing steer" : "Queueing prompt");
    return (async () => {
        try {
            const response = await fetch("/api/pending-turns", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    ...ctx.requestSettings,
                    sessionId,
                    turnId: id,
                    workspaceId: saved?.workspaceId ?? activeWorkspaceIdRef.current ?? undefined,
                    message,
                    attachments: promptAttachments,
                    executionMode: mode,
                    skills,
                    contextFork,
                    forcePlan
                })
            });
            const payload = await response.json().catch(() => null);
            if (!response.ok || !payload?.ok || !payload.turn) {
                throw new Error(payload?.error || `API returned ${response.status}`);
            }
            noteBackendRequestSucceeded?.();
            showQueuedPromptReceipt(receipt);
            if (queueRetryRef.current?.id === id) queueRetryRef.current = null;
            removePendingSubmission(id);
            setStatus(contextFork ? "Child task handoff queued" : kind === "steer" ? "Steer queued" : "Prompt queued");
            // Reconcile in the background so the next queue or steer is not held behind a full snapshot.
            void Promise.resolve(refreshSelectedSessionSnapshot?.(sessionId, id)).catch(() => undefined);
            return true;
        }
        catch (error) {
            // The saved backup now surfaces under "Delivery not confirmed" with Retry.
            hideQueuedPromptReceipt?.(id);
            recordSubmissionError(id, error instanceof Error ? error.message : String(error));
            if (isLikelyBackendDisconnect?.(error)) noteBackendDisconnect?.();
            setStatus(`Queue failed: ${error instanceof Error ? error.message : "Unknown error"}`);
            return false;
        }
        finally {
            finishSubmission(id);
        }
    })();
}

export async function loadSessionSearchPage(ctx, offset = 0, signal) {
    const { sessionSearchQuery, setIsSearchingSessions, setSessionSearchPage, setSessionSearchResults, setStatus } = ctx;
        setIsSearchingSessions(true);
        const query = sessionSearchQuery.trim();
        const params = new URLSearchParams({ offset: String(Math.max(0, offset)), limit: "20" });
        if (query) {
            params.set("q", query);
        }
        try {
            const response = await fetch(`/api/sessions?${params}`, { cache: "no-store", signal });
            if (!response.ok)
                throw new Error(`API returned ${response.status}`);
            const payload = (await response.json());
            setSessionSearchResults(Array.isArray(payload.sessions) ? payload.sessions : []);
            setSessionSearchPage({
                offset: payload.page?.offset ?? offset,
                limit: payload.page?.limit ?? 20,
                hasMore: payload.page?.hasMore ?? false,
                nextOffset: payload.page?.nextOffset ?? null,
                total: payload.page?.total ?? 0
            });
        }
        catch (error) {
            if (error instanceof DOMException && error.name === "AbortError")
                return;
            setSessionSearchResults([]);
            setSessionSearchPage({ offset: 0, limit: 20, hasMore: false, nextOffset: null, total: 0 });
            setStatus(error instanceof Error ? `Session search failed: ${error.message}` : "Session search failed");
        }
        finally {
            if (!signal?.aborted)
                setIsSearchingSessions(false);
        }
    
}

export async function loadSessions(ctx, offset = 0, append = false, cwd: string | null = null) {
    const { eventStore, isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, setIsLoadingSessions, setLoadingSessionProjects, setStatus, toSessionPageState } = ctx;
        if (cwd === null)
            setIsLoadingSessions(true);
        else
            setLoadingSessionProjects((current) => new Set([...current, cwd]));
        try {
            const params = new URLSearchParams();
            if (cwd !== null) {
                params.set("cwd", cwd);
                params.set("offset", String(Math.max(0, offset)));
            }
            const response = await fetch(`/api/sessions${params.size > 0 ? `?${params}` : ""}`, { cache: "no-store" });
            if (!response.ok) {
                throw new Error(`API returned ${response.status}`);
            }
            noteBackendRequestSucceeded();
            const payload = (await response.json());
            const sessions = Array.isArray(payload.sessions) ? payload.sessions : [];
            const nextPage = toSessionPageState(sessions, payload.page);
            if (cwd !== null) {
                eventStore.setSessionProjectPage(cwd, {
                    cwd,
                    offset: nextPage.offset,
                    limit: nextPage.limit,
                    hasMore: nextPage.hasMore,
                    total: Number(payload.page?.total) || sessions.length,
                    nextOffset: nextPage.nextOffset
                }, sessions);
            }
            else {
                const currentPage = eventStore.getState().sessionPage;
                const refreshedSessionIds = new Set(sessions.map((session) => session.id));
                const preservedSessions = [...sessions];
                const projects = nextPage.projects.map((project) => {
                    const currentProject = currentPage.projects.find((candidate) => candidate.cwd === project.cwd);
                    const currentProjectSessions = currentPage.sessions.filter((session) => session.cwd === project.cwd);
                    const freshProjectCount = sessions.filter((session) => session.cwd === project.cwd).length;
                    if (!currentProject || currentProjectSessions.length <= freshProjectCount)
                        return project;
                    let preservedProjectCount = freshProjectCount;
                    for (const session of currentProjectSessions) {
                        if (!refreshedSessionIds.has(session.id)) {
                            preservedSessions.push(session);
                            preservedProjectCount += 1;
                        }
                    }
                    const hasMore = preservedProjectCount < project.total;
                    return {
                        ...project,
                        hasMore,
                        nextOffset: hasMore ? preservedProjectCount : null
                    };
                });
                eventStore.setSessionPage({
                    ...nextPage,
                    sessions: preservedSessions,
                    hasMore: projects.some((project) => project.hasMore),
                    projects
                });
            }
            setStatus((current) => typeof current === "string" && current.startsWith("Session list failed") ? "Ready" : current || "Ready");
        }
        catch (error) {
            if (isLikelyBackendDisconnect(error)) {
                noteBackendDisconnect();
            }
            else {
                setStatus(error instanceof Error ? `Session list failed: ${error.message}` : "Session list failed");
            }
        }
        finally {
            if (cwd === null)
                setIsLoadingSessions(false);
            else
                setLoadingSessionProjects((current) => {
                    const next = new Set(current);
                    next.delete(cwd);
                    return next;
                });
        }
    
}

export async function refreshSelectedSessionSnapshot(ctx, targetSessionId, turnId) {
    const { applySelectedSessionSnapshot, isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, pendingReconciliationTurnIdsRef, reconcilingTurnIdsRef, sessionIdRef, sessionSnapshotRequestOrderRef, setStatus } = ctx;
        if (sessionIdRef.current !== targetSessionId)
            return;
        const expectedViewKey = ctx.viewKeyRef?.current;
        const reconciliationKey = turnId ?? `session:${targetSessionId}`;
        if (reconcilingTurnIdsRef.current.has(reconciliationKey)) {
            // Terminal events commonly arrive as turn/completed, result, then
            // done. Do not drop a later reconciliation merely because an
            // earlier snapshot request is still in flight and may be stale.
            pendingReconciliationTurnIdsRef.current.add(reconciliationKey);
            return;
        }
        reconcilingTurnIdsRef.current.add(reconciliationKey);
        try {
            do {
                pendingReconciliationTurnIdsRef.current.delete(reconciliationKey);
                try {
                    // Full transcript requests can overlap for different turns.
                    // Manager history requests can contain distinct pinned pages.
                    const requestOrder = ctx.workspaceManagerView ? null : sessionSnapshotRequestOrderRef.current;
                    const requestNumber = requestOrder ? ++requestOrder.requested : 0;
                    const response = await fetch(sessionSnapshotUrl(targetSessionId, ctx.workspaceManagerView, undefined, turnId), { cache: "no-store" });
                    if (!response.ok)
                        throw new Error(`API returned ${response.status}`);
                    noteBackendRequestSucceeded();
                    const payload = (await response.json());
                    if (sessionIdRef.current !== targetSessionId || !payload.session || ctx.viewKeyRef?.current !== expectedViewKey)
                        return;
                    if (requestOrder && requestNumber < requestOrder.applied)
                        continue;
                    applySelectedSessionSnapshot(payload);
                    if (requestOrder)
                        requestOrder.applied = requestNumber;
                    const turn = turnId ? payload.turns?.find((candidate) => candidate.id === turnId) : null;
                    setStatus(turn?.status === "todo"
                        ? turn.agentResponse || "Turn queued"
                        : turn?.status === "running"
                            ? "Agent running"
                            : "Turn completed");
                }
                catch (error) {
                    if (isLikelyBackendDisconnect(error)) {
                        noteBackendDisconnect();
                    }
                }
            } while (pendingReconciliationTurnIdsRef.current.has(reconciliationKey));
        }
        finally {
            reconcilingTurnIdsRef.current.delete(reconciliationKey);
            pendingReconciliationTurnIdsRef.current.delete(reconciliationKey);
        }
    
}

export async function loadContext(ctx, ) {
    const { loadWorkspaceSnapshot, readOptionalNavigationTarget } = ctx;
        // Re-read the current URL: backend reconnects can happen after the user
        // has navigated away from the URL that bootstrapped the app.
        const navigationTarget = readOptionalNavigationTarget();
        await loadWorkspaceSnapshot({
            navigationTarget,
            canonicalizeUrl: Boolean(navigationTarget)
        });
    
}
