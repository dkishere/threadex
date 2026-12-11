# Concurrent

Each turn has a Concurrent icon. Selecting a completed turn pins that turn as the
inclusive context boundary. The main composer has the same icon; enabling it
selects the most recent completed turn. Both icons highlight the shared selection.
Send in this mode creates a worker without switching away from main. Turn off the
mode to send an ordinary main-session prompt. Unfinished turns hide the icon
because native `lastTurnId` cannot target an in-progress turn.

The Concurrent button beside File changes opens the worker and result popover.
Closing the popover does not cancel composer selection. Cancel spawn in the
selection banner to return to a regular prompt. Routed Concurrent messages use
teal cards with sender, recipient, result and change list. The receiving agent's
response retains its ordinary layout without a surrounding card or widget.
Old API paths remain aliases for existing runners;
new clients, tools and injected skills use Concurrent names. Existing DB table,
IDs and receipt event names are retained so persisted work is not migrated away.

Workers have group-local IDs (`c1`, `c2`, …), ordinary Threadex session/turn records,
and ephemeral native contexts. They inherit the selected model, effort, approval
policy, attachments and skills. Main remains the coordinator and keeps its own
context. All workers share the project directory; detected concurrent edits to
the same file appear in the panel and roster. This is not a file merge service.

## Agent delegation

Main's agent can create workers itself, so a Codex, Claude, or Antigravity (AGY)
session can use any other runtime/provider as its sub-agent without the user
switching sessions. Ordinary task sessions and domain actor task sessions expose
`concurrent_spawn`, `concurrent_wait` and `concurrent_stop` on the
session-inspector CLI, alongside `concurrent_status` and `concurrent_send`. Side
chats, Grill, planners, and Manager sessions do not get them. The commands are
pre-approved like other session-inspector reads, so they do not create approval
cards; each worker keeps its own sandbox and approval policy. The standing runner
instructions allow spawning only when the user asks for delegation, parallel work
or another model or runtime/provider.

- `concurrent_spawn` posts `fork` with `origin: "agent"` and `spawnTurnId`, and
  creates the group if the session has none. The context boundary is main's
  latest completed turn, never the running one. During main's first turn there is
  no boundary, so the worker starts from its brief alone (`sourceTurnId: null`).
  The timeline shows the worker under `spawnTurnId`, the turn that delegated it.
- `concurrent_wait` keeps main inside its turn. Each CLI poll (`wait`) renews a
  15-second `mainWait` hold. The hold stops the pulse from steering worker
  results into main, and the poll claims the awaited workers' pending results
  for main's running turn and returns them. A claimed result is marked delivered
  to that turn, so it is never steered again; when the turn ends, `collect()`
  completes it like any other delivery. A result that was already steering
  still arrives as a message. When the tool returns, `endWait` releases the
  hold. A crashed CLI stops renewing it, and steering resumes once it expires.
  A worker counts as settled when it is stopped, or idle with a recorded result
  for its latest turn.
- Worker model choice follows the cross-provider table in the skill's "Pick the
  worker model" section. A condensed copy is in the `concurrent_spawn` `model`
  description, because a main without a group does not have the skill injected.
  Both copies mirror the tiers in `src/managedMode.ts`; update all three together.
- If main ends its turn instead of waiting, results queue as ordinary messages.
  `wait_for_task_end` remains for dependencies on unrelated tasks.

## Native capability evidence

The installed Codex app-server JSON schema and metadata-only RPC probes on
2026-09-24 established:

- `thread/fork` accepts `lastTurnId` (inclusive, completed turn) and
  `beforeTurnId` (exclusive). Threadex uses the saved native turn mapping, not a
  guessed correspondence between Threadex and native IDs.
- `thread/fork` with `ephemeral: true`, `excludeTurns: true`, and `lastTurnId`
  returned an independent thread ID with `path: null`.
- `ephemeral` cannot be combined with `deferGoalContinuation`.
- Ephemeral paginated forks require `excludeTurns: true`.
- `thread/turns/list` rejects ephemeral threads. Threadex therefore persists the
  runner event stream as it happens; it cannot backfill from a vanished rollout.

No model turn was started by these capability probes. Automated tests were not
added or run for this change, as requested. TypeScript checking and diff review
are static validation, not evidence of an end-to-end concurrency run.

The app-server is released after each worker turn. An explicit later follow-up
uses a fresh ephemeral fork of the original native boundary plus a bounded recap
of that worker's DB history, with references to retrieve full details. It is not
a native resume of the destroyed ephemeral thread. Missing native source history
fails visibly instead of silently creating an unrelated context.

Manager Concurrent workers retain the source Manager's workspace background,
confirmed decisions, attachments and coordination tools. They execute their own
assigned request under a separate worker contract. `workspaceManager` identifies
only the dedicated supervisor; `managerConcurrent` carries the worker's Manager
context and tool access. Membership is resolved from the persisted group and its
Manager source on initial and follow-up turns; parentage alone does not grant
Manager authority to other tasks. Local/session identity and the canonical request
remain the worker's own, not another thread's delivery flow.

The runner installs the assigned-worker contract after inherited fork history via
`thread/inject_items` and repeats it with current-turn context, so old supervisor
developer messages do not remain the active role. Native history is retained.
Worker fork/turn sandbox settings use the ordinary configured sandbox, and
approval settings use the worker's saved policy. The supervisor-only read-only,
shell-disable and automatic approval-denial branches do not apply. Explicit Plan
mode and an explicitly configured read-only sandbox still do. No approval bypass
or additional writable roots are added. Ordinary Concurrent and the dedicated
Manager keep their existing execution paths.

Manager Concurrent actions use the caller's active turn and session identity.
Request IDs are scoped to that actor, default child hierarchy follows it, and
attachment handoffs preserve the canonical request without requiring delivery
envelopes in the brief. Workspace boundaries, attachment verification and the
canonical Manager's existing authority checks remain in place. Fork setup records
the installed thread policy as a `developer_instructions` event for inspection.

In C8 (`tx_collab_c89ec98761083046509d936a3c029f491fdd7d8e`), follow-up
`manager_action_67d77c3f3e09ac5f5bf4496176571262` reproduced the problem after a
server restart. Its thread event contained the full supervisor prohibition on
project work, and its turn context repeated that no-edit/no-shell rules applied.
The native `thread/settings/updated` event reported `sandboxPolicy.type=readOnly`,
`approvalPolicy=never`, and `approvalsReviewer=user`, despite the saved request's
`granular` policy. The shared `workspaceManager` flag caused all these branches;
adding Manager tools alone did not resolve it. The role split corrects both the
instruction and permission paths. Static review, typecheck and diff checks do not
establish a successful live replay; no automated tests or worker replay were run.

## Delivery and recovery

`collaboration_group` stores the graph, member IDs, outbox, dependencies and
results in PostgreSQL. Single-statement compare-and-swap updates serialize changes
across API processes without relying on pooled connection transaction affinity.
An expiring dispatch lease and stable request/message/turn IDs support API restart
recovery. Failed dispatches back off without blocking unrelated messages.

`concurrent_status` exposes a bounded current roster to agents.
The built-in `threadex-concurrent` skill is installed for workspace discovery
and its complete content is injected into every participating runner's developer
instructions, including fresh ephemeral workers and later follow-ups. Workers do
not need a file-read turn. Dynamic identity, roster and file conflicts accompany
the skill; it explains routing, stable request IDs, waiting checkpoints and result
return. This does not grant an unrelated Workspace Manager group membership.
`concurrent_send` routes an existing member's follow-up to steer when running,
or a persistent pending turn when idle. `wait=true` records a dependency and
wakes the caller with the result. Cycles, self-dependencies, excessive per-turn
messages and excessive follow-up depth are rejected. A waiting checkpoint is not
reported as successful completion. Stopping a member cancels queued work and
notifies its waiters.

Every completed worker result is persisted with its conclusion, recorded change
list, local ID, session ID, turn ID and outcome. The program injects that result
into main's prompt (steer if active, queue if idle), telling main to integrate the
already-performed work using its own context. Failed/stopped work remains labelled
as such. Full output remains in the source session.

Steer retries reuse one command ID. Acceptance/rejection events, retained receipts
and the runner incarnation determine whether replay is safe. Only a known
not-sent outcome becomes a queued prompt. Unknown delivery after a process failure
stays `uncertain`, visible for transcript review; main can acknowledge or cancel
it. This deliberately avoids claiming exactly-once delivery across a native RPC
crash window that provides no transactional receipt.

## Endpoints

- `GET /api/concurrent/sessions/:sessionId`: group and current activity.
- `POST …/:sessionId/fork`: `requestId`, `task`, optional `turnId`, model/effort,
  approval policy, attachments and skills. Only main creates workers.
- `POST …/:sessionId/send`: `requestId`, `to`, `message`, `reason`, optional `wait`;
  agent calls include their source `turnId`.
- `POST …/:sessionId/control`: `localId`, `stopped`.
- `POST …/:sessionId/resolveDelivery`: message `id`, `action: delivered | cancel`.
- `POST …/:sessionId/wait`: main's running `turnId`, optional `localIds`; returns
  `members` (with `settled`), claimed `results` and `notices`.
- `POST …/:sessionId/endWait`: `turnId`; releases the wait hold.

Retry the same operation with its original request ID. Changing its payload
requires a new request ID. These endpoints use the existing local API security
middleware. Internal `/api/concurrent/steer` accepts only an active persisted
group dispatch to its recorded destination.
