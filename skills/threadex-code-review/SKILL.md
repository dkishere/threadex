---
name: threadex-code-review
description: Default Threadex skill for code review, PR review, branch or uncommitted diff review, and triage of existing findings. Produce an evidence-based findings report with a merge verdict for the Threadex results viewer. For a follow-up such as “comment” after a PR review, use the GitHub publishing instructions. Honor any review method, skill or format the user specifies.
---

# Review a change in Threadex

Resolve the requested PR, ref range, working tree or supplied findings. Record the revision and the actual extent of the review in `target`. For a working tree say which edits were included. For re-triage, identify the original review and distinguish its evidence from checks you performed.

Establish expected behavior from the user request and corrections, linked Threadex turns, repository contract or approved spec. Use Threadex provenance and session-inspector for supplied task references when available. Record the most specific supporting reference in `contract.source`. Use `contract.status` of `approved` for an approved spec, `requested` for an explicit instruction, or `unknown` where intent is missing. For a change made under ABC, use the applicable approved patch and case results. An ordinary Threadex review can proceed from the request, diff and existing behavior.

Follow each changed behavior through its actual callers. For example, a shared transcript renderer may affect both standalone and embedded sessions. For a persisted change, check how an existing session resumes. For a permission change, trace the affected actor, action and workspace. Pick checks relevant to this change. State what actually ran in `evidenceUsed`. Keep unrelated or expressly excluded work in `scopeExclusions`.

## Build a finding

Group locations by root cause. Give each finding a stable ID and a title describing the observed consequence. Specify who acts, their starting state, the action, the expected behavior and the actual outcome. Preserve IDs when re-rating. Supply the smallest check that could overturn the conclusion in `disprovedIf`.

Choose `type` by the change needed to repair the cause. Use `function-break` for logic or integration, `security` for an access or secret-handling boundary, `performance` for a resource problem with a measurable limit, and `req-drift` for disagreement with the requirement. For drift select `diverges`, `unagreed`, `unproven` (a promised outcome lacks verification) or `missed-case`. Other types use null.

Keep finding evidence compact. Use `confirmed` when a check or reachable deterministic code path demonstrates the outcome. Otherwise use `conditional` and name the specific unverified condition. Record only the source categories (for example code, test, ci, record, doc, repro) and that condition, or null when confirmed. Put paths in `locations` and the next check in `actionDetail`. A plausible concern without an identified trigger belongs in `notes`. A disproved or duplicate finding belongs in `dropped` with the reason and supporting detail. Preserve accepted trade-offs in `acceptedRisks`, and checks outside the reviewer's reach in `ownerChecks`.

## Rate the consequence

Give each dimension a level from 1 to 3 and a brief reason naming the affected asset or workflow. For an unproven promise, assess the consequence if it fails and keep its verification gap explicit.

| Dimension | Record | How to choose the level |
| --- | --- | --- |
| Scenario | Reach (`edge`, `group`, `general`) and function (`core`, `non-core`) | General/core is 3. Group/core and general/non-core are 2. The remaining combinations are 1. |
| Exposure | Kind (`leak`, `destruction`, `stale`, `not-as-expected`, `display-error`) and asset | 3 for damage to a critical asset, such as credentials, approval authority, private transcripts or primary task data. 2 for a broken business workflow. 1 for cosmetic impact. Use the reviewed project's own critical assets. |
| Long term | Kind (`data-pollution`, `data-loss`, `contract-drift`, `none`) and asset (null for none) | 3 for lasting damage to important records or a public contract. 2 for recoverable damage requiring cleanup or internal consumers to change. 1 for transient or low-value effects. |

Assign priority in order:

1. `block` if long-term impact is 3, exposure is 3 with scenario ≥2, or scenario is 3 with exposure 2.
2. `should-fix` if exposure is 3, long-term impact is 2, or scenario and exposure are both 2.
3. `track` otherwise.

Select the first applicable action: `decide` for a missed case or a requirement needing the user's decision, `verify` for an unproven promise, `track` for a tracking priority, `verify` for remaining conditional evidence, otherwise `fix`. In `actionDetail` give the decision, check, follow-up or repair concretely. Reviewing does not itself authorize that action. Preserve differences between reviewers in `disagreements` using the exact keys `reviewer`, `dimension`, `level` and `reason`. The `level` field holds the reviewer’s original rating.

## Return the report

Use the field layout in [example.json](example.json). Return **one complete JSON object in a fenced block labeled `json`**, with `schemaVersion` exactly `threadex-review.v1`. This opens the sortable findings viewer inside the Threadex conversation. When asked for a JSON file, use the same object. Write explanations in the user's language. Use empty arrays where appropriate. The example is illustrative.

For a standalone HTML report or HTML export, use the renderer bundled with the general `review-findings` skill only when the user explicitly requests HTML. Its instructions are at `~/.agents/skills/review-findings/SKILL.md`. Render the review JSON with `node ~/.agents/skills/review-findings/scripts/render-html.mjs review.json review.html`.

Order findings by priority, then descending exposure. Count each priority, notes and dropped items from the final arrays. For the verdict, choose the first match: a block/fix yields `blocked`; a block or should-fix awaiting a decision yields `decide-first`; a block/verify yields `verify-first`; a should-fix/fix yields `changes-requested`; otherwise use `ok`. With zero findings, still report the reviewed target, scope and evidence.

## Publish a completed review on GitHub

A follow-up such as `comment` after a completed PR review uses the **PR comment** section of `~/.agents/skills/review-findings/SKILL.md`. Apply it to PR comments, publication of round-table results, and the body of a submitted PR review. Recover the completed report (the host synthesis for a round table) and the original reviewer identities from that review. Save the report as `review.json` and prepare the actual Markdown body in `comment.md` following that section's format and attribution rules.

Before publishing, run:

```sh
node ~/.agents/skills/review-findings/scripts/check-pr-comment.mjs review.json comment.md
```

Publish only after exit 0. With the CLI, pass `--body-file comment.md`. With a connector, pass the exact contents of the checked file as the body. Reuse that same file for any fallback transport. If validation fails, correct the Markdown and run the check again. Revalidate after any edit to the body. For a preview request, stop after validation.

## Round table

Each reviewer produces their own report against the same request. For example, two reviewers can both use F1 for different defects. The host matches findings by cause, affected path and counterexample before assigning merged IDs. Carry forward findings raised by a single reviewer as well as shared ones. Keep the actors' original evidence, ratings, unverified conditions and reasons for dissent. Attribute only views actually expressed. A reviewer who omitted a finding has no recorded position on it.

For the default round-table review, the host embeds the merged report under `report` in the round table's `review` template. Its `issues` attribute the positions on each merged finding to the completed reviewers. Distinguish incompatible ratings or recommendations from complementary evidence for the same position.

For each disputed dimension, add a `disagreements` entry for each reviewer who assessed it, including reviewers whose assessment matches the merged result. Use the same dimension key across reviewers. For scenario disagreements compare numeric severity under `scenario`, reach under `scenario.reach` (edge, group, general), and workflow under `scenario.function` (core, non-core). Record the aspects the reviewers actually assessed, with their original value in `level` and their rationale in `reason`. An edge case can affect a core workflow. Leave an unreported assessment absent.
