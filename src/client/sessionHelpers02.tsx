// @ts-nocheck
import { fileChangeLineStats as changeLineStats } from "../fileChangeLineStats";
import { domainActorIdentity } from "./domainActorIdentity";
import { BotAvatar } from "./BotAvatar";
import { ActorAvatar } from "./ActorAvatar";
import { useCurrentDomainActors } from "./CurrentDomainActorsContext";
import { SubagentActivityHeadline, SubagentActivityPanel, useSubagentActivityPresentation } from "./SubagentActivity";
import { SendMessageList } from "./SendMessageCards";
import { collectSendMessages, isSendMessageItem } from "./sendMessageView";
import { UserInputRequestCard } from "./UserInputRequestCard";
import { IntentApprovalCard } from "./IntentApprovalCard";
import { INTENT_APPROVAL_METHOD } from "../intentApproval";
import { USER_INPUT_METHOD } from "../userInputRequest";
import { createContext, useContext, useRef } from "react";
import { MarkdownContent } from "./MarkdownContent";
import { isMarkdownFilePath } from "./markdownUrls";
import {
    ROOT_SUBAGENT_NESTING,
    extractSubagentPath,
    isNonExpandableSubagentReference
} from "./subagentTranscript";

export const SubagentNestingContext = createContext(ROOT_SUBAGENT_NESTING);
export function ServerPrefixPanel(ctx, { block }) {
    const { ChevronRight, FileText, ListChecks, TerminalSquare, _jsx, _jsxs } = ctx;
    const Icon = block.kind === "startup" ? TerminalSquare : block.kind === "todo" ? ListChecks : FileText;
    return (_jsxs("details", {
        className: "startup-preflight server-prefix-panel",
        children: [
            _jsxs("summary", {
                className: "startup-preflight-summary",
                children: [
                    _jsx(ChevronRight, { className: "startup-preflight-chevron", "aria-hidden": "true" }),
                    _jsx(Icon, { "aria-hidden": "true" }),
                    _jsx("span", { children: block.title }),
                    _jsx("span", { className: "startup-preflight-meta", children: block.meta })
                ]
            }),
            _jsx("pre", { children: block.text })
        ]
    }));

}

export function serverPrefixBlocks(ctx, startupSnapshot, developerInstructions, showStartup = true) {
    const { extractServerProvidedBlocks, extractTodoMcpPromptBlocks, isTodoMcpPromptText, serverPrefixMetadata } = ctx;
    const blocks = [];
    const seen = new Set();
    const addBlock = (text, source) => {
        if (!text || seen.has(text)) {
            return;
        }
        const metadata = serverPrefixMetadata(text, source);
        if (!showStartup && metadata.kind === "startup") {
            return;
        }
        seen.add(text);
        blocks.push({ ...metadata, text });
    };
    if (showStartup) {
        addBlock(startupSnapshot, { target: "turn", phase: 0 });
    }
    for (const record of developerInstructions ?? []) {
        for (const block of extractServerProvidedBlocks(record.developerInstructions)) {
            if (isTodoMcpPromptText(block)) {
                continue;
            }
            addBlock(block, record);
        }
        for (const block of extractTodoMcpPromptBlocks(record.developerInstructions)) {
            addBlock(block, record);
        }
    }
    return blocks;

}

export function extractServerProvidedBlocks(ctx, value) {
    const {  } = ctx;
    if (!value) {
        return [];
    }
    const blocks = [];
    const patterns = [
        /^\[STARTUP\][\s\S]*?^\[END STARTUP\]/gm,
        /^\[SERVER-PROVIDED [^\]\n]+\][\s\S]*?^\[END SERVER-PROVIDED [^\]\n]+\]/gm
    ];
    for (const pattern of patterns) {
        for (const match of value.matchAll(pattern)) {
            if (match[0]) {
                blocks.push(match[0]);
            }
        }
    }
    return blocks;

}

export function serverPrefixMetadata(ctx, text, source) {
    const { isTodoMcpPromptText } = ctx;
    const meta = `sent to ${source.target}${source.phase === null || source.phase === undefined ? "" : ` phase ${source.phase}`}`;
    if (isTodoMcpPromptText(text)) {
        return { kind: "todo", title: "Todo plan", meta: "MCP prompt" };
    }
    if (text.includes("[STARTUP]") || text.includes("STARTUP PREFLIGHT")) {
        return { kind: "startup", title: "Startup", meta: "cwd/git" };
    }
    if (text.includes("CHILD TASK")) {
        return { kind: "context", title: "Child task context", meta };
    }
    if (text.includes("CONTEXT FORK")) {
        return { kind: "context", title: "Context fork", meta };
    }
    if (text.includes("LONG GOAL OBJECTIVE")) {
        return { kind: "context", title: "Long goal objective", meta };
    }
    if (text.includes("AUTO MODEL CONTINUATION")) {
        return { kind: "context", title: "Auto model continuation", meta };
    }
    if (text.includes("AUTO MODEL MODE")) {
        return { kind: "context", title: "Auto model mode", meta };
    }
    return { kind: "context", title: "Server context", meta };

}

export function TurnChangeList(ctx, { changes, sessionId, turnId }) {
    const { FileEditIcon, FileChangeList, Folder, openProjectFiles, _jsx, _jsxs } = ctx;
    const totals = changes.reduce((result, change) => {
        const stats = fileChangeLineStats({}, change);
        result.additions += stats.additions;
        result.deletions += stats.deletions;
        return result;
    }, { additions: 0, deletions: 0 });
    return (_jsxs("section", { className: "turn-changes", "aria-label": "Changes made", children: [_jsxs("div", { className: "turn-changes-header", children: [_jsx(FileEditIcon, { "aria-hidden": "true" }), _jsx("span", { children: "Changes" }), _jsxs("span", { className: "turn-changes-count", children: [changes.length, " ", changes.length === 1 ? "file" : "files"] }), _jsxs("span", { className: "turn-changes-line-totals", "aria-label": `${totals.additions} lines added, ${totals.deletions} lines deleted`, children: [_jsxs("span", { "data-tone": "add", children: ["+", totals.additions] }), _jsxs("span", { "data-tone": "delete", children: ["−", totals.deletions] })] }), sessionId && _jsxs("button", { className: "turn-changes-export", type: "button", onClick: () => openProjectFiles({ sessionId, turnId, changes }), title: "Open this turn as a source-level review session in Web VS Code", children: [_jsx(Folder, { "aria-hidden": "true" }), "Review in VS Code"] })] }), _jsx(FileChangeList, { changes: changes, sessionId: sessionId })] }));

}

export function FileChangeList(ctx, { changes, sessionId = null }) {
    const { Copy, FileEditIcon, FileChangeDiffPopup, RevealInFileManagerButton, _Fragment, _jsx, _jsxs, compactFilePath, fileChangeTone, useState } = ctx;
    const [selectedFileChange, setSelectedFileChange] = useState(null);
    const [copiedPath, setCopiedPath] = useState(null);
    return (_jsxs(_Fragment, { children: [_jsx("ul", { className: "file-change-list", children: changes.map((change) => {
        const stats = fileChangeLineStats({}, change);
        return (_jsxs("li", { children: [_jsxs("button", { className: "file-change-trigger", type: "button", onClick: () => setSelectedFileChange(change), children: [_jsxs("span", { className: "file-change-badge", "data-operation": fileChangeTone(change.kind), "aria-label": `${stats.additions} lines added, ${stats.deletions} lines deleted`, children: [_jsxs("span", { "data-tone": "add", children: ["+", stats.additions] }), _jsxs("span", { "data-tone": "delete", children: ["−", stats.deletions] })] }), _jsx("code", { className: "file-change-path", title: change.path, children: compactFilePath(change.path) }), _jsx(FileEditIcon, { "aria-hidden": "true" })] }), _jsx("button", { className: "file-change-copy", type: "button", title: copiedPath === change.path ? "Copied path" : "Copy path", "aria-label": copiedPath === change.path ? "Copied path" : "Copy path", onClick: async () => {
            if (!navigator.clipboard) return;
            try {
                await navigator.clipboard.writeText(change.path);
                setCopiedPath(change.path);
            } catch {
                setCopiedPath(null);
            }
        }, children: _jsx(Copy, { "aria-hidden": "true" }) }), _jsx(RevealInFileManagerButton, { sessionId: sessionId, path: change.path })] }, `${change.kind}:${change.path}`));
    }) }), selectedFileChange && _jsx(FileChangeDiffPopup, { change: selectedFileChange, onClose: () => setSelectedFileChange(null) })] }));

}

export function fileChangeLineStats(ctx, change) {
    return changeLineStats(change);
}

export function hasVisibleTodoPlan(ctx, todo) {
    const {  } = ctx;
    return Boolean(todo && (todo.lightweight || todo.items.length > 0 || todo.comments.length > 0 || (todo.messages?.length ?? 0) > 0 || Boolean(todo.control.context) || todo.control.paused));

}

export function LiveEvent(ctx, { item, sessionId }) {
    const { ApprovalEvent, CheckSquare2, ChevronRight, Circle, DeferredDetails, FileChangeEvent, Loader2, MarkdownContent, MessageSquare, Shrink, StatusUpdateIndicator, StructuredCommentEvent, SubagentEvent, _jsx, _jsxs, commandStatus, fileChangeItemFromPatchCommand } = ctx;
    if (item.itemType === "agent_message") {
        if (item.delivery === "async" && item.questions?.length) return null;
        if (item.comment) {
            return _jsx(StructuredCommentEvent, { item: item, sessionId: sessionId });
        }
        return (_jsxs("section", { className: "live-item live-item-message", children: [_jsxs("div", { className: "live-item-header", children: [_jsx(MessageSquare, { "aria-hidden": "true" }), _jsx("span", { children: "Message" })] }), item.text && _jsx(MarkdownContent, { children: item.text })] }));
    }
    if (item.itemType === "approval") {
        return _jsx(ApprovalEvent, { item: item, timeline: true });
    }
    if (item.itemType === "reasoning") {
        const statusUpdateText = item.text.trim();
        return _jsx(StatusUpdateIndicator, { text: statusUpdateText || "Thinking", spinning: item.eventType !== "item.completed" });
    }
    if (item.itemType === "command_execution") {
        const patchFileChangeItem = fileChangeItemFromPatchCommand(item);
        if (patchFileChangeItem) {
            return _jsx(FileChangeEvent, { item: patchFileChangeItem, sessionId: sessionId });
        }
        const status = commandStatus(item);
        const hasOutput = item.aggregatedOutput.trim().length > 0;
        return (_jsx(DeferredDetails, { className: `command-card ${status.tone}`, summary: _jsxs("summary", { className: "command-row", children: [_jsx(ChevronRight, { className: "command-chevron", "aria-hidden": "true" }), _jsx("code", { className: "command-label", children: item.command || "(command)" }), _jsx("span", { className: "command-status", children: status.label })] }), children: _jsxs("div", { className: "command-output-wrap", children: [_jsx("div", { className: "command-full-command", children: _jsx("code", { children: item.command || "(command)" }) }), _jsx("pre", { className: "command-output", children: hasOutput ? item.aggregatedOutput : "(no output yet)" })] }) }));
    }
    if (item.itemType === "file_change") {
        return _jsx(FileChangeEvent, { item: item, sessionId: sessionId });
    }
    if (item.itemType === "web_search") {
        return (_jsx("section", { className: "live-item", children: _jsxs("div", { className: "live-item-header", children: [_jsx(Loader2, { className: item.eventType === "item.completed" ? undefined : "spin", "aria-hidden": "true" }), _jsx("span", { children: "Searching" }), _jsx("code", { children: item.query })] }) }));
    }
    if (item.itemType === "todo_list") {
        return (_jsxs("section", { className: "live-item", children: [_jsxs("div", { className: "live-item-header", children: [_jsx(CheckSquare2, { "aria-hidden": "true" }), _jsx("span", { children: "Plan" })] }), _jsx("ul", { className: "todo-list", children: item.items.map((todo, index) => (_jsxs("li", { "data-completed": todo.completed, children: [_jsx(ChevronRight, { "aria-hidden": "true" }), _jsx("span", { children: todo.text })] }, `${index}:${todo.text}`))) })] }));
    }
    if (item.itemType === "context_compaction") {
        const before = Number.isFinite(item.beforeTokens) ? item.beforeTokens.toLocaleString() : null;
        const after = Number.isFinite(item.afterTokens) ? item.afterTokens.toLocaleString() : null;
        const amount = before && after ? ` · ${before} → ${after} tokens` : before ? ` · ${before} tokens before` : "";
        return _jsx(StatusUpdateIndicator, { text: `${item.eventType === "item.completed" ? "Context compacted" : "Compacting context"}${amount}`, spinning: item.eventType !== "item.completed", completedIcon: Shrink });
    }
    if (item.itemType === "subagent") {
        return _jsx(SubagentEvent, { item: item, sessionId: sessionId });
    }
    return (_jsx("section", { className: "live-item live-item-error", children: _jsxs("div", { className: "live-item-header", children: [_jsx(Circle, { "aria-hidden": "true" }), _jsx("span", { children: item.message })] }) }));

}

export function StructuredCommentEvent(ctx, { item, activities = [], id, sessionId }) {
    const { ChevronRight, DeferredDetails, FileEditIcon, LiveEvent, MarkdownContent, Search, TerminalSquare, _jsx, _jsxs, commentaryActivityCounts, commentaryItemTimestamp, commentaryTypeForActivities, formatMessageTimestamp, structuredCommentIcon, structuredCommentType } = ctx;
    const extracts = (item.comment.extracts ?? []).filter((extract) => !["trouble", "blocker", "error", "diagnosis"].includes(extract.type));
    if (extracts.length === 0 && activities.length === 0) return null;
    const displayExtracts = extracts.map((extract) => {
        const type = structuredCommentType(commentaryTypeForActivities(extract.type, activities));
        return { ...extract, type, Icon: structuredCommentIcon(type) };
    });
    const primaryType = displayExtracts[0]?.type ?? "action";
    const showDetail = displayExtracts.length !== 1 || item.comment.detail.trim() !== displayExtracts[0]?.shortMsg.trim();
    const { commandCount, editCount, searchCount } = commentaryActivityCounts(activities);
    const expandable = showDetail || activities.length > 0;
    const extractRows = displayExtracts.map((extract, index) => (_jsxs("div", {
        className: "structured-comment-extract",
        "data-comment-type": extract.type,
        children: [
            _jsx("span", { className: "structured-comment-icon", title: extract.type, "aria-label": extract.type, children: _jsx(extract.Icon, { "aria-hidden": "true" }) }),
            _jsx("strong", { className: "structured-comment-short", children: extract.shortMsg })
        ]
    }, `${index}:${extract.type}:${extract.shortMsg}`)));
    const summary = (_jsxs("div", {
        className: "structured-comment-summary",
        children: [
            _jsx("div", { className: "structured-comment-extracts", children: extractRows }),
            _jsxs("div", { className: "structured-comment-meta", children: [
                commandCount > 0 && (_jsxs("span", { className: "structured-comment-activity-count", title: `Ran ${commandCount} ${commandCount === 1 ? "command" : "commands"}`, "aria-label": `Ran ${commandCount} ${commandCount === 1 ? "command" : "commands"}`, children: [_jsx(TerminalSquare, { "aria-hidden": "true" }), _jsx("span", { children: commandCount })] })),
                editCount > 0 && (_jsxs("span", { className: "structured-comment-activity-count structured-comment-edit-tag", title: `Edited ${editCount} ${editCount === 1 ? "file" : "files"}`, "aria-label": `Edited ${editCount} ${editCount === 1 ? "file" : "files"}`, children: [_jsx(FileEditIcon, { "aria-hidden": "true" }), _jsx("span", { children: "Edit" }), _jsx("span", { children: editCount })] })),
                searchCount > 0 && (_jsxs("span", { className: "structured-comment-activity-count", title: `Searched ${searchCount} ${searchCount === 1 ? "query" : "queries"}`, "aria-label": `Searched ${searchCount} ${searchCount === 1 ? "query" : "queries"}`, children: [_jsx(Search, { "aria-hidden": "true" }), _jsx("span", { children: searchCount })] })),
                expandable && _jsx(ChevronRight, { className: "structured-comment-chevron", "aria-hidden": "true" })
            ] })
        ]
    }));
    if (!expandable) {
        return (_jsx("section", { className: "live-item structured-comment structured-comment-static", "data-comment-type": primaryType, id: id, children: summary }));
    }
    const sentAt = commentaryItemTimestamp(item);
    const sentAtLabel = sentAt ? formatMessageTimestamp(sentAt) : "";
    return (_jsxs(DeferredDetails, { className: "live-item structured-comment", "data-comment-type": primaryType, id: id, summary: _jsx("summary", { children: summary }), children: [sentAtLabel && _jsxs("time", { className: "structured-comment-time", dateTime: sentAt, children: ["Sent ", sentAtLabel] }), showDetail && _jsx(MarkdownContent, { className: "structured-comment-detail", children: item.comment.detail }), activities.length > 0 && (_jsx("div", { className: "structured-comment-activity-details", children: activities.map((activity) => (_jsx(LiveEvent, { item: activity.item, sessionId: sessionId }, `${activity.groupType}:${activity.id}`))) }))] }));

}

export function structuredCommentType(ctx, type) {
    const {  } = ctx;
    const value = String(type ?? "").toLowerCase();
    if (value === "answer" || value === "edit" || value === "verification" || value === "trouble" || value === "solution" || value === "wait")
        return value;
    if (value === "response" || value === "reply")
        return "answer";
    if (value === "blocker" || value === "error" || value === "diagnosis")
        return "trouble";
    if (value === "fix" || value === "resolution" || value === "workaround")
        return "solution";
    return "action";

}

export function structuredCommentIcon(ctx, type) {
    const { CheckCircle2, Hourglass, Lightbulb, MessageSquare, Pencil, Search, TriangleAlert } = ctx;
    if (type === "answer")
        return MessageSquare;
    if (type === "edit")
        return Pencil;
    if (type === "verification")
        return CheckCircle2;
    if (type === "trouble")
        return TriangleAlert;
    if (type === "solution")
        return Lightbulb;
    if (type === "wait")
        return Hourglass;
    return Search;

}

export function StatusUpdateIndicator(ctx, { text, spinning = true, completedIcon }) {
    const { CheckCircle2, Loader2, _jsx, _jsxs } = ctx;
    const Icon = spinning ? Loader2 : (completedIcon ?? CheckCircle2);
    return (_jsx("section", { className: "live-item live-item-status-update", "data-state": spinning ? "running" : "completed", children: _jsxs("div", { className: "live-item-header", children: [_jsx(Icon, { className: spinning ? "spin" : undefined, "aria-hidden": "true" }), _jsx("span", { className: "status-update-subheader", children: text })] }) }));

}

export function SubagentEvent(ctx, { item, sessionId }) {
    const { ChevronRight, MarkdownContent, SubagentTranscript, UserPlus, _jsx, _jsxs, fetchSubagentTranscript, formatSubagentStatus, subagentNames, subagentStatusTone, useEffect, useRef, useState } = ctx;
    const currentActors = useCurrentDomainActors();
    const nesting = useContext(SubagentNestingContext);
    const [transcripts, setTranscripts] = useState({});
    const requestedThreadIdsRef = useRef(new Set());
    const requestScopeRef = useRef("");
    const allUpdates = item.activityUpdates?.length ? item.activityUpdates : [item];
    // SendMessage calls render as message cards, not as delegated work: keep them out of prompts, results and models.
    const activityUpdates = allUpdates.filter((update) => !isSendMessageItem(update));
    const names = subagentNames(item);
    const threadIds = [...new Set((item.receiverThreadIds ?? []).filter(Boolean))];
    const displayName = item.label?.trim() || names.find(Boolean) || "Subagent";
    const targetAgentPath = extractSubagentPath({ label: item.label, agents: item.agents, activityUpdates });
    const isNonExpandablePeer = isNonExpandableSubagentReference({
        nesting,
        targetAgentPath,
        threadIds,
        activityUpdates
    });
    const loadedTranscripts = threadIds.flatMap((threadId) => transcripts[threadId]?.payload ? [transcripts[threadId].payload] : []);
    const allPrompts = [...new Set([
        ...activityUpdates.map((update) => update.prompt?.trim()),
        ...loadedTranscripts.map((payload) => payload.delegatedPrompt?.trim())
    ].filter(Boolean))];
    // Actor context: a Claude actor child's definition prompt, or a Codex child's verbatim actor brief.
    const actorContexts = [...new Set([
        ...activityUpdates.map((update) => update.actorContext?.trim()),
        ...allPrompts.filter(isActorAssignmentBrief)
    ].filter(Boolean))];
    const prompts = allPrompts.filter((prompt) => !isActorAssignmentBrief(prompt));
    const requestedModels = [...new Set(activityUpdates.map((update) => update.model?.trim()).filter(Boolean))];
    const requestedEfforts = [...new Set(activityUpdates.map((update) => update.reasoningEffort?.trim()).filter(Boolean))];
    // Actual values: recorded on the card (system-fixed or observed by the runner) or read from the child transcript.
    const actualModels = [...new Set([
        ...activityUpdates.map((update) => update.actualModel?.trim()),
        ...loadedTranscripts.map((payload) => payload.model?.trim())
    ].filter(Boolean))];
    const actualEfforts = [...new Set([
        ...activityUpdates.map((update) => update.actualReasoningEffort?.trim()),
        ...loadedTranscripts.map((payload) => payload.reasoningEffort?.trim())
    ].filter(Boolean))];
    const isLoadingDetails = threadIds.some((threadId) => !transcripts[threadId] || transcripts[threadId].status === "loading");
    const returnedMessages = [...new Set(activityUpdates.flatMap((update) => (update.agents ?? [])
        .map((agent) => agent.message?.trim())
        .filter(Boolean)))];
    const canViewWork = Boolean(sessionId && threadIds.length > 0);
    // Claude sub-agents report progress as `subagent_activity`, keyed by the Agent tool_use id (the card id).
    const activityAgentIds = [...new Set([item.id, ...activityUpdates.map((update) => update.id), ...(item.agents ?? []).map((agent) => agent.id)].filter(Boolean))];
    const activity = useSubagentActivityPresentation(activityAgentIds);
    const itemTone = subagentStatusTone(item.status);
    // A terminal card status wins; otherwise activity can finish, end or flag a running card.
    const activityLabel = itemTone === "running" ? activity?.presentation.label : undefined;
    const activityTone = activity?.presentation.tone;
    const cardTone = itemTone !== "running" ? itemTone
        : activityTone === "done" || activityTone === "error" ? activityTone : itemTone;
    requestScopeRef.current = sessionId ?? "";
    useEffect(() => {
        requestedThreadIdsRef.current = new Set();
        setTranscripts({});
    }, [sessionId]);
    async function loadTranscript(threadId, force = false) {
        if (!sessionId || !threadId || (requestedThreadIdsRef.current.has(threadId) && !force)) {
            return;
        }
        requestedThreadIdsRef.current.add(threadId);
        setTranscripts((current) => ({
            ...current,
            [threadId]: { status: "loading", error: "", payload: null }
        }));
        const requestScope = sessionId;
        try {
            const payload = await fetchSubagentTranscript(sessionId, threadId, force);
            if (requestScopeRef.current !== requestScope) {
                return;
            }
            setTranscripts((current) => ({
                ...current,
                [threadId]: { status: "loaded", error: "", payload }
            }));
        }
        catch (error) {
            if (requestScopeRef.current !== requestScope) {
                return;
            }
            setTranscripts((current) => ({
                ...current,
                [threadId]: {
                    status: "error",
                    error: error instanceof Error ? error.message : "Could not load the subagent transcript.",
                    payload: null
                }
            }));
        }
    }
    // A Codex actor child's brief exists only in its transcript: read it up front so the collapsed header shows the actor.
    const awaitsActorIdentity = canViewWork && awaitsActorBrief(displayName, actorContexts);
    useEffect(() => {
        if (awaitsActorIdentity) threadIds.forEach((threadId) => void loadTranscript(threadId));
    }, [awaitsActorIdentity, sessionId, threadIds.join("\n")]);
    const unknownReason = "The runner recorded no requested or actual value for this subagent, and no child transcript reports one.";
    const sendMessages = collectSendMessages(allUpdates, activity?.view.events ?? []);
    // A message with no spawn card to join (or an old record without one) stands alone.
    if (activityUpdates.length === 0 && sendMessages.length > 0) {
        return _jsx(SendMessageList, { views: sendMessages, Markdown: MarkdownContent });
    }
    const meta = _jsxs("div", {
        className: "subagent-event-meta",
        children: [
            ...(actualModels.length > 0
                ? actualModels.map((model) => _jsxs("span", { children: ["Model: ", model] }, `actual-model:${model}`))
                : requestedModels.length > 0
                    ? requestedModels.map((model) => _jsxs("span", { children: [model === "inherit" ? "Model: inherited" : "Requested model: ", model === "inherit" ? "" : model] }, `requested-model:${model}`))
                    : [_jsx("span", { title: unknownReason, children: canViewWork && isLoadingDetails ? "Model: loading…" : "Model: not reported" }, "model:unknown")]),
            ...requestedModels.filter((model) => actualModels.length > 0 && !actualModels.includes(model))
                .map((model) => _jsxs("span", { children: [model === "inherit" ? "Selection: inherited" : "Requested model: ", model === "inherit" ? "" : model] }, `requested-model:${model}`)),
            ...(actualEfforts.length > 0
                ? actualEfforts.map((effort) => _jsxs("span", { children: ["Effort: ", effort] }, `actual-effort:${effort}`))
                : requestedEfforts.length > 0
                    ? requestedEfforts.map((effort) => _jsxs("span", { children: ["Requested effort: ", effort] }, `requested-effort:${effort}`))
                    : [_jsx("span", { title: unknownReason, children: canViewWork && isLoadingDetails ? "Effort: loading…" : "Effort: not reported" }, "effort:unknown")]),
            ...requestedEfforts.filter((effort) => actualEfforts.length > 0 && !actualEfforts.includes(effort))
                .map((effort) => _jsxs("span", { children: ["Requested effort: ", effort] }, `requested-effort:${effort}`)),
            ...threadIds.map((threadId) => _jsx("code", { children: threadId }, threadId))
        ]
    });
    const details = [
        meta,
        activity && _jsx(SubagentActivityPanel, { view: activity.view, presentation: activity.presentation }, "activity"),
        sendMessages.length > 0 && _jsx(SendMessageList, { views: sendMessages, ownAgentIds: activityAgentIds, ownName: displayName, Markdown: MarkdownContent }, "send-messages"),
        ...actorContexts.map((context, index) => {
            const actor = actorContextIdentity(context);
            return _jsxs("details", {
                className: "subagent-actor-context",
                children: [
                    _jsxs("summary", {
                        title: actor?.id,
                        children: [
                            _jsx("span", { children: "Actor context" }),
                            _jsx("strong", { children: actor ? actor.label : "Domain actor" })
                        ]
                    }),
                    _jsx("pre", { children: context })
                ]
            }, `actor-context:${index}`);
        }),
        ...prompts.map((prompt, index) => _jsxs("div", {
            className: "subagent-event-prompt",
            children: [
                _jsx("span", { children: index === 0 ? "Delegated task" : "Follow-up task" }),
                _jsx(MarkdownContent, { children: prompt })
            ]
        }, `prompt:${index}`)),
        prompts.length === 0 && actorContexts.length === 0 && _jsxs("div", {
            className: "subagent-event-prompt",
            children: [
                _jsx("span", { children: "Delegated task" }),
                _jsx("p", { children: canViewWork && isLoadingDetails ? "Loading child details…" : "Prompt not provided by runner." })
            ]
        }),
        returnedMessages.length > 0 && _jsxs("div", {
            className: "subagent-returned-content",
            children: [
                _jsx("strong", { children: "Returned content" }),
                ...returnedMessages.map((message, index) => _jsx(MarkdownContent, { children: message }, `message:${index}`))
            ]
        }),
        ...(canViewWork ? threadIds.map((threadId) => {
            const nextAncestorThreadIds = new Set(nesting.ancestorThreadIds);
            if (item.originThreadId) nextAncestorThreadIds.add(item.originThreadId);
            nextAncestorThreadIds.add(threadId);
            return _jsx(SubagentNestingContext.Provider, {
                value: {
                    depth: nesting.depth + 1,
                    currentAgentPath: targetAgentPath ?? nesting.currentAgentPath,
                    ancestorThreadIds: nextAncestorThreadIds
                },
                children: _jsx(SubagentTranscript, {
                    anchorPrefix: `${item.id}:${threadId}`,
                    onRetry: () => void loadTranscript(threadId, true),
                    sessionId,
                    state: transcripts[threadId] ?? { status: "loading", error: "", payload: null },
                    threadId
                })
            }, threadId);
        }) : [])
    ].filter(Boolean);
    // Native actor children are named by their internal path (/root/actor_…); show the actor from its brief instead.
    const headerActor = actorContexts.map(actorContextIdentity).find(Boolean);
    const currentActor = headerActor && currentActors?.actors.find((actor) => actor.id === headerActor.id);
    const headerName = currentActor?.name ?? (headerActor ? headerActor.label : readableAgentName(displayName));
    const headerContent = [
        !isNonExpandablePeer && _jsx(ChevronRight, { className: "command-chevron", "aria-hidden": "true" }, "chevron"),
        headerActor
            ? _jsx("span", { className: "subagent-event-avatar", "aria-hidden": "true", children: currentActor?.avatar ? _jsx(ActorAvatar, { actor: currentActor, decorative: true }) : _jsx(BotAvatar, { seed: headerActor.id, character: headerActor.character }) }, "avatar")
            : _jsx(UserPlus, { "aria-hidden": "true" }, "icon"),
        _jsx("strong", { title: headerActor ? `${headerName} (${displayName})` : displayName, children: headerName }, "name"),
        cardTone === "running" && activity && _jsx(SubagentActivityHeadline, { presentation: activity.presentation }, "activity-headline"),
        _jsx("span", { className: "subagent-event-status", title: activity?.presentation.liveness, children: activityLabel ?? formatSubagentStatus(item.status) }, "status")
    ].filter(Boolean);
    if (isNonExpandablePeer) {
        return _jsx("div", {
            className: "subagent-event subagent-event-static",
            "data-status": cardTone,
            "data-non-expandable": "true",
            ...(cardTone === "running" && activityTone ? { "data-activity": activityTone } : {}),
            children: _jsx("div", {
                className: "subagent-event-header",
                children: headerContent
            })
        });
    }
    return _jsxs("details", {
        className: "subagent-event",
        "data-status": cardTone,
        ...(cardTone === "running" && activityTone ? { "data-activity": activityTone } : {}),
        onToggle: (event) => {
            if (event.target !== event.currentTarget) return;
            if (event.currentTarget.open && canViewWork) {
                threadIds.forEach((childThreadId) => void loadTranscript(childThreadId));
            }
        },
        children: [
            _jsx("summary", {
                className: "subagent-event-header",
                children: headerContent
            }),
            _jsx("div", { className: "subagent-event-body", children: details })
        ]
    });

}

/** A Codex actor child's spawn message starts with the system's assignment marker and carries its actor brief. */
function isActorAssignmentBrief(prompt) {
    // A host may put its coordination notes before the verbatim brief, so the marker need not open the prompt.
    return /\[threadex-actor-assignment:[a-z0-9_]+\]/.test(prompt);
}

/** Actor briefs open with "You are domain actor NAME (ID), ..."; shown as the UI character with the saved name. */
export function actorContextIdentity(context) {
    const match = context.match(/You are domain actor (.+?) \(([^()\s]+)\)/);
    if (!match) return null;
    const identity = domainActorIdentity({ name: match[1] });
    return { id: match[2], character: identity.role ? identity.name : undefined, label: identity.role ? `${identity.name} · ${identity.role}` : identity.name };
}

/** A native actor child (named actor_<allocation>_<work>) whose actor brief has not been read yet. */
export function awaitsActorBrief(name, actorContexts) {
    return actorContexts.length === 0 && /^actor_[a-z0-9_]+$/.test(name.split("/").filter(Boolean).pop() ?? "");
}

/** Internal native agent paths (/root/actor_a2_9fd316) read as their last segment when no actor is known. */
function readableAgentName(name) {
    const last = /^\/root\/.+/.test(name) ? name.split("/").filter(Boolean).pop() : name;
    // A handed-off actor child with no brief read yet: actor_handoff_499f80 reads as "Actor handoff", not an internal id.
    return /^actor_handoff_[a-z0-9]+$/.test(last) ? "Actor handoff" : last;
}

export function SubagentTranscript(ctx, { anchorPrefix, onRetry, state, threadId, sessionId, workspaceId }) {
    const { Loader2, MessageSquare, MessageTimeline, TriangleAlert, _jsx, _jsxs, isStreamItem, shortId, streamItemsToSegments, subagentStatusTone } = ctx;
    if (state.status === "loading") {
        return [
            _jsxs("div", { className: "subagent-transcript-header", "aria-live": "polite", children: [_jsx(Loader2, { className: "spin", "aria-hidden": "true" }), _jsx("span", { children: "Loading child work…" }), _jsx("code", { children: shortId(threadId) })] }, `header:${threadId}`),
            _jsx("span", { className: "subagent-transcript-note", children: "Messages and tool activity load only when this agent is expanded." }, `note:${threadId}`)
        ];
    }
    if (state.status === "error") {
        return [
            _jsxs("div", { className: "subagent-transcript-header subagent-transcript-error", children: [_jsx(TriangleAlert, { "aria-hidden": "true" }), _jsx("span", { children: "Couldn’t load child work" }), _jsx("code", { children: shortId(threadId) })] }, `header:${threadId}`),
            _jsx("span", { className: "subagent-transcript-note", role: "alert", children: state.error }, `note:${threadId}`),
            _jsx("button", { className: "subagent-transcript-error-button", type: "button", onClick: onRetry, children: "Retry" }, `retry:${threadId}`)
        ];
    }
    const turns = state.payload?.turns ?? [];
    const timelines = turns.map((turn) => {
        const items = turn.items.filter(isStreamItem);
        const completed = subagentStatusTone(turn.status) !== "running";
        return {
            turn,
            items,
            completed,
            segments: streamItemsToSegments(items, threadId)
        };
    });
    const itemCount = timelines.reduce((count, timeline) => count + timeline.items.length, 0);
    const visibleTimelines = timelines.filter((timeline) => timeline.segments.length > 0 || !timeline.completed);
    return [
        _jsxs("div", { className: "subagent-transcript-header", children: [_jsx(MessageSquare, { "aria-hidden": "true" }), _jsx("span", { children: "Child work" }), _jsx("code", { title: threadId, children: shortId(threadId) }), itemCount > 0 && _jsxs("span", { className: "subagent-transcript-count", children: [itemCount, " ", itemCount === 1 ? "event" : "events"] })] }, `header:${threadId}`),
        ...(visibleTimelines.length > 0 ? visibleTimelines.map((timeline) => (_jsx(MessageTimeline, { anchorPrefix: `${anchorPrefix}:${timeline.turn.id}`, completed: timeline.completed, running: !timeline.completed, segments: timeline.segments, codexSessionId: threadId, sessionId: sessionId, turnId: timeline.turn.id, workspaceId: workspaceId }, timeline.turn.id))) : [_jsx("span", { className: "subagent-transcript-note", children: "No messages or tool activity were recorded for this child." }, `note:${threadId}`)])
    ];

}

export function subagentNames(ctx, item) {
    const {  } = ctx;
    const agentNames = item.agents.map((agent) => agent.name || agent.id).filter(Boolean);
    return [...new Set([...(item.label ? [item.label] : []), ...agentNames])];

}

export function subagentToolLabel(ctx, tool) {
    const {  } = ctx;
    const normalized = tool.replace(/_/g, "").toLocaleLowerCase();
    if (normalized === "spawnagent")
        return "Spawned subagent";
    if (normalized === "sendinput" || normalized === "sendmessage" || normalized === "followuptask")
        return "Sent to subagent";
    if (normalized === "resumeagent")
        return "Resumed subagent";
    if (normalized === "closeagent" || normalized === "interruptagent")
        return "Stopped subagent";
    if (normalized === "wait" || normalized === "waitagent")
        return "Subagent status";
    if (normalized === "listagents")
        return "Subagents";
    if (normalized === "activity")
        return "Subagent activity";
    return tool || "Subagent";

}

export function formatSubagentStatus(ctx, status) {
    const {  } = ctx;
    const normalized = status.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").trim();
    return normalized ? normalized[0].toLocaleUpperCase() + normalized.slice(1) : "Unknown";

}

export function subagentStatusTone(ctx, status) {
    const {  } = ctx;
    const normalized = status.toLocaleLowerCase();
    if (normalized.includes("error") || normalized.includes("fail") || normalized.includes("interrupt"))
        return "error";
    if (normalized.includes("complete") || normalized.includes("done") || normalized.includes("shutdown"))
        return "done";
    return "running";

}

export function FileChangeEvent(ctx, { item, sessionId = null }) {
    const { ChevronRight, FileChangeList, _Fragment, _jsx, _jsxs, summarizeFileChangeItem } = ctx;
    const summary = summarizeFileChangeItem(item);
    return (_jsx(_Fragment, { children: _jsxs("details", { className: "file-change-card", open: true, children: [_jsxs("summary", { className: "file-change-row", children: [_jsx(ChevronRight, { className: "command-chevron", "aria-hidden": "true" }), _jsx("span", { className: "file-change-summary-label", children: summary.label }), _jsx("span", { className: "file-change-summary-status", children: summary.status })] }), _jsx("div", { className: "file-change-panel", children: _jsx(FileChangeList, { changes: item.changes, sessionId: sessionId }) })] }) }));

}

export function ApprovalEvent(ctx, { item, onDecisionSubmitted, compact = false, timeline = false }) {
    if (item.method === INTENT_APPROVAL_METHOD) return ctx._jsx(IntentApprovalCard, { item, onDecisionSubmitted, collapsible: timeline });
    if (item.method === USER_INPUT_METHOD) return ctx._jsx(UserInputRequestCard, { item, onDecisionSubmitted });
    const { FileEditIcon, TerminalSquare, _jsx, _jsxs, approvalAvailableDecisions, approvalDecisionLabel, readRecord, readStringField, summarizeCommand, useState } = ctx;
    const [submittingDecision, setSubmittingDecision] = useState(null);
    const [isStale, setIsStale] = useState(false);
    const [decisionError, setDecisionError] = useState("");
    const decisionInFlight = useRef(false);
    const params = readRecord(item.params);
    const isCommandApproval = item.method === "item/commandExecution/requestApproval";
    const title = isCommandApproval ? "Command approval" : "File approval";
    const command = readStringField(params, "command");
    const cwd = readStringField(params, "cwd");
    const reason = readStringField(params, "reason");
    const grantRoot = readStringField(params, "grantRoot");
    const networkContext = readRecord(params?.networkApprovalContext);
    const networkHost = readStringField(networkContext, "host");
    const networkProtocol = readStringField(networkContext, "protocol");
    const availableDecisions = approvalAvailableDecisions(params);
    const acceptDecision = availableDecisions.find((decision) => decision.key === "accept");
    const acceptForSessionDecision = availableDecisions.find((decision) => decision.key === "acceptForSession");
    const declineDecision = availableDecisions.find((decision) => decision.key === "decline");
    const cancelDecision = availableDecisions.find((decision) => decision.key === "cancel");
    const resolved = item.status === "resolved";
    const [expiredLocally, setExpiredLocally] = useState(false);
    const expired = !resolved && (item.status === "expired" || expiredLocally);
    async function decide(action) {
        if (resolved || expired || decisionInFlight.current) {
            return;
        }
        decisionInFlight.current = true;
        setDecisionError("");
        setSubmittingDecision(action.key);
        try {
            const response = await fetch(`/api/approvals/${encodeURIComponent(item.approvalId)}/decision`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ decision: action.decision })
            });
            if (!response.ok) {
                const payload = (await response.json().catch(() => null));
                if ((response.status === 404 || response.status === 409) && payload?.stale) {
                    // The server no longer waits for this request; keep it readable but inert.
                    setExpiredLocally(true);
                    onDecisionSubmitted?.(item.approvalId);
                    return;
                }
                throw new Error(`API returned ${response.status}`);
            }
            setIsStale(true);
            onDecisionSubmitted?.(item.approvalId);
        }
        catch {
            setDecisionError("Could not submit the decision. Please retry.");
            // Keep the approval actionable if the request fails or the stream is stale.
        }
        finally {
            decisionInFlight.current = false;
            setSubmittingDecision(null);
        }
    }
    if (isStale && !resolved && !expired) {
        return null;
    }
    if (resolved && !item.error) {
        return (_jsx("section", { className: "approval-card approval-record", "data-status": item.status, children: _jsxs("div", { className: "approval-header", children: [isCommandApproval ? _jsx(TerminalSquare, { "aria-hidden": "true" }) : _jsx(FileEditIcon, { "aria-hidden": "true" }), _jsx("span", { children: title }), command && _jsx("code", { children: summarizeCommand(command) }), _jsx("strong", { children: approvalDecisionLabel(item.decision) })] }) }));
    }
    return (_jsxs("section", { className: `approval-card${compact ? " approval-card-compact" : ""}`, "data-status": expired ? "expired" : item.status, "aria-disabled": expired || undefined, children: [!compact && (_jsxs("div", { className: "approval-header", children: [isCommandApproval ? _jsx(TerminalSquare, { "aria-hidden": "true" }) : _jsx(FileEditIcon, { "aria-hidden": "true" }), _jsx("span", { children: title }), _jsx("strong", { children: resolved ? approvalDecisionLabel(item.decision) : expired ? "Expired" : "Waiting" })] })), expired && _jsx("p", { className: "approval-expired-note", children: "This request expired before it was answered and can no longer be approved or declined." }), reason && _jsx("p", { children: reason }), networkHost && (_jsxs("p", { children: ["Network: ", _jsx("code", { children: networkProtocol ? `${networkProtocol}://${networkHost}` : networkHost })] })), command && _jsx("pre", { className: "approval-command", children: command }), cwd && _jsx("code", { className: "approval-meta", children: cwd }), grantRoot && _jsx("code", { className: "approval-meta", children: grantRoot }), !resolved && !expired && (_jsxs("div", { className: "approval-actions", children: [acceptDecision && (_jsx("button", { type: "button", "data-action": "approve", onClick: () => void decide(acceptDecision), disabled: submittingDecision !== null, children: "Approve" })), acceptForSessionDecision && (_jsx("button", { type: "button", "data-action": "approve", onClick: () => void decide(acceptForSessionDecision), disabled: submittingDecision !== null, children: "Approve session" })), declineDecision && (_jsx("button", { type: "button", onClick: () => void decide(declineDecision), disabled: submittingDecision !== null, children: "Decline" })), cancelDecision && (_jsx("button", { type: "button", onClick: () => void decide(cancelDecision), disabled: submittingDecision !== null, children: "Cancel" }))] })), !expired && (decisionError || item.error) && _jsx("small", { role: "alert", className: "approval-error", children: decisionError || item.error })] }));

}

export function FileChangeDiffPopup(ctx, { change, onClose }) {
    const { FileAnnotationComposerContext, MonacoDiffEditor, X, _jsx, _jsxs, buildDiffTextPair, fileChangeLabel, fileChangeTone, getFileName, hasChangeText, useContext, useEffect, useMemo, useState } = ctx;
    const annotationComposer = useContext(FileAnnotationComposerContext);
    const [previewText, setPreviewText] = useState(null);
    const [historicalChange, setHistoricalChange] = useState(null);
    const [previewError, setPreviewError] = useState(null);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [markdownView, setMarkdownView] = useState("code");
    useEffect(() => setMarkdownView("code"), [change.path]);
    const previewChange = useMemo(() => historicalChange ?? (previewText === null || hasChangeText(change) ? change : { ...change, after: previewText }), [change, previewText, historicalChange]);
    const textPair = useMemo(() => buildDiffTextPair(previewChange), [previewChange]);
    const fileName = getFileName(change.path);
    useEffect(() => {
        setPreviewText(null);
        setHistoricalChange(null);
        setPreviewError(null);
        setPreviewLoading(false);
        if (!change.contentUrl && (hasChangeText(change) || change.kind === "delete")) {
            return;
        }
        let cancelled = false;
        setPreviewLoading(true);
        void fetch(change.contentUrl ?? `/api/workspaces/file-preview?path=${encodeURIComponent(change.path)}`)
            .then(async (response) => {
            if (!response.ok) {
                throw new Error("Could not load file content.");
            }
            return (await response.json().catch(() => null));
        })
            .then((payload) => {
            if (!cancelled && change.contentUrl && payload) {
                setHistoricalChange(payload);
            } else if (!cancelled && payload?.exists !== false && typeof payload?.text === "string") {
                setPreviewText(payload.text);
            }
        })
            .catch(error => { if (!cancelled) setPreviewError(error.message); })
            .finally(() => {
            if (!cancelled) {
                setPreviewLoading(false);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [change]);
    useEffect(() => {
        return () => annotationComposer?.removeFileAnnotation(change.path);
    }, [annotationComposer?.removeFileAnnotation, change.path]);
    useEffect(() => {
        function closeOnEscape(event) {
            if (event.key === "Escape") {
                onClose();
            }
        }
        window.addEventListener("keydown", closeOnEscape);
        return () => window.removeEventListener("keydown", closeOnEscape);
    }, [onClose]);
    return <div className="file-diff-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="file-diff-popup" role="dialog" aria-modal="true" aria-label={`Diff for ${fileName}`} onMouseDown={event => event.stopPropagation()}>
        <header className="file-diff-header">
          <div className="file-diff-title"><span className="file-change-badge" data-operation={fileChangeTone(change.kind)}>{fileChangeLabel(change.kind)}</span><div><strong>{fileName}</strong><code>{change.path}</code></div></div>
          <div className="file-diff-actions">
            {textPair && isMarkdownFilePath(change.path) && <div className="file-diff-view-toggle" role="group" aria-label="Markdown view">
              <button type="button" aria-pressed={markdownView === "code"} onClick={() => setMarkdownView("code")}>Code</button>
              <button type="button" aria-pressed={markdownView === "rendered"} onClick={() => setMarkdownView("rendered")}>Rendered</button>
            </div>}
            <button className="icon-button" type="button" onClick={onClose} aria-label="Close diff"><X aria-hidden="true" /></button>
          </div>
        </header>
        {textPair ? isMarkdownFilePath(change.path) && markdownView === "rendered" ? <div className="file-diff-rendered-columns">
          <section aria-label="Before"><strong>Before</strong><MarkdownContent sourcePath={change.path}>{textPair.before}</MarkdownContent></section>
          <section aria-label="After"><strong>After</strong><MarkdownContent sourcePath={change.path}>{textPair.after}</MarkdownContent></section>
        </div> : <MonacoDiffEditor before={textPair.before} after={textPair.after} filePath={change.path} activeAnnotation={annotationComposer?.activeAnnotation} workspaceId={annotationComposer?.workspaceId} sessionUrl={annotationComposer?.sessionUrl} onAsk={annotationComposer?.askAboutFileAnnotation} onRemoveAnnotation={() => annotationComposer?.removeFileAnnotation(change.path)} /> : <div className="file-diff-state">{previewLoading ? "Loading file…" : previewError ?? "No comparable text was included for this file change."}</div>}
      </section>
    </div>;

}

export function fileChangeItemFromPatchCommand(ctx, item) {
    const { parseApplyPatchChanges } = ctx;
    const changes = parseApplyPatchChanges(item.command);
    if (changes.length === 0) {
        return null;
    }
    return {
        id: item.id,
        originThreadId: item.originThreadId,
        originTurnId: item.originTurnId,
        eventType: item.eventType,
        itemType: "file_change",
        changes,
        status: item.status,
        sourceItemType: "command_execution"
    };

}

export function parseApplyPatchChanges(ctx, command) {
    const { applyPatchLinesToTextPair, readApplyPatchBody } = ctx;
    const patch = readApplyPatchBody(command);
    if (!patch) {
        return [];
    }
    const changes = [];
    let current = null;
    function finishCurrent() {
        if (!current) {
            return;
        }
        const patchText = current.lines.join("\n").replace(/\n$/, "");
        const change = { path: current.path, kind: current.kind };
        if (current.kind === "add") {
            change.after = current.lines
                .filter((line) => line.startsWith("+"))
                .map((line) => line.slice(1))
                .join("\n");
        }
        else if (current.kind === "update") {
            const textPair = applyPatchLinesToTextPair(current.lines);
            if (textPair) {
                change.before = textPair.before;
                change.after = textPair.after;
            }
            else if (patchText) {
                change.patch = patchText;
            }
        }
        else if (patchText) {
            change.patch = patchText;
        }
        changes.push(change);
        current = null;
    }
    for (const line of patch.replace(/\r\n/g, "\n").split("\n")) {
        const addMatch = /^\*\*\* Add File: (.+)$/.exec(line);
        const updateMatch = /^\*\*\* Update File: (.+)$/.exec(line);
        const deleteMatch = /^\*\*\* Delete File: (.+)$/.exec(line);
        if (addMatch || updateMatch || deleteMatch) {
            finishCurrent();
            current = {
                path: (addMatch?.[1] ?? updateMatch?.[1] ?? deleteMatch?.[1] ?? "").trim(),
                kind: addMatch ? "add" : deleteMatch ? "delete" : "update",
                lines: []
            };
            continue;
        }
        if (line.startsWith("*** End Patch")) {
            finishCurrent();
            continue;
        }
        if (current && !line.startsWith("*** Begin Patch")) {
            current.lines.push(line);
        }
    }
    finishCurrent();
    return changes.filter((change) => change.path);

}

export function readApplyPatchBody(ctx, command) {
    const {  } = ctx;
    if (typeof command !== "string") {
        return "";
    }
    const begin = command.indexOf("*** Begin Patch");
    const end = command.lastIndexOf("*** End Patch");
    if (begin === -1 || end === -1 || end < begin) {
        return "";
    }
    return command.slice(begin, end + "*** End Patch".length);

}

export function applyPatchLinesToTextPair(ctx, lines) {
    const {  } = ctx;
    const before = [];
    const after = [];
    let hasPatchLine = false;
    for (const line of lines) {
        if (line.startsWith("@@") || line.startsWith("*** ")) {
            continue;
        }
        if (line.startsWith("+")) {
            after.push(line.slice(1));
            hasPatchLine = true;
            continue;
        }
        if (line.startsWith("-")) {
            before.push(line.slice(1));
            hasPatchLine = true;
            continue;
        }
        if (line.startsWith(" ")) {
            const text = line.slice(1);
            before.push(text);
            after.push(text);
            hasPatchLine = true;
        }
    }
    return hasPatchLine ? { before: before.join("\n"), after: after.join("\n") } : null;

}

export function commandStatus(ctx, item) {
    const {  } = ctx;
    if (item.status === "in_progress" || item.status === "inProgress") {
        return { label: "Running", tone: "cmd-status-running" };
    }
    if (item.status === "completed" && (item.exitCode === undefined || item.exitCode === 0)) {
        return { label: "Completed", tone: "cmd-status-ok" };
    }
    if (item.status === "completed") {
        return { label: `Exit ${item.exitCode ?? "?"}`, tone: "cmd-status-error" };
    }
    return { label: item.status || "Failed", tone: "cmd-status-error" };

}

export function collectFileChanges(ctx, items) {
    const {  } = ctx;
    const authoritativeItems = items.filter((item) => item.itemType === "file_change" && item.authoritative === true && Array.isArray(item.changes));
    const selectedItems = authoritativeItems.length > 0 ? [authoritativeItems.at(-1)] : items;
    const changesByPath = new Map();
    for (const item of selectedItems) {
        if (item.itemType !== "file_change") {
            continue;
        }
        for (const change of item.changes) {
            if (change.path) {
                changesByPath.set(change.path, change);
            }
        }
    }
    return [...changesByPath.values()];

}

export function formatTurnDuration(ctx, durationMs) {
    const {  } = ctx;
    if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
        return "unknown";
    }
    if (durationMs < 1_000) {
        return `${Math.max(1, Math.round(durationMs))}ms`;
    }
    if (durationMs < 60_000) {
        return `${(durationMs / 1_000).toFixed(1).replace(/\.0$/, "")}s`;
    }
    const minutes = Math.floor(durationMs / 60_000);
    const seconds = Math.round((durationMs % 60_000) / 1_000);
    return seconds === 60 ? `${minutes + 1}m` : `${minutes}m ${seconds}s`;

}

export function messageTimingLabel(ctx, message, now) {
    const { formatMessageTimestamp, formatTurnDuration } = ctx;
    if (message.role === "user") {
        return message.createdAt ? `Sent ${formatMessageTimestamp(message.createdAt)}` : "";
    }
    if (message.role !== "assistant") {
        return "";
    }
    if (message.turnStatus === "running") {
        const startedAt = Date.parse(message.createdAt ?? "");
        return Number.isFinite(startedAt) ? `Running for ${formatTurnDuration(Math.max(0, now - startedAt))}` : "Running";
    }
    if (message.turnStatus === "done") {
        const duration = formatTurnDuration(message.executionDurationMs);
        return message.completedAt ? `Completed ${formatMessageTimestamp(message.completedAt)} cost ${duration}` : `Completed cost ${duration}`;
    }
    return "";

}

export function formatMessageTimestamp(ctx, timestamp) {
    const {  } = ctx;
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) {
        return "";
    }
    return new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
    }).format(date);

}

export function summarizeFileChangeItem(ctx, item) {
    const { fileChangeStatusLabel } = ctx;
    const counts = item.changes.reduce((acc, change) => {
        if (change.kind === "add")
            acc.added += 1;
        else if (change.kind === "delete")
            acc.deleted += 1;
        else
            acc.edited += 1;
        return acc;
    }, { added: 0, deleted: 0, edited: 0 });
    const parts = [
        counts.edited > 0 ? `${counts.edited} edited` : "",
        counts.added > 0 ? `${counts.added} added` : "",
        counts.deleted > 0 ? `${counts.deleted} deleted` : ""
    ].filter(Boolean);
    const countLabel = item.changes.length === 1 ? "1 file changed" : `${item.changes.length} files changed`;
    return {
        label: parts.length > 0 ? `${countLabel} · ${parts.join(", ")}` : countLabel,
        status: fileChangeStatusLabel(item.status)
    };

}

export function fileChangeStatusLabel(ctx, status) {
    const {  } = ctx;
    if (status === "completed")
        return "Ready";
    if (status === "in_progress" || status === "inProgress")
        return "Editing";
    if (status === "failed")
        return "Failed";
    return status || "Updated";

}

export function fileChangeLabel(ctx, kind) {
    const {  } = ctx;
    if (kind === "add")
        return "Added";
    if (kind === "delete")
        return "Deleted";
    return "Edited";

}

export function fileChangeTone(ctx, kind) {
    const {  } = ctx;
    if (kind === "add")
        return "add";
    if (kind === "delete")
        return "delete";
    return "update";

}

export function hasChangeText(ctx, change) {
    const { readChangeText } = ctx;
    return (readChangeText(change, ["before", "beforeText", "beforeContent", "oldContent", "previousContent", "original"]) !== undefined ||
        readChangeText(change, ["after", "afterText", "afterContent", "newContent", "currentContent", "updated"]) !== undefined ||
        readChangeText(change, ["diff", "patch", "unifiedDiff"]) !== undefined);

}
