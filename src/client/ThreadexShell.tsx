// @ts-nocheck
import { DEFAULT_MODEL, crossesModelGroup } from "../modelCatalog";
import { FREEHAND_PREVIEW_DISABLED_REASON } from "../freehandPreview";
import { ModelGroupSwitchDialog } from "./ModelGroupSwitchDialog";
import { SessionLoadingIndicator } from "./SessionLoadingIndicator";
import { effectiveSessionComposerModel, enableSessionComposerOverride, inheritSessionComposerModel, roundtableSessionModelPreferences, sessionModelConfirmationMatches } from "./sessionComposerModel";
import { readSessionGearOverride, saveSessionGearOverride, readWorkspaceGearPreferences, saveWorkspaceGearPreferences } from "./workspaceGearPreferences";
import { ActorAvatar } from "./ActorAvatar";
import { promptOriginTriggerLabel } from "./promptOrigin";
import { CurrentDomainActorsProvider } from "./CurrentDomainActorsContext";
import { listenToNavigation } from "./navigation";
import { useActionNotifications } from "./actionNotifications";
import { WorkspaceActionNotifications } from "./WorkspaceActionNotifications";
import { ProjectBlockersButton, TaskBlockersButton, requestOpenBlockers } from "./ActorBlockers";
import { taskBlockers, visibleBlockers } from "./actorBlockerPresentation";
import { useEffect as useReactEffect, useEffectEvent, useLayoutEffect as useReactLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { MarkdownWorkspaceContext } from "./MarkdownContent";
import { CODEX_FOLLOWUP_EVENT } from "./codexFollowup";
import { BLOCKER_TO_COMPOSER_EVENT, type BlockerComposerRequest } from "./blockerComposer";
import { COMPOSER_SELECTION_EVENT } from "./composerSelection";
import { Flame, Repeat2, FolderOpen, Play, GitPullRequestCreateArrow } from "lucide-react";
import { TurnGrillPanel, useGrilledTurns } from "./TurnGrillPanel";
import { FileEditIcon } from "./FileEditIcon";
import { openProjectFiles } from "./ProjectFilesViewer";
import { SessionChangesPopover } from "./SessionChangesPopover";
import { SessionHeaderTarget } from "./sessionHeaderTarget";
import { SideChatPanel } from "./SideChatPanel";
import { ComposerAttachmentPicker } from "./attachments";
import { ActorRoundtableSourceLink } from "./ActorRoundtables";
import { SessionPickOwnerButton } from "./SessionPickOwnerButton";
import { SessionOwnerBadges } from "./SessionOwnerBadges";
import { ConcurrentPanel } from "./ConcurrentPanel";
import { RoundtableSettings, RoundtableTurn, useRoundtable } from "./Roundtable";
import { roundtableReviewDisplay } from "../roundtable";
import { Bot, Users, HatGlasses, Plug } from "lucide-react";
import { ForkedTurns } from "./ForkedTurns";
import "./ForkedTurns.css";
import { isCollaborationMemberEnded } from "../collaboration";
import { parseConcurrentMessage } from "./ConcurrentMessage";
import { WorkspaceManagerApprovals, WorkspaceManagerBackgroundUpdateIndicator, WorkspaceManagerDashboard, WorkspaceManagerFollowUp, WorkspaceManagerHistory, WorkspaceManagerReturnLink, WorkspaceManagerTaskBadges, WorkspaceManagerView, useWorkspaceManager, useWorkspaceManagerDashboard } from "./WorkspaceManagerPanel";
import { mergeManagerHistory, sessionSnapshotUrl } from "./workspaceManagerHistory";
import { recentWorkspaceManagerMessages, recentWorkspaceManagerTurns, WORKSPACE_MANAGER_MODEL, WORKSPACE_MANAGER_EFFORT } from "../workspaceManager";
import { apiJson } from "./apiClient";
import { ManagerWorkspace } from "./ManagerWorkspace";
import { ActorView } from "./ActorView";
import { DomainActorIdentity } from "./DomainActorIdentity";
import { ActorListPanel, SidebarViewTabs, defaultSidebarView, readSidebarView, useDomainActorSummary, workerProjectGroups, writeSidebarView } from "./ActorListPanel";
import { UNASSIGNED_ACTOR_PROJECT, mostRecentlyActiveGroupChatKey, showProjectGroupChat } from "../domainActors";
import "./ActorView.css";
import { ResponseQuotePopover } from "./ResponseQuotePopover";
import { ComposerFrame, ComposerGearSelector, ComposerSurface, ComposerToolbar, type ChatGptHarness } from "./ComposerFrame";
import { formatAccountTier, formatQuotaWindowReset } from "./accountFormatters";
import { BrowserBridgeSettingsPanel } from "./BrowserBridgeSettingsPanel";
import { AutoModelSettingsPanel } from "./AutoModelSettingsPanel";
import { HelperModelsSettingsPanel } from "./HelperModelsSettingsPanel";
import { AgentActorsSettingsPanel } from "./AgentActorsSettingsPanel";
import { ClaudeAccountRows, ClaudeAccountsSection, ClaudeLoginForm, useClaudeAccounts } from "./ClaudeAccountsSection";
import "./styles/claude-accounts.css";
import { AgyAccountRows, AgyAccountsSection, AgyLoginForm, useAgyAccounts } from "./AgyAccountsSection";
import { KiroAccountRows, KiroAccountsSection, KiroLoginForm, useKiroAccounts } from "./KiroAccountsSection";
import { HeaderAccountQuotaGroups, buildHeaderAccountQuotaGroups } from "./headerAccountQuotaGroups";
import "./styles/agy-accounts.css";
import { GlobalInstructionsSettingsPanel } from "./GlobalInstructionsSettingsPanel";
import { GlobalAgentToolsSettingsPanel } from "./GlobalAgentToolsSettingsPanel";
import { SecuritySettingsPanel } from "./Security";
import { ComposerSuggestionMenu, ComposerSuggestionSettingsPanel, composerSuggestionOptionId, findComposerSuggestionTrigger, loadComposerSuggestionKeywords } from "./ComposerSuggestions";
import { SessionActorMentionChips, useSessionActorMentions } from "./SessionActorMentions";
import { registerBrowserContextReceiver, threadexBrowserContextReceiverName } from "./browserContextReceiver";
import { parseTurnIssueContext, turnIssueContextAttachmentName } from "./turnIssueCopy";
import { consumeVsCodeAnnotation } from "./vscodeAnnotationBridge";
import { useVsCodeAnnotationInbox } from "./useVsCodeAnnotationInbox";
import { collectFileChanges, formatTurnDuration } from "./sessionHelpers02";
import { turnDurationMs } from "./sessionHelpers03";
import { installGlobalFileDrop } from "./globalFileDrop";
import { useCloseMiddlePanel, useCompactLayout, useOpenMiddlePanel, useSetRunningSessionCount } from "./ResponsiveLayout";
import { ProcessCommandDialog } from "./ProcessCommandDialog";
import { useSubmissionSending } from "./useSubmissionSending";
import { readPendingSubmissions, removePendingSubmission, savePendingSubmission } from "./pendingSubmissions";
import { UnconfirmedPrompts } from "./UnconfirmedPrompts";
import { partitionPendingQueueMessages } from "./pendingQueuePresentation";
import { transcriptWindow, TRANSCRIPT_PAGE_TURNS } from "./transcriptWindow";
import "./transcriptWindow.css";

function sessionPopoverPosition(bounds, width) {
    const gap = 4;
    if (bounds.right + gap + width <= window.innerWidth - 16) {
        const top = Math.max(16, Math.min(bounds.top, window.innerHeight - 240));
        return { top, left: bounds.right + gap, maxHeight: window.innerHeight - top - 16 };
    }
    const left = Math.max(16, Math.min(bounds.left, window.innerWidth - width - 16));
    const below = window.innerHeight - bounds.bottom - gap - 16;
    const above = bounds.top - gap - 16;
    return below >= above
        ? { top: bounds.bottom + gap, left, maxHeight: Math.max(0, below) }
        : { bottom: window.innerHeight - bounds.top + gap, left, maxHeight: Math.max(0, above) };
}

import { usePendingQueueComposer } from "./usePendingQueueComposer";
function shortReasoningEffort(effort) {
  const normalized = typeof effort === "string" ? effort.trim().toLowerCase() : "";
  if (normalized === "ultra") return "U";
  if (normalized === "max") return "MX";
  if (normalized === "xhigh") return "XH";
  if (normalized === "high") return "H";
  if (normalized === "medium") return "M";
  if (normalized === "low") return "L";
  return normalized ? normalized.slice(0, 2).toUpperCase() : "";
}

function formatPromptExecutionDuration(durationMs, isRunning) {
    if (!Number.isFinite(durationMs) || durationMs < 0) {
        return isRunning ? "Running…" : "Not recorded";
    }
    return formatTurnDuration({}, durationMs);
}

/** Server refreshes quota every 30s by default; reading it back more often shows nothing new. */
const ACCOUNT_POPOVER_POLL_MS = 15_000;
/** Database-only re-read of stored account quota for the header button while the popover is closed. */
const HEADER_ACCOUNT_QUOTA_POLL_MS = 60_000;
export function ThreadexShell(ctx) {
    const setRunningSessionCount = useSetRunningSessionCount();
    const compactLayout = useCompactLayout();
    const closeMiddlePanel = useCloseMiddlePanel();
    const openMiddlePanel = useOpenMiddlePanel();
  const { APPROVAL_POLICY_OPTIONS, AUTO_MODEL_VALUE, Activity, ApprovalEvent, ArrowDown, ArrowLeft, ArrowUp, BetweenHorizontalStart, AttachmentList, CONTEXT_FORK_TAG_LABEL, CheckCircle2, CheckSquare2, ChevronDown, ChevronRight, Circle, Clock3, CompletedTurn, Copy, Cpu, Database, Diff, EFFORT_OPTIONS, ExternalLink, FileAnnotationComposerContext, FileText, Folder, FORCE_PLAN_TAG_LABEL, GOAL_MODE_TAG_LABEL, GitFork, InlineLinkComposer, ListChecks, LiveEventList, Loader2, MAX_ATTACHMENTS, MESSAGE_BOTTOM_THRESHOLD, MODEL_OPTIONS, MarkdownContent, MessageTimeline, Pencil, Plus, ProfileSettingsPanel, Quote, ResponseAnnotationList, RotateCcw, Search, Send, ServerPrefixPanels, Settings, ShieldCheck, Square, StatusUpdateIndicator, Target, TerminalSquare, TodoPanel, Trash2, ULTRA_EFFORT_OPTIONS, User, UserPlus, X, _Fragment, _jsx, _jsxs, accountIdentityLabel, accountNeedsLogin, accountResetCredits, annotationLabel, appActions01, appActions02, appActions03, appActions04, appActions05, appActions06, approvalEventToLiveItem, browserBridgeContextAttachmentName, buildCodexReference, buildMessageIndicatorMarks, capitalize, compareSessionRecordsByUpdated, createSystemMessage, displaySessionTitle, earliestExpiringResetCredit, fileChangeItemFromPatchCommand, findSlashTrigger, formatAccountSelectLabel, formatBytes, formatLoadBalanceAccountLabel, formatQuotaPercent, formatQuotaRemaining, formatQuotaReset, formatQuotaStatus, formatResetCreditExpiry, formatTimestamp, formatTimestampShort, formatTokenCount, getSessionExecutionStatus, getWorkspaceTabSummary, groupSessionsByBaseDir, hasVisibleTodoPlan, highlightSessionSearchText, isTodoPlanAwaitingClarification, latestTurnIssueTracker, messageIndicatorMarkTop, messageTimingLabel, modelOptionLabel, movePendingModelPreferences, moveStoredComposerDraft, normalizeComposerDraft, normalizeSessionModelPreferences, normalizeStoredApprovalPolicy, parseBrowserBridgeContext, parseResponseAnnotations, patchStoredComposerDraft, pendingPromptForSubscription, promptDisplayMetadata, queuedPromptSessionKey, quotaWindowsByDuration, readOptionalNavigationTarget, readPendingModelPreferences, readStoredComposerDraft, readStoredModelSelector, readStoredSession, removePendingModelPreferencesIfMatches, sessionExecutionStatusLabel, shortId, shouldRenderMessageTimeline, summarizeTitle, supportsUltraEffort, useCallback, useEventStore, useMemo, useRef, useSessionEffects, useState, writeStoredSession, writePendingModelPreferences, appendSteerSegment, appendTextSegment, applyLiveItemToMessage, approvalDecisionLabel, approvalRecordToLiveItem, cleanLoginUrlValue, composerLinkToken, describeCodexEvent, describeStreamItem, developerInstructionRecordFromPayload, developerInstructionsIndicateForcePlan, elementForSelectionNode, eventStore, finalizeTerminalAssistantMessage, findAssistantMessageId, findUserMessageForTurn, formatComposerLinkMarkdown, formatResponseAnnotationsPrompt, getCodexEventName, isAccountLoginRequiredMessage, isApprovalLiveItem, isCodexTurnCompletedEvent, isInactiveSteerResponse, isLikelyBackendDisconnect, isNoRolloutFoundMessage, itemEventRank, liveItemKey, mergeDeveloperInstructionRecords, moveQueuedPromptInList, moveQueuedPromptToTarget, navigationUrl, nextPastedTextFileName, parseCodexReference, parsePastedHttpUrl, pendingAssistantMessages, promoteQueuedPromptToSteer, readApiError, readAttachment, readEventStream, readNavigationTarget, readRecord, readStringField, reorderPendingTurnMessages, replaceComposerLinkTokens, resetOutcomeLabel, resizeEditor, sessionTurnsToMessages, setsEqual, shouldCompactPastedText, sleep, slugify, toSessionPageState, upsertPendingApprovalItem } = ctx;
    function renderPromptTags(prompt, className = "") {
        const metadata = promptDisplayMetadata(prompt?.rawContent ?? prompt?.content);
        const contextFork = prompt?.contextFork === true || metadata.contextFork;
        const goalMode = prompt?.executionMode === "goal" || metadata.goalMode;
        const loopMode = prompt?.executionMode === "loop";
        if (!prompt?.forcePlan && !prompt?.managedMode && !contextFork && !goalMode && !loopMode) {
            return null;
        }
        return (_jsxs("div", { className: className ? `prompt-tags ${className}` : "prompt-tags", children: [
                prompt.managedMode && _jsxs("span", { className: "prompt-tag", title: prompt.managedModeForced ? "Managed mode was forced on: actor turns on Sol/Opus or Astra/Fable tier models always use it" : "Managed mode was enabled for this turn", children: [_jsx(HatGlasses, { size: 12, "aria-hidden": "true" }), "Managed mode"] }),
                prompt.forcePlan && _jsx("span", { className: "prompt-tag", "data-tone": "plan", children: FORCE_PLAN_TAG_LABEL }),
                contextFork && _jsx("span", { className: "prompt-tag", "data-tone": "fork", children: CONTEXT_FORK_TAG_LABEL }),
                goalMode && _jsx("span", { className: "prompt-tag", "data-tone": "goal", children: GOAL_MODE_TAG_LABEL }),
                loopMode && _jsx("span", { className: "prompt-tag", "data-tone": "loop", children: "Loop mode" })
            ] }));
    }
    function renderPromptOrigin(prompt) {
        const origin = prompt?.promptOrigin;
        if (!origin) return null;
        const actor = origin.sourceActorId ? actorSummary.summary?.actors?.find((entry) => entry.id === origin.sourceActorId) : null;
        const name = actor?.name ?? origin.sourceActorName ?? origin.sourceActorId;
        const sourceSessionId = origin.sourceSessionId;
        const dispatcherId = origin.dispatcherActorId && origin.dispatcherActorId !== origin.sourceActorId ? origin.dispatcherActorId : undefined;
        const dispatcherName = dispatcherId ? actorSummary.summary?.actors?.find((entry) => entry.id === dispatcherId)?.name ?? dispatcherId : undefined;
        const trigger = `${origin.trigger ? ` (${origin.trigger})` : ""}${dispatcherName ? `, dispatched by ${dispatcherName}` : ""}`;
        const triggerLabel = promptOriginTriggerLabel(origin.trigger);
        const avatar = name ? _jsx(ActorAvatar, { actor: { id: origin.sourceActorId ?? name, name, avatar: actor?.avatar }, decorative: true }) : null;
        if (!sourceSessionId) {
            if (!name) return null;
            const label = `Prompt sent by actor ${name}${trigger}`;
            return _jsxs("span", { className: "prompt-turn-origin", title: label, "aria-label": label, children: [avatar, _jsx("span", { className: "prompt-turn-origin-kind", children: triggerLabel }), _jsx("span", { className: "prompt-turn-origin-name", children: name })] });
        }
        const label = name
            ? `Prompt sent by actor ${name} from session ${sourceSessionId}${trigger}. Open source session`
            : `Prompt sent from session ${sourceSessionId}${trigger}. Open source session`;
        return _jsxs("button", { type: "button", className: "prompt-turn-origin", title: label, "aria-label": label,
            onClick: (event) => { event.stopPropagation(); void switchToSessionById(sourceSessionId, { label: "source session" }); },
            onKeyDown: (event) => event.stopPropagation(), children: [
            avatar,
            _jsx("span", { className: "prompt-turn-origin-kind", children: triggerLabel }),
            _jsx("span", { className: "prompt-turn-origin-name", children: name ?? "Source session" }),
            _jsx(ExternalLink, { "aria-hidden": "true" })
        ] });
    }
    function renderPromptModelBadge(prompt) {
        const model = typeof prompt?.model === "string" ? prompt.model.trim() : "";
        const pending = prompt?.turnStatus === "todo";
        const title = model
            ? `Model used: ${model}${prompt.reasoningEffort ? ` · reasoning effort: ${prompt.reasoningEffort}` : ""}`
            : pending ? "Model will be recorded when this turn starts" : "Model was not recorded for this turn";
        return (_jsxs("span", { className: "prompt-turn-model prompt-turn-toolbar-model", "data-model-recorded": model ? "true" : "false", title, children: [
            model && (prompt.autoModelProvider === "typesafe"
                ? _jsx("span", { className: "prompt-turn-auto-prefix", "data-provider": "typesafe", "data-low-confidence": prompt.autoModelConfidence !== undefined && prompt.autoModelConfidence < 0.3, children: "J " })
                : prompt.autoModel ? _jsx("span", { className: "prompt-turn-auto-prefix", children: "A " }) : null),
            model ? modelOptionLabel(model) : pending ? "Model pending" : "Model not recorded",
            model && prompt.reasoningEffort ? ` · ${shortReasoningEffort(prompt.reasoningEffort)}` : ""
        ] }));
    }
    const centralState = useEventStore();
    const restoredSession = useMemo(readStoredSession, []);
    const initialNavigationTarget = useMemo(readOptionalNavigationTarget, []);
    const restoredModelSelector = useMemo(() => readStoredModelSelector(restoredSession), [restoredSession]);
    const restoredComposerDraft = useMemo(() => readStoredComposerDraft(restoredSession?.sessionId ?? null), [restoredSession?.sessionId]);
    const [messages, setSessionMessages] = useState(() => {
        const restored = restoredSession?.messages.length ? restoredSession.messages : [createSystemMessage()];
        return initialNavigationTarget?.view === "workspace-chat" ? recentWorkspaceManagerMessages(restored) : restored;
    });
    const [input, setInputState] = useState(() => restoredComposerDraft.input);
    const [sessionId, setSessionId] = useState(restoredSession?.sessionId ?? null);
    const pendingComposer = usePendingQueueComposer(sessionId, (targetSessionId, turnId) => {
        void refreshSelectedSessionSnapshot(targetSessionId, turnId);
        scheduleLoadSessions();
    }, showToast);
    const [concurrentSelection, setConcurrentSelection] = useState(null);
    const [concurrentSending, setConcurrentSending] = useState(false);
    const [roundtableSending, setRoundtableSending] = useState(false);
    const roundtableRequestRef = useRef(null);
    const [concurrentRefreshToken, setConcurrentRefreshToken] = useState(0);
    const [concurrentView, setConcurrentView] = useState(null);
    const concurrentMember = concurrentView?.sessionId === sessionId
        ? concurrentView.group?.members.find(member => member.sessionId === sessionId) : null;
    const concurrentWorkerEnded = Boolean(concurrentMember && isCollaborationMemberEnded(concurrentView.group, concurrentMember.localId));
    const concurrentRequestRef = useRef(null);
    const concurrentSourceTurnId = concurrentSelection?.sessionId === sessionId ? concurrentSelection.turnId : null;
    function toggleConcurrent(turnId = null) {
        roundtable.disable();
        const source = turnId ?? messages.filter(message => message.role === "assistant" && message.turnStatus === "done" && message.turnId).at(-1)?.turnId;
        if (!source) { showToast("Complete a turn before starting concurrent work."); return; }
        if (!messages.some(message => message.role === "assistant" && message.turnId === source && message.turnStatus === "done")) {
            showToast("Complete this turn before starting concurrent work.");
            return;
        }
        setConcurrentSelection(current => current?.sessionId === sessionId && (turnId === null || current.turnId === source)
            ? null : { sessionId, turnId: source });
        setForkNextPrompt(false);
        inputEditorRef.current?.focus();
    }
    function renderConcurrentIcon(turnId, completed = true, composer = false) {
        if (managerMode || !sessionId) return null;
        if (composer) completed = messages.some(message => message.role === "assistant" && message.turnStatus === "done" && message.turnId);
        if (!completed) return null;
        const active = composer ? Boolean(concurrentSourceTurnId) : concurrentSourceTurnId === turnId;
        return _jsx("button", { className: `${composer ? "composer-icon" : "message-action-icon"} concurrent-icon`, type: "button",
            title: concurrentSending ? "A Concurrent run is being started."
                : editingQueuedPromptReason ?? (composer ? "Concurrent from the previous completed turn" : "Concurrent from this turn"),
            "aria-label": composer ? "Concurrent from previous turn" : "Concurrent from this turn", "aria-pressed": active,
            "data-active": active ? "true" : undefined, disabled: !completed || concurrentSending || Boolean(pendingComposer.edit),
            onClick: event => { event.stopPropagation(); toggleConcurrent(composer ? null : turnId); }, children: _jsx(GitPullRequestCreateArrow, { "aria-hidden": "true" }) });
    }
    const submissionSending = useSubmissionSending(sessionId);
    const submissionReason = submissionSending ? "A prompt is being submitted."
        : concurrentSending ? "A Concurrent run is being started."
        : roundtableSending ? "A round table is being started."
        : pendingComposer.busy ? "A queued prompt change is being saved."
        : undefined;
    const isSubmitting = Boolean(submissionReason);
    const [managerHistoryOpen, setManagerHistoryOpen] = useState(false);
    const [threadId, setThreadId] = useState(restoredSession?.threadId ?? null);
    const [activeTurnId, setActiveTurnId] = useState(restoredSession?.activeTurnId ?? null);
    const [status, setStatus] = useState(restoredSession?.status ?? "Idle");
    const [composerSubmissionError, setComposerSubmissionError] = useState(null);
    // Pending cross-provider (Claude Code <-> Codex) send awaiting the user's confirmation.
    const [modelGroupSwitch, setModelGroupSwitch] = useState(null);
    const sessionComposerModelRef = useRef(null);
    const composerFastModeOverrideRef = useRef<{ viewKey: number; enabled: boolean } | null>(null);
    const [, refreshSessionComposerModel] = useState(0);
    function setSessionComposerModel(value) {
        sessionComposerModelRef.current = value;
        // A view-key bump clears the live binding while navigation is pending.
        // Keep the stored selection until the destination snapshot is known.
        if (value) saveSessionGearOverride(value.override ? { sessionId: value.sessionId, activeGearIndex: value.override.activeGearIndex } : null);
        refreshSessionComposerModel(revision => revision + 1);
    }
    function setComposerSubmissionStatus(value) {
        setStatus(value);
        if (typeof value === "string" && value.startsWith("Prompt not sent:")) {
            setComposerSubmissionError({ sessionId, message: value });
        }
    }
    const [clockNow, setClockNow] = useState(() => Date.now());
    const [runningTurnIds, setRunningTurnIds] = useState(() => new Set());
    const [stoppingTurnIds, setStoppingTurnIds] = useState(() => new Set());
    const [isSteering, setIsSteering] = useState(false);
    const [toastMessage, setToastMessage] = useState(null);
    const [gearProfiles, setGearProfiles] = useState(() => restoredModelSelector.gearProfiles);
    const [activeGearIndex, setActiveGearIndex] = useState(() => restoredModelSelector.activeGearIndex);
    const [sessionAutoModel, setSessionAutoModel] = useState(null);
    const [attachments, setAttachments] = useState([]);
    const [composerResponseQuote, setComposerResponseQuote] = useState(null);
    const [sessionTab, setSessionTab] = useState(() => ({ sessionId: null, value: "turns" }));
    const [managerMode, setManagerMode] = useState(false);
    const [sessionHeaderTarget, setSessionHeaderTarget] = useState(null);
    const [managerPanelWorkspace, setManagerPanelWorkspace] = useState(() => initialNavigationTarget?.groupChat && initialNavigationTarget.sessionId ? initialNavigationTarget.workspaceId : null);
    const [managerPanelTarget, setManagerPanelTarget] = useState(() => initialNavigationTarget?.groupChat ? initialNavigationTarget.sessionId : null);
    const [managerPanelReset, setManagerPanelReset] = useState(0);
    const managerPanelWorkspaceRef = useRef(managerPanelWorkspace);
    function clearManagerPanel() {
        managerPanelWorkspaceRef.current = null;
        setManagerPanelWorkspace(null);
        setManagerPanelTarget(null);
        setManagerPanelReset(value => value + 1);
    }
    async function openManagerSession(record) {
        managerPanelWorkspaceRef.current = record.workspaceId;
        setManagerPanelWorkspace(record.workspaceId);
        setManagerPanelTarget(record.id);
        await switchSession(record, { managerPreview: true });
        if (sessionIdRef.current !== record.id) throw new Error("Session did not load. Please retry.");
    }
    function closeManagerSession() {
        void toggleWorkspaceManager(true, "push");
    }
    const managerModeRef = useRef(false);
    const managerSessionRef = useRef(null);
    const managerHistorySnapshotRef = useRef(null);
    const managerHistoryLoadingRef = useRef(null);
    const [managerHistoryState, setManagerHistoryState] = useState(null);
    const [managerNavigationRevision, setManagerNavigationRevision] = useState(0);
    const managerEntryRequest = useRef(readNavigationTarget().view === "workspace-chat");
    // Project group chat shown in the group chat view (docs/actor-project-chats.md). A link
    // without a chat key is an older workspace group chat link: the Unassigned chat.
    const [groupChatKey, setGroupChatKeyValue] = useState(() => readNavigationTarget().chat ?? UNASSIGNED_ACTOR_PROJECT);
    const groupChatKeyRef = useRef(groupChatKey);
    function setGroupChatKey(key) {
        groupChatKeyRef.current = key;
        setGroupChatKeyValue(key);
    }
    // Workspace ID set by a user-initiated workspace switch: until that workspace's summary arrives the
    // group chat area shows a loading state (not the Unassigned chat), then its most recently active group
    // chat opens (replacing the URL entry). Dropped on any other chat choice or navigation.
    const [autoGroupChatWorkspace, setAutoGroupChatWorkspaceValue] = useState(null);
    const autoGroupChatRef = useRef(null);
    function setAutoGroupChatWorkspace(workspaceId) {
        autoGroupChatRef.current = workspaceId;
        setAutoGroupChatWorkspaceValue(workspaceId);
    }
    // Third shell view: one domain actor's sessions and dialog. It is
    // sessionless and mutually exclusive with Manager mode and a session.
    const [actorView, setActorView] = useState(null);
    const actorViewRef = useRef(null);
    // Actor id requested by the URL (boot or popstate) until the view opens.
    const actorEntryRequest = useRef(readNavigationTarget().actorId ?? null);
    const sessionlessView = managerMode || actorView !== null;
    function clearActorView() {
        actorEntryRequest.current = null;
        actorViewRef.current = null;
        setActorView(null);
    }
    const setMessages = useCallback((next) => setSessionMessages(current => {
        const updated = typeof next === "function" ? next(current) : next;
        return managerModeRef.current || managerEntryRequest.current ? recentWorkspaceManagerMessages(updated, Infinity) : updated;
    }), []);
    function sessionSnapshotMessages(turns, ...args) {
        return sessionTurnsToMessages(managerModeRef.current || managerEntryRequest.current ? recentWorkspaceManagerTurns(turns, Infinity) : turns, ...args);
    }
    const managerReturnSessions = useRef(new Map());
    const managerNavigationBusy = useRef(false);
    const managerNavigationRequestRef = useRef(0);
    const workspaceSwitchRequestRef = useRef(0);
    const [managerOpening, setManagerOpening] = useState(false);
    const [managerOpenError, setManagerOpenError] = useState(null);
    useReactEffect(() => {
        const navigate = () => {
            managerNavigationRequestRef.current += 1;
            managerNavigationBusy.current = false;
            bumpViewKey();
            setManagerOpening(false);
            setManagerOpenError(null);
            const target = readOptionalNavigationTarget();
            clearManagerPanel();
            if (target?.groupChat && target.sessionId) {
                managerPanelWorkspaceRef.current = target.workspaceId;
                setManagerPanelWorkspace(target.workspaceId);
                setManagerPanelTarget(target.sessionId);
            }
            managerEntryRequest.current = target?.view === "workspace-chat";
            if (target?.groupChat) setGroupChatKey(target.chat ?? UNASSIGNED_ACTOR_PROJECT);
            managerModeRef.current = false;
            setManagerMode(false);
            // The entry effects below reopen Manager or the actor view; any
            // other target is an ordinary session loaded by useSessionEffects.
            clearActorView();
            actorEntryRequest.current = target?.view === "actor" ? target.actorId ?? null : null;
            setManagerNavigationRevision(value => value + 1);
        };
        return listenToNavigation(navigate);
    }, []);
    useReactEffect(() => { setSessionTab((current) => ({ sessionId, value: managerMode ? "dashboard" : actorView ? "actor-sessions" : current.value === "sessions" ? "sessions" : "turns" })); }, [sessionId, managerMode, actorView?.actorId]);
    useReactEffect(() => {
        if (!compactLayout) return;
        setSessionTab((current) => ["sessions", "dashboard", "actor-sessions"].includes(current.value) ? current : { ...current, value: "sessions" });
    }, [compactLayout]);
    const [responseQuotePopover, setResponseQuotePopover] = useState(null);
    const [sideChatAnnotations, setSideChatAnnotations] = useState([]);
    const [sideChatRunning, setSideChatRunning] = useState(false);
    const [revealSideChatRequest, setRevealSideChatRequest] = useState(null);
    useReactEffect(() => setSideChatAnnotations([]), [sessionId]);
    const [composerSessionLinks, setComposerSessionLinks] = useState([]);
    const [queuedPromptsBySession, setQueuedPromptsBySession] = useState(() => restoredSession?.queuedPromptsBySession ?? {});
    const [composerMode, setComposerMode] = useState("queue");
    const [forkNextPrompt, setForkNextPrompt] = useState(() => restoredComposerDraft.forkNextPrompt);
    useReactEffect(() => { if (forkNextPrompt) setConcurrentSelection(null); }, [forkNextPrompt]);
    const [forcePlanNextPrompt, setForcePlanNextPrompt] = useState(() => restoredComposerDraft.forcePlanNextPrompt);
    const [managedMode, setManagedMode] = useState(() => restoredComposerDraft.managedMode === true);
    const [executionMode, setExecutionMode] = useState(() => restoredComposerDraft.executionMode);
    const [freeHandSelection, setFreeHandSelection] = useState<{ viewKey: number; model: string } | null>(null);
    const [skillSuggestions, setSkillSuggestions] = useState([]);
    const [pathSuggestions, setPathSuggestions] = useState([]);
    const [pathSuggestionsScope, setPathSuggestionsScope] = useState(null);
    const [suggestionKeywords, setSuggestionKeywords] = useState([]);
    const [suggestionKeywordsWorkspaceId, setSuggestionKeywordsWorkspaceId] = useState(null);
    const [selectedSkills, setSelectedSkills] = useState([]);
    const [slashTrigger, setSlashTrigger] = useState(null);
    const [slashSuggestionIndex, setSlashSuggestionIndex] = useState(0);
    useReactEffect(() => {
        const receiveAnnotation = () => {
            const envelope = consumeVsCodeAnnotation();
            if (!envelope)
                return;
            setComposerResponseQuote((current) => [...(current ?? []), envelope.annotation]);
            setResponseQuotePopover(null);
            showToast("VS Code annotation added to this session");
            window.requestAnimationFrame(() => inputEditorRef.current?.focus());
        };
        receiveAnnotation();
        window.addEventListener("focus", receiveAnnotation);
        window.addEventListener("hashchange", receiveAnnotation);
        return () => {
            window.removeEventListener("focus", receiveAnnotation);
            window.removeEventListener("hashchange", receiveAnnotation);
        };
    }, []);
    const [composerSuggestionTrigger, setComposerSuggestionTrigger] = useState(null);
    const [composerSuggestionIndex, setComposerSuggestionIndex] = useState(-1);
    // @ workers in an ordinary session; the Manager history composer is read-only.
    const actorMentions = useSessionActorMentions(managerMode ? null : sessionId, input);
    const actorMentionSending = Boolean(actorMentions.sendingNames);
    const [isLoadingSkills, setIsLoadingSkills] = useState(false);
    const [isLoadingPathSuggestions, setIsLoadingPathSuggestions] = useState(false);
    const [promptEditor, setPromptEditor] = useState(null);
    const [promptDetails, setPromptDetails] = useState(null);
    const [turnDetailsTab, setTurnDetailsTab] = useState("input");
    const [turnRounds, setTurnRounds] = useState({
        turnId: null,
        status: "idle",
        events: [],
        total: 0,
        hasMore: false,
        error: ""
    });
    const [inlinePromptEditor, setInlinePromptEditor] = useState(null);
    const [messageIndicatorPositions, setMessageIndicatorPositions] = useState({});
    const [activePromptTurnIds, setActivePromptTurnIds] = useState(() => new Set());
    const [featuredPromptTurnId, setFeaturedPromptTurnId] = useState(null);
    const [isSessionSearchOpen, setIsSessionSearchOpen] = useState(false);
    const [isPendingWaitsOpen, setIsPendingWaitsOpen] = useState(false);
    const [sessionSearchQuery, setSessionSearchQuery] = useState("");
    const [sessionSearchResults, setSessionSearchResults] = useState([]);
    const [sessionSearchPage, setSessionSearchPage] = useState({
        offset: 0,
        limit: 20,
        hasMore: false,
        nextOffset: null,
        total: 0
    });
    const [isSearchingSessions, setIsSearchingSessions] = useState(false);
    const [newSessionProjectName, setNewSessionProjectName] = useState(null);
    const [newSessionProjectId, setNewSessionProjectId] = useState(null);
    const [resumeThreadId, setResumeThreadId] = useState(restoredSession?.resumeThreadId || restoredSession?.threadId || "");
    const sessionList = centralState.sessionPage.sessions;
    const [sessionExecutionStatuses, setSessionExecutionStatuses] = useState({});
    const [sessionTodo, setSessionTodo] = useState(null);
    const [parentSessionTodo, setParentSessionTodo] = useState(null);
    const activeWorkspaceId = centralState.workspaceSnapshot?.activeWorkspace?.id ?? null;
    const activeWorkspaceSessions = useMemo(() => activeWorkspaceId
        ? sessionList.filter((record) => record.workspaceId === activeWorkspaceId)
        : [], [activeWorkspaceId, sessionList]);
    const flatSessions = useMemo(() => [...activeWorkspaceSessions].sort(compareSessionRecordsByUpdated), [activeWorkspaceSessions]);
    const groupedSessions = useMemo(() => groupSessionsByBaseDir(sessionList, activeWorkspaceId), [activeWorkspaceId, sessionList]);
    const [collapsedSessionDirs, setCollapsedSessionDirs] = useState(() => new Set());
    const [selectedSessionIds, setSelectedSessionIds] = useState(() => new Set());
    const selectedSessionRecords = useMemo(() => flatSessions.filter((record) => selectedSessionIds.has(record.id)), [flatSessions, selectedSessionIds]);
    const [pendingApprovalSessionIds, setPendingApprovalSessionIds] = useState([]);
    const [processMonitorAction, setProcessMonitorAction] = useState(null);
    const [processCommandPrompt, setProcessCommandPrompt] = useState(null);
    const [processMonitorTab, setProcessMonitorTab] = useState("running");
    const registeredCommandIds = new Set(centralState.processMonitors.filter((monitor) => monitor.status === "available").map((monitor) => monitor.id));
    const visibleProcessMonitors = centralState.processMonitors.filter((monitor) => processMonitorTab === "available"
        ? monitor.status === "available"
        : monitor.status !== "available" && !(monitor.status === "exited" && monitor.sourceCommandId && registeredCommandIds.has(monitor.sourceCommandId)))
        .sort((left, right) => left.label.localeCompare(right.label)
            || left.created.localeCompare(right.created)
            || left.id.localeCompare(right.id));
    const [processMonitorLog, setProcessMonitorLog] = useState(null);
    const [waitSubscriptionAction, setWaitSubscriptionAction] = useState(null);
    const [activeSessionId, setActiveSessionId] = useState(null);
    const [workspaceList, setWorkspaceList] = useState([]);
    const [activeWorkspace, setActiveWorkspace] = useState(null);
    useReactEffect(() => setManagerHistoryOpen(false), [activeWorkspace?.id]);
    const managerView = useWorkspaceManager(activeWorkspace?.id);
    // The actor view's sessions panel reads the same task snapshot as the Manager dashboard.
    const managerDashboard = useWorkspaceManagerDashboard(managerMode || actorView || managerPanelWorkspace === activeWorkspace?.id ? activeWorkspace?.id : undefined);
    const actorSummary = useDomainActorSummary(activeWorkspace?.id);
    const sidebarActorCount = actorSummary.summary?.actors?.length ?? 0;
    // Tabs only appear once the workspace has an actor; without one the sidebar stays the session list.
    const sidebarTabsVisible = sidebarActorCount > 0;
    const [sidebarViewChoice, setSidebarViewChoice] = useState(null);
    const storedSidebarView = useMemo(() => activeWorkspace?.id ? readSidebarView(activeWorkspace.id) : null, [activeWorkspace?.id]);
    const chosenSidebarView = sidebarViewChoice && sidebarViewChoice.workspaceId === activeWorkspace?.id ? sidebarViewChoice.view : storedSidebarView;
    const sidebarView = sidebarTabsVisible ? chosenSidebarView ?? defaultSidebarView(actorSummary.summary) : "sessions";
    function changeSidebarView(view) {
        const workspaceId = activeWorkspace?.id;
        if (!workspaceId) return;
        writeSidebarView(workspaceId, view);
        setSidebarViewChoice({ workspaceId, view });
    }
    const [accountList, setAccountList] = useState([]);
    const [workspaceAccountList, setWorkspaceAccountList] = useState([]);
    const [workspaceAccountIds, setWorkspaceAccountIds] = useState([]);
    const [runningAccountIds, setRunningAccountIds] = useState([]);
    const [activeAccount, setActiveAccount] = useState(null);
    const [workspaceProjects, setWorkspaceProjects] = useState([]);
    const [isProjectPickerOpen, setIsProjectPickerOpen] = useState(false);
    const [isLoadingWorkspaceProjects, setIsLoadingWorkspaceProjects] = useState(false);
    const [workspaceProjectsError, setWorkspaceProjectsError] = useState("");
    const [approvalPolicy, setApprovalPolicy] = useState(() => normalizeStoredApprovalPolicy(restoredSession?.approvalPolicy));
    const [globalLoopEnabled, setGlobalLoopEnabled] = useState(false);
    const [globalLoopSaving, setGlobalLoopSaving] = useState(false);
    const globalLoopSavingRef = useRef(false);
    useReactEffect(() => {
        let disposed = false;
        const load = async () => {
            try {
                const response = await fetch("/api/loop-mode");
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.json();
                if (!disposed && !globalLoopSavingRef.current) setGlobalLoopEnabled(data.enabled === true);
            } catch (error) { if (!disposed) console.warn("Could not load Loop mode", error); }
        };
        void load();
        const timer = window.setInterval(() => void load(), 10000);
        return () => { disposed = true; window.clearInterval(timer); };
    }, []);
    async function toggleGlobalLoopMode() {
        if (globalLoopSavingRef.current) return;
        globalLoopSavingRef.current = true;
        setGlobalLoopSaving(true);
        try {
            const response = await fetch("/api/loop-mode", {
                method: "PUT", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ enabled: !globalLoopEnabled })
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            setGlobalLoopEnabled(data.enabled === true);
        } catch (error) { showToast(`Could not change Loop mode: ${String(error)}`); }
        finally { globalLoopSavingRef.current = false; setGlobalLoopSaving(false); }
    }
    const [isAccountPopoverOpen, setIsAccountPopoverOpen] = useState(false);
    const [resettingAccountId, setResettingAccountId] = useState(null);
    const [confirmingResetAccountId, setConfirmingResetAccountId] = useState(null);
    const [accountResetFeedback, setAccountResetFeedback] = useState({});
    const [deletingAccountId, setDeletingAccountId] = useState(null);
    const [pendingApprovalItems, setPendingApprovalItems] = useState([]);
    const [hoveredSession, setHoveredSession] = useState(null);
    const [achievingSessionIds, setAchievingSessionIds] = useState(() => new Set());
    const [hoveredProcessMonitor, setHoveredProcessMonitor] = useState(null);
    const [hoveredWorkspace, setHoveredWorkspace] = useState(null);
    const hoveredSessionCloseTimerRef = useRef(null);
    const sessionLongPressRef = useRef(null);
    const hoveredProcessMonitorCloseTimerRef = useRef(null);
    const [bindAccountId, setBindAccountId] = useState("");
    const [isSettingsOpen, setIsSettingsOpen] = useState(false);
    const [settingsSection, setSettingsSection] = useState("profile");
    const [profileWorkspaceId, setProfileWorkspaceId] = useState("");
    const [profileAccountId, setProfileAccountId] = useState("");
    const [profileAnalytics, setProfileAnalytics] = useState(null);
    const [profileAnalyticsError, setProfileAnalyticsError] = useState("");
    const [isLoadingProfileAnalytics, setIsLoadingProfileAnalytics] = useState(false);
    const [isAccountLoginOpen, setIsAccountLoginOpen] = useState(false);
    const [accountLoginMode, setAccountLoginMode] = useState("chatgpt");
    const [accountLoginTargetId, setAccountLoginTargetId] = useState(null);
    const claudeAccounts = useClaudeAccounts(activeWorkspace?.id ?? null, sessionId ?? null);
    const claudeLoginTarget = claudeAccounts.accounts.find((account) => account.id === accountLoginTargetId) ?? null;
    const agyAccounts = useAgyAccounts(activeWorkspace?.id ?? null, sessionId ?? null);
    const agyLoginTarget = agyAccounts.accounts.find((account) => account.id === accountLoginTargetId) ?? null;
    const kiroAccounts = useKiroAccounts(activeWorkspace?.id ?? null, sessionId ?? null);
    const kiroLoginTarget = kiroAccounts.accounts.find((account) => account.id === accountLoginTargetId) ?? null;
    const reloadAccountListings = useEffectEvent(() => {
        void loadAccounts();
        void claudeAccounts.load();
        void agyAccounts.load();
        void kiroAccounts.load();
    });
    // Re-read the current workspace and session's stored quota more often while the popover is open.
    useReactEffect(() => {
        if (isAccountPopoverOpen) {
            reloadAccountListings();
        } else {
            setConfirmingResetAccountId(null);
            setAccountResetFeedback({});
        }
        const timer = window.setInterval(() => reloadAccountListings(), isAccountPopoverOpen ? ACCOUNT_POPOVER_POLL_MS : HEADER_ACCOUNT_QUOTA_POLL_MS);
        return () => window.clearInterval(timer);
    }, [isAccountPopoverOpen]);
    const [newAccountName, setNewAccountName] = useState("");
    const [apiAccountUrl, setApiAccountUrl] = useState("");
    const [apiAccountKey, setApiAccountKey] = useState("");
    const [pendingAccountLogin, setPendingAccountLogin] = useState(null);
    const [isSavingAccount, setIsSavingAccount] = useState(false);
    const [useLoadBalanceInWorkspace, setUseLoadBalanceInWorkspace] = useState(restoredSession?.useLoadBalanceInWorkspace ?? true);
    const [isLoadingSessions, setIsLoadingSessions] = useState(false);
    const [loadingSessionProjects, setLoadingSessionProjects] = useState(() => new Set());
    const [isBootstrapped, setIsBootstrapped] = useState(false);
    useReactEffect(() => {
        if (!isBootstrapped || !sessionId) return;
        const controller = new AbortController();
        void fetch(`/api/session-approval-policy/${encodeURIComponent(sessionId)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ approvalPolicy }),
            signal: controller.signal
        }).then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
        }).catch((error) => { if (error.name !== "AbortError") console.warn("Could not save approval policy", error); });
        return () => controller.abort();
    }, [isBootstrapped, sessionId, approvalPolicy]);
    const [forkingTurnId, setForkingTurnId] = useState(null);
    const [switchingSessionTitle, setSwitchingSessionTitle] = useState(null);
    const [draggedQueuedPromptId, setDraggedQueuedPromptId] = useState(null);
    const [draggedPendingTurnId, setDraggedPendingTurnId] = useState(null);
    const [pendingQueueActionId, setPendingQueueActionId] = useState(null);
    const [queuedPromptReceipts, setQueuedPromptReceipts] = useState([]);
    const queueRetryRef = useRef(null);
    const [forkingQueuedTurnId, setForkingQueuedTurnId] = useState(null);
    const [queueForkErrors, setQueueForkErrors] = useState({});
    const [backendConnection, setBackendConnection] = useState("unknown");
    const activeTurnIdRef = useRef(restoredSession?.activeTurnId ?? null);
    const sessionIdRef = useRef(restoredSession?.sessionId ?? null);
    const sessionExecutionStatusesRef = useRef({});
    const newSessionProjectRef = useRef(null);
    const newSessionBaseSessionIdRef = useRef(null);
    const forcePlanNextPromptRef = useRef(restoredComposerDraft.forcePlanNextPrompt);
    const composerInputEditRevisionRef = useRef(0);
    const composerDraftSessionIdRef = useRef(restoredSession?.sessionId ?? null);
    const modelPreferencesWorkspaceIdRef = useRef(restoredSession?.workspaceId ?? null);
    const gearProfilesRef = useRef(restoredModelSelector.gearProfiles);
    const activeGearIndexRef = useRef(restoredModelSelector.activeGearIndex);
    const persistedModelPreferencesWorkspaceIdRef = useRef(null);
    const modelPreferencesHydratedRef = useRef(false);
    const modelPreferencesEditRevisionRef = useRef(0);
    const queuedModelPreferencesRevisionRef = useRef(0);
    const modelPreferencesSaveQueueRef = useRef(Promise.resolve());
    const latestMessagesRef = useRef(restoredSession?.messages.length ? restoredSession.messages : []);
    const queuedPromptsRef = useRef(restoredSession?.queuedPrompts ?? []);
    const backgroundQueuesRef = useRef(queuedPromptsBySession);
    backgroundQueuesRef.current = queuedPromptsBySession;
    const queuedPromptEditRef = useRef(null);
    const inputEditorRef = useRef(null);
    useReactEffect(() => {
        if (pendingComposer.edit?.held) inputEditorRef.current?.focus();
    }, [pendingComposer.edit?.turnId, pendingComposer.edit?.held]);
    const inlinePromptEditorRef = useRef(null);
    const messagesRef = useRef(null);
    const promptTurnsScrollRef = useRef(null);
    const navigationScrollKeyRef = useRef(null);
    const pendingNavigationScrollRef = useRef(null);
    const messageScrollIndicatorRef = useRef(null);
    const messageViewportIndicatorRef = useRef(null);
    const messageRailDragRef = useRef(null);
    const accountPopoverRef = useRef(null);
    const stickToMessageBottomRef = useRef(true);
    const messageScrollTopRef = useRef(0);
    const messageElementsRef = useRef({});
    const viewKeyRef = useRef(0);
    const loadSessionsTimerRef = useRef(null);
    const backendConnectionRef = useRef("unknown");
    const threadIdRef = useRef(restoredSession?.threadId ?? null);
    const backendRestoreInFlightRef = useRef(false);
    const activeWorkspaceIdRef = useRef(null);
    const navigationTargetRef = useRef(initialNavigationTarget ?? { workspaceId: null, sessionId: null });
    const navigationRequestIdRef = useRef(0);
    const explicitNewSessionRef = useRef(false);
    const newSessionRequestInFlightRef = useRef(false);
    const reconnectingTurnIdsRef = useRef(new Set());
    const reconcilingTurnIdsRef = useRef(new Set());
    const pendingReconciliationTurnIdsRef = useRef(new Set());
    const sessionSnapshotRequestOrderRef = useRef({ requested: 0, applied: 0 });
    const toastTimerRef = useRef(null);
    const composerSessionLinkUrisRef = useRef(new Set());
    const escStopTimerRef = useRef(null);
    const escStopArmedRef = useRef(false);
    const didBootReconnectRef = useRef(false);
    const streamTargetsRef = useRef({});
    sessionExecutionStatusesRef.current = sessionExecutionStatuses;
    activeWorkspaceIdRef.current = activeWorkspace?.id ?? null;
    threadIdRef.current = threadId;
    const queuedPrompts = queuedPromptsBySession[queuedPromptSessionKey(sessionId)] ?? [];
    function setComposerInput(update) {
        if (pendingComposer.edit) {
            pendingComposer.change(typeof update === "function" ? update(pendingComposer.edit.value) : update);
            return;
        }
        setInputState((current) => {
            const next = typeof update === "function" ? update(current) : update;
            if (next !== current) {
                composerInputEditRevisionRef.current += 1;
            }
            if (!queuedPromptEditRef.current) {
                patchStoredComposerDraft(composerDraftSessionIdRef.current, { input: next });
            }
            return next;
        });
    }
    useVsCodeAnnotationInbox(sessionId, !sessionlessView && !pendingComposer.edit && !queuedPromptEditRef.current && !isSubmitting, (annotation) => {
        flushSync(() => setComposerInput((current) => {
            const parsed = parseResponseAnnotations(current);
            return formatResponseAnnotationsPrompt([...(parsed?.annotations ?? []), annotation], parsed?.content ?? current);
        }));
        showToast("VS Code comment added to this session's draft");
    });
    const { grilledTurns, markGrilled, pendingGrillTurns, pendingGrillSessions } = useGrilledTurns();
    function clearNewSessionProjectSelection() {
        newSessionProjectRef.current = null;
        newSessionBaseSessionIdRef.current = null;
        setNewSessionProjectName(null);
        setNewSessionProjectId(null);
    }
    function setComposerForkNextPrompt(update) {
        setForkNextPrompt((current) => {
            const next = typeof update === "function" ? update(current) : update;
            patchStoredComposerDraft(composerDraftSessionIdRef.current, { forkNextPrompt: next });
            return next;
        });
    }
    function setComposerForcePlanNextPrompt(update) {
        const next = typeof update === "function" ? update(forcePlanNextPromptRef.current) : update;
        forcePlanNextPromptRef.current = next;
        patchStoredComposerDraft(composerDraftSessionIdRef.current, { forcePlanNextPrompt: next });
        setForcePlanNextPrompt(next);
    }
    function setComposerExecutionMode(update) {
        setExecutionMode((current) => {
            const next = typeof update === "function" ? update(current) : update;
            patchStoredComposerDraft(composerDraftSessionIdRef.current, { executionMode: next });
            return next;
        });
    }
    function currentModelPreferences() {
        const currentGearProfiles = gearProfilesRef.current;
        const currentGearIndex = activeGearIndexRef.current;
        const currentGear = currentGearProfiles[currentGearIndex] ?? currentGearProfiles[0];
        return {
            selectedModel: currentGear.model,
            selectedEffort: currentGear.effort,
            fastMode: currentGear.fastMode === true,
            gearProfiles: currentGearProfiles,
            activeGearIndex: currentGearIndex
        };
    }
    function currentSendModelPreferences() {
        const preferences = currentModelPreferences();
        const bound = sessionComposerModelRef.current;
        const state = !managerMode && bound?.sessionId === sessionIdRef.current && bound.viewKey === viewKeyRef.current ? bound : null;
        const config = effectiveSessionComposerModel(state, { model: preferences.selectedModel, effort: preferences.selectedEffort, fastMode: preferences.fastMode }, currentComposerFastModeOverride());
        // The server persists gearProfiles as workspace preferences. Keep them
        // intact; the separate selected fields control this submission only.
        return { ...preferences, selectedModel: config.model, selectedEffort: config.effort, fastMode: config.fastMode === true };
    }
    function currentComposerFastModeOverride() {
        const override = composerFastModeOverrideRef.current;
        return !managerMode && override?.viewKey === viewKeyRef.current ? override.enabled : undefined;
    }
    function setComposerFastModeOverride(enabled: boolean) {
        composerFastModeOverrideRef.current = { viewKey: viewKeyRef.current, enabled };
        refreshSessionComposerModel(revision => revision + 1);
    }
    function queueModelPreferencesSave(targetWorkspaceId, preferences) {
        if (!targetWorkspaceId) {
            return;
        }
        const normalized = normalizeSessionModelPreferences(preferences);
        writePendingModelPreferences(targetWorkspaceId, normalized);
        const save = async () => {
            const response = await fetch(`/api/workspace-model-preferences/${encodeURIComponent(targetWorkspaceId)}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(normalized)
            });
            if (!response.ok) {
                throw new Error(`Model preferences API returned ${response.status}`);
            }
            removePendingModelPreferencesIfMatches(targetWorkspaceId, normalized);
        };
        const queued = modelPreferencesSaveQueueRef.current.catch(() => undefined).then(save);
        modelPreferencesSaveQueueRef.current = queued.catch(() => undefined);
    }
    function persistModelPreferences(preferences) {
        const targetWorkspaceId = modelPreferencesWorkspaceIdRef.current;
        saveWorkspaceGearPreferences(targetWorkspaceId, preferences);
        if (!targetWorkspaceId || persistedModelPreferencesWorkspaceIdRef.current !== targetWorkspaceId) {
            writePendingModelPreferences(targetWorkspaceId, preferences);
            return;
        }
        queueModelPreferencesSave(targetWorkspaceId, preferences);
    }
    function applyModelPreferencesState(preferences, targetWorkspaceId) {
        const previousWorkspaceId = modelPreferencesWorkspaceIdRef.current;
        const livePreferences = currentModelPreferences();
        const keepPreBootstrapEdits = !modelPreferencesHydratedRef.current &&
            previousWorkspaceId === null &&
            modelPreferencesEditRevisionRef.current > 0;
        modelPreferencesWorkspaceIdRef.current = targetWorkspaceId;
        modelPreferencesHydratedRef.current = true;
        const pendingPreferences = readPendingModelPreferences(targetWorkspaceId);
        const savedGears = readWorkspaceGearPreferences(targetWorkspaceId);
        const normalized = normalizeSessionModelPreferences(keepPreBootstrapEdits
            ? livePreferences
            : pendingPreferences ?? savedGears ?? preferences);
        if (keepPreBootstrapEdits) {
            writePendingModelPreferences(targetWorkspaceId, normalized);
        }
        gearProfilesRef.current = normalized.gearProfiles;
        activeGearIndexRef.current = normalized.activeGearIndex;
        setGearProfiles(normalized.gearProfiles);
        setActiveGearIndex(normalized.activeGearIndex);
    }
    function prepareNewLocalModelPreferences(workspaceId = activeWorkspace?.id ?? null, preferences = undefined) {
        persistedModelPreferencesWorkspaceIdRef.current = workspaceId;
        if (preferences) {
            applyModelPreferencesState(preferences, workspaceId);
            return;
        }
        modelPreferencesWorkspaceIdRef.current = workspaceId;
    }
    function currentComposerDraft(inputValue, forcePlanValue, executionModeValue, forkValue) {
        return normalizeComposerDraft({
            input: inputValue,
            forcePlanNextPrompt: forcePlanValue,
            managedMode,
            executionMode: executionModeValue,
            forkNextPrompt: forkValue
        });
    }
    function applyComposerDraftState(draft, draftSessionId) {
        queuedPromptEditRef.current = null;
        composerDraftSessionIdRef.current = draftSessionId;
        composerInputEditRevisionRef.current = 0;
        setInputState(draft.input);
        setForkNextPrompt(draft.forkNextPrompt && Boolean(draftSessionId));
        forcePlanNextPromptRef.current = draft.forcePlanNextPrompt;
        setForcePlanNextPrompt(draft.forcePlanNextPrompt);
        setManagedMode(draft.managedMode === true);
        setExecutionMode(draft.executionMode);
        setSlashTrigger(null);
    }
    function replaceComposerDraftForSession(nextSessionId) {
        const draft = readStoredComposerDraft(nextSessionId);
        applyComposerDraftState(draft, nextSessionId);
    }
    function clearComposerInputDraft() {
        if (!queuedPromptEditRef.current) {
            patchStoredComposerDraft(composerDraftSessionIdRef.current, { input: "" });
        }
        setInputState("");
        setSlashTrigger(null);
    }
    function setQueuedPrompts(update) {
        const queueKey = queuedPromptSessionKey(sessionIdRef.current);
        const currentBySession = backgroundQueuesRef.current;
        const current = currentBySession[queueKey] ?? [];
        const next = typeof update === "function" ? update(current) : update;
        if (next === current) return;
        // A dispatched prompt has its own backup until the runner acknowledges it.
        // Only explicit edits/removals of a still-local queue change that backup.
        try {
            const backups = readPendingSubmissions();
            for (const prompt of next) {
                const entry = backups.find(entry => entry.id === prompt.id);
                if (entry && !entry.settings.queued) continue;
                savePendingSubmission({
                    id: prompt.id, turnId: prompt.id, sessionId: sessionIdRef.current,
                    workspaceId: activeWorkspaceIdRef.current, kind: "prompt",
                    createdAt: entry?.createdAt ?? new Date().toISOString(),
                    message: prompt.content, attachments: prompt.attachments,
                    settings: { ...prompt.requestSettings, queued: true, skills: prompt.skills,
                        executionMode: prompt.executionMode, contextFork: prompt.contextFork, forcePlan: prompt.forcePlan }
                });
            }
            for (const entry of backups) {
                if (entry.sessionId !== sessionIdRef.current || !entry.settings.queued) continue;
                const prompt = next.find(prompt => prompt.id === entry.id);
                if (!prompt) removePendingSubmission(entry.id);
            }
        } catch {
            setStatus("Queue edit not saved: unable to save locally.");
            return;
        }
        const nextBySession = { ...currentBySession };
        if (next.length) nextBySession[queueKey] = next;
        else delete nextBySession[queueKey];
        backgroundQueuesRef.current = nextBySession;
        queuedPromptsRef.current = next;
        setQueuedPromptsBySession(nextBySession);
    }
    function migrateLocalQueuedPrompts(nextSessionId) {
        const previousSessionId = sessionIdRef.current;
        if (!/^(local_|tx_)/.test(previousSessionId ?? "") || previousSessionId === nextSessionId) {
            return;
        }
        const previousQueueKey = queuedPromptSessionKey(previousSessionId);
        const nextQueueKey = queuedPromptSessionKey(nextSessionId);
        setQueuedPromptsBySession((currentBySession) => {
            const previousQueue = currentBySession[previousQueueKey];
            if (!previousQueue?.length) {
                return currentBySession;
            }
            const nextBySession = {
                ...currentBySession,
                [nextQueueKey]: [...previousQueue, ...(currentBySession[nextQueueKey] ?? [])]
            };
            delete nextBySession[previousQueueKey];
            return nextBySession;
        });
    }
    function migrateLocalComposerDraft(nextSessionId) {
        const previousSessionId = sessionIdRef.current;
        if (!/^(local_|tx_)/.test(previousSessionId ?? "") || previousSessionId === nextSessionId) {
            return;
        }
        moveStoredComposerDraft(previousSessionId, nextSessionId);
        if (composerDraftSessionIdRef.current === previousSessionId) {
            composerDraftSessionIdRef.current = nextSessionId;
        }
    }
    const { queued: backendQueuedPrompts, transcript } = useMemo(() => partitionPendingQueueMessages(
        (managerMode ? recentWorkspaceManagerMessages(messages, Infinity) : messages)
            .filter((message) => message.role !== "system" && message.kind !== "steer")
    ), [messages, managerMode]);
    const committedQueueIds = new Set(backendQueuedPrompts.map(({ prompt }) => prompt.turnId));
    const visibleLocalQueuedPrompts = queuedPrompts.filter((prompt) => !committedQueueIds.has(prompt.id));
    const knownTurnIds = new Set(messages.map((message) => message.turnId).filter(Boolean));
    const visibleQueuedPromptReceipts = queuedPromptReceipts.filter((prompt) => prompt.sessionId === sessionId && !knownTurnIds.has(prompt.id));
    useReactEffect(() => {
        setQueuedPromptReceipts((current) => {
            const next = current.filter((prompt) => !knownTurnIds.has(prompt.id));
            return next.length === current.length ? current : next;
        });
    }, [messages]);
    function showQueuedPromptReceipt(prompt) {
        setQueuedPromptReceipts((current) => current.some((item) => item.id === prompt.id)
            ? current.map((item) => item.id === prompt.id ? prompt : item)
            : [...current, prompt]);
    }
    function hideQueuedPromptReceipt(promptId) {
        setQueuedPromptReceipts((current) => current.filter((item) => item.id !== promptId));
    }
    const lastLinkedTurnRef = useRef(null);
    const [transcriptPage, setTranscriptPage] = useState(null);
    const [transcriptHistoryAnnouncement, setTranscriptHistoryAnnouncement] = useState("");
    useReactEffect(() => {
        setTranscriptPage(null);
        setTranscriptHistoryAnnouncement("");
    }, [sessionId]);
    const visibleTranscript = useMemo(() => transcriptWindow(transcript,
        !managerMode && transcriptPage?.sessionId === sessionId ? transcriptPage.anchorId : null,
        managerMode ? Infinity : TRANSCRIPT_PAGE_TURNS
    ), [transcript, transcriptPage, sessionId, managerMode]);
    const visibleMessageIds = useMemo(() => new Set(visibleTranscript.messages.map(message => message.id)), [visibleTranscript]);
    function loadEarlierTranscriptTurns() {
        const anchorId = visibleTranscript.earlierFirstMessageId;
        if (!anchorId) return;
        const loadedTurnCount = visibleTranscript.earlierTurnCount;
        const container = messagesRef.current;
        // Keep the content the reader is looking at in place while history is prepended above it.
        const distanceFromBottom = container ? container.scrollHeight - container.scrollTop : 0;
        stickToMessageBottomRef.current = false;
        flushSync(() => setTranscriptPage({ sessionId, anchorId }));
        if (container) container.scrollTop = container.scrollHeight - distanceFromBottom;
        setTranscriptHistoryAnnouncement(`Loaded ${loadedTurnCount} earlier ${loadedTurnCount === 1 ? "turn" : "turns"}.`);
    }
    useReactEffect(() => {
        const target = readNavigationTarget();
        if (!target.turnId || target.sessionId !== sessionId || target.workspaceId !== activeWorkspace?.id) {
            lastLinkedTurnRef.current = null;
            return;
        }
        const key = `${activeWorkspace.id}:${sessionId}:${target.turnId}`;
        const message = transcript.find(item => item.turnId === target.turnId && item.role === "assistant");
        if (!message || lastLinkedTurnRef.current === key) return;
        const frame = requestAnimationFrame(() => {
            lastLinkedTurnRef.current = key;
            stickToMessageBottomRef.current = false;
            scrollToMessage(message.id);
        });
        return () => cancelAnimationFrame(frame);
    }, [transcript, sessionId, activeWorkspace?.id]);
    const promptTurns = useMemo(() => transcript.filter((message) => message.role === "user" && message.turnId).map((prompt, index) => {
        const response = transcript.find((message) => message.role === "assistant" && message.turnId === prompt.turnId);
        const liveItems = response?.liveItems ?? [];
        const editCount = collectFileChanges({}, liveItems.map((item) => item.itemType === "command_execution"
            ? fileChangeItemFromPatchCommand(item) ?? item
            : item)).length;
        const toolCount = liveItems.filter((item) => ["web_search", "todo_list", "subagent", "approval"].includes(item.itemType)).length;
        const agentRoundTripIds = new Set(liveItems.filter((item) => item.itemType === "agent_message" && (!threadId || !item.originThreadId || item.originThreadId === threadId)).map((item) => `agent:${liveItemKey(item)}`));
        for (const segment of response?.segments ?? []) {
            if (segment.type === "text" && segment.text.trim())
                agentRoundTripIds.add(segment.sourceId ?? segment.id);
        }
        const agentRoundTripCount = Math.max(agentRoundTripIds.size, response?.content.trim() || response?.conclusion?.trim() ? 1 : 0);
        const steerCount = messages.filter((message) => message.role === "user" && message.kind === "steer" && message.turnId === prompt.turnId).length;
        const issueTracker = latestTurnIssueTracker(liveItems);
        const issueCount = issueTracker?.issues.length ?? 0;
        const resolvedIssueCount = issueTracker
            ? new Set(issueTracker.solutions
                .map((solution) => solution.issueKey)
                .filter((issueKey) => Number.isInteger(issueKey) && issueKey >= 1 && issueKey <= issueCount)).size
            : 0;
        return { prompt, response, index, editCount, toolCount, agentRoundTripCount, steerCount, issueCount, resolvedIssueCount };
    }), [messages, threadId, transcript]);
    const navigationScrollKey = `${activeWorkspace?.id ?? ""}:${sessionId ?? ""}:${managerMode ? "manager" : "thread"}`;
    const navigationTranscriptReady = transcript.length > 0;
    useReactLayoutEffect(() => {
        if (navigationScrollKeyRef.current !== navigationScrollKey) {
            navigationScrollKeyRef.current = navigationScrollKey;
            pendingNavigationScrollRef.current = sessionId ? navigationScrollKey : null;
        }
        // Reopening the session already shown (from any entry point) also lands at the bottom.
        if (switchingSessionTitle && sessionId) pendingNavigationScrollRef.current = navigationScrollKey;
        if (pendingNavigationScrollRef.current !== navigationScrollKey || switchingSessionTitle || !navigationTranscriptReady) return;
        const target = readNavigationTarget();
        if (target.turnId && target.sessionId === sessionId) {
            pendingNavigationScrollRef.current = null;
            return;
        }
        pendingNavigationScrollRef.current = null;
        const containers = [messagesRef.current, ...(!managerMode ? [promptTurnsScrollRef.current] : [])].filter(Boolean);
        let cancelled = false;
        let frame = 0;
        const cancel = () => { cancelled = true; window.cancelAnimationFrame(frame); resizeObserver.disconnect(); mutationObserver.disconnect(); };
        const scrollToBottom = () => {
            if (cancelled) return;
            for (const container of containers) container.scrollTop = container.scrollHeight - container.clientHeight;
        };
        const scheduleScroll = () => {
            if (cancelled || frame) return;
            frame = window.requestAnimationFrame(() => { frame = 0; scrollToBottom(); });
        };
        const resizeObserver = new ResizeObserver(scheduleScroll);
        const observeContent = () => {
            resizeObserver.disconnect();
            for (const container of containers) {
                resizeObserver.observe(container);
                for (const child of container.children) resizeObserver.observe(child);
            }
            scheduleScroll();
        };
        const mutationObserver = new MutationObserver(observeContent);
        const onScrollKey = (event) => {
            if (!["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) return;
            const target = event.target;
            if (target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
            cancel();
        };
        const interactionTargets = [...containers, messageScrollIndicatorRef.current].filter(Boolean);
        for (const container of containers) {
            mutationObserver.observe(container, { childList: true });
        }
        for (const container of interactionTargets) {
            container.addEventListener("wheel", cancel, { passive: true });
            container.addEventListener("touchstart", cancel, { passive: true });
            container.addEventListener("pointerdown", cancel, { passive: true });
            container.addEventListener("focusin", cancel);
        }
        window.addEventListener("keydown", onScrollKey);
        scrollToBottom();
        observeContent();
        return () => {
            cancel();
            window.removeEventListener("keydown", onScrollKey);
            for (const container of interactionTargets) {
                container.removeEventListener("wheel", cancel);
                container.removeEventListener("touchstart", cancel);
                container.removeEventListener("pointerdown", cancel);
                container.removeEventListener("focusin", cancel);
            }
        };
    }, [navigationScrollKey, switchingSessionTitle, navigationTranscriptReady]);
    const concurrentResultGroupId = promptTurns.map(({ prompt }) => parseConcurrentMessage(prompt.rawContent ?? prompt.content))
        .find((message) => message?.result && message.to === "main")?.groupId ?? null;
    const [concurrentSourceGroup, setConcurrentSourceGroup] = useState(null);
    useReactEffect(() => {
        if (!sessionId || !concurrentResultGroupId) return;
        let active = true;
        void apiJson(`/api/concurrent/sessions/${encodeURIComponent(sessionId)}`)
            .then(({ group }) => {
                if (active) setConcurrentSourceGroup(group?.id === concurrentResultGroupId ? { sessionId, group } : null);
            })
            .catch(() => { if (active) setConcurrentSourceGroup(null); });
        return () => { active = false; };
    }, [sessionId, concurrentResultGroupId]);
    const turnNumberById = useMemo(() => {
        const numbers = new Map();
        for (const message of transcript) {
            if (message.role !== "assistant" || !message.turnId || numbers.has(message.turnId))
                continue;
            numbers.set(message.turnId, numbers.size + 1);
        }
        return numbers;
    }, [transcript]);
    const messageIndicatorMarks = useMemo(() => buildMessageIndicatorMarks(visibleTranscript.messages, messages), [visibleTranscript, messages]);
    const visibleRunningTurnId = messages.find((message) => message.role === "assistant" && message.turnStatus === "running" && message.turnId)
        ?.turnId ?? null;
    const currentRunningTurnId = activeTurnId && runningTurnIds.has(activeTurnId) ? activeTurnId : visibleRunningTurnId;
    const roundtable = useRoundtable({ sessionId, workspaceId: activeWorkspace?.id ?? null, gearProfiles,
        onChanged: (targetSessionId, turnId) => {
            if (sessionIdRef.current === targetSessionId) void refreshSelectedSessionSnapshot(targetSessionId, turnId);
            scheduleLoadSessions();
        } });
    const currentRoundtable = roundtable.rounds.find(round => ["context", "actors"].includes(round.status));
    const currentRoundtableHost = roundtable.rounds.find(round => round.status === "host");
    const roundtableSteerTarget = currentRoundtable ? { turnId: currentRoundtable.turnId, hostGuidance: true }
        : currentRoundtableHost && currentRoundtableHost.turnId === currentRunningTurnId
            ? { turnId: currentRoundtableHost.turnId, hostGuidance: false } : undefined;
    useReactEffect(() => {
        if (roundtable.enabled && managedMode) {
            setManagedMode(false);
            patchStoredComposerDraft(composerDraftSessionIdRef.current, { managedMode: false });
        }
    }, [roundtable.enabled, managedMode, sessionId]);
    useReactEffect(() => { if (roundtable.error) showToast(roundtable.error); }, [roundtable.error]);
    const currentSessionIsRunning = Boolean(currentRoundtable) || messages.some((message) => message.turnStatus === "running") ||
        Boolean(activeTurnId && runningTurnIds.has(activeTurnId));
    const currentSessionIsStopping = Boolean(currentRunningTurnId && stoppingTurnIds.has(currentRunningTurnId));
    const hasRunningTurn = messages.some((message) => message.role === "assistant" && message.turnStatus === "running");
    const runningSessionCount = Object.values(sessionExecutionStatuses).filter((executionStatus) => executionStatus === "running").length;
    const managerSessionId = managerView.state?.manager?.sessionId ?? null;
    const ordinaryRunningSessionCount = Object.entries(sessionExecutionStatuses)
        .filter(([id, executionStatus]) => id !== managerSessionId && executionStatus === "running").length;
    const otherWorkspaceRunningSessionCount = useMemo(() => new Set(
        centralState.statusMonitor.flatMap((workspace) => workspace.active_sessions.map((session) => session.id))
    ).size, [centralState.statusMonitor]);
    const totalRunningSessionCount = ordinaryRunningSessionCount + otherWorkspaceRunningSessionCount;
    const selectedSessionIsReportedRunning = Boolean(sessionId && sessionExecutionStatuses[sessionId] === "running");
    const backgroundRunningCount = Math.max(0, runningSessionCount - (selectedSessionIsReportedRunning ? 1 : 0));
    const editingQueuedPromptReason = pendingComposer.edit ? "Finish or cancel the queued prompt edit first." : undefined;
    const switchingSessionReason = switchingSessionTitle ? "Wait for the session to finish switching." : undefined;
    const actorHandoffReason = actorMentionSending ? "A prompt is being handed off to the mentioned workers." : undefined;
    const workspaceLoadingReason = !isBootstrapped
        ? backendConnection === "reconnecting" ? "Wait for Threadex to reconnect." : "Wait for the workspace to finish loading."
        : undefined;
    const emptyDraftReason = "Enter a message, add an attachment, or add a quote.";
    const sendDisabledReason = (sessionlessView ? "Open a session to send a prompt here." : undefined)
        ?? switchingSessionReason ?? submissionReason ?? actorHandoffReason
        ?? (managerOpening ? "Wait for the workspace view to finish opening." : undefined)
        ?? workspaceLoadingReason
        ?? (pendingComposer.edit
            ? pendingComposer.edit.held && !pendingComposer.edit.value.trim() ? "Enter text for the queued prompt." : undefined
            : composerSessionLinks.some(link => link.status !== "ready") ? "Wait for the linked session to finish loading."
            : !input.trim() && !attachments.length && !composerSessionLinks.length && !composerResponseQuote?.length ? emptyDraftReason : undefined);
    const canSend = !sendDisabledReason;
    const composerEditorDisabledReason = (managerMode ? "Manager history is read-only." : undefined)
        ?? submissionReason ?? actorHandoffReason
        ?? (pendingComposer.edit && !pendingComposer.edit.held ? "Retry or cancel the queued prompt edit to continue." : undefined);
    const attachmentDisabledReason = submissionReason ?? editingQueuedPromptReason
        ?? (attachments.length >= MAX_ATTACHMENTS ? `You can attach up to ${MAX_ATTACHMENTS} files.` : undefined);
    const boundSessionModel = sessionComposerModelRef.current;
    const sessionModel = !managerMode && boundSessionModel?.sessionId === sessionId && boundSessionModel.viewKey === viewKeyRef.current ? boundSessionModel : null;
    const composerGears = sessionModel?.override?.gears ?? (sessionModel ? [sessionModel.inherited] : gearProfiles);
    const composerGearIndex = sessionModel ? sessionModel.override?.activeGearIndex ?? 0 : activeGearIndex;
    const selectedGear = effectiveSessionComposerModel(sessionModel, gearProfiles[activeGearIndex] ?? gearProfiles[0], currentComposerFastModeOverride());
    const fastMode = selectedGear.fastMode === true;
    gearProfilesRef.current = gearProfiles;
    activeGearIndexRef.current = activeGearIndex;
    const selectedModel = managerMode ? WORKSPACE_MANAGER_MODEL : selectedGear.model;
    const selectedEffort = managerMode ? WORKSPACE_MANAGER_EFFORT : selectedGear.effort;
    const freeHandSelected = !managerMode && freeHandSelection?.viewKey === viewKeyRef.current && freeHandSelection.model === selectedModel;
    const sendButtonIsStop = !pendingComposer.edit && !isSubmitting && currentSessionIsRunning && !canSend;
    const steeringReason = isSteering ? "A Steer message is being sent." : undefined;
    const primaryActionDisabledReason = submissionReason ?? (sendButtonIsStop
        ? currentSessionIsStopping ? "The agent is already stopping." : undefined
        : sendDisabledReason ?? steeringReason);
    const primaryActionLabel = isSubmitting ? "Sending" : sendButtonIsStop ? "Stop agent"
        : pendingComposer.edit && !pendingComposer.edit.held ? "Retry edit"
        : currentSessionIsRunning && !pendingComposer.edit ? "Queue" : "Send";
    const clearDisabledReason = submissionReason
        ?? (!pendingComposer.edit && !input && !composerResponseQuote ? "There is no draft text or quote to clear." : undefined);
    const missingWorkspaceReason = !activeWorkspace?.id ? "Select a workspace first." : undefined;
    const queueActionReason = pendingQueueActionId ? "Another queue action is in progress." : undefined;
    const selectedSessionSnapshot = centralState.selectedSessionSnapshot;
    const selectedSnapshotSession = selectedSessionSnapshot?.session ?? null;
    const fallbackActiveSessionId = sessionId ? null : activeSessionId;
    const activeSession = (selectedSnapshotSession && (selectedSnapshotSession.id === sessionId || selectedSnapshotSession.id === fallbackActiveSessionId)
        ? selectedSnapshotSession
        : null) ??
        sessionList.find((record) => record.id === sessionId || record.id === fallbackActiveSessionId) ??
        null;
    const effectiveParentSessionId = activeSession?.parentSessionId ?? null;
    const parentSession = effectiveParentSessionId
        ? sessionList.find((record) => record.id === effectiveParentSessionId) ?? null
        : null;
    const visibleSessionTodo = sessionTodo?.sessionId === sessionId ? sessionTodo : null;
    const hasPlanTab = Boolean(sessionId && hasVisibleTodoPlan(visibleSessionTodo));
    const activeSessionTab = managerMode ? compactLayout && sessionTab.value === "sessions" ? "sessions" : "dashboard"
        : actorView ? compactLayout && sessionTab.value === "sessions" ? "sessions" : "actor-sessions"
        : compactLayout && sessionTab.value === "sessions" ? "sessions" : ["turns", "side-chat", "plan"].includes(sessionTab.value) && sessionTab.sessionId === sessionId && (sessionTab.value !== "plan" || hasPlanTab) ? sessionTab.value : "turns";
    const visibleParentSessionTodo = parentSessionTodo?.sessionId === effectiveParentSessionId ? parentSessionTodo : null;
    const childSessions = sessionId
        ? sessionList.filter((record) => record.parentSessionId === sessionId)
        : [];
    const currentSessionIsTodoChild = Boolean(sessionId && visibleParentSessionTodo?.itemSessions?.some((itemSession) => itemSession.childSessionId === sessionId));
    const pendingApprovalSessionIdSet = useMemo(() => new Set(pendingApprovalSessionIds), [pendingApprovalSessionIds]);
    const actionNotifications = useActionNotifications(centralState.cursor, isBootstrapped);
    const workspaceEscalatedBlockers = useMemo(() => visibleBlockers(actorSummary.summary?.blockers).filter((blocker) => blocker.status === "escalated"), [actorSummary.summary]);
    const summaryActorName = (id) =>actorSummary.summary?.actors?.find((actor) => actor.id === id)?.name ?? id;
    const currentTaskBlockers = useMemo(() => taskBlockers(actorSummary.summary?.blockers, sessionId), [actorSummary.summary, sessionId]);
    const workspaceStatusById = useMemo(() => new Map(centralState.statusMonitor.map((workspace) => [workspace.id, workspace])), [centralState.statusMonitor]);
    const activeWorkspacePendingApprovalSessionIdSet = useMemo(() => {
        const backgroundSessionIds = new Set(centralState.statusMonitor.flatMap((workspace) => workspace.active_sessions.map((backgroundSession) => backgroundSession.id)));
        return new Set(pendingApprovalSessionIds.filter((pendingSessionId) => !backgroundSessionIds.has(pendingSessionId)));
    }, [centralState.statusMonitor, pendingApprovalSessionIds]);
    const workspaceTabSummaries = useMemo(() => new Map(workspaceList.map((workspace) => {
        const isActive = workspace.id === activeWorkspace?.id;
        return [workspace.id, getWorkspaceTabSummary(workspace.id, isActive, workspaceStatusById, sessionList, sessionExecutionStatuses, isActive ? activeWorkspacePendingApprovalSessionIdSet : pendingApprovalSessionIdSet, isActive ? managerSessionId : null)];
    })), [activeWorkspace?.id, activeWorkspacePendingApprovalSessionIdSet, getWorkspaceTabSummary, managerSessionId, pendingApprovalSessionIdSet, sessionExecutionStatuses, sessionList, workspaceList, workspaceStatusById]);
    const workspaceTabRunningSessionCount = useMemo(() => [...workspaceTabSummaries.values()].reduce((total, summary) => total + summary.sessions.length, 0), [workspaceTabSummaries]);
    useReactEffect(() => {
        setRunningSessionCount(workspaceTabRunningSessionCount);
    }, [setRunningSessionCount, workspaceTabRunningSessionCount]);
    const activeWorkspaceBackgroundSessions = useMemo(() => {
        const currentSessionId = sessionId ?? activeSessionId;
        const ids = new Set([
            ...Object.entries(sessionExecutionStatuses)
                .filter(([, executionStatus]) => executionStatus === "running")
                .map(([id]) => id),
            ...activeWorkspacePendingApprovalSessionIdSet
        ]);
        if (currentSessionId)
            ids.delete(currentSessionId);
        return [...ids];
    }, [activeSessionId, activeWorkspacePendingApprovalSessionIdSet, sessionExecutionStatuses, sessionId]);
    const firstUserMessage = transcript.find((message) => message.role === "user");
    const todoPlanClarificationPending = isTodoPlanAwaitingClarification(visibleSessionTodo);
    const composerTodoPlanModeAvailable = !currentSessionIsTodoChild;
    const composerTodoPlanModeEnabled = composerTodoPlanModeAvailable && forcePlanNextPrompt;
    function getFreeHandDisabledReason() {
        if (approvalPolicy !== "never") return "Native FreeHand requires Full access.";
        if (!selectedModel.startsWith("gpt-") || (!freeHandSelected && sessionModel && !sessionModel.override)) {
            return "Select a GPT model manually to use FreeHand.";
        }
        if (managedMode || roundtable.enabled || concurrentSourceTurnId || concurrentMember) {
            return "Turn off Managed, Round table and Concurrent modes to use FreeHand workspace tools.";
        }
        if (currentSessionIsTodoChild) return "FreeHand is unavailable in Todo worker sessions.";
        if (executionMode !== "default" || forkNextPrompt || composerTodoPlanModeEnabled) {
            return "Turn off special execution modes to use FreeHand.";
        }
        if (attachments.length || selectedSkills.length || actorMentions.mentioned.length) {
            return "FreeHand accepts text without attachments, skills or actor mentions.";
        }
    }
    const freeHandDisabledReason = FREEHAND_PREVIEW_DISABLED_REASON || getFreeHandDisabledReason();
    function setChatGptHarness(harness: ChatGptHarness) {
        if (harness === "codex") setFreeHandSelection(null);
        else if (!freeHandDisabledReason) setFreeHandSelection({ viewKey: viewKeyRef.current, model: selectedModel });
    }
    const composerChatGptHarness = managerMode ? undefined : {
        value: freeHandSelected ? "freehand" : "codex",
        onChange: setChatGptHarness,
        freeHandDisabledReason
    };
    const roundtableSteerDisabledReason = currentRoundtable && (attachments.length || selectedSkills.length || composerTodoPlanModeEnabled)
        ? "Send text to the round table host without attachments, skills or Todo mode during the discussion."
        : currentRoundtableHost && !currentRoundtable && !currentRunningTurnId ? "Wait for the round table host to start." : undefined;
    const steerDisabledReason = editingQueuedPromptReason ?? sendDisabledReason ?? steeringReason ?? roundtableSteerDisabledReason;
    const threadTitle = managerMode ? (managerHistoryOpen ? "Manager history" : "Workspace manager") : activeSession?.title
        ? displaySessionTitle(activeSession.title)
        : firstUserMessage
            ? summarizeTitle(firstUserMessage.content)
            : managerMode ? "Workspace manager" : "New thread";
    useReactEffect(() => {
        document.title = totalRunningSessionCount > 0
            ? `(${totalRunningSessionCount}) Threadex`
            : "Threadex";
    }, [totalRunningSessionCount]);
    const browserContextQueueRef = useRef(Promise.resolve());
    useReactEffect(() => registerBrowserContextReceiver(threadexBrowserContextReceiverName, (injectedContext) => {
        const contextText = JSON.stringify(injectedContext, null, 2);
        const context = parseBrowserBridgeContext(contextText);
        if (!context) throw new Error("Threadex rejected the page context: invalid context data.");
        const task = browserContextQueueRef.current.then(() => readAttachment(new File([contextText], browserBridgeContextAttachmentName(context), { type: "application/json" }))).then((attachment) => {
            flushSync(() => setAttachments((current) => [...current, attachment]));
            setStatus("Browser page context attached");
        });
        browserContextQueueRef.current = task.catch(() => {});
        return task;
    }), []);
    const mostRecentlyActiveProject = groupedSessions[0] ?? null;
    // A blank thread is always rooted in a project. Preserve the project that
    // opened it; otherwise default to the project with the most recent session
    // activity instead of exposing the workspace name as though it were one.
    const projectName = !sessionId
        ? newSessionProjectName ?? mostRecentlyActiveProject?.label ?? "Choose a project"
        : "Choose a project";
    // The blank composer displays the most recently used project as its default.
    // Use that project's saved session to preload its directory suggestions too.
    const autoSelectedProjectSessionId = !sessionId && !newSessionProjectId
        ? mostRecentlyActiveProject?.baseSessionId ?? null
        : null;
    function newSessionInProjectGroup(group) {
        return newSession(group ? { name: group.label } : null, group?.baseSessionId ?? null);
    }
    async function openProjectPicker() {
        if (!activeWorkspace?.id) {
            return;
        }
        const workspaceId = activeWorkspace.id;
        setIsProjectPickerOpen(true);
        setIsLoadingWorkspaceProjects(true);
        setWorkspaceProjectsError("");
        try {
            const response = await fetch(`/api/workspaces/projects?workspaceId=${encodeURIComponent(workspaceId)}`);
            const payload = await response.json();
            if (!response.ok) {
                throw new Error(payload?.error || `API returned ${response.status}`);
            }
            if (payload.workspaceId !== workspaceId) {
                return;
            }
            setWorkspaceProjects(Array.isArray(payload.projects) ? payload.projects : []);
        }
        catch (error) {
            setWorkspaceProjects([]);
            setWorkspaceProjectsError(error instanceof Error ? error.message : "Could not load projects.");
        }
        finally {
            setIsLoadingWorkspaceProjects(false);
        }
    }
    function toggleProjectPicker() {
        if (isProjectPickerOpen) {
            setIsProjectPickerOpen(false);
            return;
        }
        void openProjectPicker();
    }
    useReactEffect(() => {
        setIsProjectPickerOpen(false);
        setWorkspaceProjects([]);
        setWorkspaceProjectsError("");
    }, [activeWorkspace?.id]);
    useReactEffect(() => {
        if (!input) {
            setComposerSuggestionTrigger(null);
        }
    }, [input]);
    useReactEffect(() => {
        const workspaceId = activeWorkspace?.id ?? null;
        setSuggestionKeywordsWorkspaceId(workspaceId);
        setSuggestionKeywords([]);
        if (!workspaceId) {
            return;
        }
        let cancelled = false;
        void loadComposerSuggestionKeywords(workspaceId)
            .then((keywords) => {
            if (!cancelled)
                setSuggestionKeywords(keywords);
        })
            .catch((error) => {
            if (!cancelled)
                setStatus(`Suggestion keywords failed: ${error instanceof Error ? error.message : "Unknown error"}`);
        });
        return () => {
            cancelled = true;
        };
    }, [activeWorkspace?.id]);
    useReactEffect(() => {
        const suggestionProjectId = sessionId ? null : newSessionProjectId;
        const suggestionSessionId = sessionId ?? autoSelectedProjectSessionId;
        if (!activeWorkspace?.id || (!suggestionSessionId && !suggestionProjectId)) {
            setPathSuggestions([]);
            setPathSuggestionsScope(null);
            setIsLoadingPathSuggestions(false);
            return;
        }
        const workspaceId = activeWorkspace.id;
        let cancelled = false;
        setPathSuggestions([]);
        setPathSuggestionsScope(null);
        setIsLoadingPathSuggestions(true);
        const params = new URLSearchParams({ workspaceId });
        if (suggestionSessionId) {
            params.set("sessionId", suggestionSessionId);
        }
        else if (suggestionProjectId) {
            params.set("projectId", suggestionProjectId);
        }
        void fetch(`/api/composer-suggestions?${params}`, { cache: "no-store" })
            .then(async (response) => {
            if (!response.ok)
                throw new Error(`API returned ${response.status}`);
            return response.json();
        })
            .then((payload) => {
            if (!cancelled) {
                setPathSuggestions(Array.isArray(payload.entries) ? payload.entries : []);
                setPathSuggestionsScope({ workspaceId, sessionId: suggestionSessionId, projectId: suggestionProjectId });
            }
        })
            .catch((error) => {
            if (!cancelled)
                setStatus(`Thread suggestions failed: ${error instanceof Error ? error.message : "Unknown error"}`);
        })
            .finally(() => {
            if (!cancelled)
                setIsLoadingPathSuggestions(false);
        });
        return () => {
            cancelled = true;
        };
    }, [activeWorkspace?.id, autoSelectedProjectSessionId, newSessionProjectId, sessionId]);
    const unboundAccounts = useMemo(() => accountList.filter((account) => !workspaceAccountIds.includes(account.id)), [accountList, workspaceAccountIds]);
    const visibleSlashSuggestions = useMemo(() => {
        if (!slashTrigger)
            return [];
        const query = slashTrigger.query.toLowerCase();
        const modes = [
            { kind: "mode", mode: "goal", name: "goal", description: "Toggle goal mode" },
            ...(composerTodoPlanModeAvailable ? [{ kind: "todo", name: "todo", description: "Toggle outcome tracking" }] : []),
            { kind: "mode", mode: "plan", name: "plan", description: "Toggle plan mode" },
            { kind: "mode", mode: "loop", name: "loop", description: "Grill and start work automatically for the next turn" }
        ];
        const skills = skillSuggestions.map((skill) => ({ kind: "skill", ...skill }));
        return [...modes, ...skills].filter((suggestion) => !query || suggestion.name.toLowerCase().includes(query) || suggestion.description.toLowerCase().includes(query));
    }, [skillSuggestions, slashTrigger, composerTodoPlanModeAvailable]);
    const visibleComposerSuggestions = useMemo(() => {
        if (!composerSuggestionTrigger)
            return [];
        const query = composerSuggestionTrigger.query.toLowerCase();
        const activeWorkspaceId = activeWorkspace?.id ?? null;
        const paths = (pathSuggestionsScope?.workspaceId === activeWorkspaceId &&
            pathSuggestionsScope.sessionId === (sessionId ?? autoSelectedProjectSessionId) &&
            pathSuggestionsScope.projectId === (sessionId ? null : newSessionProjectId)
            ? pathSuggestions
            : []).map((entry) => ({
            kind: "path",
            name: entry.path,
            path: entry.path,
            description: entry.kind === "directory"
                ? pathSuggestionsScope?.projectId ? "Project directory" : "Thread directory"
                : pathSuggestionsScope?.projectId ? "Project file" : "Thread file",
            scope: entry.kind,
            insertText: `@${entry.path}${entry.kind === "directory" ? "/" : ""} `
        }));
        const keywords = (suggestionKeywordsWorkspaceId === activeWorkspaceId ? suggestionKeywords : []).map((keyword) => ({ kind: "keyword", name: keyword, description: "Saved suggestion keyword", scope: "keyword", insertText: `${keyword} ` }));
        const actors = pendingComposer.edit ? [] : actorMentions.suggestions(composerSuggestionTrigger.query);
        return [...actors, ...[...paths, ...keywords].filter((suggestion) => !query || suggestion.name.toLowerCase().includes(query))];
    }, [activeWorkspace?.id, actorMentions.actors, autoSelectedProjectSessionId, composerSuggestionTrigger, newSessionProjectId, pathSuggestions, pathSuggestionsScope, pendingComposer.edit, sessionId, suggestionKeywords, suggestionKeywordsWorkspaceId]);
    const composerActorMentionNotice = composerSuggestionTrigger && !pendingComposer.edit && !visibleComposerSuggestions.length ? actorMentions.menuNotice(composerSuggestionTrigger.query) : null;
    useReactEffect(() => {
        // Preselect the first worker so Enter or Tab picks it, as in actor chats.
        setComposerSuggestionIndex(visibleComposerSuggestions[0]?.kind === "actor" ? 0 : -1);
    }, [composerSuggestionTrigger?.start, composerSuggestionTrigger?.end, composerSuggestionTrigger?.query, visibleComposerSuggestions[0]?.kind]);
    const showManagerWorkspace = !actorView && ((managerMode && !managerHistoryOpen) || managerPanelWorkspace === activeWorkspace?.id);
    useSessionEffects({ accountPopoverRef, activeGearIndex, activePromptTurnIds, activeTurnId, activeTurnIdRef, activeWorkspace, approvalPolicy, backendConnection, backendConnectionRef, bumpViewKey, composerDraftSessionIdRef, currentModelPreferences, currentRunningTurnId, currentSessionIsRunning, currentSessionIsStopping, didBootReconnectRef, effectiveParentSessionId, escStopArmedRef, escStopTimerRef, eventStore, executionMode, explicitNewSessionRef, findAssistantMessageId, forcePlanNextPrompt, forkNextPrompt, gearProfiles, handleDurableEvent, hasRunningTurn, inlinePromptEditor, inlinePromptEditorRef, isAccountLoginOpen, isAccountPopoverOpen, isBootstrapped, isLikelyBackendDisconnect, isSessionSearchOpen, isSettingsOpen, latestMessagesRef, loadContext, loadSessionSearchPage, loadSessionsTimerRef, loadWorkspaceSnapshot, messageIndicatorMarks, messageScrollIndicatorRef, messageScrollTopRef, messages, messagesRef, modelPreferencesEditRevisionRef, navigationTargetRef, noteBackendDisconnect, noteBackendRequestSucceeded, patchStoredComposerDraft, persistModelPreferences, profileAccountId, profileWorkspaceId, promptTurns, promptTurnsScrollRef, queuedModelPreferencesRevisionRef, queuedPrompts, queuedPromptsBySession, queuedPromptsRef, readNavigationTarget, reconnectRunner, reconnectingTurnIdsRef, refreshSelectedSessionSnapshot, resetAccountLoginDialog, resetEscStopPrompt, resizeEditor, responseQuotePopover, restoreBackendConnection, resumeThreadId, runningSessionCount, selectedEffort, selectedModel, sessionExecutionStatusesRef, sessionId, sessionIdRef, sessionSearchQuery, setActivePromptTurnIds, setClockNow, setComposerResponseQuote, setIsAccountPopoverOpen, setIsLoadingProfileAnalytics, setIsLoadingSkills, setIsSettingsOpen, setParentSessionTodo, setPendingApprovalSessionIds, setProfileAnalytics, setProfileAnalyticsError, setProfileWorkspaceId, setResponseQuotePopover, setSelectedSkills, setSessionExecutionStatuses, setSkillSuggestions, setSlashSuggestionIndex, setStatus, setsEqual, settingsSection, showToast, skillSuggestions, slashTrigger, status, stickToMessageBottomRef, stopCurrentTurn, switchingSessionTitle, threadId, toastTimerRef, updateMessageIndicatorPositions, updateMessageViewportIndicator, useLoadBalanceInWorkspace, viewKeyRef, writeStoredSession }, { disableEscapeStop: showManagerWorkspace });
    function showToast(message, durationMs) { return appActions01.showToast({ setToastMessage, toastTimerRef }, message, durationMs); }
    async function copyUserPrompt(prompt) {
        if (!navigator.clipboard) {
            showToast("Clipboard is unavailable");
            return;
        }
        const visiblePrompt = promptDisplayMetadata(prompt.rawContent ?? prompt.content).visible;
        const content = parseResponseAnnotations(visiblePrompt)?.content || visiblePrompt || "Attachment prompt";
        try {
            await navigator.clipboard.writeText(content);
            showToast("User prompt copied");
        }
        catch {
            showToast("Could not copy user prompt");
        }
    }
    async function copySessionUrl() {
        if (!sessionId || !activeWorkspace?.id) return;
        await appActions01.copyThreadexSessionUrl({ buildCodexReference, showToast }, activeWorkspace.id, sessionId);
    }
    function toggleTodoPlanMode() { return appActions01.toggleTodoPlanMode({ composerTodoPlanModeAvailable, forcePlanNextPrompt, setComposerForcePlanNextPrompt, setStatus, todoPlanClarificationPending }); }
    async function copySessionReference(workspaceId, id) { return appActions01.copySessionReference({ buildCodexReference, showToast }, workspaceId, id); }
    function toggleSessionSelection(id) {
        setSelectedSessionIds((current) => {
            const next = new Set(current);
            if (next.has(id)) {
                next.delete(id);
            }
            else {
                next.add(id);
            }
            return next;
        });
    }
    function clearSessionSelection() { setSelectedSessionIds(new Set()); }
    async function copySelectedSessionReferences() {
        if (selectedSessionRecords.length === 0) {
            return;
        }
        if (!navigator.clipboard) {
            showToast("Clipboard is unavailable");
            return;
        }
        try {
            await navigator.clipboard.writeText(appActions01.selectedSessionReferences(selectedSessionRecords, buildCodexReference));
            clearSessionSelection();
            showToast(`Copied ${selectedSessionRecords.length} session URL${selectedSessionRecords.length === 1 ? "" : "s"}`);
        }
        catch {
            showToast("Unable to copy session URLs");
        }
    }
    function resetEscStopPrompt() { return appActions01.resetEscStopPrompt({ escStopArmedRef, escStopTimerRef }); }
    function markBackendConnection(state) { return appActions01.markBackendConnection({ backendConnectionRef, setBackendConnection }, state); }
    function noteBackendDisconnect() { return appActions01.noteBackendDisconnect({ backendConnectionRef, markBackendConnection, setStatus }); }
    function noteBackendRequestSucceeded() { return appActions01.noteBackendRequestSucceeded({ backendConnectionRef, markBackendConnection }); }
    async function restoreBackendConnection() { return appActions01.restoreBackendConnection({ backendRestoreInFlightRef, findReconnectTarget, loadContext, reconnectRunner, setStatus, streamTargetsRef, viewKeyRef }); }
    function findReconnectTarget() { return appActions01.findReconnectTarget({ activeTurnIdRef, findAssistantMessageId, latestMessagesRef, sessionIdRef }); }
    async function stopCurrentTurn(turnId = currentRunningTurnId) { return appActions01.stopCurrentTurn({ isLikelyBackendDisconnect, loadSessions, markTurnStopped, noteBackendDisconnect, noteBackendRequestSucceeded, sessionIdRef, setStatus, setStoppingTurnIds, showToast, stoppingTurnIds }, turnId); }
    useReactEffect(() => {
        const sendSelection = (event) => {
            const annotation = event.detail;
            const target = threadId ?? sessionId;
            const source = annotation.source?.type === "file" ? {
                ...annotation.source,
                workspaceId: activeWorkspace?.id,
                ...(target && activeWorkspace?.id ? { sessionUrl: buildCodexReference(activeWorkspace.id, target) } : {})
            } : annotation.source;
            appActions01.askAboutResponseQuote({ inputEditorRef, setComposerResponseQuote, setResponseQuotePopover }, { ...annotation, source });
        };
        const captureSelection = (event) => appActions01.captureResponseQuoteSelection({ activeWorkspace, buildCodexReference, elementForSelectionNode, sessionId, setResponseQuotePopover, threadId }, event);
        window.addEventListener(COMPOSER_SELECTION_EVENT, sendSelection);
        document.addEventListener("mouseup", captureSelection, true);
        return () => {
            window.removeEventListener(COMPOSER_SELECTION_EVENT, sendSelection);
            document.removeEventListener("mouseup", captureSelection, true);
        };
    }, [activeWorkspace?.id, sessionId, threadId]);
    function askAboutResponseQuote(quote) { return appActions01.askAboutResponseQuote({ inputEditorRef, setComposerResponseQuote, setResponseQuotePopover }, quote); }
    const askAboutFileAnnotation = useCallback((annotation) => {
        setComposerResponseQuote((current) => [...(current ?? []), annotation]);
        setResponseQuotePopover(null);
        if (!annotation.annotation) {
            window.requestAnimationFrame(() => inputEditorRef.current?.focus());
        }
    }, []);
    const removeFileAnnotation = useCallback((path) => {
        setComposerResponseQuote((current) => {
            const remaining = current?.filter(({ source }) => !(source?.type === "file" && (!path || source.path === path)));
            return remaining?.length ? remaining : null;
        });
    }, []);
    async function startRoundtable(message, turnAttachments, turnSkills, contextFork = false) {
        if (roundtableSending || managerMode) return;
        const originalSessionId = sessionIdRef.current;
        const workspaceId = activeWorkspaceIdRef.current;
        const payload = { message, actors: roundtable.actors, workspaceId, modelPreferences: roundtableSessionModelPreferences(currentSendModelPreferences()), approvalPolicy,
            attachments: turnAttachments, skills: turnSkills.map(({ name, path }) => ({ name, path })),
            forkFromSessionId: contextFork ? originalSessionId : undefined,
            baseSessionId: originalSessionId ? undefined : newSessionBaseSessionIdRef.current ?? undefined,
            newSessionProjectId: originalSessionId ? undefined : newSessionProjectRef.current?.id ?? undefined };
        const fingerprint = JSON.stringify({ sessionId: originalSessionId, ...payload });
        if (roundtableRequestRef.current?.fingerprint !== fingerprint) roundtableRequestRef.current = {
            fingerprint, turnId: `rt_${crypto.randomUUID()}`, sessionId: !contextFork && originalSessionId || `tx_${crypto.randomUUID()}` };
        const request = roundtableRequestRef.current;
        setRoundtableSending(true);
        try {
            const result = await apiJson("/api/roundtable/turns", { method: "POST", body: { ...payload, turnId: request.turnId, sessionId: request.sessionId } });
            roundtable.adopt(result.sessionId);
            if (sessionIdRef.current === originalSessionId && activeWorkspaceIdRef.current === workspaceId) {
                clearComposerInputDraft(); setAttachments([]); setComposerResponseQuote(null); clearComposerSessionLinks(); setSelectedSkills([]);
                if (contextFork) setComposerForkNextPrompt(false);
                if (!originalSessionId || contextFork) await switchToSessionById(result.sessionId);
                else await refreshSelectedSessionSnapshot(result.sessionId, result.round.turnId);
            }
            roundtableRequestRef.current = null;
            roundtable.refresh(); scheduleLoadSessions();
        } finally { setRoundtableSending(false); }
    }
    function renderRoundtableToggle() {
        if (managerMode) return null;
        const disabledReason = workspaceLoadingReason ?? (!activeWorkspace ? "Select a workspace first." : undefined)
            ?? submissionReason ?? editingQueuedPromptReason;
        return _jsx("button", { type: "button", className: "composer-icon composer-roundtable", "aria-label": "Round table mode",
            "aria-pressed": roundtable.enabled, "data-active": roundtable.enabled ? "true" : undefined,
            title: disabledReason ?? (roundtable.enabled ? "Round table is on for the next prompt only; turns off after sending" : "Discuss the next prompt at a round table (one time)"),
            disabled: Boolean(disabledReason), onClick: () => {
                if (!roundtable.enabled) { setManagedMode(false); patchStoredComposerDraft(composerDraftSessionIdRef.current, { managedMode: false }); }
                roundtable.toggle(); setConcurrentSelection(null); setExecutionMode("default"); inputEditorRef.current?.focus();
            }, children: _jsxs(_Fragment, { children: [_jsx(Users, { "aria-hidden": "true" }), roundtable.enabled && _jsxs("span", { children: [_jsx("span", { className: "roundtable-toggle-label", children: "Next prompt only" }), _jsx("span", { className: "roundtable-toggle-count", "aria-hidden": "true", children: "1×" })] })] }) });
    }
    async function startConcurrent(message, turnAttachments, turnSkills, sourceOverride = null) {
        const sourceTurnId = sourceOverride ?? concurrentSourceTurnId;
        if (concurrentSending || !sourceTurnId || !sessionId) return;
        const targetSessionId = sessionId;
        const payload = { task: message, turnId: sourceTurnId, attachments: turnAttachments,
            skills: turnSkills.map(({ name, path }) => ({ name, path })), model: selectedModel === AUTO_MODEL_VALUE ? sessionAutoModel?.model ?? DEFAULT_MODEL : selectedModel,
            modelReasoningEffort: selectedModel === AUTO_MODEL_VALUE ? sessionAutoModel?.effort ?? "high" : selectedEffort,
            fastMode,
            approvalPolicy };
        const fingerprint = JSON.stringify({ sessionId: targetSessionId, ...payload });
        if (concurrentRequestRef.current?.fingerprint !== fingerprint) concurrentRequestRef.current = { fingerprint, id: crypto.randomUUID() };
        setConcurrentSending(true);
        try {
            const response = await fetch(`/api/concurrent/sessions/${encodeURIComponent(targetSessionId)}/fork`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...payload, requestId: concurrentRequestRef.current.id })
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error ?? "Concurrent request failed.");
            if (sessionIdRef.current === targetSessionId) {
                clearComposerInputDraft(); setAttachments([]); setComposerResponseQuote(null);
                clearComposerSessionLinks(); setSelectedSkills([]);
            }
            concurrentRequestRef.current = null;
            setConcurrentRefreshToken(value => value + 1);
            setConcurrentSelection(current => current?.sessionId === targetSessionId && current.turnId === sourceTurnId ? null : current);
            showToast(`${result.localId} queued for concurrent work.`);
            scheduleLoadSessions();
        } catch (error) { showToast(error instanceof Error ? error.message : String(error)); }
        finally { setConcurrentSending(false); }
    }
    async function submit(event, modeOverride = composerMode, modelSwitchConfirmed = false) {
        if (managerMode || sessionIdRef.current === managerView.state?.manager?.sessionId) { event?.preventDefault(); showToast("Manager history is read-only. Open Manager to message actors."); return; }
        if (concurrentWorkerEnded) { event?.preventDefault(); return; }
        event?.preventDefault();
        if (switchingSessionTitle || sessionIdRef.current !== sessionId) return;
        setComposerSubmissionError(null);
        try {
            if (pendingComposer.edit) return await (pendingComposer.edit.held ? pendingComposer.submit() : pendingComposer.retry());
            if (actorMentions.resolving && sessionIdRef.current === sessionId) { setComposerSubmissionError({ sessionId, message: "Prompt not sent: Still loading workers for @ mentions. Try again in a moment." }); return; }
            const chatgptHarness = freeHandSelected && modeOverride !== "steer" ? "freehand" : undefined;
            if (chatgptHarness && freeHandDisabledReason) throw new Error(`${freeHandDisabledReason} You can switch to Codex in the gear menu.`);
            if (actorMentions.mentioned.length > 0 && sessionIdRef.current) return await submitActorMention(modeOverride);
            if (!modelSwitchConfirmed && modeOverride !== "steer" && canSend) {
                const previousModel = sessionModel?.inherited.model ?? messages.findLast(message => message.role === "user" && message.model)?.model;
                const nextModel = selectedModel === AUTO_MODEL_VALUE ? sessionAutoModel?.model ?? DEFAULT_MODEL : selectedModel;
                if (crossesModelGroup(previousModel, nextModel)) {
                    // Nothing is sent and the draft is untouched until the user confirms.
                    setModelGroupSwitch({ from: previousModel, to: selectedModel, mode: modeOverride, sessionId, viewKey: viewKeyRef.current, config: { model: selectedModel, effort: selectedEffort, fastMode } });
                    return;
                }
            }
            const managerConcurrentTurnId = managerMode && currentSessionIsRunning
                ? messages.filter(message => message.role === "assistant" && message.turnStatus === "done" && message.turnId).at(-1)?.turnId ?? null
                : null;
            return await appActions01.submit({ chatgptHarness, roundtableEnabled: !managerMode && roundtable.enabled, startRoundtable, concurrentSourceTurnId: managerMode ? managerConcurrentTurnId : concurrentSourceTurnId, startConcurrent: (message, turnAttachments, turnSkills) => startConcurrent(message, turnAttachments, turnSkills, managerConcurrentTurnId), attachments, commitQueuedPromptEdit, composerLinkToken, composerMode: modeOverride, composerResponseQuote, composerSessionLinks, composerTodoPlanModeEnabled: managerMode ? false : composerTodoPlanModeEnabled, currentSessionIsRunning, enqueuePrompt, executionMode: managerMode ? "default" : executionMode, forkNextPrompt: managerMode ? false : forkNextPrompt, formatComposerLinkMarkdown, formatResponseAnnotationsPrompt, input, queuePrompt, queuedPromptEditRef, replaceComposerLinkTokens, selectedSkills: managerMode ? [] : selectedSkills, sessionIdRef, setComposerExecutionMode, setComposerForkNextPrompt, startChatTurn, steerPrompt }, event);
        } catch (error) {
            setComposerSubmissionStatus(`Prompt not sent: ${error instanceof Error ? error.message : "Unexpected submission error. Please try again."}`);
        }
    }
    /** Sends a prompt that @ mentions workers to `POST /api/sessions/:id/actor-mentions`; never falls back to `/api/chat`. */
    async function submitActorMention(modeOverride) {
        const targetSessionId = sessionIdRef.current;
        const fail = (message) => setComposerSubmissionError({ sessionId: targetSessionId, message: `Prompt not sent: ${message}` });
        if (actorMentionSending || !canSend) return;
        if (modeOverride === "steer") return fail("Steer cannot @ workers. Press Enter to send the prompt to them instead.");
        if (attachments.length > 0) return fail("Attachments cannot be sent with @ workers yet. Remove them or the @ mentions.");
        if (roundtable.enabled || concurrentSourceTurnId || forkNextPrompt) return fail("Turn off Round table, Concurrent and Fork to @ workers in this session.");
        const inputMessage = replaceComposerLinkTokens(input, composerSessionLinks).trim();
        const linkReferences = composerSessionLinks.filter((link) => !input.includes(composerLinkToken(link.id))).map((link) => formatComposerLinkMarkdown(link));
        const plainMessage = [inputMessage, ...linkReferences].filter(Boolean).join("\n");
        const message = composerResponseQuote?.length ? formatResponseAnnotationsPrompt(composerResponseQuote, plainMessage) : plainMessage;
        const gear = currentSendModelPreferences();
        const result = await actorMentions.send(targetSessionId, message, { model: gear.selectedModel, effort: gear.selectedEffort });
        if (!result.ok) return fail(result.error);
        if (sessionIdRef.current === targetSessionId) {
            clearComposerInputDraft();
            clearComposerSessionLinks();
            setComposerResponseQuote(null);
            setResponseQuotePopover(null);
            setComposerSuggestionTrigger(null);
            setComposerSubmissionError(null);
        }
        else patchStoredComposerDraft(targetSessionId, { input: "" });
        scheduleLoadSessions();
        if (sessionIdRef.current === targetSessionId) void refreshSelectedSessionSnapshot(targetSessionId);
    }
    async function submitSteer() {
        if (!steerDisabledReason && currentSessionIsRunning) return submit(undefined, "steer");
    }
    function fillPromptSuggestion(text) {
        // Append rather than replace so a draft in progress is never lost.
        flushSync(() => setComposerInput((current) => current.trim() ? `${current.replace(/\s+$/, "")}\n\n${text}` : text));
        window.requestAnimationFrame(() => inputEditorRef.current?.setCaret(input.length + text.length + 2));
    }
    async function sendPromptSuggestion(text) {
        try {
            await startChatTurn(text, [], executionMode, [], false, false, false);
        } catch (error) {
            setComposerSubmissionStatus(`Prompt not sent: ${error instanceof Error ? error.message : "Unexpected submission error. Please try again."}`);
        }
    }
    // Stable identity keeps the memoized completed turn from re-rendering;
    // the methods are refreshed each render so they use the latest state.
    const promptSuggestionActionsRef = useRef({});
    promptSuggestionActionsRef.current.fill = fillPromptSuggestion;
    promptSuggestionActionsRef.current.send = (text) => void sendPromptSuggestion(text);
    async function toggleWorkspaceManager(open = !managerMode, history = "push", legacyHistory = false, preserveSession = true) {
        const workspaceId = activeWorkspaceIdRef.current;
        if (!workspaceId || managerNavigationBusy.current) return;
        const wasGroupChat = managerModeRef.current || managerPanelWorkspaceRef.current === workspaceId;
        clearManagerPanel();
        const requestId = ++managerNavigationRequestRef.current;
        const previousSessionId = sessionIdRef.current;
        managerEntryRequest.current = false;
        managerNavigationBusy.current = true;
        setManagerOpening(true);
        setManagerOpenError(null);
        if (open) {
            if (preserveSession && !legacyHistory && previousSessionId && !wasGroupChat) {
                managerPanelWorkspaceRef.current = workspaceId;
                setManagerPanelWorkspace(workspaceId);
                setManagerPanelTarget(previousSessionId);
                managerModeRef.current = false;
                setManagerMode(false);
                clearActorView();
                updateNavigationUrl({ workspaceId, sessionId: previousSessionId }, history);
                managerNavigationBusy.current = false;
                setManagerOpening(false);
                return;
            }
            if (!managerModeRef.current && previousSessionId && previousSessionId !== managerView.state?.manager?.sessionId) {
                managerReturnSessions.current.set(workspaceId, previousSessionId);
            }
            // Commit the route and loading view before either Manager request starts.
            bumpViewKey();
            const cachedManagerId = legacyHistory ? managerView.state?.manager?.sessionId ?? null : null;
            setManagerHistoryOpen(legacyHistory);
            managerSessionRef.current = cachedManagerId;
            clearActorView();
            managerModeRef.current = true;
            setManagerMode(true);
            setSessionId(null);
            sessionIdRef.current = null;
            setActiveSessionId(null);
            setActiveTurnId(null);
            setThreadId(null);
            replaceComposerDraftForSession(null);
            setMessages([]);
            setSwitchingSessionTitle("workspace manager");
            updateNavigationUrl({ workspaceId, sessionId: cachedManagerId }, history);
        }
        const viewKey = viewKeyRef.current;
        let managerSwitchViewKey = viewKey;
        try {
            if (open) {
                if (!legacyHistory) { setSwitchingSessionTitle(null); return; }
                const state = await apiJson(`/api/workspace-manager/conversation?workspaceId=${encodeURIComponent(workspaceId)}&summary=true`);
                const manager = state.manager;
                if (!manager) throw new Error("No Manager history exists for this workspace.");
                if (requestId !== managerNavigationRequestRef.current || activeWorkspaceIdRef.current !== workspaceId || !isCurrentViewKey(viewKey)) return;
                // The Manager ID is known now. The switch endpoint supplies its
                // transcript, so a separate snapshot fetch is unnecessary.
                const switching = switchSession({ id: manager.sessionId, workspaceId, title: "Workspace manager" },
                    { workspaceManagerView: true, history: "replace" });
                managerSwitchViewKey = viewKeyRef.current;
                await switching;
                if (requestId !== managerNavigationRequestRef.current || activeWorkspaceIdRef.current !== workspaceId || !isCurrentViewKey(managerSwitchViewKey)) return;
                if (sessionIdRef.current !== manager.sessionId) throw new Error("Manager session did not load.");
                managerView.refresh();
            } else {
                const previous = managerReturnSessions.current.get(workspaceId)
                    ?? flatSessions.find(record => record.id !== managerView.state?.manager?.sessionId)?.id;
                if (previous) await switchToSessionById(previous);
                else await newSession();
            }
        } catch (error) {
            if (requestId === managerNavigationRequestRef.current && (!open || isCurrentViewKey(managerSwitchViewKey))) {
                const detail = error instanceof Error ? error.message : String(error);
                setSwitchingSessionTitle(null);
                if (open) {
                    setMessages([]);
                    setManagerOpenError(detail);
                }
                showToast(detail);
            }
        }
        finally {
            if (requestId === managerNavigationRequestRef.current) {
                managerNavigationBusy.current = false;
                setManagerOpening(false);
            }
        }
    }
    async function clearWorkspaceManager(manager) {
        if (managerNavigationBusy.current || activeWorkspaceIdRef.current !== manager.workspaceId) return;
        managerNavigationBusy.current = true;
        setManagerOpening(true);
        try {
            const result = await apiJson("/api/workspace-manager/reset", { method: "POST", body: {
                workspaceId: manager.workspaceId, expectedSessionId: manager.sessionId
            } });
            if (activeWorkspaceIdRef.current !== manager.workspaceId) return;
            await switchToSessionById(result.manager.sessionId, { workspaceManagerView: true, history: "replace" });
            if (sessionIdRef.current !== result.manager.sessionId) throw new Error("New manager was created, but navigation did not complete.");
            managerView.refresh();
            scheduleLoadSessions(0);
            showToast("Fresh manager ready. Previous session archived.");
        } finally {
            managerNavigationBusy.current = false;
            setManagerOpening(false);
        }
    }
    useReactEffect(() => {
        if (!isBootstrapped || !activeWorkspace?.id || !managerEntryRequest.current) return;
        const target = readOptionalNavigationTarget();
        if (target?.workspaceId && target.workspaceId !== activeWorkspace.id) return;
        void toggleWorkspaceManager(true, "replace", Boolean(target?.sessionId), false);
    }, [isBootstrapped, activeWorkspace?.id, managerNavigationRevision]);
    function openActorView(actorId, history = "push") {
        clearManagerPanel();
        const workspaceId = activeWorkspaceIdRef.current;
        if (!workspaceId || !actorId) return;
        // Supersede any Manager navigation still in flight.
        managerNavigationRequestRef.current += 1;
        managerNavigationBusy.current = false;
        setManagerOpening(false);
        setManagerOpenError(null);
        managerEntryRequest.current = false;
        actorEntryRequest.current = null;
        const previousSessionId = sessionIdRef.current;
        if (!managerModeRef.current && !actorViewRef.current && previousSessionId && previousSessionId !== managerView.state?.manager?.sessionId) {
            managerReturnSessions.current.set(workspaceId, previousSessionId);
        }
        bumpViewKey();
        setManagerHistoryOpen(false);
        managerModeRef.current = false;
        setManagerMode(false);
        actorViewRef.current = { actorId };
        setActorView(actorViewRef.current);
        setSessionTab(current => ({ ...current, value: "actor-sessions" }));
        setSessionId(null);
        sessionIdRef.current = null;
        setActiveSessionId(null);
        setActiveTurnId(null);
        setThreadId(null);
        replaceComposerDraftForSession(null);
        setMessages([]);
        setSwitchingSessionTitle(null);
        updateNavigationUrl({ workspaceId, sessionId: null }, history);
    }
    async function closeActorView() {
        const workspaceId = activeWorkspaceIdRef.current;
        if (!workspaceId) return;
        const previous = managerReturnSessions.current.get(workspaceId)
            ?? flatSessions.find(record => record.id !== managerView.state?.manager?.sessionId)?.id;
        try {
            if (previous) await switchToSessionById(previous);
            else await newSession();
        } catch (error) {
            showToast(error instanceof Error ? error.message : String(error));
        }
    }
    useReactEffect(() => {
        const actorId = actorEntryRequest.current;
        if (!isBootstrapped || !activeWorkspace?.id || !actorId) return;
        const target = readOptionalNavigationTarget();
        if (target?.workspaceId && target.workspaceId !== activeWorkspace.id) return;
        openActorView(actorId, "replace");
    }, [isBootstrapped, activeWorkspace?.id, managerNavigationRevision]);
    async function startChatTurn(message, turnAttachments, turnExecutionMode = executionMode, turnSkills = selectedSkills, contextForkRequest = false, forcePlan = false, clearComposer = true, grillOrigin = undefined, submissionId = undefined, chatgptHarness?: "freehand") {
        return appActions01.startChatTurn({ chatgptHarness, managedMode: !managerMode && !roundtable.enabled && !concurrentSourceTurnId && managedMode, AUTO_MODEL_VALUE, activeAccount, activeWorkspace, activeWorkspaceIdRef, approvalPolicy, clearComposerInputDraft, clearComposerSessionLinks, composerDraftSessionIdRef, currentModelPreferences: managerMode ? () => ({ ...currentModelPreferences(), selectedModel: WORKSPACE_MANAGER_MODEL, selectedEffort: WORKSPACE_MANAGER_EFFORT }) : currentSendModelPreferences, explicitNewSessionRef, handleStreamEvent, isLikelyBackendDisconnect, markTurnFinished, markTurnRunning, modelPreferencesWorkspaceIdRef, moveStoredComposerDraft, newSessionBaseSessionIdRef, newSessionProjectRef, noteBackendDisconnect, noteBackendRequestSucceeded, patchAssistantMessage, persistedModelPreferencesWorkspaceIdRef, readEventStream, reconnectRunner, registerStreamTarget, restoreKnownActiveSessionBeforeSend, resumeThreadId, scheduleLoadSessions, selectedEffort, selectedModel, sessionAutoModel, sessionIdRef, setActiveSessionId, setActiveTurnId, setAttachments, setComposerResponseQuote, setMessages, setResponseQuotePopover, setSelectedSkills, setSessionId, setSlashTrigger, setStatus: setComposerSubmissionStatus, stickToMessageBottomRef, streamTargetsRef, unregisterStreamTarget, updateNavigationUrl, useLoadBalanceInWorkspace, viewKeyRef }, message, turnAttachments, turnExecutionMode, turnSkills, contextForkRequest, forcePlan, clearComposer, grillOrigin, submissionId);
    }
    function queuePrompt(message, mode = executionMode, skills = selectedSkills, forcePlan = composerTodoPlanModeEnabled, chatgptHarness?: "freehand") { return appActions01.queuePrompt({ attachments, enqueuePrompt }, message, mode, skills, forcePlan, chatgptHarness); }
    async function steerPrompt(message, steerAttachments = attachments, clearComposer = true, steerSkills = selectedSkills, forcePlan = false) { return appActions01.steerPrompt({ activeWorkspaceIdRef, addSteerMessage, clearComposerInputDraft, clearComposerSessionLinks, currentRunningTurnId, roundtableSteerTarget, viewKeyRef, enqueuePrompt, executionMode, isInactiveSteerResponse, isLikelyBackendDisconnect, isSteering, noteBackendDisconnect, noteBackendRequestSucceeded, parseResponseAnnotations, refreshSelectedSessionSnapshot, sessionIdRef, setAttachments, setComposerForcePlanNextPrompt, setComposerInput, setComposerResponseQuote, setIsSteering, setResponseQuotePopover, setSelectedSkills, setSlashTrigger, setStatus: setComposerSubmissionStatus, settleSteerMessage, showToast }, message, steerAttachments, clearComposer, steerSkills, forcePlan); }
    function addSteerMessage(targetSessionId, turnId, content, steerAttachments, createdAt = new Date().toISOString(), forcePlan = false, id, pending = false, origin) { return appActions01.addSteerMessage({ appendSteerSegment, sessionIdRef, setMessages }, targetSessionId, turnId, content, steerAttachments, createdAt, forcePlan, id, pending, origin); }
    function settleSteerMessage(targetSessionId, turnId, id, patch) { return appActions01.settleSteerMessage({ sessionIdRef, setMessages }, targetSessionId, turnId, id, patch); }
    function enqueuePrompt(message, kind, mode = executionMode, skills = selectedSkills, promptAttachments = attachments, contextFork = false, forcePlan = false, clearComposer = true, submissionId = undefined, chatgptHarness?: "freehand") {
        return appActions01.enqueuePrompt({ sessionIdRef, activeWorkspaceIdRef, queueRetryRef, showQueuedPromptReceipt, hideQueuedPromptReceipt, requestSettings: { chatgptHarness, managedMode: kind !== "steer" && !managerMode && !roundtable.enabled && !concurrentSourceTurnId && managedMode, model: selectedModel === AUTO_MODEL_VALUE ? DEFAULT_MODEL : selectedModel, modelReasoningEffort: selectedModel === AUTO_MODEL_VALUE ? "high" : selectedEffort, fastMode, autoModel: selectedModel === AUTO_MODEL_VALUE, approvalPolicy, loadBalanceInWorkspace: useLoadBalanceInWorkspace, clientLayout: appActions01.currentClientLayout() }, clearComposerInputDraft, clearComposerSessionLinks, isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, refreshSelectedSessionSnapshot, setAttachments, setComposerResponseQuote, setResponseQuotePopover, setSelectedSkills, setSlashTrigger, setStatus: setComposerSubmissionStatus }, message, kind, mode, skills, promptAttachments, contextFork, forcePlan, clearComposer, submissionId);
    }
    async function loadSessionSearchPage(offset = 0, signal) { return appActions01.loadSessionSearchPage({ sessionSearchQuery, setIsSearchingSessions, setSessionSearchPage, setSessionSearchResults, setStatus }, offset, signal); }
    async function loadSessions(offset = 0, append = false, cwd = null) { return appActions01.loadSessions({ centralState, eventStore, isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, setIsLoadingSessions, setLoadingSessionProjects, setStatus, toSessionPageState }, offset, append, cwd); }
    async function refreshSelectedSessionSnapshot(targetSessionId, turnId) { return appActions01.refreshSelectedSessionSnapshot({ workspaceManagerView: managerModeRef.current || managerEntryRequest.current, viewKeyRef, applySelectedSessionSnapshot, isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, pendingReconciliationTurnIdsRef, reconcilingTurnIdsRef, sessionIdRef, sessionSnapshotRequestOrderRef, setStatus }, targetSessionId, turnId); }
    async function loadContext() { return appActions01.loadContext({ loadWorkspaceSnapshot, readOptionalNavigationTarget }); }
    async function restoreSelectedSessionForWorkspace(workspaceId) { return appActions02.restoreSelectedSessionForWorkspace({ workspaceManagerView: managerModeRef.current || managerEntryRequest.current, sessionIdRef }, workspaceId); }
    async function loadWorkspaceSnapshot(options = {}) { return appActions02.loadWorkspaceSnapshot({ activeTurnIdRef, activeWorkspaceIdRef, applyAccountPayload, applySelectedSessionSnapshot, approvalRecordToLiveItem, clearNewSessionProjectSelection, createSystemMessage, eventStore, isApprovalLiveItem, isLikelyBackendDisconnect, navigationRequestIdRef, noteBackendDisconnect, noteBackendRequestSucceeded, prepareNewLocalModelPreferences, replaceComposerDraftForSession, replaceNavigationUrl, replaceRunningTurns, restoreSelectedSessionForWorkspace, sessionIdRef, setActiveSessionId, setActiveTurnId, setActiveWorkspace, setIsBootstrapped, setMessages, setParentSessionTodo, setPendingApprovalItems, setPendingApprovalSessionIds, setSessionExecutionStatuses, setSessionId, setSessionTodo, setStatus, setThreadId, setWorkspaceList, toSessionPageState, updateNavigationUrl, viewKeyRef }, { ...options, workspaceManagerView: managerModeRef.current || managerEntryRequest.current }); }
    function applySelectedSessionSnapshot(payload) {
        if (managerModeRef.current && payload.session?.id !== managerSessionRef.current) return;
        if (payload.managerHistory && (managerModeRef.current || managerEntryRequest.current)) {
            const cached = managerHistorySnapshotRef.current;
            const previous = cached?.viewKey === viewKeyRef.current && cached?.sessionId === payload.session.id ? cached.snapshot : null;
            const snapshot = mergeManagerHistory(previous, payload);
            payload = { ...payload, ...snapshot };
            managerHistorySnapshotRef.current = { viewKey: viewKeyRef.current, sessionId: payload.session.id, snapshot };
            setManagerHistoryState({ viewKey: viewKeyRef.current, sessionId: payload.session.id, page: snapshot.managerHistory, loading: managerHistoryLoadingRef.current === viewKeyRef.current, error: "" });
        }
        appActions02.applySelectedSessionSnapshot({ activeTurnIdRef, applyModelPreferencesState, composerDraftSessionIdRef, composerInputEditRevisionRef, displaySessionTitle, eventStore, explicitNewSessionRef, modelPreferencesHydratedRef, modelPreferencesWorkspaceIdRef, moveStoredComposerDraft, persistedModelPreferencesWorkspaceIdRef, queueModelPreferencesSave, readPendingModelPreferences, replaceComposerDraftForSession, sessionIdRef, sessionTurnsToMessages: sessionSnapshotMessages, setActiveSessionId, setActiveTurnId, setMessages, setResumeThreadId, setRunningTurnIds, setSessionAutoModel, setSessionId, setSessionTodo, setThreadId }, payload);
        if (payload.session) {
            const preferences = currentModelPreferences();
            let sessionModel = inheritSessionComposerModel(sessionComposerModelRef.current, payload.session.id, viewKeyRef.current, payload.turns ?? [], { model: preferences.selectedModel, effort: preferences.selectedEffort, fastMode: preferences.fastMode });
            const restoredOverride = readSessionGearOverride();
            if (sessionModel && restoredOverride?.sessionId === payload.session.id) {
                sessionModel = enableSessionComposerOverride(sessionModel, preferences.gearProfiles, restoredOverride.activeGearIndex);
            }
            setSessionComposerModel(sessionModel);
        }
    }
    async function loadEarlierManagerMessages() {
        const history = managerHistoryState;
        const targetSessionId = sessionIdRef.current;
        const viewKey = viewKeyRef.current;
        if (!managerModeRef.current || history?.sessionId !== targetSessionId || history?.viewKey !== viewKey || !history.page.hasMore || !history.page.beforeTurnId) return;
        if (managerHistoryLoadingRef.current === viewKey) return;
        managerHistoryLoadingRef.current = viewKey;
        setManagerHistoryState(current => ({ ...current, loading: true, error: "" }));
        try {
            const payload = await apiJson(sessionSnapshotUrl(targetSessionId, true, history.page.beforeTurnId));
            if (!isCurrentViewKey(viewKey) || sessionIdRef.current !== targetSessionId || !managerModeRef.current) return;
            const container = messagesRef.current;
            const anchor = container && [...container.querySelectorAll(".message")].find(element => element.getBoundingClientRect().bottom > container.getBoundingClientRect().top);
            const anchorTop = anchor?.getBoundingClientRect().top;
            const previousHeight = container?.scrollHeight ?? 0;
            const previousTop = container?.scrollTop ?? 0;
            stickToMessageBottomRef.current = false;
            flushSync(() => applySelectedSessionSnapshot(payload));
            if (container) {
                container.scrollTop = anchor?.isConnected ? previousTop + anchor.getBoundingClientRect().top - anchorTop : previousTop + container.scrollHeight - previousHeight;
                messageScrollTopRef.current = container.scrollTop;
                updateMessageViewportIndicator(container);
                updateMessageIndicatorPositions(container);
            }
        } catch (error) {
            if (isCurrentViewKey(viewKey)) setManagerHistoryState(current => ({ ...current, error: error instanceof Error ? error.message : String(error) }));
        } finally {
            if (managerHistoryLoadingRef.current === viewKey) managerHistoryLoadingRef.current = null;
            if (isCurrentViewKey(viewKey)) setManagerHistoryState(current => ({ ...current, loading: false }));
        }
    }
    function clearTodoPanelState() { return appActions02.clearTodoPanelState({ setParentSessionTodo, setSessionTodo }); }
    function applyTodoSnapshotForSession(targetSessionId, todo) { return appActions02.applyTodoSnapshotForSession({ sessionIdRef, setSessionTodo }, targetSessionId, todo); }
    async function handleDurableEvent(event) { return appActions02.handleDurableEvent({ activeTurnIdRef, addSteerMessage, applyDeveloperInstructionsToTurn, applyLiveItemToMessage, approvalEventToLiveItem, eventStore, finalizeTerminalAssistantMessage, isCodexTurnCompletedEvent, loadWorkspaceSnapshot, markTurnFinished, readRecord, readStringField, reconnectRunner, reconnectingTurnIdsRef, refreshSelectedSessionSnapshot, removePendingApprovalItem, scheduleLoadSessions, sessionIdRef, setActiveTurnId, setMessages, setPendingApprovalItems, setPendingApprovalSessionIds, setSessionExecutionStatuses, setSessionTodo, streamTargetsRef, upsertPendingApprovalItem, viewKeyRef }, event); }
    async function loadWorkspaces() { return appActions02.loadWorkspaces({ isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, setActiveWorkspace, setStatus, setWorkspaceList }); }
    async function loadAccounts() { return appActions02.loadAccounts({ applyAccountPayload, isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, setStatus }); }
    async function refreshApprovalState() { return appActions02.refreshApprovalState({ approvalRecordToLiveItem, isApprovalLiveItem, isLikelyBackendDisconnect, noteBackendDisconnect, readRecord, setPendingApprovalItems, setPendingApprovalSessionIds }); }
    async function restartProcessMonitor(monitor, parameterValues) {
        if (monitor.status === "available" && monitor.parameters?.length && parameterValues === undefined) {
            setHoveredProcessMonitor(null);
            setProcessCommandPrompt(monitor);
            return false;
        }
        const started = await appActions02.restartProcessMonitor({ eventStore, readApiError, setProcessMonitorAction, setStatus, rethrowErrors: parameterValues !== undefined }, monitor, parameterValues);
        if (started && monitor.status === "available") { setHoveredProcessMonitor(null); setProcessMonitorTab("running"); }
        return started;
    }
    async function openProcessMonitorLog(monitor) { return appActions02.openProcessMonitorLog({ readApiError, setHoveredProcessMonitor, setProcessMonitorLog }, monitor); }
    async function stopProcessMonitor(monitor) { return appActions02.stopProcessMonitor({ eventStore, readApiError, setProcessMonitorAction, setStatus }, monitor); }
    async function removeProcessMonitor(monitor) { return appActions02.removeProcessMonitor({ eventStore, readApiError, setProcessMonitorAction, setStatus }, monitor); }
    function setSwitchedActiveWorkspace(workspace) {
        activeWorkspaceIdRef.current = workspace?.id ?? null;
        setActiveWorkspace(workspace);
    }
    async function switchWorkspace(workspaceId, options = {}) {
        clearManagerPanel();
        // An already-selected workspace is a no-op, including a second click
        // while its manager transcript is still loading.
        if (!workspaceId || workspaceId === activeWorkspaceIdRef.current) return true;
        managerNavigationRequestRef.current += 1;
        managerNavigationBusy.current = false;
        setManagerOpening(false);
        setManagerOpenError(null);
        const requestId = ++workspaceSwitchRequestRef.current;
        const shouldOpenManager = options.preserveTargetSession !== true;
        managerModeRef.current = false;
        setManagerMode(false);
        managerEntryRequest.current = false;
        clearActorView();
        if (shouldOpenManager) {
            managerNavigationBusy.current = true;
            setManagerOpening(true);
        }
        try {
            const switching = appActions02.switchWorkspace({ activeWorkspace, applyAccountPayload, bumpViewKey, clearNewSessionProjectSelection, clearTodoPanelState, createSystemMessage, eventStore, explicitNewSessionRef, isCurrentViewKey, loadWorkspaceSnapshot, parentSessionTodo, replaceComposerDraftForSession, sessionIdRef, sessionTodo, setActiveSessionId, setActiveTurnId, setActiveWorkspace: setSwitchedActiveWorkspace, setMessages, setParentSessionTodo, setQueuedPrompts, setResumeThreadId, setSessionExecutionStatuses, setSessionId, setSessionTodo, setStatus, setThreadId, setWorkspaceList, toSessionPageState, updateNavigationUrl, viewKeyRef, workspaceList }, workspaceId, shouldOpenManager ? {
                ...options,
                includeActiveSession: false,
                navigationTarget: { workspaceId, sessionId: null, view: "workspace-chat" },
                history: "none"
            } : options);
            const viewKey = viewKeyRef.current;
            const switched = await switching;
            if (requestId !== workspaceSwitchRequestRef.current || !isCurrentViewKey(viewKey)) return false;
            if (switched && shouldOpenManager) {
                setAutoGroupChatWorkspace(workspaceId);
                managerNavigationBusy.current = false;
                await toggleWorkspaceManager(true, options.history ?? "push");
            }
            return switched;
        } finally {
            if (requestId === workspaceSwitchRequestRef.current) {
                managerNavigationBusy.current = false;
                setManagerOpening(false);
            }
        }
    }
    async function createWorkspace() { return appActions02.createWorkspace({ activeWorkspace, applyAccountPayload, bumpViewKey, clearNewSessionProjectSelection, clearTodoPanelState, createSystemMessage, eventStore, explicitNewSessionRef, isCurrentViewKey, loadWorkspaceSnapshot, parentSessionTodo, replaceComposerDraftForSession, sessionIdRef, sessionTodo, setActiveSessionId, setActiveTurnId, setActiveWorkspace, setMessages, setParentSessionTodo, setQueuedPrompts, setResumeThreadId, setSessionExecutionStatuses, setSessionId, setSessionTodo, setStatus, setThreadId, setWorkspaceList, slugify, toSessionPageState, updateNavigationUrl, viewKeyRef }); }
    async function switchAccount(accountId) { return appActions03.switchAccount({ accountIdentityLabel, accountList, accountNeedsLogin, activeWorkspace, applyAccountPayload, beginAccountRelogin, sessionId, setIsAccountPopoverOpen, setStatus, setUseLoadBalanceInWorkspace }, accountId); }
    async function resetAccountRateLimit(account) { return appActions03.resetAccountRateLimit({ accountIdentityLabel, accountResetCredits, applyAccountPayload, earliestExpiringResetCredit, resetOutcomeLabel, resettingAccountId, setAccountResetFeedback, setConfirmingResetAccountId, setResettingAccountId, setStatus, showToast }, account); }
    async function importCurrentAccount() { return appActions03.importCurrentAccount({ accountList, accountLoginTargetId, activeAccount, applyAccountPayload, setStatus }); }
    async function createApiAccount(event) { return appActions03.createApiAccount({ accountLoginTargetId, apiAccountKey, apiAccountUrl, applyAccountPayload, isSavingAccount, newAccountName, resetAccountLoginDialog, setIsSavingAccount, setStatus }, event); }
    async function startChatGptLogin(target) { return appActions03.startChatGptLogin({ accountLoginTargetId, cleanLoginUrlValue, isSavingAccount, newAccountName, pollChatGptLoginStatus, sessionId, setIsSavingAccount, setPendingAccountLogin, setStatus }, target); }
    async function pollChatGptLoginStatus(loginId) { return appActions03.pollChatGptLoginStatus({ applyAccountPayload, cleanLoginUrlValue, resetAccountLoginDialog, setPendingAccountLogin, setStatus, sleep }, loginId); }
    function resetAccountLoginDialog() { return appActions03.resetAccountLoginDialog({ setAccountLoginMode, setAccountLoginTargetId, setApiAccountKey, setApiAccountUrl, setIsAccountLoginOpen, setNewAccountName, setPendingAccountLogin }); }
    function openAccountLoginDialog(account) { return appActions03.openAccountLoginDialog({ setAccountLoginMode, setAccountLoginTargetId, setApiAccountKey, setApiAccountUrl, setIsAccountLoginOpen, setIsAccountPopoverOpen, setNewAccountName, setPendingAccountLogin }, account); }
    function beginAccountRelogin(account) { return appActions03.beginAccountRelogin({ openAccountLoginDialog, startChatGptLogin }, account); }
    function beginClaudeRelogin(account) {
        setIsSettingsOpen(true);
        setSettingsSection("accounts");
        openAccountLoginDialog({ id: account.id, name: account.name });
        setAccountLoginMode("claude");
    }
    function beginAgyRelogin(account) {
        setIsSettingsOpen(true);
        setSettingsSection("accounts");
        openAccountLoginDialog({ id: account.id, name: account.name });
        setAccountLoginMode("agy");
    }
    function beginKiroRelogin(account) {
        setIsSettingsOpen(true);
        setSettingsSection("accounts");
        openAccountLoginDialog({ id: account.id, name: account.name });
        setAccountLoginMode("kiro");
    }
    function applyAccountPayload(payload) { return appActions03.applyAccountPayload({ setAccountList, setActiveAccount, setRunningAccountIds, setUseLoadBalanceInWorkspace, setWorkspaceAccountIds, setWorkspaceAccountList }, payload); }
    function scheduleLoadSessions(delayMs = 350) { return appActions03.scheduleLoadSessions({ loadSessions, loadSessionsTimerRef }, delayMs); }
    function bumpViewKey() {
        setSessionComposerModel(null);
        setModelGroupSwitch(null);
        return appActions03.bumpViewKey({ viewKeyRef });
    }
    function isCurrentViewKey(viewKey) { return appActions03.isCurrentViewKey({ viewKeyRef }, viewKey); }
    function updateNavigationUrl(target, mode) {
        if (managerPanelWorkspaceRef.current && managerPanelWorkspaceRef.current === target.workspaceId && !managerModeRef.current) {
            const current = readNavigationTarget();
            const focus = current.sessionId === target.sessionId ? current : {};
            return appActions03.updateNavigationUrl({ navigationTargetRef, navigationUrl }, { ...focus, ...target, view: null, actorId: null, groupChat: true, chat: groupChatKeyRef.current }, mode);
        }
        // A session URL is never an actor view; a pending URL entry keeps its actor through canonicalization.
        const actorId = target.sessionId ? null : actorViewRef.current?.actorId ?? actorEntryRequest.current;
        const groupChatView = managerModeRef.current || managerEntryRequest.current;
        const view = actorId ? { view: "actor", actorId }
            : { view: groupChatView ? "workspace-chat" : null, actorId: null, ...(groupChatView ? { chat: groupChatKeyRef.current } : {}) };
        return appActions03.updateNavigationUrl({ navigationTargetRef, navigationUrl }, { ...target, ...view }, mode);
    }
    function replaceNavigationUrl(target) { return appActions03.replaceNavigationUrl({ updateNavigationUrl }, target); }
    function registerStreamTarget(turnId, assistantMessageId, targetSessionId, viewKey) { return appActions03.registerStreamTarget({ streamTargetsRef }, turnId, assistantMessageId, targetSessionId, viewKey); }
    function unregisterStreamTarget(target, originalTurnId = target.turnId) { return appActions03.unregisterStreamTarget({ streamTargetsRef }, target, originalTurnId); }
    function markTurnRunning(turnId) { return appActions03.markTurnRunning({ setRunningTurnIds }, turnId); }
    function markTurnFinished(turnId) { return appActions03.markTurnFinished({ setRunningTurnIds }, turnId); }
    function markTurnStopped(turnId, message) { return appActions03.markTurnStopped({ activeTurnIdRef, markTurnFinished, setActiveTurnId, setMessages }, turnId, message); }
    function replaceRunningTurns(turnIds) { return appActions03.replaceRunningTurns({ setRunningTurnIds }, turnIds); }
    function isTargetVisible(target) { return appActions03.isTargetVisible({ sessionIdRef, viewKeyRef }, target); }
    function scrollToMessage(messageId, anchorId) {
        if (!visibleMessageIds.has(messageId) && transcript.some(message => message.id === messageId)) {
            flushSync(() => setTranscriptPage({ sessionId, anchorId: messageId }));
        }
        return appActions03.scrollToMessage({ messageElementsRef }, messageId, anchorId);
    }
    function updateMessageViewportIndicator(container = messagesRef.current) { return appActions03.updateMessageViewportIndicator({ messageScrollIndicatorRef, messageViewportIndicatorRef, setActivePromptTurnIds, setFeaturedPromptTurnId, setsEqual }, container); }
    function updateMessageIndicatorPositions(container = messagesRef.current) { return appActions03.updateMessageIndicatorPositions({ messageElementsRef, messageIndicatorMarks, setMessageIndicatorPositions }, container); }
    function scrollFromMessageRail(event) { return appActions03.scrollFromMessageRail({ messageScrollIndicatorRef, messageViewportIndicatorRef, messagesRef }, event); }
    function scrollFromMessageRailWheel(event) { return appActions03.scrollFromMessageRailWheel({ messagesRef }, event); }
    function startMessageRailDrag(event) { return appActions03.startMessageRailDrag({ messageRailDragRef, messageScrollIndicatorRef }, event); }
    function dragMessageRailViewport(event) { return appActions03.dragMessageRailViewport({ messageRailDragRef, messageScrollIndicatorRef, messagesRef }, event); }
    function finishMessageRailDrag(event) { return appActions03.finishMessageRailDrag({ messageRailDragRef }, event); }
    async function bindAccount(accountId = bindAccountId) { return appActions03.bindAccount({ activeWorkspace, applyAccountPayload, setBindAccountId, setStatus }, accountId); }
    async function unbindAccount(accountId) { return appActions03.unbindAccount({ activeWorkspace, applyAccountPayload, setStatus }, accountId); }
    async function deleteAccount(account) { return appActions03.deleteAccount({ accountIdentityLabel, applyAccountPayload, deletingAccountId, setBindAccountId, setDeletingAccountId, setProfileAccountId, setStatus, showToast }, account); }
    async function switchSession(record, options = {}) {
        const previousSessionModel = sessionComposerModelRef.current;
        const previousSessionId = sessionIdRef.current;
        const previousFastModeOverride = currentComposerFastModeOverride();
        const restoreSessionComposerModel = (viewKey) => {
            if (viewKeyRef.current !== viewKey) return;
            if (previousSessionId === sessionIdRef.current && previousFastModeOverride !== undefined) setComposerFastModeOverride(previousFastModeOverride);
            if (previousSessionModel?.sessionId === sessionIdRef.current) setSessionComposerModel({ ...previousSessionModel, viewKey });
        };
        // Only claims and task cards keep the session inside Manager. Global
        // navigation must release that local selection before updating the URL.
        if (!options.managerPreview) clearManagerPanel();
        if (options.workspaceManagerView) managerSessionRef.current = record.id;
        managerModeRef.current = options.workspaceManagerView === true;
        setManagerMode(managerModeRef.current);
        managerEntryRequest.current = false;
        clearActorView();
        closeMiddlePanel();
        return appActions03.switchSession({ restoreSessionComposerModel, applyComposerDraftState, applySelectedSessionSnapshot, bumpViewKey, clearTodoPanelState, currentComposerDraft, displaySessionTitle, executionMode, explicitNewSessionRef, forcePlanNextPrompt, forkNextPrompt, input, isCurrentViewKey, isLikelyBackendDisconnect, messages, noteBackendDisconnect, noteBackendRequestSucceeded, parentSessionTodo, reconnectRunner, replaceComposerDraftForSession, scheduleLoadSessions, sessionIdRef, sessionTodo, setIsBootstrapped: activeWorkspace?.id === record.workspaceId ? setIsBootstrapped : undefined, setMessages, setParentSessionTodo, setSessionTodo, setStatus, setSwitchingSessionTitle, stickToMessageBottomRef, updateNavigationUrl, viewKeyRef }, record, options);
    }
    async function openLinkedSession(record) { return appActions04.openLinkedSession({ activeWorkspace, switchSession, switchWorkspace }, record); }
    async function switchToSessionById(targetSessionId, options = {}) { return appActions04.switchToSessionById({ isCurrentViewKey, sessionList, setStatus, showToast, switchSession, viewKeyRef }, targetSessionId, options); }
    async function openActionSession(targetSessionId, workspaceId) {
        if (workspaceId !== activeWorkspace?.id) {
            if (!(await switchWorkspace(workspaceId, { history: "none", preserveTargetSession: true }))) return;
        }
        await switchToSessionById(targetSessionId);
    }
    async function switchToParentSession(parentSessionId) { return appActions04.switchToParentSession({ switchToSessionById }, parentSessionId); }
    async function restoreKnownActiveSessionBeforeSend() { return appActions04.restoreKnownActiveSessionBeforeSend({ activeSessionId, eventStore, explicitNewSessionRef, navigationTargetRef, newSessionRequestInFlightRef, readOptionalNavigationTarget, sessionIdRef, sessionList, setStatus, switchSession, switchToSessionById }); }
    async function achieveSessionGoal(record) { return appActions04.achieveSessionGoal({ achievingSessionIds, centralState, eventStore, isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, scheduleLoadSessions, setAchievingSessionIds, setStatus, showToast }, record); }
    async function forkFromAgentMessage(message) { return appActions04.forkFromAgentMessage({ applySelectedSessionSnapshot, bumpViewKey, clearTodoPanelState, currentSessionIsRunning, isCurrentViewKey, messages, parentSessionTodo, scheduleLoadSessions, sessionId, sessionTodo, setForkingTurnId, setMessages, setParentSessionTodo, setQueuedPrompts, setSessionTodo, setStatus, setSwitchingSessionTitle, stickToMessageBottomRef, updateNavigationUrl, viewKeyRef }, message); }
    function handleStreamEvent(event, target) { return appActions04.handleStreamEvent({ activeAccount, activeTurnIdRef, activeWorkspaceIdRef, appendAssistantMessage, applyDeveloperInstructionsToTurn, applyStreamItem, approvalDecisionLabel, approvalEventToLiveItem, capitalize, describeCodexEvent, finishStreamTarget, getCodexEventName, isAccountLoginRequiredMessage, isNoRolloutFoundMessage, isTargetVisible, loadAccounts, loadSessions, markTurnFinished, markTurnRunning, migrateLocalComposerDraft, migrateLocalQueuedPrompts, modelOptionLabel, openAccountLoginDialog, patchAssistantMessage, patchAssistantTurn, readNavigationTarget, removePendingApprovalItem, scheduleLoadSessions, sessionIdRef, setActiveAccount, setActiveTurnId, setMessages, setPendingApprovalItems, setPendingApprovalSessionIds, setResumeThreadId, setSessionAutoModel, setSessionId, setStatus, setThreadId, streamTargetsRef, threadIdRef, updateNavigationUrl, upsertLiveItem, upsertPendingApprovalItem }, event, target); }
    function finishStreamTarget(target, turnId = target.turnId) { return appActions04.finishStreamTarget({ activeTurnIdRef, finalizeTerminalAssistantMessage, isTargetVisible, markTurnFinished, setActiveTurnId, setMessages }, target, turnId); }
    function patchAssistantMessage(target, content, pending, turnStatus, options = {}) { return appActions04.patchAssistantMessage({ isTargetVisible, setMessages }, target, content, pending, turnStatus, options); }
    function appendAssistantMessage(target, content, pending, turnStatus, textSegmentId = "agent:delta") { return appActions04.appendAssistantMessage({ appendTextSegment, isTargetVisible, setMessages }, target, content, pending, turnStatus, textSegmentId); }
    function patchAssistantTurn(target, turnId, pending, turnStatus) { return appActions04.patchAssistantTurn({ isTargetVisible, setMessages }, target, turnId, pending, turnStatus); }
    function applyDeveloperInstructionsToTurn(turnId, payload) { return appActions04.applyDeveloperInstructionsToTurn({ developerInstructionRecordFromPayload, developerInstructionsIndicateForcePlan, mergeDeveloperInstructionRecords, setMessages }, turnId, payload); }
    function applyStreamItem(target, item) { return appActions04.applyStreamItem({ appendAssistantMessage, describeStreamItem, isTargetVisible, liveItemKey, readAgentMessageAppendText, setStatus, threadIdRef, upsertLiveItem }, target, item); }
    function upsertLiveItem(target, item) { return appActions04.upsertLiveItem({ applyLiveItemToMessage, isTargetVisible, itemEventRank, liveItemKey, setMessages }, target, item); }
    function removePendingApprovalItem(approvalId) { return appActions04.removePendingApprovalItem({ refreshApprovalState, setPendingApprovalItems }, approvalId); }
    async function newSession(project = null, baseSessionId = null) { clearManagerPanel(); roundtable.resetNewTask(); managerModeRef.current = false; setManagerMode(false); managerEntryRequest.current = false; clearActorView(); closeMiddlePanel(); return appActions04.newSession({ activeWorkspace, applyComposerDraftState, bumpViewKey, clearTodoPanelState, createSystemMessage, currentComposerDraft, eventStore, executionMode, explicitNewSessionRef, forcePlanNextPrompt, forkNextPrompt, input, isCurrentViewKey, isLikelyBackendDisconnect, navigationRequestIdRef, newSessionBaseSessionIdRef, newSessionProjectRef, newSessionRequestInFlightRef, noteBackendDisconnect, noteBackendRequestSucceeded, parentSessionTodo, prepareNewLocalModelPreferences, replaceComposerDraftForSession, sessionIdRef, sessionTodo, setActiveSessionId, setActiveTurnId, setComposerInput, setIsBootstrapped, setMessages, setNewSessionProjectId, setNewSessionProjectName, setParentSessionTodo, setPendingApprovalItems, setQueuedPrompts, setResumeThreadId, setSessionAutoModel, setSessionId, setSessionTodo, setStatus, setThreadId, updateNavigationUrl, viewKeyRef }, project, baseSessionId); }
    function focusComposer() { window.requestAnimationFrame(() => inputEditorRef.current?.focus()); }
    useReactEffect(() => {
        const onFollowup = (event: CustomEvent<string>) => {
            if (typeof event.detail !== "string" || !event.detail.trim()) return;
            setComposerInput((current) => current.trim() ? `${current}\n\n${event.detail}` : event.detail);
            focusComposer();
        };
        window.addEventListener(CODEX_FOLLOWUP_EVENT, onFollowup);
        return () => window.removeEventListener(CODEX_FOLLOWUP_EVENT, onFollowup);
    }, [setComposerInput]);
    // Blocker "Send to session composer" / "New session composer": prefill only, never send; existing drafts are appended to, not replaced.
    const blockerComposerRef = useRef<(request: BlockerComposerRequest) => void>(() => {});
    blockerComposerRef.current = async (request) => {
        if (!request.text.trim()) return;
        if (request.target === "new") {
            await newSession();
            setComposerInput(request.text);
        } else {
            setComposerInput((current) => current.trim() ? `${current}\n\n${request.text}` : request.text);
        }
        focusComposer();
    };
    useReactEffect(() => {
        const onBlockerComposer = (event: CustomEvent<BlockerComposerRequest>) => void blockerComposerRef.current(event.detail);
        window.addEventListener(BLOCKER_TO_COMPOSER_EVENT, onBlockerComposer);
        return () => window.removeEventListener(BLOCKER_TO_COMPOSER_EVENT, onBlockerComposer);
    }, []);
    function editQueuedPrompt(promptId) { return appActions04.editQueuedPrompt({ focusComposer, input, queuedPromptEditRef, queuedPromptsRef, setComposerInput, setQueuedPrompts, setStatus }, promptId); }
    function commitQueuedPromptEdit(content) { return appActions04.commitQueuedPromptEdit({ focusComposer, queuedPromptEditRef, setComposerInput, setQueuedPrompts, setStatus }, content); }
    function focusInlinePromptEditorAtEnd() { return appActions04.focusInlinePromptEditorAtEnd({ inlinePromptEditorRef }); }
    function startInlineUserPromptEdit(message) {
        return appActions04.startInlineUserPromptEdit({ focusInlinePromptEditorAtEnd, setInlinePromptEditor, setStatus }, {
            ...message,
            content: promptDisplayMetadata(message.rawContent ?? message.content).visible
        });
    }
    function cancelInlineUserPromptEdit() { return appActions04.cancelInlineUserPromptEdit({ setInlinePromptEditor, setStatus }); }
    async function submitInlineUserPromptEdit(event, message) { return appActions05.submitInlineUserPromptEdit({ inlinePromptEditor, resendUserPrompt, setInlinePromptEditor }, event, message); }
    function handleInlinePromptEditorKeyDown(event, message) { return appActions05.handleInlinePromptEditorKeyDown({ submitInlineUserPromptEdit }, event, message); }
    async function resendUserPrompt(message) {
        return appActions05.resendUserPrompt({ currentSessionIsRunning, enqueuePrompt, setStatus, startChatTurn }, {
            ...message,
            content: promptDisplayMetadata(message.rawContent ?? message.content).visible
        });
    }
    async function openPromptDetails(prompt) {
        setPromptDetails(prompt);
        setTurnDetailsTab("input");
        setTurnRounds({
            turnId: prompt.turnId ?? null,
            status: "idle",
            events: [],
            total: 0,
            hasMore: false,
            error: ""
        });
        const detailSessionId = sessionIdRef.current ?? sessionId;
        if (!detailSessionId || !prompt.turnId) {
            return;
        }
        try {
            const response = await fetch(`/api/sessions/${encodeURIComponent(detailSessionId)}/snapshot`, { cache: "no-store" });
            if (!response.ok) {
                return;
            }
            const snapshot = await response.json();
            const persistedTurn = snapshot.turns?.find((turn) => turn.id === prompt.turnId);
            if (!persistedTurn) {
                return;
            }
            const persistedDeveloperInstructions = Array.isArray(persistedTurn.developerInstructions)
                ? persistedTurn.developerInstructions
                : [];
            setPromptDetails((current) => current?.turnId === prompt.turnId
                ? {
                    ...current,
                    rawContent: typeof persistedTurn.userInput === "string" ? persistedTurn.userInput : current.rawContent,
                    model: typeof persistedTurn.model === "string" ? persistedTurn.model : current.model,
                    reasoningEffort: typeof persistedTurn.reasoningEffort === "string"
                        ? persistedTurn.reasoningEffort
                        : current.reasoningEffort,
                    requestedServiceTier: persistedTurn.requestedServiceTier === "fast" || persistedTurn.requestedServiceTier === "default"
                        ? persistedTurn.requestedServiceTier
                        : current.requestedServiceTier,
                    tokenIn: Number.isFinite(persistedTurn.tokenIn) ? persistedTurn.tokenIn : current.tokenIn,
                    cachedInputTokens: Number.isFinite(persistedTurn.cachedInputTokens)
                        ? persistedTurn.cachedInputTokens
                        : undefined,
                    tokenOut: Number.isFinite(persistedTurn.tokenOut) ? persistedTurn.tokenOut : current.tokenOut,
                    subagentUsage: persistedTurn.subagentUsage ?? current.subagentUsage,
                    executionDurationMs: turnDurationMs({}, persistedTurn) ?? current.executionDurationMs,
                    turnStatus: persistedTurn.status ?? current.turnStatus,
                    developerInstructions: persistedDeveloperInstructions.length > 0
                        ? persistedDeveloperInstructions
                        : current.developerInstructions
                }
                : current);
        }
        catch {
            // The details already show the in-memory prompt if this refresh is unavailable.
        }
    }
    async function loadTurnRounds(loadMore = false) {
        const detailSessionId = sessionIdRef.current ?? sessionId;
        const detailTurnId = promptDetails?.turnId;
        if (!detailSessionId || !detailTurnId) {
            return;
        }
        const current = turnRounds.turnId === detailTurnId
            ? turnRounds
            : { turnId: detailTurnId, status: "idle", events: [], total: 0, hasMore: false, error: "" };
        if (current.status === "loading" || (loadMore && !current.hasMore) || (!loadMore && current.status === "ready")) {
            return;
        }
        const offset = loadMore ? current.events.length : 0;
        setTurnRounds((previous) => previous.turnId === detailTurnId
            ? { ...previous, status: "loading", error: "" }
            : previous);
        try {
            const query = new URLSearchParams({
                sessionId: detailSessionId,
                turnId: detailTurnId,
                eventName: "codex",
                includeEvents: "true",
                eventLimit: "250",
                eventOffset: String(offset),
                order: "asc"
            });
            const response = await fetch(`/api/session-inspector/session?${query.toString()}`, { cache: "no-store" });
            if (!response.ok) {
                throw new Error(`Raw round I/O returned ${response.status}`);
            }
            const payload = await response.json();
            const events = Array.isArray(payload.events) ? payload.events : [];
            const eventPage = payload.eventPage && typeof payload.eventPage === "object" ? payload.eventPage : {};
            setTurnRounds((previous) => {
                if (previous.turnId !== detailTurnId) {
                    return previous;
                }
                const existingIds = new Set(loadMore ? previous.events.map((event) => event.id) : []);
                const mergedEvents = loadMore
                    ? [...previous.events, ...events.filter((event) => !existingIds.has(event.id))]
                    : events;
                return {
                    ...previous,
                    status: "ready",
                    events: mergedEvents,
                    total: Number.isFinite(eventPage.total) ? eventPage.total : mergedEvents.length,
                    hasMore: eventPage.hasMore === true,
                    error: ""
                };
            });
        }
        catch (error) {
            setTurnRounds((previous) => previous.turnId === detailTurnId
                ? {
                    ...previous,
                    status: "error",
                    error: error instanceof Error ? error.message : "Could not load raw round I/O."
                }
                : previous);
        }
    }
    function selectTurnDetailsTab(tab) {
        setTurnDetailsTab(tab);
        if (tab === "rounds") {
            void loadTurnRounds();
        }
    }
    function renderPromptActionButtons(prompt, className = "prompt-turn-actions") {
        const isLatestPrompt = promptTurns.at(-1)?.prompt.id === prompt.id;
        const stop = (event) => event.stopPropagation();
        return (_jsxs("span", { className: className, children: [
                _jsx("button", { className: "message-action-icon", type: "button", title: "Copy prompt", "aria-label": "Copy prompt", onClick: (event) => {
                        stop(event);
                        void copyUserPrompt(prompt);
                    }, children: _jsx(Copy, { "aria-hidden": "true" }) }),
                _jsx("button", { className: "message-action-icon", type: "button", title: "Turn details", "aria-label": "Turn details", onClick: (event) => {
                        stop(event);
                        void openPromptDetails(prompt);
                    }, children: _jsx(FileText, { "aria-hidden": "true" }) }),
                isLatestPrompt && _jsx("button", { className: "message-action-icon", type: "button", title: "Resend prompt", "aria-label": "Resend prompt", disabled: isSteering, onClick: (event) => {
                        stop(event);
                        void resendUserPrompt(prompt);
                    }, children: _jsx(RotateCcw, { "aria-hidden": "true" }) }),
                isLatestPrompt && _jsx("button", { className: "message-action-icon", type: "button", title: "Edit prompt", "aria-label": "Edit prompt", onClick: (event) => {
                        stop(event);
                        startInlineUserPromptEdit(prompt);
                    }, children: _jsx(Pencil, { "aria-hidden": "true" }) })
            ] }));
    }
    function moveQueuedPrompt(promptId, direction) { return appActions05.moveQueuedPrompt({ moveQueuedPromptInList, setQueuedPrompts }, promptId, direction); }
    async function toggleQueuedPromptSteer(promptId) { return appActions05.toggleQueuedPromptSteer({ promoteQueuedPromptToSteer, queuedPromptsRef, setQueuedPrompts, setStatus, steerPrompt }, promptId); }
    function removeQueuedPrompt(promptId) { return appActions05.removeQueuedPrompt({ setQueuedPrompts, setStatus }, promptId); }
    function dropQueuedPrompt(targetPromptId) { return appActions05.dropQueuedPrompt({ draggedQueuedPromptId, moveQueuedPromptToTarget, setDraggedQueuedPromptId, setQueuedPrompts }, targetPromptId); }
    async function editPendingTurn(message) {
        if (!sessionId || !message.turnId || message.role !== "assistant" || message.turnStatus !== "todo" ||
            pendingQueueActionId || queuedPromptEditRef.current) return;
        const prompt = findUserMessageForTurn(latestMessagesRef.current, message.turnId);
        if (!prompt) return;
        return pendingComposer.begin(message.turnId, prompt.content, prompt.attachments ?? []);
    }
    function editWaitSubscription(subscription) { return appActions05.editWaitSubscription({ pendingPromptForSubscription, setPromptEditor }, subscription); }
    async function removeWaitSubscription(subscription) { return appActions05.removeWaitSubscription({ eventStore, isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, readApiError, setWaitSubscriptionAction, showToast }, subscription); }
    async function savePromptEditor(event) { return appActions05.savePromptEditor({ eventStore, findUserMessageForTurn, isLikelyBackendDisconnect, latestMessagesRef, noteBackendDisconnect, noteBackendRequestSucceeded, promptEditor, scheduleLoadSessions, sessionId, sessionIdRef, setMessages, setPromptEditor, setStatus, setWaitSubscriptionAction, showToast }, event); }
    async function movePendingTurn(turnId, direction) { return appActions05.movePendingTurn({ isLikelyBackendDisconnect, latestMessagesRef, noteBackendDisconnect, noteBackendRequestSucceeded, reorderPendingTurnMessages, scheduleLoadSessions, sessionId, setMessages, setStatus, showToast }, turnId, direction); }
    async function deleteBackendQueuedPrompt(turnId) {
        if (pendingQueueActionId) return;
        setPendingQueueActionId(turnId);
        try { await appActions05.deletePendingTurn({ isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, refreshSelectedSessionSnapshot, sessionId, setStatus, showToast }, turnId); }
        finally { setPendingQueueActionId(null); }
    }
    async function steerBackendQueuedPrompt(turnId) {
        if (pendingQueueActionId) return;
        setPendingQueueActionId(turnId);
        try { await appActions05.steerPendingTurn({ isLikelyBackendDisconnect, noteBackendDisconnect, noteBackendRequestSucceeded, refreshSelectedSessionSnapshot, sessionId, setStatus, showToast }, turnId); }
        finally { setPendingQueueActionId(null); }
    }
    async function forkBackendQueuedPrompt(turnId) {
        const workspaceId = activeWorkspace?.id;
        const sourceSessionId = sessionId;
        if (!workspaceId || !sourceSessionId || pendingQueueActionId) return;
        setPendingQueueActionId(turnId);
        setForkingQueuedTurnId(turnId);
        setQueueForkErrors((current) => { const next = { ...current }; delete next[turnId]; return next; });
        try {
            await apiJson(`/api/workspace-manager/tasks/${encodeURIComponent(sourceSessionId)}/queued-prompts/${encodeURIComponent(turnId)}/fork`, {
                method: "POST", body: { workspaceId }
            });
            noteBackendRequestSucceeded();
            removePendingSubmission(turnId);
            if (sessionIdRef.current === sourceSessionId) {
                setQueuedPrompts((current) => current.some((prompt) => prompt.id === turnId)
                    ? current.filter((prompt) => prompt.id !== turnId) : current);
            }
            await refreshSelectedSessionSnapshot(sourceSessionId);
            if (sessionIdRef.current === sourceSessionId) setStatus("Queued prompt forked into a new task");
        } catch (error) {
            if (isLikelyBackendDisconnect(error)) noteBackendDisconnect();
            const detail = error instanceof Error ? error.message : "Unknown fork error";
            setQueueForkErrors((current) => ({ ...current, [turnId]: detail }));
            showToast(`Fork failed: ${detail}`);
            await refreshSelectedSessionSnapshot(sourceSessionId);
        } finally {
            setForkingQueuedTurnId(null);
            setPendingQueueActionId(null);
        }
    }
    async function forkStagedQueuedPrompt(prompt) {
        const workspaceId = activeWorkspace?.id;
        const sourceSessionId = sessionId;
        if (!workspaceId || !sourceSessionId || pendingQueueActionId) return;
        setPendingQueueActionId(prompt.id);
        setForkingQueuedTurnId(prompt.id);
        setQueueForkErrors((current) => { const next = { ...current }; delete next[prompt.id]; return next; });
        try {
            await apiJson(`/api/workspace-manager/tasks/${encodeURIComponent(sourceSessionId)}/staged-prompts/${encodeURIComponent(prompt.id)}/fork`, {
                method: "POST", body: { workspaceId, prompt: prompt.content, attachments: prompt.attachments }
            });
            noteBackendRequestSucceeded();
            if (sessionIdRef.current === sourceSessionId) {
                setQueuedPrompts((current) => current.some((candidate) => candidate.id === prompt.id &&
                    candidate.content === prompt.content && JSON.stringify(candidate.attachments) === JSON.stringify(prompt.attachments))
                    ? current.filter((candidate) => candidate.id !== prompt.id) : current);
                setStatus("Queued prompt forked into a new task");
            }
            await refreshSelectedSessionSnapshot(sourceSessionId);
        } catch (error) {
            if (isLikelyBackendDisconnect(error)) noteBackendDisconnect();
            const detail = error instanceof Error ? error.message : "Unknown fork error";
            setQueueForkErrors((current) => ({ ...current, [prompt.id]: detail }));
            showToast(`Fork failed: ${detail}`);
            await refreshSelectedSessionSnapshot(sourceSessionId);
        } finally {
            setForkingQueuedTurnId(null);
            setPendingQueueActionId(null);
        }
    }
    async function dropPendingTurn(targetTurnId) { return appActions05.dropPendingTurn({ draggedPendingTurnId, latestMessagesRef, movePendingTurn, pendingAssistantMessages, setDraggedPendingTurnId }, targetTurnId); }
    async function reconnectRunner(turnId, assistantMessageId, targetSessionId = sessionIdRef.current, viewKey = viewKeyRef.current) { if (turnId?.startsWith("rt_") && !roundtable.rounds.some(round => round.turnId === turnId && round.status === "host")) return true; return appActions05.reconnectRunner({ handleStreamEvent, isLikelyBackendDisconnect, markTurnFinished, markTurnRunning, noteBackendDisconnect, noteBackendRequestSucceeded, prepareAssistantMessageForReplay, readEventStream, reconnectingTurnIdsRef, registerStreamTarget, sleep, streamTargetsRef, unregisterStreamTarget }, turnId, assistantMessageId, targetSessionId, viewKey); }
    function prepareAssistantMessageForReplay(target) { return appActions05.prepareAssistantMessageForReplay({ isTargetVisible, latestMessagesRef, seedReplayTargetFromMessage, setMessages }, target); }
    function readAgentMessageAppendText(target, item) { return appActions05.readAgentMessageAppendText({ consumeReplayText, liveItemKey }, target, item); }
    function seedReplayTargetFromMessage(target, message) { return appActions05.seedReplayTargetFromMessage({ itemEventRank, liveItemKey }, target, message); }
    function consumeReplayText(target, text) { return appActions05.consumeReplayText({  }, target, text); }
    async function addFiles(fileList) { return appActions05.addFiles({ MAX_ATTACHMENTS, attachments, readAttachment, setAttachments, setStatus }, fileList); }
    useReactEffect(() => installGlobalFileDrop(addFiles), [attachments]);
    async function addPastedText(value) { return appActions05.addPastedText({ MAX_ATTACHMENTS, nextPastedTextFileName, readAttachment, setAttachments, setStatus }, value); }
    async function addPastedBrowserBridgeContext(context) { return appActions05.addPastedBrowserBridgeContext({ MAX_ATTACHMENTS, browserBridgeContextAttachmentName, readAttachment, setAttachments, setStatus }, context); }
    async function addPastedTurnIssueContext(context) { return appActions05.addPastedTurnIssueContext({ MAX_ATTACHMENTS, readAttachment, setAttachments, setStatus, turnIssueContextAttachmentName }, context); }
    function removeAttachment(id) { return appActions05.removeAttachment({ setAttachments }, id); }
    function clearComposerSessionLinks() { return appActions05.clearComposerSessionLinks({ composerSessionLinkUrisRef, setComposerSessionLinks }); }
    function removeComposerSessionLink(id) { return appActions05.removeComposerSessionLink({ composerSessionLinkUrisRef, setComposerSessionLinks }, id); }
    function pruneComposerLinks(value) { return appActions05.pruneComposerLinks({ composerSessionLinkUrisRef, setComposerSessionLinks }, value); }
    function addComposerSessionLink(reference) { return appActions05.addComposerSessionLink({ composerSessionLinkUrisRef, displaySessionTitle, setComposerSessionLinks, setStatus, showToast }, reference); }
    function addComposerUrlLink(url) { return appActions05.addComposerUrlLink({ composerSessionLinkUrisRef, setComposerSessionLinks, setStatus, showToast }, url); }
    function addPastedComposerLink(pastedText) { return appActions05.addPastedComposerLink({ addComposerSessionLink, addComposerUrlLink, parseCodexReference, parsePastedHttpUrl }, pastedText); }
    function enableSessionModelOverride() {
        const state = sessionComposerModelRef.current;
        if (!state || state.sessionId !== sessionIdRef.current || state.viewKey !== viewKeyRef.current) return;
        setSessionComposerModel(enableSessionComposerOverride(state, gearProfiles, activeGearIndex));
    }
    function cancelSessionModelSwitch() {
        const pending = modelGroupSwitch;
        setModelGroupSwitch(null);
        const state = sessionComposerModelRef.current;
        if (pending && state && pending.sessionId === state.sessionId && pending.viewKey === state.viewKey) setSessionComposerModel({ ...state, override: null });
    }
    function confirmSessionModelSwitch() {
        const pending = modelGroupSwitch;
        setModelGroupSwitch(null);
        const preferences = currentSendModelPreferences();
        if (!pending || switchingSessionTitle || !sessionModelConfirmationMatches(pending, sessionIdRef.current, viewKeyRef.current, { model: preferences.selectedModel, effort: preferences.selectedEffort, fastMode: preferences.fastMode })) return;
        void submit(undefined, pending.mode, true);
    }
    function activateGearProfile(index) {
        if (sessionModel?.override) {
            setSessionComposerModel({ ...sessionModel, override: { ...sessionModel.override, activeGearIndex: index } });
        }
        return appActions05.activateGearProfile({ activeGearIndex, modelPreferencesEditRevisionRef, setActiveGearIndex }, index);
    }
    function updateGearProfile(index, update) {
        const setProfiles = sessionModel?.override ? (updater) => {
            const gears = updater(sessionModel.override.gears);
            setSessionComposerModel({ ...sessionModel, override: { ...sessionModel.override, gears } });
            setGearProfiles(current => current.map((gear, gearIndex) => gearIndex === index ? gears[index] : gear));
        } : setGearProfiles;
        return appActions05.updateGearProfile({ AUTO_MODEL_VALUE, modelPreferencesEditRevisionRef, setGearProfiles: setProfiles, supportsUltraEffort }, index, update);
    }
    function handleEditorPaste(event) { return appActions05.handleEditorPaste({ MAX_ATTACHMENTS, addFiles, addPastedBrowserBridgeContext, addPastedText, addPastedTurnIssueContext, attachments, parseBrowserBridgeContext, parseTurnIssueContext, setStatus, shouldCompactPastedText }, event); }
    function handleEditorKeyDown(event) {
        if (pendingComposer.edit && event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault(); event.stopPropagation(); void pendingComposer.cancel(); return;
        }
        if (composerActorMentionNotice && event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault(); setComposerSuggestionTrigger(null); return;
        }
        return appActions05.handleEditorKeyDown({ canSend, composerSuggestionIndex, composerSuggestionTrigger: managerMode ? null : composerSuggestionTrigger, currentSessionIsRunning, selectComposerSuggestion, selectSlashSuggestion, setComposerSuggestionIndex, setComposerSuggestionTrigger, setSlashSuggestionIndex, setSlashTrigger, slashSuggestionIndex, slashTrigger: managerMode ? null : slashTrigger, submitSteer, visibleComposerSuggestions, visibleSlashSuggestions }, event); }
    function selectSlashSuggestion(suggestion) { return appActions06.selectSlashSuggestion({ capitalize, executionMode, input: pendingComposer.edit?.value ?? input, inputEditorRef, setComposerExecutionMode, setComposerInput, setSelectedSkills, setSlashTrigger, setStatus, slashTrigger, toggleTodoPlanMode }, suggestion); }
    function selectComposerSuggestion(suggestion) { return appActions06.selectComposerSuggestion({ composerSuggestionTrigger, input: pendingComposer.edit?.value ?? input, inputEditorRef, setComposerInput, setComposerSuggestionTrigger }, suggestion); }
    function clearInput() { if (pendingComposer.edit) return pendingComposer.cancel(); return appActions06.clearInput({ clearComposerInputDraft, inputEditorRef, setComposerResponseQuote, setResponseQuotePopover, setSelectedSkills, setSlashTrigger, setComposerSuggestionTrigger }); }
    function canUseSessionHover() {
        return window.matchMedia("(min-width: 768px) and (hover: hover)").matches;
    }
    function showSessionDetails(record, element) {
        cancelHoveredSessionClose();
        const bounds = element.getBoundingClientRect();
        setHoveredSession({
            id: record.id,
            position: sessionPopoverPosition(bounds, pendingApprovalItems.some((item) => item.sessionId === record.id && item.method === "item/tool/requestUserInput") ? 420 : 360)
        });
    }
    function cancelSessionLongPress() {
        const pending = sessionLongPressRef.current;
        if (pending?.timer !== null && pending?.timer !== undefined) {
            window.clearTimeout(pending.timer);
        }
        sessionLongPressRef.current = null;
    }
    function startSessionLongPress(record, event) {
        if (event.pointerType === "mouse" || !event.isPrimary ||
            (event.target !== event.currentTarget && !event.target?.closest?.(".session-row"))) {
            return;
        }
        cancelSessionLongPress();
        setHoveredSession(null);
        const element = event.currentTarget;
        const pointerId = event.pointerId;
        const startX = event.clientX;
        const startY = event.clientY;
        const timer = window.setTimeout(() => {
            sessionLongPressRef.current = { id: record.id, pointerId, timer: null, triggered: true };
            showSessionDetails(record, element);
        }, 500);
        sessionLongPressRef.current = { id: record.id, pointerId, startX, startY, timer, triggered: false };
    }
    function moveSessionLongPress(record, event) {
        const pending = sessionLongPressRef.current;
        if (!pending || pending.id !== record.id || pending.pointerId !== event.pointerId || pending.triggered)
            return;
        if (Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) > 10) {
            cancelSessionLongPress();
        }
    }
    function endSessionLongPress(record, event) {
        const pending = sessionLongPressRef.current;
        if (!pending || pending.id !== record.id || pending.pointerId !== event.pointerId || pending.triggered)
            return;
        cancelSessionLongPress();
    }
    function handleSessionFocus(record, event) {
        if (!canUseSessionHover())
            return;
        showSessionDetails(record, event.currentTarget);
    }
    function cancelHoveredSessionClose() { return appActions06.cancelHoveredSessionClose({ hoveredSessionCloseTimerRef }); }
    function scheduleHoveredSessionClose() { return appActions06.scheduleHoveredSessionClose({ cancelHoveredSessionClose, hoveredSessionCloseTimerRef, setHoveredSession }); }
    function cancelHoveredProcessMonitorClose() { return appActions06.cancelHoveredProcessMonitorClose({ hoveredProcessMonitorCloseTimerRef }); }
    function scheduleHoveredProcessMonitorClose() { return appActions06.scheduleHoveredProcessMonitorClose({ cancelHoveredProcessMonitorClose, hoveredProcessMonitorCloseTimerRef, setHoveredProcessMonitor }); }
    async function updateTodoItem(itemId, patch) { return appActions06.updateTodoItem({ applyTodoSnapshotForSession, sessionIdRef, setStatus }, itemId, patch); }
    async function createTodoItem(parentId) { return appActions06.createTodoItem({ applyTodoSnapshotForSession, sessionIdRef, setStatus }, parentId); }
    async function setTodoPaused(paused) { return appActions06.setTodoPaused({ applyTodoSnapshotForSession, sessionIdRef, setStatus }, paused); }
    async function setTodoContext(context) { return appActions06.setTodoContext({ applyTodoSnapshotForSession, sessionIdRef, setStatus, visibleSessionTodo }, context); }
    async function addTodoComment(itemId, type, bodyOverride = null) { return appActions06.addTodoComment({ applyTodoSnapshotForSession, sessionIdRef, setStatus }, itemId, type, bodyOverride); }
    async function resolveTodoChallenge(challengeId) { return appActions06.resolveTodoChallenge({ applyTodoSnapshotForSession, sessionIdRef, setStatus }, challengeId); }
    const sessionTitleById = new Map(sessionList.map((session) => [session.id, session.title]));
    const waitEventById = new Map(centralState.waitEvents.map((event) => [event.id, event]));
    const activeWaitRows = centralState.waitSubscriptions.flatMap((subscription) => {
        // Dispatching means the resume has started; it stays dispatching until the resumed turn ends.
        if (subscription.status !== "waiting" && subscription.status !== "error") {
            return [];
        }
        const event = waitEventById.get(subscription.eventId);
        return event ? [{ subscription, event }] : [];
    });
    const activeWaitCount = activeWaitRows.length;
    const annotationSessionTarget = threadId ?? sessionId;
    const fileAnnotationContextValue = useMemo(() => ({
        activeAnnotation: composerResponseQuote,
        sessionId,
        workspaceId: activeWorkspace?.id,
        sessionUrl: activeWorkspace?.id && annotationSessionTarget
            ? buildCodexReference(activeWorkspace.id, annotationSessionTarget)
            : undefined,
        askAboutFileAnnotation,
        removeFileAnnotation
    }), [
        activeWorkspace?.id,
        annotationSessionTarget,
        askAboutFileAnnotation,
        composerResponseQuote,
        removeFileAnnotation,
        sessionId
    ]);
    const effectiveFeaturedPromptTurnId = currentRunningTurnId ?? featuredPromptTurnId;
    function renderBackendQueuedPrompt({ prompt, response }, index, inTurnRail = false) {
        const promptMetadata = promptDisplayMetadata(prompt.rawContent ?? prompt.content);
        const preview = parseResponseAnnotations(promptMetadata.visible)?.content || promptMetadata.visible || "Attachment prompt";
        const steerReserved = response.queueSteerReserved === true;
        const editReserved = response.queueEditReserved === true;
        const queueBusy = Boolean(pendingQueueActionId) || Boolean(pendingComposer.edit) || editReserved;
        const queueDisabledReason = queueActionReason ?? editingQueuedPromptReason
            ?? (editReserved ? "This queued prompt is being edited." : undefined);
        const steerReservedReason = steerReserved ? "Steer delivery is pending; wait until its outcome is known." : undefined;
        const moveButtons = [
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? steerReservedReason ?? missingWorkspaceReason ?? "Fork queued prompt into a new task", "aria-label": "Fork queued prompt into a new task", disabled: queueBusy || steerReserved || !activeWorkspace?.id, "aria-busy": forkingQueuedTurnId === prompt.turnId, onClick: () => void forkBackendQueuedPrompt(prompt.turnId), children: forkingQueuedTurnId === prompt.turnId ? _jsx(Loader2, { className: "spin", "aria-hidden": "true" }) : _jsx(GitFork, { "aria-hidden": "true" }) }, "fork"),
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? steerReservedReason ?? "Edit queued prompt", "aria-label": "Edit queued prompt", disabled: queueBusy || steerReserved, onClick: () => void editPendingTurn(response), children: _jsx(Pencil, { "aria-hidden": "true" }) }, "edit"),
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? steerReservedReason ?? (prompt.contextFork ? "A prompt that forks into a new task cannot steer this turn." : !currentRunningTurnId ? "There is no running turn to steer." : undefined) ?? "Steer queued prompt now", "aria-label": "Steer queued prompt now", disabled: queueBusy || steerReserved || !currentRunningTurnId || prompt.contextFork === true, onClick: () => void steerBackendQueuedPrompt(prompt.turnId), children: _jsx(BetweenHorizontalStart, { "aria-hidden": "true" }) }, "steer"),
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? steerReservedReason ?? (index === 0 ? "This prompt is already first in the queue." : undefined) ?? "Move queued prompt up", "aria-label": "Move queued prompt up", disabled: queueBusy || steerReserved || index === 0, onClick: () => void movePendingTurn(prompt.turnId, "up"), children: _jsx(ArrowUp, { "aria-hidden": "true" }) }, "up"),
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? steerReservedReason ?? (index === backendQueuedPrompts.length - 1 ? "This prompt is already last in the queue." : undefined) ?? "Move queued prompt down", "aria-label": "Move queued prompt down", disabled: queueBusy || steerReserved || index === backendQueuedPrompts.length - 1, onClick: () => void movePendingTurn(prompt.turnId, "down"), children: _jsx(ArrowDown, { "aria-hidden": "true" }) }, "down"),
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? (steerReserved ? "Delete queued prompt (steer may already have been delivered)" : "Delete queued prompt"), "aria-label": "Delete queued prompt", disabled: queueBusy, onClick: () => void deleteBackendQueuedPrompt(prompt.turnId), children: _jsx(X, { "aria-hidden": "true" }) }, "delete")
        ].filter(Boolean);
        if (inTurnRail) {
            const accent = `var(--turn-accent-${((promptTurns.length + index) % 6) + 1})`;
            return _jsxs("div", { className: "prompt-turn-card prompt-turn-card-queued", style: { "--turn-accent": accent }, "data-kind": "queue", "data-turn-id": prompt.turnId, children: [
                _jsx("span", { className: "prompt-turn-meta", children: _jsx(Clock3, { "aria-label": "Queue" }) }),
                _jsxs("span", { className: "prompt-turn-copy", children: [editReserved ? `Editing… ${preview}` : steerReserved ? `Steering… ${preview}` : preview,
                    queueForkErrors[prompt.turnId] && _jsx("small", { className: "queue-fork-error", role: "alert", children: `Fork failed: ${queueForkErrors[prompt.turnId]}` })] }),
                _jsxs("span", { className: "prompt-turn-actions prompt-turn-queue-actions", children: moveButtons })
            ] }, prompt.turnId);
        }
        return _jsxs("div", { className: "queued-prompt", "data-kind": "queue", "data-turn-id": prompt.turnId, children: [
            _jsx("span", { className: "queued-prompt-index", children: _jsx(Clock3, { "aria-label": "Queue" }) }),
            _jsxs("div", { className: "queued-prompt-text", children: [
                _jsx("strong", { children: editReserved ? "Editing" : steerReserved ? "Steer pending" : "Queue" }),
                _jsx("span", { children: preview }),
                queueForkErrors[prompt.turnId] && _jsx("small", { className: "queue-fork-error", role: "alert", children: `Fork failed: ${queueForkErrors[prompt.turnId]}` }),
                steerReserved && _jsx("small", { children: "Check the active turn before deleting if delivery is uncertain." }),
                (prompt.attachments?.length ?? 0) > 0 && _jsx("small", { children: `${prompt.attachments.length} attachment${prompt.attachments.length === 1 ? "" : "s"}` })
            ] }),
            _jsxs("div", { className: "queued-prompt-actions", children: moveButtons })
        ] }, prompt.turnId);
    }
    function renderLocalQueuedPrompt(prompt, index, inTurnRail = false) {
        const preview = parseResponseAnnotations(prompt.content)?.content || prompt.content || "Attachment prompt";
        const busy = Boolean(pendingQueueActionId) || Boolean(pendingComposer.edit);
        const queueDisabledReason = queueActionReason ?? editingQueuedPromptReason;
        const actions = [
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? missingWorkspaceReason ?? "Fork queued prompt into a new task", "aria-label": "Fork queued prompt into a new task", disabled: busy || !activeWorkspace?.id,
                "aria-busy": forkingQueuedTurnId === prompt.id, onClick: () => void forkStagedQueuedPrompt(prompt),
                children: forkingQueuedTurnId === prompt.id ? _jsx(Loader2, { className: "spin", "aria-hidden": "true" }) : _jsx(GitFork, { "aria-hidden": "true" }) }, "fork"),
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? "Edit queued prompt", "aria-label": "Edit queued prompt", disabled: busy,
                onClick: () => editQueuedPrompt(prompt.id), children: _jsx(Pencil, { "aria-hidden": "true" }) }, "edit"),
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? (prompt.contextFork ? "A prompt that forks into a new task cannot steer this turn." : prompt.kind === "steer" ? "Send as queued prompt" : "Steer next"),
                "aria-label": prompt.kind === "steer" ? "Send as queued prompt" : "Steer next", disabled: busy || prompt.contextFork === true,
                onClick: () => void toggleQueuedPromptSteer(prompt.id), children: _jsx(BetweenHorizontalStart, { "aria-hidden": "true" }) }, "steer"),
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? "Move queued prompt up", "aria-label": "Move queued prompt up", disabled: busy,
                onClick: () => moveQueuedPrompt(prompt.id, "up"), children: _jsx(ArrowUp, { "aria-hidden": "true" }) }, "up"),
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? "Move queued prompt down", "aria-label": "Move queued prompt down", disabled: busy,
                onClick: () => moveQueuedPrompt(prompt.id, "down"), children: _jsx(ArrowDown, { "aria-hidden": "true" }) }, "down"),
            _jsx("button", { className: "message-action-icon", type: "button", title: queueDisabledReason ?? "Remove queued prompt", "aria-label": "Remove queued prompt", disabled: busy,
                onClick: () => removeQueuedPrompt(prompt.id), children: _jsx(X, { "aria-hidden": "true" }) }, "remove")
        ];
        const error = queueForkErrors[prompt.id] && _jsx("small", { className: "queue-fork-error", role: "alert", children: `Fork failed: ${queueForkErrors[prompt.id]}` });
        if (inTurnRail) {
            const accent = `var(--turn-accent-${((promptTurns.length + backendQueuedPrompts.length + index) % 6) + 1})`;
            return _jsxs("div", { className: "prompt-turn-card prompt-turn-card-queued", style: { "--turn-accent": accent }, "data-kind": prompt.kind,
                children: [_jsx("span", { className: "prompt-turn-meta", children: prompt.kind === "steer"
                    ? _jsx(BetweenHorizontalStart, { "aria-label": "Steer" })
                    : _jsx("b", { children: String(promptTurns.length + backendQueuedPrompts.length + index + 1).padStart(2, "0") }) }),
                _jsxs("span", { className: "prompt-turn-copy", children: [preview, error] }),
                _jsxs("span", { className: "prompt-turn-actions prompt-turn-queue-actions", children: actions })] }, prompt.id);
        }
        const annotations = parseResponseAnnotations(prompt.content);
        const metadata = [annotations ? annotationLabel(annotations.annotations[0]) : "",
            prompt.attachments.length ? `${prompt.attachments.length} attachment${prompt.attachments.length === 1 ? "" : "s"}` : ""
        ].filter(Boolean).join(" · ");
        return _jsxs("div", { className: "queued-prompt", "data-dragging": draggedQueuedPromptId === prompt.id ? "true" : undefined,
            draggable: !busy, onDragStart: () => setDraggedQueuedPromptId(prompt.id), onDragOver: (event) => event.preventDefault(),
            onDrop: (event) => { event.preventDefault(); if (!busy) dropQueuedPrompt(prompt.id); }, onDragEnd: () => setDraggedQueuedPromptId(null),
            "data-kind": prompt.kind, "data-context-fork": prompt.contextFork ? "true" : undefined,
            children: [_jsx("span", { className: "queued-prompt-index", children: prompt.contextFork ? _jsx(GitFork, { "aria-hidden": "true" })
                : prompt.kind === "steer" ? _jsx(BetweenHorizontalStart, { "aria-hidden": "true" }) : index + 1 }),
            _jsxs("div", { className: "queued-prompt-text", children: [_jsx("strong", { children: prompt.contextFork ? "Create child task"
                : prompt.kind === "steer" ? "Steer" : "Queue" }), _jsx("span", { children: preview }), metadata && _jsx("small", { children: metadata }), error] }),
            _jsxs("div", { className: "queued-prompt-actions", children: actions })] }, prompt.id);
    }
    function renderQueuedPromptReceipt(prompt, inTurnRail = false) {
        const preview = parseResponseAnnotations(prompt.content)?.content || prompt.content || "Attachment prompt";
        const label = prompt.contextFork ? "Create child task" : "Queue";
        if (inTurnRail) return _jsxs("div", { className: "prompt-turn-card prompt-turn-card-queued", "data-kind": "queue", "data-turn-id": prompt.id, children: [
            _jsx("span", { className: "prompt-turn-meta", children: _jsx(Clock3, { "aria-label": label }) }),
            _jsx("span", { className: "prompt-turn-copy", children: preview })
        ] }, prompt.id);
        return _jsxs("div", { className: prompt.pending ? "queued-prompt pending" : "queued-prompt", "data-kind": "queue", "data-turn-id": prompt.id, "aria-busy": prompt.pending || undefined, children: [
            _jsx("span", { className: "queued-prompt-index", children: _jsx(Clock3, { "aria-label": label }) }),
            _jsxs("div", { className: "queued-prompt-text", children: [
                _jsx("strong", { children: label }), _jsx("span", { children: preview }),
                prompt.attachments?.length > 0 && _jsx("small", { children: `${prompt.attachments.length} attachment${prompt.attachments.length === 1 ? "" : "s"}` }),
                prompt.pending && _jsx("small", { role: "status", children: "Saving to queue…" })
            ] })
        ] }, prompt.id);
    }
    const latestAssistantMessageId = messages.findLast((message) => message.role === "assistant")?.id;
    function renderMessageArticle(message) {
        const messageRoundtable = roundtable.rounds.find(round => round.turnId === message.turnId);
        const promptSuggestionActions = !managerMode && !currentSessionIsRunning && message.id === latestAssistantMessageId
            ? promptSuggestionActionsRef.current
            : undefined;
        // Actor inference owns these stages; the host runner may still carry a
        // stopped/pending snapshot while no host process is attached.
        if (messageRoundtable && ["context", "actors"].includes(messageRoundtable.status)) {
            message = { ...message, turnStatus: "running", pendingReason: null };
        }
        const isPendingAssistant = message.role === "assistant" && message.turnStatus === "todo" && Boolean(message.turnId);
        const pendingStatusLabel = message.pendingReason === "rate_limit"
            ? "Waiting for account limit reset"
            : message.pendingReason === "auth"
                ? "Waiting for account login"
                : message.pendingReason === "stopped"
                    ? "Stopped"
                    : "Queued";
        const userPromptMetadata = message.role === "user"
            ? promptDisplayMetadata(message.rawContent ?? message.content)
            : null;
        const responseAnnotations = message.role === "user" ? parseResponseAnnotations(userPromptMetadata.visible) : null;
        const visibleMessageContent = responseAnnotations?.request ?? userPromptMetadata?.visible ?? message.content;
        const canReuseUserPrompt = message.role === "user" &&
            message.kind !== "steer" &&
            (message.content.trim().length > 0 || (message.attachments?.length ?? 0) > 0);
        const isEditingUserPrompt = inlinePromptEditor?.messageId === message.id;
        const turnNumber = message.turnId ? turnNumberById.get(message.turnId) : undefined;
        const timingLabel = messageTimingLabel(message, clockNow);
        const userTimingLabel = message.role === "user" ? timingLabel : "";
        const assistantActionTimingLabel = message.role === "assistant" && message.turnStatus === "done" ? timingLabel : "";
        const messageTimestamp = message.role === "user" || assistantActionTimingLabel ? "" : timingLabel;
        const firstUserMessageId = messages.find((candidate) => candidate.role === "user" && candidate.kind !== "steer")?.id;
        const startupSnapshot = message.id === firstUserMessageId ? message.startupSnapshot : undefined;
        const steerMessages = message.turnId
            ? messages.filter((candidate) => candidate.role === "user" && candidate.kind === "steer" && candidate.turnId === message.turnId)
            : [];
        const promptTurnIndex = message.turnId ? promptTurns.findIndex((turn) => turn.prompt.turnId === message.turnId) : -1;
        const associatedPrompt = promptTurnIndex >= 0 ? promptTurns[promptTurnIndex].prompt : null;
        const associatedPromptMetadata = associatedPrompt
            ? promptDisplayMetadata(associatedPrompt.rawContent ?? associatedPrompt.content)
            : null;
        const associatedPromptAnnotations = associatedPromptMetadata ? parseResponseAnnotations(associatedPromptMetadata.visible) : null;
        const turnAccent = promptTurnIndex >= 0 ? `var(--turn-accent-${(promptTurnIndex % 6) + 1})` : undefined;
        const isFeaturedPromptTurn = effectiveFeaturedPromptTurnId === message.turnId;
        const turnPromptPadding = promptTurnIndex >= 0
            ? isFeaturedPromptTurn ? "16px" : "calc(16px + 4em)"
            : undefined;
        return (_jsx("article", { className: `message ${message.role}`, "data-featured": isFeaturedPromptTurn ? "true" : undefined, style: turnAccent ? { "--turn-accent": turnAccent, "--turn-prompt-padding": turnPromptPadding } : undefined, onClick: (event) => {
                const summary = event.target.closest("summary");
                if (!summary) {
                    return;
                }
                if (event.detail > 0 && appActions01.hasSelectedTextWithin(summary)) {
                    event.preventDefault();
                    return;
                }
                // Once the user opens/collapses a detail panel, preserve that viewport
                // instead of forcing the live transcript back to its bottom on updates.
                stickToMessageBottomRef.current = false;
                if (messagesRef.current) {
                    messageScrollTopRef.current = messagesRef.current.scrollTop;
                }
            }, "data-dragging": isPendingAssistant && draggedPendingTurnId === message.turnId ? "true" : undefined, "data-message-id": message.id, "data-message-timestamp": messageTimestamp || undefined, "data-turn-id": message.turnId, "data-turn-number": turnNumber, draggable: isPendingAssistant, onDragStart: isPendingAssistant
                ? () => setDraggedPendingTurnId(message.turnId ?? null)
                : undefined, onDragOver: isPendingAssistant
                ? (event) => {
                    event.preventDefault();
                }
                : undefined, onDrop: isPendingAssistant
                ? (event) => {
                    event.preventDefault();
                    void dropPendingTurn(message.turnId);
                }
                : undefined, onDragEnd: isPendingAssistant ? () => setDraggedPendingTurnId(null) : undefined, ref: (element) => {
                messageElementsRef.current[message.id] = element;
            }, children: _jsxs("div", { className: "message-content", children: [
managerMode && message.role === "assistant" && message.managerNotification?.length > 0 && _jsx("div", { className: "manager-notification-envelope", "aria-label": "Notification context", children: message.managerNotification.map((notification, index) => _jsxs("div", { className: "manager-notification-source", children: [_jsx("span", { className: "manager-notification-type", children: notification.type }), notification.threadName && _jsx("strong", { children: notification.threadName }), notification.userPrompt && _jsxs("div", { className: "manager-notification-prompt", children: [_jsx("span", { children: "Original turn prompt" }), _jsx("p", { children: notification.userPrompt })] })] }, index)) }),
message.role === "assistant" && associatedPrompt && (_jsxs("div", { className: "agent-turn-prompt", "data-threadex-origin": associatedPrompt.promptOrigin ? (associatedPrompt.promptOrigin.trigger ?? "inter-actor") : undefined, children: [associatedPrompt.attachments && associatedPrompt.attachments.length > 0 && _jsx(AttachmentList, { attachments: associatedPrompt.attachments }), associatedPromptAnnotations && _jsx(ResponseAnnotationList, { annotations: associatedPromptAnnotations.annotations }), _jsx(MarkdownContent, { children: associatedPromptAnnotations?.request ?? (associatedPromptMetadata?.visible || "Attachment prompt") }), _jsxs("div", { className: "agent-turn-prompt-footer", children: [renderPromptOrigin(associatedPrompt), renderPromptModelBadge(associatedPrompt), renderPromptTags(associatedPrompt), renderPromptActionButtons(associatedPrompt, "prompt-turn-actions agent-turn-prompt-actions")] })] })),
message.role === "assistant" && messageRoundtable && _jsx(RoundtableTurn, { round: messageRoundtable, onRetry: () => void roundtable.retry(messageRoundtable), onSkip: (actorId) => roundtable.skip(messageRoundtable, actorId), nextRound: roundtable.nextRoundFor(messageRoundtable) }),
message.turnStatus === "todo" && (_jsx("span", { className: "turn-status", children: pendingStatusLabel })), message.role === "user" && renderPromptTags(message), message.role === "user" && (_jsx(ServerPrefixPanels, { startupSnapshot: startupSnapshot, developerInstructions: message.developerInstructions, showStartup: message.id === firstUserMessageId })), message.attachments && message.attachments.length > 0 && _jsx(AttachmentList, { attachments: message.attachments }), responseAnnotations && !isEditingUserPrompt && _jsx(ResponseAnnotationList, { annotations: responseAnnotations.annotations }), message.role === "assistant" && messageRoundtable?.status === "done" && (messageRoundtable.synthesis || roundtableReviewDisplay(messageRoundtable.summary)) ? _jsx("span", { "data-copy-markdown": messageRoundtable.summary, hidden: true }) : message.role === "assistant" && messageRoundtable?.status === "host" ? null : message.role === "assistant" && message.turnStatus === "done" && message.turnId ? (_jsx(CompletedTurn, { message: message, codexSessionId: threadId, sessionId: sessionId, steerMessages: steerMessages, workspaceId: activeWorkspace?.id, promptSuggestionActions: promptSuggestionActions })) : shouldRenderMessageTimeline(message) ? (_jsx(MessageTimeline, { anchorPrefix: message.id, completed: message.turnStatus === "done", running: message.turnStatus === "running" && !(messageRoundtable && message.runnerStarted === false), statusText: message.runnerStarted === false && !messageRoundtable ? "Connecting" : undefined, segments: message.segments ?? [], codexSessionId: threadId, sessionId: sessionId, turnId: message.turnId, workspaceId: activeWorkspace?.id })) : (_jsxs(_Fragment, { children: [isEditingUserPrompt ? (_jsxs("form", { className: "user-prompt-inline-editor", onSubmit: (event) => void submitInlineUserPromptEdit(event, message), children: [_jsx("textarea", { ref: inlinePromptEditorRef, className: "composer-editor", "aria-label": "Edit prompt", value: inlinePromptEditor?.value ?? "", onChange: (event) => {
                                    const value = event.currentTarget.value;
                                    setInlinePromptEditor((current) => current?.messageId === message.id ? { ...current, value } : current);
                                }, onKeyDown: (event) => handleInlinePromptEditorKeyDown(event, message) }), _jsxs("div", { className: "user-prompt-inline-actions", children: [_jsx("button", { className: "message-action-icon", type: "button", title: "Cancel edit", "aria-label": "Cancel edit", onClick: cancelInlineUserPromptEdit, children: _jsx(X, { "aria-hidden": "true" }) }), _jsx("button", { className: "message-action-icon", type: "submit", title: "Resend edited prompt", "aria-label": "Resend edited prompt", disabled: !(inlinePromptEditor?.value.trim() || (inlinePromptEditor?.attachments.length ?? 0) > 0) || isSteering, children: _jsx(Send, { "aria-hidden": "true" }) })] })] })) : visibleMessageContent ? (_jsx(MarkdownContent, { children: visibleMessageContent })) : (!message.liveItems?.length && !responseAnnotations && _jsx(StatusUpdateIndicator, { text: "Waiting for Codex..." })), message.liveItems && message.liveItems.length > 0 && (_jsx(LiveEventList, { anchorPrefix: message.id, items: message.liveItems }))] })), message.role === "assistant" && message.turnId && message.turnStatus !== "done" && renderConcurrentIcon(message.turnId, false), message.pending && _jsx("span", { className: "cursor", "aria-hidden": "true" }), canReuseUserPrompt && !isEditingUserPrompt && (_jsxs("div", { className: "message-actions user-prompt-actions", children: [userTimingLabel && _jsx("span", { className: "message-inline-timestamp", children: userTimingLabel }), _jsx("button", { className: "message-action-icon", type: "button", title: "Resend prompt", "aria-label": "Resend prompt", disabled: isSteering, onClick: () => void resendUserPrompt(message), children: _jsx(RotateCcw, { "aria-hidden": "true" }) }), _jsx("button", { className: "message-action-icon", type: "button", title: "Edit prompt", "aria-label": "Edit prompt", onClick: () => startInlineUserPromptEdit(message), children: _jsx(Pencil, { "aria-hidden": "true" }) })] })), isPendingAssistant && (_jsxs("div", { className: "message-actions pending-turn-actions", children: [_jsx("button", { className: "message-action-icon", type: "button", title: "Edit queued prompt", "aria-label": "Edit queued prompt", onClick: () => void editPendingTurn(message), children: _jsx(Pencil, { "aria-hidden": "true" }) }), _jsx("button", { className: "message-action-icon", type: "button", title: "Move queued prompt up", "aria-label": "Move queued prompt up", onClick: () => void movePendingTurn(message.turnId, "up"), children: _jsx(ArrowUp, { "aria-hidden": "true" }) }), _jsx("button", { className: "message-action-icon", type: "button", title: "Move queued prompt down", "aria-label": "Move queued prompt down", onClick: () => void movePendingTurn(message.turnId, "down"), children: _jsx(ArrowDown, { "aria-hidden": "true" }) })] })), message.role === "assistant" && message.turnId && message.turnStatus === "done" && _jsx(TurnGrillPanel, { actionExtras: [assistantActionTimingLabel && _jsx("span", { className: "message-inline-timestamp", children: assistantActionTimingLabel }), renderConcurrentIcon(message.turnId), _jsx("button", { className: "message-action-icon", type: "button", title: currentSessionIsRunning ? "Fork from this completed message (the running turn continues here)" : "Fork from this message", "aria-label": "Fork from this message", disabled: forkingTurnId === message.turnId, onClick: () => void forkFromAgentMessage(message), children: forkingTurnId === message.turnId ? (_jsx(Loader2, { className: "spin", "aria-hidden": "true" })) : (_jsx(GitFork, { "aria-hidden": "true" })) })], onGrilled: markGrilled, sessionId, turnId: message.turnId, mainBusy: currentSessionIsRunning, composerDisabled: isSubmitting || Boolean(pendingComposer.edit), onSendToComposer: (prompt) => { if (sessionIdRef.current !== sessionId) throw new Error("Return to the original thread before sending to the composer."); fillPromptSuggestion(prompt); }, onImplement: async (prompt, origin) => { if (sessionIdRef.current !== sessionId) throw new Error("Return to the original thread before starting work."); await startChatTurn(prompt, [], executionMode, [], false, false, false, origin); } }, `${sessionId}:${message.turnId}`), message.role === "assistant" && message.turnId && sessionId && _jsx(ForkedTurns, { sessionId, sourceTurnId: message.turnId, group: concurrentView?.sessionId === sessionId ? concurrentView.group : null, onOpen: (id) => switchToSessionById(id) }, `forks:${message.turnId}`)] }) }, message.id));
    }
    function renderSessionTreeNode(node) {
        const record = node.record;
        const executionStatus = getSessionExecutionStatus(record.id, sessionExecutionStatuses, pendingApprovalSessionIdSet);
        const executionAccount = record.accountId
            ? accountList.find((account) => account.id === record.accountId) ?? { id: record.accountId }
            : null;
        const executionAccountLabel = executionAccount ? accountIdentityLabel(executionAccount) : "Not recorded";
        const keywords = Object.keys(record.keywordWeights ?? {});
        const modelTokenUsage = record.modelTokenUsage ?? [];
        const subagentTokenUsage = record.subagentTokenUsage;
        const isAchievingGoal = achievingSessionIds.has(record.id);
        const canAchieveGoal = Boolean(record.threadId) && executionStatus === "completed" && !isAchievingGoal;
        return (_jsxs("div", { className: "session-tree-node", "data-depth": node.depth, style: { "--session-tree-depth": node.depth }, children: [_jsxs("div", { className: "session-list-item", onMouseEnter: (event) => {
                        if (!canUseSessionHover())
                            return;
                        showSessionDetails(record, event.currentTarget);
                    }, onMouseLeave: scheduleHoveredSessionClose, onPointerDown: (event) => startSessionLongPress(record, event), onPointerMove: (event) => moveSessionLongPress(record, event), onPointerUp: (event) => endSessionLongPress(record, event), onPointerLeave: (event) => endSessionLongPress(record, event), onPointerCancel: () => cancelSessionLongPress(), onContextMenu: (event) => {
                        if (!canUseSessionHover())
                            event.preventDefault();
                    }, onClickCapture: (event) => {
                        const pending = sessionLongPressRef.current;
                        if (pending?.id === record.id && pending.triggered) {
                            event.preventDefault();
                            event.stopPropagation();
                            cancelSessionLongPress();
                        }
                    }, children: [_jsx("input", { className: "session-selection-checkbox", type: "checkbox", checked: selectedSessionIds.has(record.id), onChange: () => toggleSessionSelection(record.id), "aria-label": `Select ${displaySessionTitle(record.title)}` }), _jsxs("button", { className: "session-row", "data-session-id": record.id, "data-grill-await-ack": pendingGrillSessions.has(record.id) || undefined, title: pendingGrillSessions.has(record.id) ? "Grill: Await ack" : undefined, type: "button", onClick: () => void switchSession(record), onFocus: (event) => {
                                 handleSessionFocus(record, event);
                            }, onBlur: (event) => {
                                if (!event.currentTarget.parentElement?.contains(event.relatedTarget)) {
                                    scheduleHoveredSessionClose();
                                }
}, disabled: record.id === sessionId && !showManagerWorkspace, "data-active": record.id === sessionId || record.id === activeSessionId, "data-child-session": node.depth > 0 ? "true" : undefined, children: [_jsx("span", { className: "session-status-indicator", "data-status": executionStatus, "aria-hidden": "true", children: executionStatus === "running" ? _jsx(Loader2, { className: "spin" }) : _jsx(Circle, {}) }), _jsx("span", { className: "session-title", children: displaySessionTitle(record.title) }), _jsx("span", { className: "thread-time", children: formatTimestampShort(record.updated) })] }), hoveredSession?.id === record.id ? (_jsxs("section", { className: "thread-status-popover", role: "dialog", "aria-label": "Session details", style: { ...hoveredSession.position, overflowY: "auto" }, onMouseEnter: cancelHoveredSessionClose, children: [_jsxs("div", { className: "thread-status-popover-header", children: [_jsx("span", { className: "session-status-indicator", "data-status": executionStatus, "aria-hidden": "true", children: executionStatus === "running" ? _jsx(Loader2, { className: "spin" }) : _jsx(Circle, {}) }), _jsx("strong", { children: sessionExecutionStatusLabel(executionStatus) }), _jsx("button", { className: "thread-status-achieve", type: "button", title: canAchieveGoal ? "Achieve session" : record.threadId ? "Goal can be achieved when the session is idle" : "Session has no Codex thread", "aria-label": "Achieve session", disabled: !canAchieveGoal, onClick: (event) => {
                                                    event.preventDefault();
                                                    event.stopPropagation();
                                                    void achieveSessionGoal(record);
}, children: isAchievingGoal ? _jsx(Loader2, { className: "spin", "aria-hidden": "true" }) : _jsx(CheckCircle2, { "aria-hidden": "true" }) })] }), _jsx("span", { className: "thread-status-title", children: displaySessionTitle(record.title) }), _jsxs("div", { className: "thread-status-meta", children: [_jsx(Database, { "aria-hidden": "true" }), _jsx("span", { className: "thread-status-meta-value", children: record.id }), _jsx("button", { className: "thread-status-copy", type: "button", title: `Copy ${buildCodexReference(record.workspaceId, record.id)}`, "aria-label": `Copy ${buildCodexReference(record.workspaceId, record.id)}`, onClick: () => void copySessionReference(record.workspaceId, record.id), children: _jsx(Copy, { "aria-hidden": "true" }) })] }), _jsxs("div", { className: "thread-status-meta", children: [_jsx(Folder, { "aria-hidden": "true" }), _jsx("span", { children: record.cwd })] }), _jsxs("div", { className: "thread-status-meta", children: [_jsx(TerminalSquare, { "aria-hidden": "true" }), _jsx("span", { className: "thread-status-meta-value", children: record.threadId ?? "No Codex thread" }), record.threadId && (_jsx("button", { className: "thread-status-copy", type: "button", title: `Copy ${buildCodexReference(record.workspaceId, record.threadId)}`, "aria-label": `Copy ${buildCodexReference(record.workspaceId, record.threadId)}`, onClick: () => void copySessionReference(record.workspaceId, record.threadId), children: _jsx(Copy, { "aria-hidden": "true" }) }))] }), (modelTokenUsage.length > 0 || subagentTokenUsage) && (_jsxs("div", { className: "thread-status-meta thread-status-token-usage", children: [_jsx(Cpu, { "aria-hidden": "true" }), _jsxs("div", { className: "thread-status-token-list", children: [_jsx("span", { className: "thread-status-token-label", children: "Tokens used" }), modelTokenUsage.map((usage) => (_jsxs("span", { className: "thread-status-token-model", children: [_jsx("span", { children: usage.model }), _jsx("strong", { children: `In ${formatTokenCount(usage.inputTokenCount)} · Cached ${formatTokenCount(usage.cachedInputTokenCount)} · Out ${formatTokenCount(usage.outputTokenCount)}` })] }, `${record.id}:${usage.model}`))), subagentTokenUsage && (_jsxs("span", { className: "thread-status-token-model", title: "Subagent usage is not included in the model totals above", children: [_jsx("span", { children: `Subagents (${subagentTokenUsage.agentCount})` }), _jsx("strong", { children: `In ${formatTokenCount(subagentTokenUsage.inputTokens)} · Cached ${formatTokenCount(subagentTokenUsage.cachedInputTokens)} · Out ${formatTokenCount(subagentTokenUsage.outputTokens)}` })] }, `${record.id}:subagents`))] })] })), _jsxs("div", { className: "thread-status-meta", children: [_jsx(User, { "aria-hidden": "true" }), _jsxs("span", { title: record.accountId ?? undefined, children: ["Exec account: ", executionAccountLabel] })] }), _jsxs("div", { className: "thread-status-meta", children: [_jsx(Clock3, { "aria-hidden": "true" }), _jsxs("span", { children: ["Updated ", formatTimestamp(record.updated)] })] }), keywords.length > 0 && (_jsx("div", { className: "thread-status-keyword-list", children: keywords.map((keyword) => (_jsx("span", { children: keyword }, `${record.id}:${keyword}`))) }))] })) : null] }), node.children.length > 0 && (_jsx("div", { className: "session-tree-children", children: node.children.map((child) => renderSessionTreeNode(child)) }))] }, record.id));
    }
    function renderAccountLoginModal() {
        const title = accountLoginTargetId ? "Login account" : "Add account";
        const tabs = _jsxs("div", { className: "account-login-tabs", role: "tablist", "aria-label": "Account login method", children: [_jsx("button", { type: "button", role: "tab", "aria-selected": accountLoginMode === "api", "data-active": accountLoginMode === "api", onClick: () => {
                        setAccountLoginMode("api");
                        setPendingAccountLogin(null);
                    }, children: "API setting" }), _jsx("button", { type: "button", role: "tab", "aria-selected": accountLoginMode === "chatgpt", "data-active": accountLoginMode === "chatgpt", onClick: () => {
                        setAccountLoginMode("chatgpt");
                        setPendingAccountLogin(null);
                    }, children: "ChatGPT login" })] });
        const apiForm = _jsxs("form", { className: "account-login-form", onSubmit: (event) => void createApiAccount(event), children: [_jsxs("label", { children: [_jsx("span", { children: "Account name" }), _jsx("input", { value: newAccountName, onChange: (event) => setNewAccountName(event.target.value), placeholder: "Work API", autoFocus: true })] }), _jsxs("label", { children: [_jsx("span", { children: "API URL" }), _jsx("input", { value: apiAccountUrl, onChange: (event) => setApiAccountUrl(event.target.value), placeholder: "https://api.openai.com/v1" })] }), _jsxs("label", { children: [_jsx("span", { children: "API key" }), _jsx("input", { value: apiAccountKey, onChange: (event) => setApiAccountKey(event.target.value), type: "password", placeholder: "sk-..." })] }), _jsxs("div", { className: "account-login-actions", children: [_jsx("button", { className: "secondary", type: "button", onClick: () => void importCurrentAccount(), children: "Use workspace auth" }), _jsxs("button", { className: "secondary primary", type: "submit", disabled: !newAccountName.trim() || !apiAccountKey.trim() || isSavingAccount, children: [isSavingAccount ? _jsx(Loader2, { className: "spin", "aria-hidden": "true" }) : _jsx(UserPlus, { "aria-hidden": "true" }), "Save API account"] })] })] });
        const chatGptForm = _jsxs("div", { className: "account-login-form", children: [_jsxs("label", { children: [_jsx("span", { children: "Account name" }), _jsx("input", { value: newAccountName, onChange: (event) => setNewAccountName(event.target.value), placeholder: "ChatGPT Pro", autoFocus: true })] }), pendingAccountLogin ? (_jsxs("div", { className: "login-link-panel", children: [_jsx("span", { children: "Login link" }), _jsx("a", { href: pendingAccountLogin.loginUrl, target: "_blank", rel: "noreferrer", children: pendingAccountLogin.loginUrl }), pendingAccountLogin.userCode && (_jsxs("div", { className: "device-code-row", children: [_jsx("span", { children: "Device code" }), _jsx("strong", { children: pendingAccountLogin.userCode }), _jsx("button", { className: "secondary", type: "button", onClick: () => void navigator.clipboard?.writeText(pendingAccountLogin.userCode ?? ""), children: "Copy" })] })), !pendingAccountLogin.userCode && _jsx("span", { children: "Complete sign-in in the browser. This page will update automatically." })] })) : null, _jsxs("div", { className: "account-login-actions", children: [_jsx("button", { className: "secondary", type: "button", onClick: () => void importCurrentAccount(), children: "Use workspace auth" }), _jsxs("button", { className: "secondary", type: "button", onClick: () => void startChatGptLogin(), disabled: !newAccountName.trim() || isSavingAccount || Boolean(pendingAccountLogin), children: [isSavingAccount && !pendingAccountLogin ? _jsx(Loader2, { className: "spin", "aria-hidden": "true" }) : _jsx(UserPlus, { "aria-hidden": "true" }), "Sign in with ChatGPT"] })] })] });
        return (_jsx("div", { className: "modal-backdrop account-login-backdrop", role: "presentation", onMouseDown: () => resetAccountLoginDialog(), children: _jsxs("section", { className: "account-login-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "account-login-modal-title", onMouseDown: (event) => event.stopPropagation(), children: [_jsxs("div", { className: "settings-card-header account-login-modal-header", children: [_jsxs("div", { children: [_jsx("h3", { id: "account-login-modal-title", children: title }), _jsx("p", { children: "Save an API credential or connect a ChatGPT account." })] }), _jsx("button", { className: "ghost-icon", type: "button", onClick: () => resetAccountLoginDialog(), title: "Close", "aria-label": "Close", children: _jsx(X, { "aria-hidden": "true" }) })] }), tabs, accountLoginMode === "api" ? apiForm : chatGptForm] }) }));
    }
    function renderPromptDetailsModal() {
        if (!promptDetails) {
            return null;
        }
        const developerInstructions = promptDetails.developerInstructions ?? [];
        const rawPrompt = promptDetails.rawContent ?? promptDetails.content;
        const hasTokenUsage = Number.isFinite(promptDetails.tokenIn) || Number.isFinite(promptDetails.tokenOut);
        const tokenIn = Number.isFinite(promptDetails.tokenIn) ? promptDetails.tokenIn : 0;
        const tokenOut = Number.isFinite(promptDetails.tokenOut) ? promptDetails.tokenOut : 0;
        const tokenSummary = hasTokenUsage
            ? `In ${formatTokenCount(tokenIn)} · out ${formatTokenCount(tokenOut)} · total ${formatTokenCount(tokenIn + tokenOut)}`
            : "Not recorded";
        return (_jsx("div", { className: "modal-backdrop prompt-details-backdrop", role: "presentation", onMouseDown: () => setPromptDetails(null), children: _jsxs("section", { className: "prompt-details-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "prompt-details-title", onMouseDown: (event) => event.stopPropagation(), onKeyDown: (event) => {
                    if (event.key === "Escape") {
                        setPromptDetails(null);
                    }
                }, children: [_jsxs("div", { className: "modal-header", children: [_jsx("h2", { id: "prompt-details-title", children: "Turn details" }), _jsx("button", { className: "ghost-icon", type: "button", onClick: () => setPromptDetails(null), title: "Close turn details", "aria-label": "Close turn details", autoFocus: true, children: _jsx(X, { "aria-hidden": "true" }) })] }), _jsxs("div", { className: "prompt-details-content", children: [_jsxs("section", { className: "prompt-details-summary", "aria-label": "Run details", children: [_jsxs("div", { className: "prompt-details-stat", children: [_jsx("span", { children: "Run time" }), _jsx("strong", { children: formatPromptExecutionDuration(promptDetails.executionDurationMs, promptDetails.turnStatus === "running") })] }), _jsxs("div", { className: "prompt-details-stat", children: [_jsx("span", { children: "Tokens" }), _jsx("strong", { children: tokenSummary })] }), _jsxs("div", { className: "prompt-details-stat", children: [_jsx("span", { children: "Model" }), _jsx("strong", { children: promptDetails.model || "Not recorded" })] }), _jsxs("div", { className: "prompt-details-stat", children: [_jsx("span", { children: "Effort" }), _jsx("strong", { children: promptDetails.reasoningEffort || "Not recorded" })] })] }), _jsxs("section", { className: "prompt-details-section", children: [_jsx("h3", { children: "Raw prompt" }), _jsx("pre", { children: rawPrompt || "Attachment-only prompt" })] }), _jsxs("section", { className: "prompt-details-section", children: [_jsx("h3", { children: "Developer instructions" }), developerInstructions.length > 0 ? developerInstructions.map((instruction, index) => (_jsxs("article", { className: "prompt-details-instruction", children: [_jsxs("header", { children: [_jsxs("strong", { children: ["Instruction ", index + 1] }), _jsx("small", { children: [instruction.target || "turn", instruction.phase === null || instruction.phase === undefined ? "" : ` · phase ${instruction.phase}`].filter(Boolean).join("") })] }), _jsx(MarkdownContent, { className: "prompt-details-instruction-content", children: instruction.developerInstructions })] }, `${promptDetails.id}:developer:${index}`))) : _jsx("p", { className: "prompt-details-empty", children: "No developer instructions were recorded for this prompt." })] })] })] }) }));
    }
    function renderTurnDetailsModal() {
        if (!promptDetails) {
            return null;
        }
        const developerInstructions = promptDetails.developerInstructions ?? [];
        const rawPrompt = promptDetails.rawContent ?? promptDetails.content;
        const inputTokenCount = Number.isFinite(promptDetails.tokenIn) ? formatTokenCount(promptDetails.tokenIn) : "Not recorded";
        const cachedInputTokenCount = Number.isFinite(promptDetails.cachedInputTokens) ? formatTokenCount(promptDetails.cachedInputTokens) : "Not recorded";
        const outputTokenCount = Number.isFinite(promptDetails.tokenOut) ? formatTokenCount(promptDetails.tokenOut) : "Not recorded";
        const subagentUsage = promptDetails.subagentUsage;
        const subagentTokenSummary = subagentUsage
            ? `${subagentUsage.agentCount} · in ${formatTokenCount(subagentUsage.inputTokens)} · cached ${formatTokenCount(subagentUsage.cachedInputTokens)} · out ${formatTokenCount(subagentUsage.outputTokens)}`
            : "None recorded";
        const tabIdBase = `turn-details-${promptDetails.turnId ?? promptDetails.id}`;
        const roundsAvailable = Boolean(promptDetails.turnId);
        const roundsJson = JSON.stringify(turnRounds.events, null, 2);
        return (
            <div className="modal-backdrop prompt-details-backdrop" role="presentation" onMouseDown={() => setPromptDetails(null)}>
                <section
                    className="prompt-details-modal"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="prompt-details-title"
                    onMouseDown={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") setPromptDetails(null);
                    }}
                >
                    <div className="modal-header">
                        <h2 id="prompt-details-title">Turn details</h2>
                        <button className="ghost-icon" type="button" onClick={() => setPromptDetails(null)} title="Close turn details" aria-label="Close turn details" autoFocus>
                            <X aria-hidden="true" />
                        </button>
                    </div>
                    <div className="prompt-details-content">
                        <section className="prompt-details-summary" aria-label="Run details">
                            <div className="prompt-details-stat"><span>Run time</span><strong>{formatPromptExecutionDuration(promptDetails.executionDurationMs, promptDetails.turnStatus === "running")}</strong></div>
                            <div className="prompt-details-stat"><span>Input tokens</span><strong>{inputTokenCount}</strong></div>
                            <div className="prompt-details-stat"><span>Cached input</span><strong>{cachedInputTokenCount}</strong></div>
                            <div className="prompt-details-stat"><span>Output tokens</span><strong>{outputTokenCount}</strong></div>
                            <div className="prompt-details-stat" title="Subagent usage is not included in the input and output tokens above"><span>Subagents</span><strong>{subagentTokenSummary}</strong></div>
                            <div className="prompt-details-stat"><span>Model</span><strong>{promptDetails.model || "Not recorded"}</strong></div>
                            <div className="prompt-details-stat"><span>Effort</span><strong>{promptDetails.reasoningEffort || "Not recorded"}</strong></div>
                            <div className="prompt-details-stat"><span>Requested tier</span><strong>{promptDetails.requestedServiceTier === "fast" ? "Fast" : promptDetails.requestedServiceTier === "default" ? "Standard" : "Not recorded"}</strong></div>
                        </section>
                        <div className="prompt-details-tabs" role="tablist" aria-label="Turn details">
                            <button
                                id={`${tabIdBase}-input-tab`}
                                className="prompt-details-tab"
                                type="button"
                                role="tab"
                                aria-selected={turnDetailsTab === "input"}
                                aria-controls={`${tabIdBase}-input-panel`}
                                onClick={() => selectTurnDetailsTab("input")}
                            >
                                Input
                            </button>
                            <button
                                id={`${tabIdBase}-rounds-tab`}
                                className="prompt-details-tab"
                                type="button"
                                role="tab"
                                aria-selected={turnDetailsTab === "rounds"}
                                aria-controls={`${tabIdBase}-rounds-panel`}
                                onClick={() => selectTurnDetailsTab("rounds")}
                            >
                                Rounds
                            </button>
                        </div>
                        {turnDetailsTab === "input" ? (
                            <div id={`${tabIdBase}-input-panel`} className="prompt-details-input-content" role="tabpanel" aria-labelledby={`${tabIdBase}-input-tab`}>
                                <section className="prompt-details-section">
                                    <h3>User prompt</h3>
                                    <pre>{rawPrompt || "Attachment-only prompt"}</pre>
                                </section>
                                <section className="prompt-details-section">
                                    <h3>Developer instructions</h3>
                                    {developerInstructions.length > 0 ? developerInstructions.map((instruction, index) => (
                                        <article className="prompt-details-instruction" key={`${promptDetails.id}:developer:${index}`}>
                                            <header>
                                                <strong>Instruction {index + 1}</strong>
                                                <small>{[instruction.target || "turn", instruction.phase === null || instruction.phase === undefined ? "" : ` · phase ${instruction.phase}`].filter(Boolean).join("")}</small>
                                            </header>
                                            <MarkdownContent className="prompt-details-instruction-content">{instruction.developerInstructions}</MarkdownContent>
                                        </article>
                                    )) : <p className="prompt-details-empty">No developer instructions were recorded for this prompt.</p>}
                                </section>
                            </div>
                        ) : (
                            <section id={`${tabIdBase}-rounds-panel`} className="prompt-details-rounds" role="tabpanel" aria-labelledby={`${tabIdBase}-rounds-tab`}>
                                {!roundsAvailable ? <p className="prompt-details-empty">Raw round I/O is unavailable until this prompt has a turn ID.</p> : (
                                    <>
                                        <header className="prompt-details-rounds-header">
                                            <div>
                                                <h3>Raw round I/O</h3>
                                                <p>{turnRounds.total > 0 ? `Showing ${turnRounds.events.length.toLocaleString()} of ${turnRounds.total.toLocaleString()} recorded Codex events.` : "Recorded Codex events are loaded on demand."}</p>
                                            </div>
                                            {turnRounds.hasMore && <button type="button" onClick={() => void loadTurnRounds(true)} disabled={turnRounds.status === "loading"}>Load more</button>}
                                        </header>
                                        {turnRounds.status === "loading" && turnRounds.events.length === 0 ? <p className="prompt-details-empty">Loading raw round I/O…</p> : null}
                                        {turnRounds.status === "error" ? <div className="prompt-details-rounds-error" role="alert"><span>{turnRounds.error}</span><button type="button" onClick={() => void loadTurnRounds()}>Retry</button></div> : null}
                                        {turnRounds.status === "ready" && turnRounds.events.length === 0 ? <p className="prompt-details-empty">No raw Codex events were recorded for this turn.</p> : null}
                                        {turnRounds.events.length > 0 ? <pre className="prompt-details-rounds-json" aria-label="Raw round I/O JSON">{roundsJson}</pre> : null}
                                    </>
                                )}
                            </section>
                        )}
                    </div>
                </section>
            </div>
        );
    }
    const promptDetailsModal = _jsxs(_Fragment, { children: [renderTurnDetailsModal(), _jsx(SessionChangesPopover, { sessionId: sessionId })] });
    // The actor view replaces the whole session `.chat`: no session tabs, transcript, composer or dashboard.
    const actorViewIdentity = actorView ? actorSummary.summary?.actors?.find((entry) => entry.id === actorView.actorId) : null;
    const actorChat = actorView && activeWorkspace?.id ? _jsxs("section", { className: "chat", "data-actor-view": "true", "data-session-tab": activeSessionTab, "aria-label": "Actor view", children: [
            _jsxs("header", { className: "content-header", children: [_jsx("div", { className: "content-header-heading", children: _jsx("h1", { children: actorViewIdentity ? _jsx(DomainActorIdentity, { actor: actorViewIdentity }) : actorView.actorId }) }),
                _jsxs("div", { className: "content-header-actions", children: [_jsx("button",{ type: "button", className: "secondary", onClick: () => void closeActorView(), children: "Back" })] })] }),
            compactLayout && _jsx("button", { className: "workspace-manager-panel-switch", type: "button", "aria-controls": activeSessionTab === "sessions" ? "session-panel-actor-sessions" : "session-panel-sessions",
                onClick: () => setSessionTab({ sessionId, value: activeSessionTab === "sessions" ? "actor-sessions" : "sessions" }), children: activeSessionTab === "sessions" ? "Back to actor" : "Sessions" }),
            _jsx(ActorView, { workspaceId: activeWorkspace.id, approvalPolicy, actorId: actorView.actorId, snapshot: managerDashboard.snapshot, sessions: flatSessions,
                middleHidden: compactLayout && activeSessionTab !== "actor-sessions", onOpenSession: (targetSessionId) => void switchToSessionById(targetSessionId, { label: "task" }) }, actorView.actorId)
        ] }) : null;
    // Both standalone sessions and Manager use this exact main block and controller.
    function renderSessionMainBlock(embedded = false, leadingControl = null) {
        const sessionAnnotationText = !managerMode && sessionId && activeSession?.id === sessionId && !switchingSessionTitle ? true : undefined;
        const sessionHeading = _jsx("h1", { title: threadTitle, "data-session-annotation-text": sessionAnnotationText, children: threadTitle });
        return _jsxs(managerMode ? WorkspaceManagerView : "section", { className: embedded ? "chat session-main-block" : "chat", "data-session-tab": activeSessionTab, "aria-label": "Codex chat", children: [_jsxs("header", { className: "content-header", children: [_jsxs("div", { className: "content-header-heading", children: [leadingControl, _jsxs("div", { className: "session-header-title", children: [effectiveParentSessionId ? (_jsxs("div", { className: "session-title-stack", children: [_jsxs("button", { className: "parent-session-link", type: "button", onClick: () => void switchToParentSession(effectiveParentSessionId), title: `Back to main agent ${effectiveParentSessionId}`, children: [_jsx(ArrowLeft, { "aria-hidden": "true" }), _jsx("span", { children: parentSession
                                                        ? displaySessionTitle(parentSession.title)
                                                        : "Main agent" })] }), sessionHeading] })) : sessionHeading, managerMode && _jsx(WorkspaceManagerTaskBadges, { snapshot: managerDashboard.snapshot }), !managerMode && sessionId && activeWorkspace?.id && _jsx(SessionOwnerBadges, { workspaceId: activeWorkspace.id, sessionId, enabled: sidebarActorCount > 0, onOpenActor: (actorId) => openActorView(actorId) }, `owner-badges-${sessionId}`), !managerMode && sessionId && _jsxs("div", { className: "session-header-id", title: sessionId, children: [_jsx("span", { "data-session-annotation-text": sessionAnnotationText, children: sessionId }), _jsx("button", { type: "button", className: "session-header-id-copy", onClick: () => void copySessionUrl(), "aria-label": "Copy Threadex session URL", title: "Copy Threadex session URL", children: _jsx(Copy, { "aria-hidden": "true" }) })] })] })] }), _jsxs("div", { className: "content-header-actions", ref: setSessionHeaderTarget, children: [!managerMode && _jsx(TaskBlockersButton, { blockers: currentTaskBlockers, actorName: summaryActorName }), !managerMode && !embedded && sessionId && activeWorkspace?.id && _jsx(ActorRoundtableSourceLink, { workspaceId: activeWorkspace.id, sessionId, onOpen: (chatKey) => { if (chatKey) setGroupChatKey(chatKey); void toggleWorkspaceManager(true, "push"); } }, sessionId), !managerMode && !embedded && sessionId && activeWorkspace?.id && _jsx(SessionPickOwnerButton, { sessionId, sessionTitle: threadTitle, onOpenGroupChat: (chatKey) => { setGroupChatKey(chatKey); void toggleWorkspaceManager(true, "push"); } }, `pick-owner-${sessionId}`), managerMode && _jsx("button", { type: "button", className: "secondary", disabled: managerOpening, onClick: () => void toggleWorkspaceManager(true, "push", !managerHistoryOpen), children: managerHistoryOpen ? "Back to actors" : "Manager history" }), !managerMode && sessionId === managerView.state?.manager?.sessionId && _jsx(WorkspaceManagerReturnLink, { manager: managerView.state.manager, onNavigate: () => void toggleWorkspaceManager(true) }), !managerMode && childSessions.length > 0 && (_jsxs("button", { className: "parent-session-link", type: "button", onClick: () => void switchSession(childSessions[0]), title: `Open latest child task: ${displaySessionTitle(childSessions[0].title)}`, children: [_jsx(GitFork, { "aria-hidden": "true" }), _jsxs("span", { children: [childSessions.length, " child task", childSessions.length === 1 ? "" : "s"] })] }))] })] }),
managerMode && managerHistoryOpen && compactLayout && _jsx("button", { className: "workspace-manager-panel-switch", type: "button", "aria-controls": activeSessionTab === "sessions" ? "session-panel-dashboard" : "session-panel-sessions", onClick: () => setSessionTab({ sessionId, value: activeSessionTab === "sessions" ? "dashboard" : "sessions" }), children: activeSessionTab === "sessions" ? "Back to Dashboard" : "Sessions" }),
!managerMode && _jsx("div", { className: "session-view-tabs", role: "tablist", "aria-label": "Session views", children: [
    ...(compactLayout && !embedded ? [["sessions", "Sessions"]] : []), ...(managerMode ? [["dashboard", "Dashboard"]] : [["turns", "Turns"], ...(sessionId ? [["side-chat", "Side chat"]] : []), ...(hasPlanTab ? [["plan", "Plan"]] : [])])
].map(([value, label]) => _jsx("button", {
    className: value === "sessions" ? "session-sessions-tab" : undefined,
    type: "button", role: "tab", id: `session-tab-${value}`, "aria-selected": activeSessionTab === value,
    "aria-controls": `session-panel-${value}`, tabIndex: activeSessionTab === value ? 0 : -1,
    onClick: () => setSessionTab({ sessionId, value }),
    onKeyDown: (event) => {
        const tabs = Array.from(event.currentTarget.parentElement.querySelectorAll('[role="tab"]:not(:disabled)'));
        const index = tabs.indexOf(event.currentTarget);
        const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
        if (next >= 0) { event.preventDefault(); tabs[next].focus(); tabs[next].click(); }
    }, "aria-busy": value === "side-chat" && sideChatRunning ? true : undefined, children: [label, value === "side-chat" && sideChatRunning && _jsx(Loader2, { className: "spin", "aria-label": "Waiting for side chat reply", size: 14 })]
}, value)) }),
        !managerMode && sessionId && _jsx("div", { className: "session-side-chat-view", id: "session-panel-side-chat", role: "tabpanel", "aria-labelledby": "session-tab-side-chat", hidden: activeSessionTab !== "side-chat", children: _jsx(SideChatPanel, {
            active: activeSessionTab === "side-chat", codexSessionId: threadId ?? undefined, sessionId, sessionReady: activeSession?.id === sessionId,
            workspaceId: activeWorkspace?.id, defaultGearPreferences: { gearProfiles, activeGearIndex }, inheritedGear: sessionModel?.inherited,
            CompletedTurn, annotations: sideChatAnnotations, onRemoveAnnotation: (index) => setSideChatAnnotations((current) => current.filter((_, item) => item !== index)),
            onClearAnnotations: () => setSideChatAnnotations([]), onRunningChange: setSideChatRunning
        }, sessionId) }),
managerMode && managerHistoryOpen && _jsx(WorkspaceManagerDashboard, { hidden: activeSessionTab !== "dashboard", workspaceId: activeWorkspace?.id, dashboard: managerDashboard, onOpenTask: (targetSessionId) => void switchToSessionById(targetSessionId, { label: "task" }) }),

!managerMode && hasPlanTab && _jsx("div", { className: "session-plan-view", id: "session-panel-plan", role: "tabpanel", "aria-labelledby": "session-tab-plan", hidden: activeSessionTab !== "plan", children: _jsx(TodoPanel, { todo: visibleSessionTodo, sessionExecutionStatuses: sessionExecutionStatuses, pendingApprovalSessionIds: pendingApprovalSessionIdSet, onOpenSession: (targetSessionId) => void switchToSessionById(targetSessionId, { label: "subtask" }), onPause: setTodoPaused, onCreateItem: createTodoItem, onUpdateItem: updateTodoItem, onSetContext: setTodoContext, onComment: addTodoComment, onResolveChallenge: resolveTodoChallenge }) }),
(!managerMode || managerHistoryOpen) && _jsxs("div", { className: "messages-pane", children: [
_jsxs("aside", { className: "prompt-turns", id: "session-panel-turns", role: managerMode ? "region" : "tabpanel", "aria-labelledby": managerMode ? undefined : "session-tab-turns", "aria-label": managerMode ? "Manager turns" : undefined, children: [_jsx("div", { ref: promptTurnsScrollRef, className: "prompt-turns-scroll", children: promptTurns.filter(({ prompt }) => visibleMessageIds.has(prompt.id)).map(({ prompt, response, index, editCount, toolCount, agentRoundTripCount, steerCount, issueCount, resolvedIssueCount }) => {
                                            const accent = `var(--turn-accent-${(index % 6) + 1})`;
                                            const isRunning = response?.turnStatus === "running";
                                            const isEditing = inlinePromptEditor?.messageId === prompt.id;
                                             const openTurn = () => {
                                                     setActivePromptTurnIds(new Set([prompt.turnId]));
                                                     setFeaturedPromptTurnId(prompt.turnId);
                                                     closeMiddlePanel();
                                                     window.requestAnimationFrame(() => messagesRef.current?.querySelector(`.message.assistant[data-turn-id="${prompt.turnId}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
                                             };
                                            const promptMetadata = promptDisplayMetadata(prompt.rawContent ?? prompt.content);
                                            const originalPromptText = parseResponseAnnotations(promptMetadata.visible)?.content || promptMetadata.visible || "Attachment prompt";
                                            const concurrentResult = parseConcurrentMessage(prompt.rawContent ?? prompt.content);
                                            const concurrentSourceMember = concurrentResult?.result && concurrentResult.to === "main" && concurrentSourceGroup?.sessionId === sessionId && concurrentSourceGroup.group.id === concurrentResult.groupId
                                                ? concurrentSourceGroup.group.members.find((member) => member.localId === concurrentResult.from) : null;
                                            const sourceTurnId = concurrentSourceMember?.spawnTurnId ?? concurrentSourceMember?.sourceTurnId;
                                            const sourcePrompt = sourceTurnId ? promptTurns.find((turn) => turn.prompt.turnId === sourceTurnId)?.prompt : null;
                                            const sourceMetadata = sourcePrompt ? promptDisplayMetadata(sourcePrompt.rawContent ?? sourcePrompt.content) : null;
                                            const sourcePromptText = sourceMetadata ? parseResponseAnnotations(sourceMetadata.visible)?.content || sourceMetadata.visible || "Attachment prompt" : null;
                                            const promptText = sourcePromptText ? `Concurrent response to ${sourcePromptText.trim().replace(/\s+/g, " ")}` : originalPromptText;
                                            const copyPrompt = (event) => {
                                                event.stopPropagation();
                                                void copyUserPrompt(prompt);
                                            };
                                            const promptActions = renderPromptActionButtons(prompt);
                                            const promptRoundtable = roundtable.rounds.find(round => round.turnId === prompt.turnId);
                                            const hasGrill = grilledTurns.has(`${sessionId}:${prompt.turnId}`);
                                            const hasPromptStats = hasGrill || editCount > 0 || toolCount > 0 || agentRoundTripCount > 0 || steerCount > 0 || issueCount > 0;
                                            return (_jsxs("div", { className: "prompt-turn-card", role: "button", tabIndex: 0, "data-turn-id": prompt.turnId, "data-turn-number": turnNumberById.get(prompt.turnId), "data-active": activePromptTurnIds.has(prompt.turnId) ? "true" : undefined, "data-featured": effectiveFeaturedPromptTurnId === prompt.turnId ? "true" : undefined, "data-threadex-origin": prompt.promptOrigin ? (prompt.promptOrigin.trigger ?? "inter-actor") : undefined, style: { "--turn-accent": accent }, onClick: (event) => {
                                                    const preview = event.currentTarget.querySelector(".prompt-turn-copy");
                                                    if (event.detail > 0 && appActions01.hasSelectedTextWithin(preview)) return;
                                                    openTurn();
                                                }, onKeyDown: (event) => {
                                                    if (event.key === "Enter" || event.key === " ") {
                                                        event.preventDefault();
                                                        openTurn();
                                                    }
                                                }, children: [
                                                    _jsx("span", { className: "prompt-turn-meta", children: isRunning ? _jsx(Loader2, { className: "spin prompt-turn-spinner", "aria-label": "Running" }) : _jsx("b", { children: String(index + 1).padStart(2, "0") }) }),
                                                    isEditing ? (_jsxs("form", { className: "prompt-turn-inline-editor", onClick: (event) => event.stopPropagation(), onSubmit: (event) => void submitInlineUserPromptEdit(event, prompt), children: [
                                                        _jsx("textarea", { ref: inlinePromptEditorRef, value: inlinePromptEditor?.value ?? "", "aria-label": "Edit prompt", onChange: (event) => {
                                                                const value = event.currentTarget.value;
                                                                setInlinePromptEditor((current) => current?.messageId === prompt.id ? { ...current, value } : current);
                                                            }, onKeyDown: (event) => handleInlinePromptEditorKeyDown(event, prompt) }),
                                                        _jsxs("span", { className: "prompt-turn-actions", children: [
                                                            _jsx("button", { className: "message-action-icon", type: "button", title: "Copy prompt", "aria-label": "Copy prompt", onClick: copyPrompt, children: _jsx(Copy, { "aria-hidden": "true" }) }),
                                                            _jsx("button", { className: "message-action-icon", type: "button", title: "Cancel edit", "aria-label": "Cancel edit", onClick: cancelInlineUserPromptEdit, children: _jsx(X, { "aria-hidden": "true" }) }),
                                                            _jsx("button", { className: "message-action-icon", type: "submit", title: "Resend edited prompt", "aria-label": "Resend edited prompt", disabled: !(inlinePromptEditor?.value.trim() || (inlinePromptEditor?.attachments.length ?? 0) > 0) || isSteering, children: _jsx(Send, { "aria-hidden": "true" }) })
                                                        ] })
                                                    ] })) : (_jsxs("div", { className: "prompt-turn-summary", children: [prompt.model && (_jsxs("span", { className: "prompt-turn-model", title: `Model used: ${prompt.model}`, children: [prompt.autoModelProvider === "typesafe" ? _jsx("span", { className: "prompt-turn-auto-prefix", "data-provider": "typesafe", "data-low-confidence": prompt.autoModelConfidence !== undefined && prompt.autoModelConfidence < 0.3, children: "J " }) : prompt.autoModel ? _jsx("span", { className: "prompt-turn-auto-prefix", children: "A " }) : null, modelOptionLabel(prompt.model)] })), sourcePromptText ? _jsx("span", { className: "prompt-turn-copy", children: promptText }) : _jsx(MarkdownContent, { className: "prompt-turn-copy", children: promptText })] })),
                                                    (!isEditing || hasPromptStats) && (_jsxs("span", { className: "prompt-turn-details", children: [
                                                        hasGrill && _jsx("span", { className: "prompt-turn-stat prompt-turn-grill-tag", "data-await-ack": pendingGrillTurns.has(`${sessionId}:${prompt.turnId}`) || undefined, title: pendingGrillTurns.has(`${sessionId}:${prompt.turnId}`) ? "Grill: Await ack" : "Grill review", "aria-label": pendingGrillTurns.has(`${sessionId}:${prompt.turnId}`) ? "Grill: Await ack" : "Grilled", children: _jsx(Flame, { "aria-hidden": "true" }) }),
                                                        _jsxs("span", { className: "prompt-turn-model-flags", children: [renderPromptOrigin(prompt), renderPromptModelBadge(prompt), renderPromptTags(prompt, "prompt-turn-tags"), promptRoundtable && _jsxs("span", { className: "prompt-turn-stat prompt-turn-roundtable", children: [_jsx(Users, { "aria-hidden": "true" }), `Round table(${promptRoundtable.answers.length})`] })] }),
                                                        editCount > 0 && (_jsxs("span", { className: "prompt-turn-stat", title: `${editCount} edited file${editCount === 1 ? "" : "s"}`, children: [_jsx(FileEditIcon, { "aria-hidden": "true" }), editCount] })),
                                                        issueCount > 0 && (_jsxs("span", { className: "prompt-turn-stat prompt-turn-issues", "data-resolved": resolvedIssueCount === issueCount ? "true" : undefined, title: `${resolvedIssueCount}/${issueCount} issues resolved`, children: [resolvedIssueCount === issueCount ? _jsx(CheckCircle2, { "aria-hidden": "true" }) : _jsx(Circle, { "aria-hidden": "true" }), resolvedIssueCount, "/", issueCount] })),
                                                        agentRoundTripCount > 0 && (_jsxs("span", { className: "prompt-turn-stat", title: `${agentRoundTripCount} agent round trip${agentRoundTripCount === 1 ? "" : "s"}`, children: [_jsx(RotateCcw, { "aria-hidden": "true" }), agentRoundTripCount] })),
                                                        steerCount > 0 && (_jsxs("span", { className: "prompt-turn-stat", title: `${steerCount} steer${steerCount === 1 ? "" : "s"}`, children: [_jsx(BetweenHorizontalStart, { "aria-hidden": "true" }), steerCount] })),
                                                        toolCount > 0 && (_jsxs("span", { className: "prompt-turn-stat", title: `${toolCount} tool${toolCount === 1 ? "" : "s"}`, children: [_jsx(TerminalSquare, { "aria-hidden": "true" }), toolCount] })),
                                                        !isEditing && promptActions
                                                    ] }))
                                                ] }, prompt.id));
                                        }) }), (backendQueuedPrompts.length > 0 || visibleLocalQueuedPrompts.length > 0 || visibleQueuedPromptReceipts.length > 0) && (_jsx("div", { className: "prompt-turn-queue", "aria-label": "Queued prompts", children: [backendQueuedPrompts.map((item, index) => renderBackendQueuedPrompt(item, index, true)), visibleLocalQueuedPrompts.map((prompt, index) => renderLocalQueuedPrompt(prompt, index, true)), visibleQueuedPromptReceipts.map((prompt) => renderQueuedPromptReceipt(prompt, true))] }))] }),
_jsxs("div", { ref: messageScrollIndicatorRef, className: "message-scroll-indicator", onClick: scrollFromMessageRail, onWheel: scrollFromMessageRailWheel, children: [_jsx("span", { className: "message-scroll-indicator-track", "aria-hidden": "true" }), _jsx("span", { ref: messageViewportIndicatorRef, className: "message-scroll-indicator-viewport", "aria-hidden": "true", onClick: (event) => event.stopPropagation(), onPointerDown: startMessageRailDrag, onPointerMove: dragMessageRailViewport, onPointerUp: finishMessageRailDrag, onPointerCancel: finishMessageRailDrag }), messageIndicatorMarks.map((mark) => (_jsx("button", { className: "message-scroll-indicator-mark", "data-tone": mark.tone, "data-tooltip": mark.title, type: "button", "aria-label": `Jump to ${mark.title}`, onClick: () => scrollToMessage(mark.targetId, mark.anchorId), style: { top: messageIndicatorMarkTop(messageIndicatorPositions[mark.id] ?? mark.position) } }, mark.id)))] }), _jsx("div", { ref: messagesRef, className: "messages", onScroll: (event) => {
                                        setResponseQuotePopover(null);
                                        const container = event.currentTarget;
                                        messageScrollTopRef.current = container.scrollTop;
                                        stickToMessageBottomRef.current =
                                            container.scrollHeight - container.scrollTop - container.clientHeight <= MESSAGE_BOTTOM_THRESHOLD;
                                        updateMessageViewportIndicator(container);
                                    }, children: [
                                        !managerMode && visibleTranscript.total > TRANSCRIPT_PAGE_TURNS && _jsxs("div", { className: "transcript-history", role: "region", "aria-label": "Conversation history", children: [
                                            visibleTranscript.earlierFirstMessageId && _jsx("button", { type: "button", className: "secondary", onClick: loadEarlierTranscriptTurns, "aria-label": `Load ${visibleTranscript.earlierTurnCount} earlier ${visibleTranscript.earlierTurnCount === 1 ? "turn" : "turns"}`, children: "Load earlier" }),
                                            _jsx("p", { role: "status", "aria-live": "polite", children: visibleTranscript.earlierFirstMessageId ? transcriptHistoryAnnouncement : `${transcriptHistoryAnnouncement} Start of conversation.`.trim() })
                                        ] }),
                                        managerMode && managerOpenError && _jsx("p", { role: "alert", children: `Could not load workspace manager: ${managerOpenError}` }),
                                        managerMode && managerHistoryState?.sessionId === sessionId && managerHistoryState?.viewKey === viewKeyRef.current && _jsx(WorkspaceManagerHistory, { ...managerHistoryState, onLoad: () => void loadEarlierManagerMessages() }),
                                        managerMode && _jsx(WorkspaceManagerApprovals, { state: managerView.state, ApprovalEvent, onChanged: managerView.refresh }), transcript.length === 0 ? (_jsx("div", { className: "empty", role: switchingSessionTitle ? "status" : undefined, children: switchingSessionTitle ? (_jsx(SessionLoadingIndicator, { label: managerMode ? "Loading workspace manager" : "Loading session" })) : (_jsxs(_Fragment, { children: [_jsx("h2", { children: managerMode ? "Your workspace manager" : "Let's build" }), !managerMode && _jsxs("div", { className: "project-picker-menu", children: [_jsxs("button", { className: "project-picker", type: "button", onClick: toggleProjectPicker, "aria-expanded": isProjectPickerOpen, "aria-haspopup": "listbox", children: [_jsx("span", { children: projectName }), _jsx(ChevronRight, { "aria-hidden": "true" })] }), isProjectPickerOpen && (_jsx("div", { className: "project-picker-options", role: "listbox", "aria-label": "Projects in active workspace", children: isLoadingWorkspaceProjects ? (_jsx("p", { children: "Loading projects…" })) : workspaceProjectsError ? (_jsx("p", { className: "project-picker-error", children: workspaceProjectsError })) : workspaceProjects.length === 0 ? (_jsx("p", { children: "No projects in this workspace." })) : (workspaceProjects.map((project) => (_jsx("button", { type: "button", role: "option", onClick: () => {
                                                            setIsProjectPickerOpen(false);
                                                            void newSession(project);
                                                        }, children: project.name }, project.name)))) }))] })] })) })) : visibleTranscript.messages.map(renderMessageArticle)
                                    ] })] }), !managerMode && concurrentWorkerEnded && _jsx("p", { className: "composer-ended-notice", role: "status", children: "This Concurrent worker has ended and cannot accept new prompts." }), !managerMode && _jsxs("form", { hidden: concurrentWorkerEnded, style: concurrentWorkerEnded ? { display: "none" } : undefined, className: "composer", "aria-label": pendingComposer.edit ? "Edit queued prompt" : undefined, onSubmit: submit, children: [
                                        managerMode && managerView.state?.manager?.sessionId === sessionId && _jsx(WorkspaceManagerBackgroundUpdateIndicator, { status: managerView.state.manager.backgroundUpdateStatus }),
                                        composerSubmissionError?.sessionId === sessionId && _jsx("p", { className: "composer-submission-error", role: "alert", children: composerSubmissionError.message }),
                                        _jsx(UnconfirmedPrompts, { sessionId, storedTurnIds: selectedSnapshotSession?.id === sessionId ? (selectedSessionSnapshot?.turns ?? []).map(turn => turn.id) : [], busy: isSubmitting || Boolean(pendingComposer.edit), running: currentSessionIsRunning, onRetry: entry => entry.settings.queued ? enqueuePrompt(entry.message, "queue", "default", [], entry.attachments, false, false, false, entry.id) : startChatTurn(entry.message, entry.attachments, "default", [], false, false, false, undefined, entry.id) }),
                                        (backendQueuedPrompts.length > 0 || visibleLocalQueuedPrompts.length > 0 || visibleQueuedPromptReceipts.length > 0) && (_jsx("div", { className: "queued-prompts", "aria-label": "Queued prompts", children: [backendQueuedPrompts.map((item, index) => renderBackendQueuedPrompt(item, index)), visibleLocalQueuedPrompts.map((prompt, index) => renderLocalQueuedPrompt(prompt, index)), visibleQueuedPromptReceipts.map((prompt) => renderQueuedPromptReceipt(prompt))] })), _jsxs(ComposerFrame, { children: [modelGroupSwitch && _jsx(ModelGroupSwitchDialog, { from: modelGroupSwitch.from, to: modelGroupSwitch.to, onCancel: cancelSessionModelSwitch, onConfirm: confirmSessionModelSwitch }), _jsxs(ComposerSurface, { onDropFiles: isSubmitting || pendingComposer.edit ? undefined : addFiles, children: [slashTrigger ? (_jsx(ComposerSuggestionMenu, { suggestions: visibleSlashSuggestions, activeIndex: slashSuggestionIndex, onSelect: selectSlashSuggestion, loading: isLoadingSkills })) : composerSuggestionTrigger && (visibleComposerSuggestions.length > 0 || isLoadingPathSuggestions || composerActorMentionNotice) && (_jsx(ComposerSuggestionMenu, { id: "main-composer-suggestions", suggestions: visibleComposerSuggestions, activeIndex: composerSuggestionIndex, onSelect: selectComposerSuggestion, loading: isLoadingPathSuggestions, emptyText: composerActorMentionNotice })), !pendingComposer.edit && _jsx(SessionActorMentionChips, { actors: actorMentions.mentioned, sendingNames: actorMentions.sendingNames, disabledReason: submissionReason ?? actorHandoffReason, onRemove: (actor) => { setComposerInput((current) => actorMentions.remove(current, actor)); setComposerSuggestionTrigger(null); } }),!pendingComposer.edit && composerResponseQuote?.map((quote, quoteIndex) => (_jsxs("div", { className: "composer-response-quote", "aria-label": annotationLabel(quote), children: [_jsx("span", { className: "composer-response-quote-icon", "aria-hidden": "true", children: _jsx(Quote, {}) }), _jsxs("div", { children: [_jsx("strong", { children: annotationLabel(quote) }), _jsx("span", { children: quote.text }), quote.annotation && _jsx("small", { children: quote.annotation })] }), _jsx("button", { type: "button", onClick: () => setComposerResponseQuote((current) => { const remaining = current.filter((_, index) => index !== quoteIndex); return remaining.length ? remaining : null; }), title: quote.source?.type === "file" ? "Remove file annotation" : "Remove quote", "aria-label": quote.source?.type === "file" ? "Remove file annotation" : "Remove quote", children: _jsx(X, { "aria-hidden": "true" }) })] }, quoteIndex))), (pendingComposer.edit?.attachments ?? attachments).length > 0 && (_jsx(AttachmentList, { attachments: pendingComposer.edit?.attachments ?? attachments, onRemove: pendingComposer.edit ? undefined : removeAttachment })), _jsx(InlineLinkComposer, { ref: inputEditorRef, ariaControls: !slashTrigger && composerSuggestionTrigger && (visibleComposerSuggestions.length > 0 || composerActorMentionNotice) ? "main-composer-suggestions" : undefined, ariaActiveDescendant: !slashTrigger && composerSuggestionTrigger && composerSuggestionIndex >= 0 && visibleComposerSuggestions[composerSuggestionIndex] ? composerSuggestionOptionId("main-composer-suggestions", composerSuggestionIndex) : undefined, disabledReason: composerEditorDisabledReason, value: pendingComposer.edit?.value ?? input, links: pendingComposer.edit ? [] : composerSessionLinks, placeholder: managerMode ? "Manager history is read-only. Open Actors to send a request." : currentSessionIsRunning ? "Type to queue or steer…" : "Type a message…", onChange: (value, caret) => {
                                                        if (!pendingComposer.edit) pruneComposerLinks(value);
                                                        setComposerInput(value);
                                                        setSlashTrigger(managerMode ? null : findSlashTrigger(value, caret ?? value.length));
                                                        setComposerSuggestionTrigger(managerMode ? null : findComposerSuggestionTrigger(value, caret));
                                                    }, onPasteLink: pendingComposer.edit ? () => null : addPastedComposerLink, onRemoveLink: removeComposerSessionLink, onOpenLink: (link) => link.session && void openLinkedSession(link.session), onUnhandledPaste: pendingComposer.edit ? () => undefined : handleEditorPaste, onKeyDown: handleEditorKeyDown, onBlur: () => { setSlashTrigger(null); setComposerSuggestionTrigger(null); } }), _jsxs(ComposerToolbar, { modelControls: _jsx(ComposerGearSelector, { idPrefix: "main-composer-gear", label: "Model gears", disabledReason: switchingSessionReason ?? editingQueuedPromptReason, inherited: Boolean(sessionModel && !sessionModel.override), onEnableOverride: enableSessionModelOverride, gears: composerGears, activeGearIndex: composerGearIndex, modelOptions: MODEL_OPTIONS, effortOptions: EFFORT_OPTIONS, ultraEffortOptions: ULTRA_EFFORT_OPTIONS, supportsUltraEffort: supportsUltraEffort, modelOptionLabel: modelOptionLabel, onActivateGear: activateGearProfile, onModelChange: (index, model) => updateGearProfile(index, { model }), onEffortChange: (index, effort) => updateGearProfile(index, { effort }), fastMode: managerMode ? undefined : { enabled: fastMode, onChange: setComposerFastModeOverride }, chatgptHarness: composerChatGptHarness, autoModelValue: AUTO_MODEL_VALUE, autoEffort: sessionAutoModel?.enabled ? sessionAutoModel.effort : undefined }), children: [ _jsx(ComposerAttachmentPicker, { onFiles: addFiles, disabledReason: attachmentDisabledReason }),
                                                        _jsx("button", { className: "composer-icon composer-loop-mode", type: "button", "aria-label": "Loop next prompt", "aria-pressed": executionMode === "loop", "data-active": executionMode === "loop" ? "true" : undefined, title: editingQueuedPromptReason ?? (executionMode === "loop" ? "Next turn will Grill and start work automatically" : "Loop next prompt: Grill this turn and start work on issues"), disabled: Boolean(pendingComposer.edit), onClick: () => setComposerExecutionMode((mode) => mode === "loop" ? "default" : "loop"), children: _jsx(Repeat2, { "aria-hidden": "true" }) }),
                                                        !managerMode && _jsx("button", { type: "button", className: "composer-icon composer-managed-mode", "aria-label": "Managed mode", "aria-pressed": managedMode && !roundtable.enabled && !concurrentSourceTurnId, "data-active": managedMode && !roundtable.enabled && !concurrentSourceTurnId ? "true" : undefined, title: editingQueuedPromptReason ?? (concurrentSourceTurnId ? "Managed mode is inactive during Concurrent; your preference is kept for ordinary turns." : "Managed mode: native sub-agents execute plans using suitable models, no stronger than the supervisor. Applies to new turns, not Steer."), disabled: Boolean(pendingComposer.edit) || Boolean(concurrentSourceTurnId), onClick: () => { const next = !managedMode; if (next) roundtable.disable(); setManagedMode(next); patchStoredComposerDraft(composerDraftSessionIdRef.current, { managedMode: next }); }, children: _jsx(HatGlasses, { "aria-hidden": "true" }) }),
                                                        renderConcurrentIcon(null, true, true),
                                                        renderRoundtableToggle(),
                                                        sessionId && (_jsx("button", { className: "composer-icon composer-fork-toggle", type: "button", "aria-label": "Fork next prompt into a new thread", "aria-pressed": forkNextPrompt, "data-active": forkNextPrompt ? "true" : undefined, title: editingQueuedPromptReason ?? (forkNextPrompt ? "Next prompt will open in a child thread" : "Fork next prompt into a new thread"), disabled: Boolean(pendingComposer.edit), onClick: () => setComposerForkNextPrompt((enabled) => !enabled), children: _jsx(GitFork, { "aria-hidden": "true" }) })),
                                                        composerTodoPlanModeEnabled && _jsxs("button", { className: "composer-chip composer-plan-prefix", type: "button", disabled: Boolean(pendingComposer.edit), onClick: toggleTodoPlanMode, title: editingQueuedPromptReason ?? "Turn off outcome tracking", children: ["Todo", _jsx(X, { "aria-hidden": "true" })] }),
                                                        executionMode !== "default" && executionMode !== "loop" && (_jsxs("button", { className: "composer-chip composer-execution-mode", type: "button", disabled: Boolean(pendingComposer.edit), onClick: () => setExecutionMode("default"), title: editingQueuedPromptReason ?? `Turn off ${executionMode} mode`, children: [capitalize(executionMode), " mode", _jsx(X, { "aria-hidden": "true" })] })),
                                                        _jsx("span", { className: "composer-fill" }),
                                                        _jsx("button", { className: `composer-icon${pendingComposer.edit ? " composer-edit-action" : ""}`, type: "button", onClick: clearInput, disabled: Boolean(clearDisabledReason), title: clearDisabledReason ?? (pendingComposer.edit ? "Cancel edit" : "Clear"), "aria-label": pendingComposer.edit ? "Cancel edit" : "Clear", children: _jsx(X, { "aria-hidden": "true" }) }),
                                                        (currentSessionIsRunning || currentRoundtableHost) && (_jsx("button", { className: "send-button composer-steer-button", type: "button", "aria-label": "Steer", disabled: Boolean(steerDisabledReason), title: steerDisabledReason ?? (roundtableSteerTarget?.hostGuidance ? "Send a follow-up to the host for this round’s conclusion" : roundtableSteerTarget ? "Steer the round table host" : "Steer"), onClick: () => void submitSteer(), children: isSteering ? _jsx(Loader2, { className: "spin", "aria-hidden": "true" }) : _jsx(BetweenHorizontalStart, { "aria-hidden": "true" }) })),
                                                        _jsx("button", { className: `send-button${sendButtonIsStop ? " stop-button" : ""}${currentSessionIsRunning && !pendingComposer.edit && !sendButtonIsStop ? " composer-queue-button" : ""}`, type: sendButtonIsStop ? "button" : "submit", disabled: Boolean(primaryActionDisabledReason), "aria-busy": isSubmitting, title: primaryActionDisabledReason ?? primaryActionLabel, "aria-label": primaryActionLabel, onClick: sendButtonIsStop ? () => void stopCurrentTurn() : undefined, children: isSubmitting || isSteering ? (_jsx(Loader2, { className: "spin", "aria-hidden": "true" })) : sendButtonIsStop && currentSessionIsStopping ? (_jsx(Loader2, { className: "spin", "aria-hidden": "true" })) : sendButtonIsStop ? (_jsx(Square, { "aria-hidden": "true" })) : currentSessionIsRunning && !pendingComposer.edit ? (_jsx(Clock3, { "aria-hidden": "true" })) : (_jsx(Send, { "aria-hidden": "true" })) })] })] })] })] })] });
    }
    useReactEffect(() => {
        const pending = autoGroupChatRef.current;
        if (!pending) return;
        const summary = actorSummary.summary;
        if (pending !== activeWorkspace?.id || !managerModeRef.current) { setAutoGroupChatWorkspace(null); return; }
        // A failed summary read falls back to the default chat instead of waiting forever.
        if ((!summary || summary.workspaceId !== pending) && !actorSummary.error) return;
        setAutoGroupChatWorkspace(null);
        const key = summary?.workspaceId === pending
            ? mostRecentlyActiveGroupChatKey(summary.groups?.filter(group => showProjectGroupChat(group, summary.actors)))
            : null;
        if (!key || key === groupChatKeyRef.current) return;
        setGroupChatKey(key);
        updateNavigationUrl({ workspaceId: pending, sessionId: null }, "replace");
    }, [actorSummary.summary, actorSummary.error, activeWorkspace?.id, managerMode, autoGroupChatWorkspace]);
    // A chat key this workspace does not have (another workspace's link) falls back to its Unassigned chat.
    const workerGroups = workerProjectGroups(actorSummary.summary);
    const activeGroupChat = workerGroups.find(group => group.key === groupChatKey)
        ?? (actorSummary.summary ? workerGroups.find(group => group.key === UNASSIGNED_ACTOR_PROJECT) : null)
        ?? { key: groupChatKey, name: undefined };
    const managerWorkspace = showManagerWorkspace && _jsxs("section", { className: "chat manager-chat", "data-workspace-manager": "true", "data-session-tab": "dashboard", "aria-label": "Workspace manager chat", children: [
        _jsx(ManagerWorkspace, { workspaceId: activeWorkspace?.id, approvalPolicy, dashboard: managerDashboard,
            selectedSessionId: managerPanelTarget, revealSideChatRequest,
            chatKey: activeGroupChat.key, chatName: activeGroupChat.name, chatLoading: autoGroupChatWorkspace === activeWorkspace?.id,
            onOpenSession: openManagerSession, onOpenActor: (actorId) => openActorView(actorId), onCloseSession: closeManagerSession, resetKey: managerPanelReset,
            renderSession: (collapseButton) => !managerMode && renderSessionMainBlock(true, collapseButton) }, activeWorkspace?.id)
    ] });
    const shell = (_jsx(FileAnnotationComposerContext.Provider, { value: fileAnnotationContextValue, children: _jsxs("main", { className: "shell", "data-session-tab": activeSessionTab, children: [promptDetailsModal, _jsxs("header", { className: "workspace-header", "aria-label": "Workspaces", children: [_jsxs("div", { className: "workspace-tabs", role: "tablist", "aria-label": "Workspaces", children: [workspaceList.length === 0 && (_jsxs("span", { className: "workspace-tab", "data-active": "true", children: [_jsx(Folder, { "aria-hidden": "true" }), _jsx("span", { children: "Default" })] })), workspaceList.map((workspace) => {
                                    const isActive = workspace.id === activeWorkspace?.id;
                                    const summary = workspaceTabSummaries.get(workspace.id);
                                    return (_jsxs("div", { className: "workspace-tab-wrap", onMouseEnter: (event) => {
                                            if (isActive || summary.sessions.length === 0)
                                                return;
                                            const bounds = event.currentTarget.getBoundingClientRect();
                                            setHoveredWorkspace({
                                                id: workspace.id,
                                                top: bounds.bottom - 1,
                                                left: Math.max(8, Math.min(bounds.left, window.innerWidth - 368))
                                            });
                                        }, onMouseLeave: () => setHoveredWorkspace(null), children: [_jsxs("button", { className: "workspace-tab", type: "button", role: "tab", "aria-selected": isActive, "data-active": isActive, "data-status": summary.status, onClick: () => void switchWorkspace(workspace.id), children: [_jsx("span", { className: "workspace-tab-status", "aria-hidden": "true", children: summary.status === "running" ? _jsx(Loader2, { className: "spin" }) : _jsx(Circle, {}) }), _jsx("span", { className: "workspace-tab-name", children: workspace.name }), summary.sessions.length > 0 && (_jsx("span", { className: "workspace-tab-count", title: `${summary.sessions.length} active session${summary.sessions.length === 1 ? "" : "s"}${summary.approvalCount > 0 ? `, ${summary.approvalCount} approval required` : ""}`, children: summary.sessions.length > 99 ? "99+" : summary.sessions.length }))] }), _jsx(WorkspaceActionNotifications, { workspace, items: actionNotifications.items.filter(item => item.workspaceId === workspace.id), error: actionNotifications.error, loaded: actionNotifications.loaded, onRefresh: actionNotifications.refresh, onDecisionSubmitted: (id) => { actionNotifications.remove(id); removePendingApprovalItem(id); }, onOpenSession: (id) => openActionSession(id, workspace.id), ApprovalEvent }), hoveredWorkspace?.id === workspace.id && summary.sessions.length > 0 && (_jsxs("section", { className: "workspace-status-popover", role: "tooltip", style: { top: hoveredWorkspace.top, left: hoveredWorkspace.left }, children: [_jsx("strong", { children: workspace.name }), _jsxs("span", { className: "workspace-status-summary", children: [summary.sessions.length, " background session", summary.sessions.length === 1 ? "" : "s"] }), _jsx("div", { className: "workspace-status-sessions", children: summary.sessions.map((backgroundSession) => (_jsxs("div", { className: "workspace-status-session-group", children: [_jsxs("div", { className: "workspace-status-session", children: [_jsx("span", { className: "session-status-indicator", "data-status": backgroundSession.approvalCount > 0 ? "awaiting_approval" : "running", "aria-hidden": "true", children: backgroundSession.approvalCount > 0 ? _jsx(Circle, {}) : _jsx(Loader2, { className: "spin" }) }), _jsx("span", { children: backgroundSession.name }), backgroundSession.approvalCount > 0 && (_jsxs("small", { children: [backgroundSession.approvalCount, " approval"] }))] }), null] }, backgroundSession.id))) })] }))] }, workspace.id));
                                })] }), _jsx("button", { className: "ghost-icon workspace-add", type: "button", onClick: () => void createWorkspace(), title: "Add workspace", "aria-label": "Add workspace", children: _jsx(Plus, { "aria-hidden": "true" }) }), _jsxs("div", { className: "workspace-header-controls", children: [_jsxs("div", { className: "header-approval-policy-wrap", title: "How should Codex actions be approved?", children: [_jsx(ShieldCheck, { "aria-hidden": "true" }), _jsx("select", { className: "header-approval-policy", "aria-label": "How should Codex actions be approved?", value: approvalPolicy, onChange: (event) => setApprovalPolicy(event.target.value), children: APPROVAL_POLICY_OPTIONS.map((option) => (_jsx("option", { value: option.value, children: option.label }, option.value))) })] }), _jsxs("button", { className: "header-loop-toggle", type: "button", "aria-label": "Global Loop mode", "aria-pressed": globalLoopEnabled, "data-active": globalLoopEnabled ? "true" : undefined, disabled: globalLoopSaving, title: globalLoopEnabled ? "Loop on: automatically Grill turns with commands or file changes and start work on issues" : "Turn on global Loop mode", onClick: () => void toggleGlobalLoopMode(), children: [_jsx(Repeat2, { "aria-hidden": "true" }), _jsx("span", { children: globalLoopEnabled ? "Loop ON" : "Loop" })] }), _jsxs("div", { className: "header-account-popover-wrap", ref: accountPopoverRef, children: [_jsxs("button", { className: "header-account-control", type: "button", "aria-label": "Account", "aria-haspopup": "dialog", "aria-expanded": isAccountPopoverOpen, onClick: () => setIsAccountPopoverOpen((open) => !open), children: [_jsx(User, { "aria-hidden": "true" }), _jsx(HeaderAccountQuotaGroups, { groups: buildHeaderAccountQuotaGroups({
                                                        codexActiveAccount: activeAccount,
                                                        codexWorkspaceAccounts: workspaceAccountList,
                                                        codexUsesLoadBalance: useLoadBalanceInWorkspace,
                                                        claudeListing: claudeAccounts.listing,
                                                        agyListing: agyAccounts.listing,
                                                        kiroListing: kiroAccounts.listing
                                                    }) }), _jsx(ChevronDown, { "aria-hidden": "true" })] }), isAccountPopoverOpen && (_jsxs("section", { className: "header-account-popover", role: "dialog", "aria-label": "Choose account", children: [_jsxs("button", { className: "account-popover-load-balance", type: "button", "data-selected": useLoadBalanceInWorkspace, onClick: () => void switchAccount("__load_balance__"), children: [_jsx("strong", { children: "Load balance" }), _jsx("span", { children: "Automatically choose from checked accounts" })] }), _jsxs("div", { className: "account-popover-list", children: [accountList.map((account) => {
                                                            const tier = formatAccountTier(account);
                                                            const windows = quotaWindowsByDuration(account);
                                                            const resetCredits = accountResetCredits(account);
                                                            const earliestCredit = earliestExpiringResetCredit(resetCredits.credits);
                                                            const selected = workspaceAccountIds.includes(account.id) || (!useLoadBalanceInWorkspace && activeAccount?.id === account.id);
                                                            const resetting = resettingAccountId === account.id;
                                                            const needsLogin = accountNeedsLogin(account);
                                                            const hasRunningTurn = runningAccountIds.includes(account.id);
                                                            const resetDisabledReason = resetCredits.availableCount <= 0
                                                                ? "No reset available"
                                                                : needsLogin
                                                                    ? "Relogin required before resetting"
                                                                    : hasRunningTurn
                                                                        ? "Wait for this account's running turn to finish before resetting"
                                                                        : "";
                                                            const resetDisabled = Boolean(resetDisabledReason) || Boolean(resettingAccountId);
                                                            const confirmingReset = confirmingResetAccountId === account.id && !resetting && !resetDisabled;
                                                            const resetFeedback = accountResetFeedback[account.id] ?? null;
                                                            return (_jsxs("article", { className: "account-popover-card", "data-selected": selected, children: [_jsxs("button", { className: "account-popover-select", type: "button", onClick: () => void switchAccount(account.id), children: [_jsxs("span", { className: "account-popover-identity", children: [_jsx("strong", { children: accountIdentityLabel(account) }), _jsxs("small", { children: [account.email || account.externalAccountId || account.id, tier ? ` · ${tier}` : ""] })] }), _jsxs("span", { className: "account-popover-quota", children: [windows.fiveHour && _jsxs("span", { children: ["5hr ", _jsx("strong", { children: formatQuotaPercent(windows.fiveHour) }), _jsxs("small", { children: ["Auto reset: ", formatQuotaWindowReset(windows.fiveHour, "relative")] })] }), windows.weekly && _jsxs("span", { children: ["Weekly ", _jsx("strong", { children: formatQuotaPercent(windows.weekly) }), _jsxs("small", { children: ["Reset: ", formatQuotaWindowReset(windows.weekly, "dateTime")] })] }), !windows.fiveHour && !windows.weekly && _jsx("span", { children: "Usage unavailable" })] })] }), _jsxs("div", { className: "account-popover-reset", children: [_jsxs("span", { children: [_jsx("strong", { children: resetCredits.availableCount }), " reset", resetCredits.availableCount === 1 ? "" : "s", _jsxs("small", { children: ["Earliest expiry: ", formatResetCreditExpiry(earliestCredit, resetCredits.availableCount)] })] }), confirmingReset ? (_jsxs("div", { className: "account-popover-reset-actions", children: [_jsx("button", { className: "account-popover-reset-cancel", type: "button", onClick: () => setConfirmingResetAccountId(null), children: "Cancel" }), _jsxs("button", { className: "account-popover-reset-confirm", type: "button", onClick: () => void resetAccountRateLimit(account), children: [_jsx(RotateCcw, { "aria-hidden": "true" }), "Confirm reset"] })] })) : (_jsxs("button", { type: "button", onClick: () => {
                                                                            setAccountResetFeedback((current) => {
                                                                                if (!(account.id in current)) return current;
                                                                                const next = { ...current };
                                                                                delete next[account.id];
                                                                                return next;
                                                                            });
                                                                            setConfirmingResetAccountId(account.id);
                                                                        }, disabled: resetDisabled, title: resetDisabledReason || "Use one rate-limit reset", children: [_jsx(RotateCcw, { className: resetting ? "spin" : undefined, "aria-hidden": "true" }), resetting ? "Resetting" : "Use reset"] }))] }), (resetFeedback || (hasRunningTurn && resetCredits.availableCount > 0)) && (_jsx("div", { className: "account-popover-reset-feedback", "data-tone": resetFeedback ? resetFeedback.tone : "info", role: resetFeedback?.tone === "error" ? "alert" : "status", children: resetFeedback ? resetFeedback.message : "Running turn in progress — wait for it to finish before resetting." })), account.quotaError && (_jsxs("div", { className: "account-popover-error-row", children: [_jsx("small", { className: "account-popover-error", children: account.quotaError }), needsLogin && (_jsx("button", { className: "account-popover-login", type: "button", onClick: () => beginAccountRelogin(account), children: "Relogin" }))] }))] }, account.id));
                }), accountList.length === 0 && _jsx("p", { className: "account-popover-empty", children: "No accounts" })] }), _jsx(ClaudeAccountsSection, { claude: claudeAccounts, onLogin: beginClaudeRelogin }), _jsx(AgyAccountsSection, { agy: agyAccounts, onLogin: beginAgyRelogin }), _jsx(KiroAccountsSection, { kiro: kiroAccounts, onLogin: beginKiroRelogin })] }))] }), _jsx("button", { className: "ghost-icon header-settings", type: "button", "data-active": isSettingsOpen, onClick: () => setIsSettingsOpen((open) => !open), title: "Settings", "aria-label": "Settings", children: _jsx(Settings, { "aria-hidden": "true" }) })] })] }), _jsxs("aside", { className: "sidebar", id: "session-panel-sessions", role: sessionlessView ? "region" : "tabpanel", "aria-labelledby": sessionlessView ? undefined : "session-tab-sessions", "aria-label": "Sessions", children: [_jsxs("div", { className: "sidebar-toolbar", children: [_jsx("button", { className: "ghost-icon", type: "button", onClick: () => {
                                        setSessionSearchQuery("");
                                        setSessionSearchResults([]);
                                        setSessionSearchPage({ offset: 0, limit: 20, hasMore: false, nextOffset: null, total: 0 });
                                        setIsSearchingSessions(true);
                                        setIsSessionSearchOpen(true);
                                    }, title: "Search sessions", "aria-label": "Search sessions", children: _jsx(Search, { "aria-hidden": "true" }) }), selectedSessionRecords.length > 0 && (_jsxs("div", { className: "session-selection-actions", children: [_jsx("button", { className: "ghost-icon", type: "button", onClick: () => void copySelectedSessionReferences(), title: `Copy ${selectedSessionRecords.length} selected session URL${selectedSessionRecords.length === 1 ? "" : "s"}`, "aria-label": `Copy ${selectedSessionRecords.length} selected session URL${selectedSessionRecords.length === 1 ? "" : "s"}`, children: _jsx(Copy, { "aria-hidden": "true" }) }), _jsx("button", { className: "ghost-icon", type: "button", onClick: clearSessionSelection, title: "Clear selected sessions", "aria-label": "Clear selected sessions", children: _jsx(X, { "aria-hidden": "true" }) })] })), _jsxs("button", { className: "ghost-icon pending-waits-trigger", type: "button", onClick: () => {
                                        setIsSessionSearchOpen(false);
                                        setIsPendingWaitsOpen(true);
                                    }, title: "Pending waits", "aria-label": `Pending waits${activeWaitCount > 0 ? ` (${activeWaitCount})` : ""}`, children: [_jsx(Clock3, { "aria-hidden": "true" }), activeWaitCount > 0 && (_jsx("span", { className: "pending-waits-badge", "aria-hidden": "true", children: activeWaitCount > 99 ? "99+" : activeWaitCount }))] }), _jsx(ProjectBlockersButton, { blockers: workspaceEscalatedBlockers, actorName: summaryActorName,
                                        onOpenSession: (targetSessionId) => void switchToSessionById(targetSessionId, { label: "task" }) }),_jsx("button", { className: "ghost-icon", type: "button", onClick: () => void newSessionInProjectGroup(mostRecentlyActiveProject), title: mostRecentlyActiveProject ? `New thread in ${mostRecentlyActiveProject.label}` : "New thread", "aria-label": mostRecentlyActiveProject ? `New thread in ${mostRecentlyActiveProject.label}` : "New thread", children: _jsx(Plus, { "aria-hidden": "true" }) })] }), sidebarTabsVisible && _jsx(SidebarViewTabs, { value: sidebarView, onChange: changeSidebarView, runningActors: (actorSummary.summary?.actors ?? []).reduce((total, actor) => total + (actor.running || 0), 0), runningSessions: ordinaryRunningSessionCount }), sidebarView === "actors" ? _jsx(ActorListPanel, { summary: actorSummary.summary, error: actorSummary.error, authRequired: actorSummary.authRequired, selectedActorId: actorView?.actorId ?? null, roomSelected: managerMode || showManagerWorkspace, roomChatKey: activeGroupChat.key, onSelectActor: (actorId) => openActorView(actorId), onOpenSession: (targetSessionId) => void switchToSessionById(targetSessionId, { label: "task" }), onOpenActorBlockers: (actorId) => {
                                    requestOpenBlockers(`actor:${actorId}`);
                                    if (actorViewRef.current?.actorId !== actorId) openActorView(actorId);
                                    // On compact layouts the Blockers tab lives in the actor-sessions column.
                                    else setSessionTab(current => ({ ...current, value: "actor-sessions" }));
                                }, onOpenRoom: (chatKey) => { setAutoGroupChatWorkspace(null); setGroupChatKey(chatKey); void toggleWorkspaceManager(true, "push", false, false); } }) : _jsx("section", { className: "thread-tree", id: "sidebar-panel-sessions", role: sidebarTabsVisible ? "tabpanel" : undefined, "aria-labelledby": sidebarTabsVisible ? "sidebar-tab-sessions" : undefined, "aria-label": sidebarTabsVisible ? undefined : "Saved sessions", children: _jsxs("div", { className: "session-list", "data-has-selection": selectedSessionRecords.length > 0 ? "true" : undefined, children: [sessionList.length === 0 ? (_jsx("p", { className: "session-empty", children: "No saved sessions yet." })) : (groupedSessions.map((group) => {
                                        const isCollapsed = collapsedSessionDirs.has(group.cwd);
                                        const launchSessionId = sessionId && flatSessions.some((record) => record.id === sessionId && record.cwd === group.cwd)
                                            ? sessionId
                                            : group.baseSessionId;
                                        const projectPage = centralState.sessionPage.projects.find((project) => project.cwd === group.cwd);
                                        const isLoadingProject = loadingSessionProjects.has(group.cwd);
                                        return (_jsxs("section", { className: "session-dir-group", children: [_jsxs("div", { className: "session-dir-heading", children: [_jsxs("button", { className: "session-dir-toggle", type: "button", title: group.cwd, "aria-expanded": !isCollapsed, onClick: () => setCollapsedSessionDirs((current) => {
                                                                    const next = new Set(current);
                                                                    if (next.has(group.cwd))
                                                                        next.delete(group.cwd);
                                                                    else
                                                                        next.add(group.cwd);
                                                                    return next;
                                                                }), children: [isCollapsed ? _jsx(ChevronRight, { "aria-hidden": "true" }) : _jsx(ChevronDown, { "aria-hidden": "true" }), _jsx(Folder, { "aria-hidden": "true" }), _jsx("span", { children: group.label })] }), _jsx("button", { className: "session-dir-open", type: "button", title: `Open ${group.label} in Web VS Code`, "aria-label": `Open ${group.label} in Web VS Code`, onClick: () => void openProjectFiles({ sessionId: launchSessionId }), children: _jsx(FolderOpen, { "aria-hidden": "true" }) }), _jsx("button", { className: "session-dir-add", type: "button", title: `New thread in ${group.label}`, "aria-label": `New thread in ${group.label}`, onClick: () => void newSessionInProjectGroup(group), children: _jsx(Plus, { "aria-hidden": "true" }) })] }), !isCollapsed && (_jsxs("div", { className: "session-dir-items", children: [group.sessions.map((node) => renderSessionTreeNode(node)), projectPage?.hasMore && (_jsx("button", { className: "session-load-more", type: "button", disabled: isLoadingProject || projectPage.nextOffset === null, onClick: () => void loadSessions(projectPage.nextOffset ?? 0, true, group.cwd), children: isLoadingProject ? "Loading…" : "Load more" }))] }))] }, group.cwd));
                                    }))] }) }), _jsxs("section", { className: "process-monitor-panel", "aria-label": "Process monitors", children: [_jsxs("div", { className: "process-monitor-header", children: [_jsxs("span", { children: [_jsx(TerminalSquare, { "aria-hidden": "true" }), " Process monitors"] }), visibleProcessMonitors.length > 0 && _jsx("small", { children: visibleProcessMonitors.length })] }), _jsx("div", { className: "process-monitor-tabs", role: "tablist", "aria-label": "Process monitor views", children: ["running", "available"].map((tab) => _jsx("button", { type: "button", role: "tab", "aria-selected": processMonitorTab === tab, onClick: () => { setHoveredProcessMonitor(null); setProcessMonitorTab(tab); }, children: capitalize(tab) }, tab)) }), visibleProcessMonitors.length === 0 ? (_jsx("p", { className: "process-monitor-empty", children: processMonitorTab === "available" ? "No registered commands." : "No monitored processes." })) : (_jsx("div", { className: "process-monitor-list", children: visibleProcessMonitors.map((monitor) => {
                                        const isBusy = processMonitorAction?.endsWith(`:${monitor.id}`) ?? false;
                                        const latestCommandRun = monitor.status === "available"
                                            ? centralState.processMonitors.find((candidate) => candidate.sourceCommandId === monitor.id)
                                            : null;
                                        const registeredCommandRunning = latestCommandRun?.status === "running" || latestCommandRun?.status === "starting";
                                        const dockerRunArgs = Array.isArray(monitor.dockerRunArgs) ? monitor.dockerRunArgs : [];
                                        const processCommand = monitor.dockerImage
                                            ? ["docker", "run", "--rm", ...dockerRunArgs, monitor.dockerImage, ...monitor.args].join(" ")
                                            : monitor.executable
                                                ? [monitor.executable, ...monitor.args].join(" ")
                                                : monitor.command ?? `PID ${monitor.pid ?? "—"}`;
                                        const entryPoints = Array.isArray(monitor.entryPoints) ? monitor.entryPoints : [];
                                        const metricReadings = Array.isArray(monitor.metricReadings) ? monitor.metricReadings : [];
                                        const metricNameSuffix = metricReadings
                                            .filter((metric) => metric.nameSuffix === true && metric.status === "ok" && typeof metric.value === "string" && metric.value.trim())
                                            .map((metric) => metric.value.trim().replace(/\s+/g, " ").slice(0, 80))
                                            .join(" ");
                                        const rowLabel = metricNameSuffix ? `${monitor.label} ${metricNameSuffix}` : monitor.label;
                                        const launchLabel = _jsxs("span", { className: "process-monitor-detail", children: [
                                                _jsx("span", { className: "process-monitor-command", title: processCommand, children: processCommand }),
                                                metricReadings.length > 0 && (_jsx("span", { className: "process-monitor-metrics", "aria-label": "Process metrics", children: metricReadings.map((metric) => {
                                                        const value = metric.error ?? metric.value ?? "No value yet";
                                                        const freshness = metric.updatedAt ? `Updated ${formatTimestamp(metric.updatedAt)}` : "Waiting for first sample";
                                                        return (_jsxs("span", { className: "process-monitor-metric", "data-status": metric.status, title: `${metric.command} · ${freshness}`, children: [_jsx("span", { className: "process-monitor-metric-key", children: metric.name }), _jsx("strong", { children: value })] }, `${monitor.id}:${metric.name}`));
                                                    }) })),
                                                _jsx("span", { className: "process-monitor-note", children: "External attachments and supervisor-managed processes may not expose logs." })
                                            ] });
                                        return (_jsxs("div", { className: "process-monitor-item", onMouseEnter: (event) => {
                                                cancelHoveredProcessMonitorClose();
                                                const bounds = event.currentTarget.getBoundingClientRect();
                                                setHoveredProcessMonitor({
                                                    id: monitor.id,
                                                    bottom: window.innerHeight - bounds.bottom,
                                                    left: Math.max(16, Math.min(bounds.right - 2, window.innerWidth - 376))
                                                });
                                            }, onMouseLeave: scheduleHoveredProcessMonitorClose, onBlur: (event) => {
                                                if (!event.currentTarget.contains(event.relatedTarget)) {
                                                    scheduleHoveredProcessMonitorClose();
                                                }
                                            }, children: [_jsxs("button", { className: "process-monitor-row", type: "button", "aria-haspopup": "dialog", "aria-expanded": hoveredProcessMonitor?.id === monitor.id, onFocus: (event) => {
                                                        cancelHoveredProcessMonitorClose();
                                                        const bounds = event.currentTarget.getBoundingClientRect();
                                                        setHoveredProcessMonitor({
                                                            id: monitor.id,
                                                            bottom: window.innerHeight - bounds.bottom,
                                                            left: Math.max(16, Math.min(bounds.right - 2, window.innerWidth - 376))
                                                        });
                                                    }, children: [_jsx("span", { className: "process-monitor-dot", "data-status": registeredCommandRunning ? "running" : monitor.status, "aria-hidden": "true" }), _jsx("span", { className: "process-monitor-label", title: rowLabel, children: rowLabel }), monitor.status !== "available" && _jsx("small", { children: monitor.status })] }), monitor.status === "available" && _jsx("button", { type: "button", className: "process-command-run", disabled: isBusy, onClick: () => void restartProcessMonitor(monitor), title: "Run command", "aria-label": "Run command", children: isBusy ? _jsx(Loader2, { className: "spin", "aria-hidden": "true" }) : _jsx(Play, { "aria-hidden": "true" }) }), hoveredProcessMonitor?.id === monitor.id && (_jsxs("section", { className: "thread-status-popover process-monitor-popover", role: "dialog", "aria-label": `${monitor.label} process details`, style: {
                                                        bottom: hoveredProcessMonitor.bottom,
                                                        left: hoveredProcessMonitor.left,
                                                        maxHeight: `calc(100vh - ${hoveredProcessMonitor.bottom + 16}px)`
                                                    }, onMouseEnter: cancelHoveredProcessMonitorClose, children: [_jsxs("div", { className: "thread-status-popover-header", children: [_jsx("span", { className: "process-monitor-dot", "data-status": monitor.status, "aria-hidden": "true" }), _jsx("strong", { children: capitalize(monitor.status) })] }), _jsx("span", { className: "thread-status-title", children: monitor.label }), _jsxs("div", { className: "thread-status-meta", children: [_jsx(TerminalSquare, { "aria-hidden": "true" }), _jsx("span", { children: launchLabel })] }), _jsxs("div", { className: "thread-status-meta", children: [_jsx(Folder, { "aria-hidden": "true" }), _jsx("span", { children: monitor.cwd })] }), monitor.logFile && (_jsxs("div", { className: "thread-status-meta", children: [_jsx(FileText, { "aria-hidden": "true" }), _jsxs("span", { title: monitor.logFile, children: ["Log: ", monitor.logFile] })] })), monitor.pid && (_jsxs("div", { className: "thread-status-meta", children: [_jsx(Cpu, { "aria-hidden": "true" }), _jsxs("span", { children: ["PID ", monitor.pid] })] })), entryPoints.length > 0 && (_jsx("div", { className: "process-monitor-entry-points", children: entryPoints.map((entryPoint) => (_jsxs("a", { className: "process-monitor-entry-link", href: entryPoint, target: "_blank", rel: "noreferrer", title: `Open ${entryPoint}`, children: [_jsx(ExternalLink, { "aria-hidden": "true" }), _jsx("span", { children: entryPoint })] }, entryPoint))) })), monitor.wakePrompt && (_jsxs("div", { className: "thread-status-meta", children: [_jsx(Clock3, { "aria-hidden": "true" }), _jsxs("span", { children: ["Wake-up: ", monitor.wakeStatus] })] })), monitor.error && _jsx("small", { className: "process-monitor-error", children: monitor.error }), monitor.readOnly && _jsx("small", { children: monitor.restartable ? "Restartable via local supervisor" : "Managed externally" }), _jsxs("div", { className: "process-monitor-popover-actions", children: [_jsxs("button", { type: "button", onClick: () => void openProcessMonitorLog(latestCommandRun ?? monitor), disabled: isBusy || (monitor.status === "available" && !latestCommandRun), title: monitor.status === "available" ? latestCommandRun ? "View latest run output" : "No run output yet" : "View process output", children: [_jsx(FileText, { "aria-hidden": "true" }), "Logs"] }), _jsxs("button", { type: "button", onClick: () => void restartProcessMonitor(monitor), disabled: isBusy || (!monitor.managed && !monitor.restartable) || (monitor.readOnly && !monitor.restartable), title: monitor.restartable ? "Restart via supervisor" : monitor.readOnly ? "This process is restarted by its external supervisor" : monitor.status === "available" ? "Run command" : monitor.managed ? "Restart process" : "PID monitors cannot be restarted", children: [_jsx(RotateCcw, { className: processMonitorAction === `restart:${monitor.id}` ? "spin" : undefined, "aria-hidden": "true" }), monitor.status === "available" ? "Run" : "Restart"] }), _jsxs("button", { type: "button", onClick: () => void stopProcessMonitor(monitor), disabled: isBusy || monitor.readOnly || !monitor.pid || (monitor.status !== "running" && monitor.status !== "starting"), title: monitor.readOnly ? "Built-in processes cannot be stopped here" : monitor.pid ? "Stop process and keep monitor" : "No running process to stop", children: [_jsx(Square, { className: processMonitorAction === `stop:${monitor.id}` ? "spin" : undefined, "aria-hidden": "true" }), "Stop"] }), _jsxs("button", { type: "button", "data-danger": "true", onClick: () => void removeProcessMonitor(monitor), disabled: isBusy || monitor.readOnly, title: monitor.readOnly ? "Built-in process records cannot be removed" : "Remove process monitor", children: [_jsx(X, { "aria-hidden": "true" }), "Remove"] })] })] }))] }, monitor.id));
                                    }) }))] }), _jsx("div", { className: "sidebar-spacer" })] }), actorChat ?? (showManagerWorkspace ? managerWorkspace : renderSessionMainBlock()), responseQuotePopover && (_jsx(ResponseQuotePopover, { quote: responseQuotePopover, onChange: setResponseQuotePopover, onAsk: () => askAboutResponseQuote(responseQuotePopover), onAskSideChat: sessionId ? () => { setSideChatAnnotations((current) => [...current, { text: responseQuotePopover.text, source: responseQuotePopover.source, annotation: responseQuotePopover.annotation?.trim() }]); setSessionTab({ sessionId, value: "side-chat" }); openMiddlePanel(); setRevealSideChatRequest((current) => ({ sessionId, sequence: (current?.sequence ?? 0) + 1 })); setResponseQuotePopover(null); window.getSelection()?.removeAllRanges(); } : undefined })), processCommandPrompt && _jsx(ProcessCommandDialog, { label: processCommandPrompt.label, parameters: processCommandPrompt.parameters, onRun: (values) => restartProcessMonitor(processCommandPrompt, values), onClose: () => setProcessCommandPrompt(null) }, processCommandPrompt.id), toastMessage && (_jsx("div", { className: "toast", role: "status", "aria-live": "polite", children: toastMessage })), processMonitorLog && (_jsx("div", { className: "modal-backdrop process-monitor-log-backdrop", role: "presentation", onMouseDown: () => setProcessMonitorLog(null), children: _jsxs("section", { className: "process-monitor-log-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "process-monitor-log-title", onMouseDown: (event) => event.stopPropagation(), onKeyDown: (event) => {
                            if (event.key === "Escape")
                                setProcessMonitorLog(null);
                        }, children: [_jsxs("div", { className: "process-monitor-log-header", children: [_jsx(TerminalSquare, { "aria-hidden": "true" }), _jsxs("div", { children: [_jsx("strong", { id: "process-monitor-log-title", children: processMonitorLog.label }), _jsxs("small", { children: ["Process output", processMonitorLog.status === "ready" ? ` · ${formatBytes(processMonitorLog.size)}` : ""] })] }), _jsx("button", { className: "ghost-icon", type: "button", onClick: () => setProcessMonitorLog(null), title: "Close logs", "aria-label": "Close logs", autoFocus: true, children: _jsx(X, { "aria-hidden": "true" }) })] }), _jsx("div", { className: "process-monitor-log-content", "aria-live": "polite", children: processMonitorLog.status === "loading" ? (_jsxs("div", { className: "process-monitor-log-state", children: [_jsx(Loader2, { className: "spin", "aria-hidden": "true" }), " Loading logs\u2026"] })) : processMonitorLog.status === "error" ? (_jsx("div", { className: "process-monitor-log-state", "data-error": "true", children: processMonitorLog.error })) : processMonitorLog.content ? (_jsx("pre", { children: processMonitorLog.content })) : (_jsx("div", { className: "process-monitor-log-state", children: "No output captured yet." })) }), _jsxs("div", { className: "process-monitor-log-footer", children: [_jsxs("small", { children: [processMonitorLog.truncated ? "Showing the latest 256 KB" : "Complete captured output", processMonitorLog.updatedAt ? ` · Updated ${formatTimestamp(processMonitorLog.updatedAt)}` : ""] }), _jsxs("button", { className: "secondary", type: "button", onClick: () => void openProcessMonitorLog({ id: processMonitorLog.monitorId, label: processMonitorLog.label }), disabled: processMonitorLog.status === "loading", children: [_jsx(RotateCcw, { className: processMonitorLog.status === "loading" ? "spin" : undefined, "aria-hidden": "true" }), "Refresh"] })] })] }) })), isPendingWaitsOpen && (_jsx("div", { className: "modal-backdrop session-search-backdrop", role: "presentation", onMouseDown: () => setIsPendingWaitsOpen(false), children: _jsxs("section", { className: "session-search-modal pending-waits-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "pending-waits-title", onMouseDown: (event) => event.stopPropagation(), onKeyDown: (event) => {
                            if (event.key === "Escape")
                                setIsPendingWaitsOpen(false);
                        }, children: [_jsxs("div", { className: "pending-waits-modal-header", children: [_jsx(Clock3, { "aria-hidden": "true" }), _jsxs("div", { children: [_jsx("strong", { id: "pending-waits-title", children: "Pending waits" }), _jsxs("small", { children: [activeWaitCount, " active subscription", activeWaitCount === 1 ? "" : "s"] })] }), _jsx("button", { className: "ghost-icon session-search-close", type: "button", onClick: () => setIsPendingWaitsOpen(false), title: "Close pending waits", "aria-label": "Close pending waits", autoFocus: true, children: _jsx(X, { "aria-hidden": "true" }) })] }), _jsx("div", { className: "session-search-results pending-waits-results", "aria-live": "polite", children: activeWaitRows.length === 0 ? (_jsx("p", { className: "session-search-empty", children: "No pending waits." })) : (_jsx("div", { className: "session-search-table-wrap pending-waits-table-wrap", children: _jsxs("table", { className: "session-search-table pending-waits-table", children: [_jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { children: "Session" }), _jsx("th", { children: "Pending prompt" }), _jsx("th", { children: "Event" }), _jsx("th", { children: "Created" })] }) }), _jsx("tbody", { children: activeWaitRows.map(({ subscription, event }) => {
                                                    const prompt = pendingPromptForSubscription(subscription);
                                                    return (_jsxs("tr", { children: [_jsxs("td", { className: "pending-waits-session", children: [_jsx("strong", { children: displaySessionTitle(sessionTitleById.get(subscription.sessionId) ?? shortId(subscription.sessionId)) }), _jsx("small", { children: shortId(subscription.sessionId) })] }), _jsxs("td", { className: "pending-waits-prompt", title: prompt, children: [_jsx("span", { children: prompt }), _jsxs("div", { className: "pending-waits-actions", children: [_jsx("button", { className: "ghost-icon", type: "button", onClick: () => editWaitSubscription(subscription), disabled: subscription.status === "dispatching" ||
                                                                                    subscription.actionType === "notify" ||
                                                                                    waitSubscriptionAction !== null, title: subscription.actionType === "notify" ? "Notify-only wait has no prompt" : "Edit pending prompt", "aria-label": "Edit pending prompt", children: _jsx(Pencil, { "aria-hidden": "true" }) }), _jsx("button", { className: "ghost-icon danger", type: "button", onClick: () => void removeWaitSubscription(subscription), disabled: waitSubscriptionAction !== null, title: "Remove pending wait", "aria-label": "Remove pending wait", children: waitSubscriptionAction === `remove:${subscription.id}` ? (_jsx(Loader2, { className: "spin", "aria-hidden": "true" })) : (_jsx(Trash2, { "aria-hidden": "true" })) })] })] }), _jsxs("td", { className: "pending-waits-event", title: event.subjectKey, children: [_jsx("strong", { children: event.topic }), _jsx("small", { children: event.subjectKey }), _jsx("span", { "data-status": subscription.status, children: subscription.status })] }), _jsx("td", { children: formatTimestamp(subscription.created) })] }, subscription.id));
                                                }) })] }) })) })] }) })), isSessionSearchOpen && (_jsx("div", { className: "modal-backdrop session-search-backdrop", role: "presentation", onMouseDown: () => setIsSessionSearchOpen(false), children: _jsxs("section", { className: "session-search-modal", role: "dialog", "aria-modal": "true", "aria-label": "Search sessions", onMouseDown: (event) => event.stopPropagation(), onKeyDown: (event) => {
                            if (event.key === "Escape")
                                setIsSessionSearchOpen(false);
                        }, children: [_jsxs("div", { className: "session-search-input-wrap", children: [_jsx(Search, { "aria-hidden": "true" }), _jsx("input", { value: sessionSearchQuery, onChange: (event) => setSessionSearchQuery(event.target.value), onKeyDown: (event) => {
                                            if (event.key === "Enter" && sessionSearchResults[0]) {
                                                event.preventDefault();
                                                setIsSessionSearchOpen(false);
                                                void switchSession(sessionSearchResults[0]);
                                            }
                                        }, placeholder: "Search sessions\u2026", "aria-label": "Search sessions", autoFocus: true }), _jsxs("div", { className: "session-search-actions", children: [isSearchingSessions ? _jsx(Loader2, { className: "spin", "aria-label": "Searching" }) : null, sessionSearchQuery ? (_jsx("button", { className: "session-search-clear", type: "button", onClick: () => setSessionSearchQuery(""), children: "Clear" })) : null, _jsx("button", { className: "ghost-icon session-search-close", type: "button", onClick: () => setIsSessionSearchOpen(false), title: "Close search", "aria-label": "Close search", children: _jsx(X, { "aria-hidden": "true" }) })] })] }), _jsx("div", { className: "session-search-results", "aria-live": "polite", children: !isSearchingSessions && sessionSearchResults.length === 0 ? (_jsx("p", { className: "session-search-empty", children: "No matching sessions." })) : (_jsx("div", { className: "session-search-table-wrap", children: _jsxs("table", { className: "session-search-table", children: [_jsx("thead", { children: _jsxs("tr", { children: [_jsx("th", { children: "Name" }), _jsx("th", { children: "Time" }), _jsx("th", { children: "Turns" }), _jsx("th", { children: "Tokens" })] }) }), _jsx("tbody", { children: sessionSearchResults.map((record) => (_jsxs("tr", { tabIndex: 0, onClick: () => {
                                                        setIsSessionSearchOpen(false);
                                                        void switchSession(record);
                                                    }, onKeyDown: (event) => {
                                                        if (event.key === "Enter" || event.key === " ") {
                                                            event.preventDefault();
                                                            setIsSessionSearchOpen(false);
                                                            void switchSession(record);
                                                        }
                                                    }, children: [_jsxs("td", { className: "session-search-name", children: [_jsx("strong", { children: highlightSessionSearchText(displaySessionTitle(record.title), sessionSearchQuery) }), _jsxs("span", { className: "session-search-keyword-list", children: [Object.keys(record.keywordWeights).slice(0, 4).map((keyword) => (_jsx("span", { children: keyword }, `${record.id}:${keyword}`))), Object.keys(record.keywordWeights).length === 0 && _jsx("span", { children: "\u2014" })] }), sessionSearchQuery.trim() && (_jsx("small", { children: highlightSessionSearchText(record.matchedTurn || record.description || record.cwd, sessionSearchQuery) }))] }), _jsx("td", { children: formatTimestamp(record.updated) }), _jsx("td", { children: record.turnCount ?? 0 }), _jsx("td", { title: record.subagentTokenUsage ? `Main agent ${formatTokenCount(record.tokenCount ?? 0)}; ${record.subagentTokenUsage.agentCount} subagents ${formatTokenCount(record.subagentTokenUsage.totalTokens)}` : undefined, children: record.subagentTokenUsage
                                                            ? `${formatTokenCount(record.tokenCount ?? 0)} + ${formatTokenCount(record.subagentTokenUsage.totalTokens)} sub`
                                                            : formatTokenCount(record.tokenCount ?? 0) })] }, record.id))) })] }) })) }), _jsxs("div", { className: "session-search-pagination", children: [_jsx("button", { type: "button", onClick: () => void loadSessionSearchPage(Math.max(0, sessionSearchPage.offset - sessionSearchPage.limit)), disabled: isSearchingSessions || sessionSearchPage.offset === 0, children: "Previous" }), _jsxs("span", { children: ["Page ", Math.floor(sessionSearchPage.offset / sessionSearchPage.limit) + 1, " /", " ", Math.max(1, Math.ceil(sessionSearchPage.total / sessionSearchPage.limit))] }), _jsx("button", { type: "button", onClick: () => void loadSessionSearchPage(sessionSearchPage.nextOffset ?? sessionSearchPage.offset), disabled: isSearchingSessions || !sessionSearchPage.hasMore || sessionSearchPage.nextOffset === null, children: "Next" })] })] }) })), promptEditor?.kind === "wait" && (_jsx("div", { className: "modal-backdrop", role: "presentation", onMouseDown: () => setPromptEditor(null), children: _jsxs("section", { className: "prompt-editor-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "prompt-editor-title", onMouseDown: (event) => event.stopPropagation(), children: [_jsxs("div", { className: "modal-header", children: [_jsx("h2", { id: "prompt-editor-title", children: promptEditor.title }), _jsx("button", { className: "ghost-icon", type: "button", onClick: () => setPromptEditor(null), title: "Close", "aria-label": "Close", children: _jsx(X, { "aria-hidden": "true" }) })] }), _jsxs("form", { className: "prompt-editor-form", onSubmit: (event) => void savePromptEditor(event), children: [_jsx("textarea", { value: promptEditor.value, onChange: (event) => setPromptEditor((current) => (current ? { ...current, value: event.target.value } : current)), autoFocus: true }), _jsxs("div", { className: "account-login-actions", children: [_jsx("button", { className: "secondary", type: "button", onClick: () => setPromptEditor(null), children: "Cancel" }), _jsxs("button", { className: "secondary primary", type: "submit", disabled: !promptEditor.value.trim(), children: [_jsx(CheckSquare2, { "aria-hidden": "true" }), "Save"] })] })] })] }) })), isAccountLoginOpen && !isSettingsOpen && renderAccountLoginModal(), isSettingsOpen && (_jsxs("section", { className: "settings-page", "aria-label": "Settings", children: [_jsxs("header", { className: "settings-header", children: [_jsxs("div", { children: [_jsx("h1", { children: "Settings" }), _jsx("p", { children: "Review workspace activity and manage Codex accounts." })] }), _jsx("button", { className: "ghost-icon", type: "button", onClick: () => setIsSettingsOpen(false), title: "Close settings", "aria-label": "Close settings", children: _jsx(X, { "aria-hidden": "true" }) })] }), _jsxs("div", { className: "settings-layout", children: [_jsxs("nav", { className: "settings-tabs", "aria-label": "Settings sections", children: [_jsxs("button", { type: "button", role: "tab", "aria-selected": settingsSection === "globalInstructions", "data-active": settingsSection === "globalInstructions", onClick: () => setSettingsSection("globalInstructions"), children: [_jsx(FileText, { "aria-hidden": "true" }), "Global instructions"] }), _jsxs("button", { type: "button", role: "tab", "aria-selected": settingsSection === "globalAgentTools", "data-active": settingsSection === "globalAgentTools", onClick: () => setSettingsSection("globalAgentTools"), children: [_jsx(Plug, { "aria-hidden": "true" }), "MCP & skills"] }), _jsxs("button", { type: "button", role: "tab", "aria-selected": settingsSection === "autoModel", "data-active": settingsSection === "autoModel", onClick: () => setSettingsSection("autoModel"), children: [_jsx(Cpu, { "aria-hidden": "true" }), "Decision"] }), _jsxs("button", { type: "button", role: "tab", "aria-selected": settingsSection === "helperModels", "data-active": settingsSection === "helperModels", onClick: () => setSettingsSection("helperModels"), children: [_jsx(Bot, { "aria-hidden": "true" }), "Helper models"] }), _jsxs("button", { type: "button", role: "tab", "aria-selected": settingsSection === "roundtableActors", "data-active": settingsSection === "roundtableActors", onClick: () => setSettingsSection("roundtableActors"), children: [_jsx(Users, { "aria-hidden": "true" }), "Agent actors"] }),_jsxs("button", { type: "button", role: "tab", "aria-selected": settingsSection === "security", "data-active": settingsSection === "security", onClick: () => setSettingsSection("security"), children: [_jsx(ShieldCheck, { "aria-hidden": "true" }), "Security"] }), _jsxs("button", { type: "button", role: "tab", "aria-selected": settingsSection === "profile", "data-active": settingsSection === "profile", onClick: () => setSettingsSection("profile"), children: [_jsx(Activity, { "aria-hidden": "true" }), "Profile"] }), _jsxs("button", { type: "button", role: "tab", "aria-selected": settingsSection === "suggestions", "data-active": settingsSection === "suggestions", onClick: () => setSettingsSection("suggestions"), children: [_jsx(Search, { "aria-hidden": "true" }), "Suggestions"] }), _jsxs("button", { type: "button", role: "tab", "aria-selected": settingsSection === "accounts", "data-active": settingsSection === "accounts", onClick: () => setSettingsSection("accounts"), children: [_jsx(User, { "aria-hidden": "true" }), "Accounts"] }), _jsxs("button", { type: "button", role: "tab", "aria-selected": settingsSection === "browserBridge", "data-active": settingsSection === "browserBridge", onClick: () => setSettingsSection("browserBridge"), children: [_jsx(TerminalSquare, { "aria-hidden": true }), "Browser Bridge"] })] }), settingsSection === "globalInstructions" ? (_jsx(GlobalInstructionsSettingsPanel, {})) : settingsSection === "globalAgentTools" ? (_jsx(GlobalAgentToolsSettingsPanel, {})) : settingsSection === "autoModel" ? (_jsx(AutoModelSettingsPanel, {})) : settingsSection === "roundtableActors" ? (_jsx(AgentActorsSettingsPanel, { workspaceId: activeWorkspace?.id, workspaceName: activeWorkspace?.name ?? "Current workspace", summary: actorSummary.summary, error: actorSummary.error, authRequired: actorSummary.authRequired, onSelectActor: (actorId) => { setIsSettingsOpen(false); openActorView(actorId); }, onOpenRoom: (chatKey) => { setIsSettingsOpen(false); setGroupChatKey(chatKey); void toggleWorkspaceManager(true); } })) : settingsSection === "helperModels" ? (_jsx(HelperModelsSettingsPanel, {})) :settingsSection === "profile" ? (_jsx(ProfileSettingsPanel, { analytics: profileAnalytics, error: profileAnalyticsError, isLoading: isLoadingProfileAnalytics, workspaceId: profileWorkspaceId, workspaces: workspaceList, accountId: profileAccountId, onWorkspaceChange: (workspaceId) => {
                                        setProfileWorkspaceId(workspaceId);
                                        setProfileAccountId("");
                                        setProfileAnalytics(null);
                                    }, onAccountChange: setProfileAccountId })) : settingsSection === "suggestions" ? (_jsx(ComposerSuggestionSettingsPanel, { workspaceId: activeWorkspace?.id, keywords: suggestionKeywords, onKeywordsChange: async (keywords) => {
                                        const workspaceId = activeWorkspace?.id;
                                        if (!workspaceId)
                                            return;
                                        const response = await fetch("/api/composer-suggestion-keywords", {
                                            method: "PUT",
                                            headers: { "Content-Type": "application/json" },
                                            body: JSON.stringify({ workspaceId, keywords })
                                        });
                                        if (!response.ok)
                                            throw new Error(`API returned ${response.status}`);
                                        const payload = await response.json();
                                        setSuggestionKeywords(Array.isArray(payload.keywords) ? payload.keywords : []);
                                    } })) : settingsSection === "security" ? (_jsx(SecuritySettingsPanel, {})) : settingsSection === "browserBridge" ? (_jsx(BrowserBridgeSettingsPanel, {})) : (_jsxs("div", { className: "settings-content", role: "tabpanel", "aria-label": "Accounts", children: [_jsxs("div", { className: "settings-section-heading", children: [_jsxs("div", { children: [_jsx("h2", { children: "Accounts" }), _jsx("p", { children: "Choose which accounts this workspace can use for load balancing." })] }), _jsxs("button", { className: "secondary settings-add-account", type: "button", onClick: () => openAccountLoginDialog(), children: [_jsx(UserPlus, { "aria-hidden": "true" }), "Add account"] })] }), isAccountLoginOpen && (_jsxs("section", { className: "settings-card account-login-panel", "aria-label": "Add account", children: [_jsxs("div", { className: "settings-card-header", children: [_jsxs("div", { children: [_jsx("h3", { children: accountLoginTargetId ? "Login account" : "Add account" }), _jsx("p", { children: "Save an API credential or connect a ChatGPT, Claude, Antigravity or Kiro account." })] }), _jsx("button", { className: "ghost-icon", type: "button", onClick: () => resetAccountLoginDialog(), title: "Close", "aria-label": "Close", children: _jsx(X, { "aria-hidden": "true" }) })] }), _jsxs("div", { className: "account-login-tabs", role: "tablist", "aria-label": "Account login method", children: [!claudeLoginTarget && !agyLoginTarget && !kiroLoginTarget && _jsx("button", { type: "button", role: "tab", "aria-selected": accountLoginMode === "api", "data-active": accountLoginMode === "api", onClick: () => {
                                                                setAccountLoginMode("api");
                                                                setPendingAccountLogin(null);
                                                            }, children: "API setting" }), !claudeLoginTarget && !agyLoginTarget && !kiroLoginTarget && _jsx("button", { type: "button", role: "tab", "aria-selected": accountLoginMode === "chatgpt", "data-active": accountLoginMode === "chatgpt", onClick: () => {
                                                                setAccountLoginMode("chatgpt");
                                                                setPendingAccountLogin(null);
                                                            }, children: "ChatGPT login" }), (!accountLoginTargetId || claudeLoginTarget) && _jsx("button", { type: "button", role: "tab", "aria-selected": accountLoginMode === "claude", "data-active": accountLoginMode === "claude", onClick: () => {
                                                                setAccountLoginMode("claude");
                                                                setPendingAccountLogin(null);
                                                            }, children: "Claude login" }), (!accountLoginTargetId || agyLoginTarget) && _jsx("button", { type: "button", role: "tab", "aria-selected": accountLoginMode === "agy", "data-active": accountLoginMode === "agy", onClick: () => {
                                                                setAccountLoginMode("agy");
                                                                setPendingAccountLogin(null);
                                                            }, children: "Antigravity login" }), (!accountLoginTargetId || kiroLoginTarget) && _jsx("button", { type: "button", role: "tab", "aria-selected": accountLoginMode === "kiro", "data-active": accountLoginMode === "kiro", onClick: () => {
                                                                setAccountLoginMode("kiro");
                                                                setPendingAccountLogin(null);
                                                            }, children: "Kiro login" })] }), accountLoginMode === "claude" ? (_jsx(ClaudeLoginForm, { claude: claudeAccounts, accountName: newAccountName, onAccountNameChange: setNewAccountName, targetAccount: claudeLoginTarget, onComplete: () => resetAccountLoginDialog() }, claudeLoginTarget?.id ?? "new")) : accountLoginMode === "agy" ? (_jsx(AgyLoginForm, { agy: agyAccounts, accountName: newAccountName, onAccountNameChange: setNewAccountName, targetAccount: agyLoginTarget, onComplete: () => resetAccountLoginDialog() }, agyLoginTarget?.id ?? "new")) : accountLoginMode === "kiro" ? (_jsx(KiroLoginForm, { kiro: kiroAccounts, accountName: newAccountName, onAccountNameChange: setNewAccountName, targetAccount: kiroLoginTarget, onComplete: () => resetAccountLoginDialog() }, kiroLoginTarget?.id ?? "new")) : accountLoginMode === "api" ? (_jsxs("form", { className: "account-login-form", onSubmit: (event) => void createApiAccount(event), children: [_jsxs("label", { children: [_jsx("span", { children: "Account name" }), _jsx("input", { value: newAccountName, onChange: (event) => setNewAccountName(event.target.value), placeholder: "Work API", autoFocus: true })] }), _jsxs("label", { children: [_jsx("span", { children: "API URL" }), _jsx("input", { value: apiAccountUrl, onChange: (event) => setApiAccountUrl(event.target.value), placeholder: "https://api.openai.com/v1" })] }), _jsxs("label", { children: [_jsx("span", { children: "API key" }), _jsx("input", { value: apiAccountKey, onChange: (event) => setApiAccountKey(event.target.value), type: "password", placeholder: "sk-..." })] }), _jsxs("div", { className: "account-login-actions", children: [_jsx("button", { className: "secondary", type: "button", onClick: () => void importCurrentAccount(), children: "Use workspace auth" }), _jsxs("button", { className: "secondary primary", type: "submit", disabled: !newAccountName.trim() || !apiAccountKey.trim() || isSavingAccount, children: [isSavingAccount ? _jsx(Loader2, { className: "spin", "aria-hidden": "true" }) : _jsx(UserPlus, { "aria-hidden": "true" }), "Save API account"] })] })] })) : (_jsxs("div", { className: "account-login-form", children: [_jsxs("label", { children: [_jsx("span", { children: "Account name" }), _jsx("input", { value: newAccountName, onChange: (event) => setNewAccountName(event.target.value), placeholder: "ChatGPT Pro", autoFocus: true })] }), pendingAccountLogin ? (_jsxs("div", { className: "login-link-panel", children: [_jsx("span", { children: "Login link" }), _jsx("a", { href: pendingAccountLogin.loginUrl, target: "_blank", rel: "noreferrer", children: pendingAccountLogin.loginUrl }), pendingAccountLogin.userCode && (_jsxs("div", { className: "device-code-row", children: [_jsx("span", { children: "Device code" }), _jsx("strong", { children: pendingAccountLogin.userCode }), _jsx("button", { className: "secondary", type: "button", onClick: () => void navigator.clipboard?.writeText(pendingAccountLogin.userCode ?? ""), children: "Copy" })] })), !pendingAccountLogin.userCode && _jsx("span", { children: "Complete sign-in in the browser. This page will update automatically." })] })) : null, _jsxs("div", { className: "account-login-actions", children: [_jsx("button", { className: "secondary", type: "button", onClick: () => void importCurrentAccount(), children: "Use workspace auth" }), _jsxs("button", { className: "secondary", type: "button", onClick: () => void startChatGptLogin(), disabled: !newAccountName.trim() || isSavingAccount || Boolean(pendingAccountLogin), children: [isSavingAccount && !pendingAccountLogin ? _jsx(Loader2, { className: "spin", "aria-hidden": "true" }) : _jsx(UserPlus, { "aria-hidden": "true" }), "Sign in with ChatGPT"] })] })] }))] })), _jsxs("section", { className: "settings-card", "aria-labelledby": "workspace-accounts-title", children: [_jsxs("div", { className: "settings-card-header settings-account-map-header", children: [_jsxs("div", { children: [_jsx("h3", { id: "workspace-accounts-title", children: "Workspace accounts" }), _jsxs("p", { children: [activeWorkspace?.name ?? "Default", " \u00B7 ", workspaceAccountList.length, " bound"] })] }), _jsxs("div", { className: "settings-bind-account", children: [_jsxs("select", { value: bindAccountId, onChange: (event) => setBindAccountId(event.target.value), disabled: unboundAccounts.length === 0, "aria-label": "Account to bind", children: [_jsx("option", { value: "", children: unboundAccounts.length ? "Choose account" : "All accounts bound" }), unboundAccounts.map((account) => (_jsx("option", { value: account.id, children: accountIdentityLabel(account) }, account.id)))] }), _jsxs("button", { className: "secondary", type: "button", onClick: () => void bindAccount(), disabled: !bindAccountId, children: [_jsx(Plus, { "aria-hidden": "true" }), "Bind"] })] })] }), _jsxs("div", { className: "load-balance-table", role: "table", "aria-label": "Workspace account map", children: [_jsxs("div", { className: "load-balance-row load-balance-head", role: "row", children: [_jsx("span", { children: "Candidate of LB" }), _jsx("span", { children: "Account" }), _jsx("span", { children: "Remaining" }), _jsx("span", { children: "Reset" }), _jsx("span", { children: "Status" })] }), accountList.map((account) => {
                                                            const tier = formatAccountTier(account);
                                                            const mapped = workspaceAccountIds.includes(account.id);
                                                            return (_jsxs("div", { className: "load-balance-row", role: "row", children: [_jsx("span", { children: _jsx("input", { type: "checkbox", checked: mapped, "aria-label": `${mapped ? "Unbind" : "Bind"} ${accountIdentityLabel(account)}`, onChange: (event) => {
                                                                                if (event.currentTarget.checked) {
                                                                                    void bindAccount(account.id);
                                                                                }
                                                                                else {
                                                                                    void unbindAccount(account.id);
                                                                                }
                                                                            } }) }), _jsxs("span", { children: [_jsx("strong", { children: account.name }), _jsxs("small", { children: [account.email || account.externalAccountId || account.id, tier ? ` · ${tier}` : ""] })] }), _jsx("span", { children: formatQuotaRemaining(account) }), _jsx("span", { children: formatQuotaReset(account) }), _jsx("span", { children: formatQuotaStatus(account, activeAccount?.id ?? null) }), _jsxs("span", { className: "settings-account-actions", children: [_jsx("button", { className: "secondary", type: "button", onClick: () => beginAccountRelogin(account), disabled: isSavingAccount || Boolean(pendingAccountLogin) || Boolean(deletingAccountId), "aria-label": `Relogin ${accountIdentityLabel(account)}`, children: "Relogin" }), _jsx("button", { className: "settings-delete-account", type: "button", onClick: () => void deleteAccount(account), disabled: Boolean(deletingAccountId), title: `Delete ${accountIdentityLabel(account)}`, "aria-label": `Delete ${accountIdentityLabel(account)}`, children: deletingAccountId === account.id ? _jsx(Loader2, { className: "spin", "aria-hidden": "true" }) : _jsx(Trash2, { "aria-hidden": "true" }) })] })] }, account.id));
                                                        }), _jsx(ClaudeAccountRows, { claude: claudeAccounts, onRelogin: beginClaudeRelogin }), _jsx(AgyAccountRows, { agy: agyAccounts, onRelogin: beginAgyRelogin }), _jsx(KiroAccountRows, { kiro: kiroAccounts, onRelogin: beginKiroRelogin }), accountList.length === 0 && claudeAccounts.accounts.length === 0 && agyAccounts.accounts.length === 0 && kiroAccounts.accounts.length === 0 && _jsx("p", { className: "settings-empty", children: "No accounts yet. Add one to get started." })] })] })] }))] })] }))] }) }));
    return _jsx(CurrentDomainActorsProvider, { workspaceId: activeWorkspace?.id, summary: actorSummary.summary, children: _jsx(SessionHeaderTarget.Provider, { value: sessionHeaderTarget, children: _jsxs(MarkdownWorkspaceContext.Provider, { value: { sessionId: sessionId ?? undefined, workspaceId: activeWorkspace?.id ?? undefined }, children: [shell, !sessionlessView && _jsx(RoundtableSettings, { controller: roundtable }), sessionId && _jsx(ConcurrentPanel, { sessionId, sourceTurnId: managerMode ? null : concurrentSourceTurnId, refreshToken: concurrentRefreshToken, onGroupChange: setConcurrentView, onClose: () => setConcurrentSelection(null), onOpen: (id) => switchToSessionById(id) }, sessionId)] }) }) });

}
