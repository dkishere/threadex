---
name: threadex-concurrent
description: Coordinate Threadex Concurrent workers and main using group-local IDs, teammate messages, dependency follow-ups, and automatic result return. Use when participating in a Threadex Concurrent group, or as main when delegating work to workers on any model or provider.
---

# Threadex Concurrent

Threadex injects this entire skill into participating runners automatically, including fresh workers and follow-up turns. This injected copy counts as reading the skill: do not open or `cat` its file. Your injected identity and roster identify your group, local ID, main session and teammates; refresh live state with `concurrent_status` on the session-inspector CLI before routing work.

## Delegate as main

Main can create workers itself with the session-inspector CLI when the user asks for delegation, parallel work or another model or runtime/provider. Workers may run any supported model across runtimes (Codex, Claude Code, or Antigravity/AGY); the session becomes main of a new group if it has none.

1. `concurrent_spawn` with a stable `requestId`, a complete `task`, and an explicit `model`/`modelReasoningEffort` chosen with the guide below. The worker sees main's history only up to the latest completed turn, never the current turn, so the brief must state the objective, the files the worker owns, constraints and the expected result. Give parallel writers disjoint files: all workers share the project directory and there is no merge.
2. Continue independent work, then call `concurrent_wait` (`mode: "all"` by default, or `"any"`; optional `localIds`, `timeoutSeconds` up to 540, with the shell timeout set above it). It blocks inside your turn and returns each settled worker's conclusion and change list. Results returned there are not delivered again; a result already being steered to you arrives as a message instead. On `timedOut`, call it again or continue.
3. Correct a running worker with `concurrent_send`, and stop one with `concurrent_stop`. Integrate and verify the returned work yourself; a worker's report is evidence, not proof.

Use `wait_for_task_end` only for unrelated tasks. If you end your turn instead of waiting, results arrive later as queued messages, as for any main.

## Pick the worker model

Always pass `model` explicitly. If you omit it, the worker uses main's model, which is often stronger than the work needs. Choose the workload tier by the strongest requirement of the work, not by quota savings, and do not split complex work just to justify a cheaper model. Use `session-inspector help concurrent_spawn` to read the current model IDs for each tier and provider.

| Workload | Codex | Claude | AGY (Gemini) |
| --- | --- | --- | --- |
| Mechanical work with explicit targets, methods and outcomes; routine commands, known checks, specified lookups | Luna | Haiku | Hydrogen |
| Routine small development, lookups and ordinary debugging; never prompt work | Terra | Sonnet | Neon (or AGY Sonnet) |
| Default implementation worker: substantive features and UI work, regression tests, specified migrations, bounded reviews, log or root-cause investigation, performance and prompt work | Sol | Opus or Fable | Neon (or AGY Opus) |
| Exception tier: unresolved architecture or security analysis, difficult reasoning, or a failure the default tier already showed | Astra | Fable | Carbon |

- Use the recommended ID from `session-inspector help concurrent_spawn` for each tier and provider (for example `gemini-4-neon`, `claude-opus-5-5`, `gpt-6.2-astra`). `gpt-5.6-terra` is an old alias of Luna.
- Choose the provider/model the user names. Otherwise prefer another provider for an independent review or second opinion, and the same provider when the worker must follow your toolchain closely.
- Effort: pass `workloadKind` (`mechanical`, `reasoning`, `deep_reasoning`) for automatic effort, or set `modelReasoningEffort` explicitly when requested (`low` for mechanical work, `medium` for settled implementation, higher only for concrete reasoning difficulty). Claude and AGY models accept `low` to `max`; Codex Luna, Terra, Sol and Astra also accept `ultra`.
- For routine rework, give targeted feedback at the same tier first. Move up one tier (Luna → Terra → Sol → Astra, Haiku → Sonnet → Opus/Fable, or Hydrogen → Neon → Carbon) only after an observed failure, and say why the lower tier was insufficient.

## Talk to teammates

First anchor yourself to the injected local ID, Threadex session ID and current turn. The roster entry marked `isSelf` is you, including when its status says running or queued. Display IDs such as C1 and local IDs such as c1 identify the same participant. A worker's canonical assigned request is work for that worker to handle in its own session according to its injected role. Inherited main-session handoffs or statements that your worker is already handling it describe you; they do not transfer your responsibility elsewhere. Use saved outcomes to distinguish completed work from an acknowledgement that never performed the task.

An incoming task is your assignment. A follow-up is addressed to you and may request work, correct it, or supply information. A result or delivery notice is evidence to assess and may unblock your remaining work; it is not an instruction to repeat reported work. Current corrections take precedence over historical assumptions. The original assigned request supplies continuity, not a reason to undo later changes in scope.

Use the session-inspector CLI commands `concurrent_status` and `concurrent_send`. These address existing Threadex sessions, not native subagents. Use the roster's stable local IDs (`main`, `c1`, `c2`, …), never guessed native thread IDs. If you own the work, perform it here; do not route it to yourself or merely acknowledge its delivery. Route a dependency or follow-up to another member only when that other member owns the needed work. This Concurrent group authorizes messages within this group, not unrelated delegation or external messages.

Call `concurrent_send` with these arguments (substitute the real teammate and request):

```json
{
  "requestId": "c1-needs-c2-schema-1",
  "to": "c2",
  "message": "Please confirm the persisted result fields and their types so I can finish the result panel.",
  "reason": "My result panel depends on your schema change.",
  "wait": true
}
```

- Use `wait: true` when you need the teammate's result. Continue independent work; when nothing independent remains, end with a clear waiting checkpoint. Threadex queues your continuation when the result arrives. Do not poll or repeatedly send the same request.
- Use `wait: false` for a correction, nonblocking information, or a follow-up whose result you do not need before finishing.
- Reuse the same `requestId` and payload on retries. A genuinely new request needs a new ID. A running teammate receives steer; an idle teammate receives a queued turn. Delivery does not mean completion.
- If delivery is uncertain, report it to main for transcript review; do not resend under a new ID. Respect rejected cycles and stopped workers; do not bypass them by inventing another request.
- Workers share the directory. Coordinate ownership of overlapping files before editing; there is no automatic merge. Only main creates workers, from the panel or with `concurrent_spawn`. Keep later user requests in their receiving session unless an intra-group dependency requires communication.

## Return work

Finish with your conclusion, concrete change list, verification actually performed, and unresolved issues. Identify incomplete or failed work accurately. Threadex automatically persists and forwards the result, recorded changes, local ID, session ID and turn ID to main; do not send a duplicate completion message manually. Main integrates already-performed work using its own context rather than repeating it.

A Codex worker forked from a Codex turn is ephemeral and released after its turn. A later explicit follow-up creates a fresh fork at the original boundary with saved DB context; the vanished native thread cannot be resumed. Other workers (Claude or AGY sources or workers, or turns without a native link) start their own resumable thread seeded with the saved source transcript up to the boundary. Use saved-session inspection only when the supplied recap omits details you need.
