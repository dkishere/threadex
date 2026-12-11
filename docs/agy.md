# Antigravity (`agy`) models in Threadex

Threadex can run session turns, side chats, round tables and background helpers (session summarizer and turn griller) on Google Antigravity (`agy`) alongside Codex and Claude Code. Pick **Gemini 4 Neon**, **Gemini 4 Carbon**, **Gemini 4 Argon**, **Gemini 4 Hydrogen**, **Gemini 3.8 Flash**, **AGY Orchestrator (Neon)**, **AGY Orchestrator (Carbon)**, **AGY Orchestrator (Argon)**, **Opus 5.5 (AGY)** or **Sonnet 5.5 (AGY)** in the model gear selector, which groups options under Codex, Claude Code (CC) and Antigravity (AGY); transcripts, approvals, steering, `session-inspector` tools and global MCP/skills flow through the same runner events as Codex and Claude.

## Setup

1. Install the Antigravity CLI (`agy` v1.5.0+ with ACP support):

   ```sh
   brew install --cask antigravity-cli
   ```

   Or use the official installer:

   ```sh
   curl -fsSL https://antigravity.google/cli/install.sh | bash
   ```

2. Add an Antigravity account in **Settings › Accounts › Add account › Antigravity login**:
   - Choose **Use computer login** to register this computer's existing Antigravity Desktop / CLI login immediately, or
   - Enter an account name and choose **Sign in with Google** to create an isolated account under `data/account-agy-homes/<id>` (Threadex runs `agy acp --login`, displays the Google OAuth link, and accepts the pasted authorization code or callback URL).
   Without any saved Antigravity account, Antigravity models fall back to this computer's default `agy` login.

3. Restart the Threadex server if you set `THREADEX_AGY_PATH`.

## Antigravity accounts

- Each isolated Antigravity account owns a separate home directory under `data/account-agy-homes/<id>`, so multiple Google accounts can stay signed in side by side. Accounts are stored in `agy_accounts`, `workspace_agy_account`, and `session_agy_account` and never enter the Codex load-balancing pool or Claude accounts.
- Resolution order: account pinned to the session ("Use in this session") → workspace Antigravity account → most recently used logged-in account → computer default `agy` login.
- Refresh probes `agy acp` (`initialize` + `session/new`) to verify sign-in status and active tier (e.g. `Google AI Pro`), and runs `agy -p "/usage" --output-format json` (zero model tokens) to fetch Google (`Gemini Models`) 5-hour and weekly remaining quota for both Settings › Accounts and the header account dropdown.
- Removing an isolated account runs ACP `logout` and deletes its `data/account-agy-homes/<id>` directory. Removing a computer-default entry leaves the host `~/.gemini` login untouched.

## Claude models on Antigravity

Antigravity also serves Claude Opus 5.5 and Sonnet 5.5 (`claude-opus-5-5-{low,medium,high}`, `claude-sonnet-5-5-{low,medium,high}`). Because those ids collide with the Claude Code ids, Threadex stores them as `agy-claude-opus-5-5` / `agy-claude-sonnet-5-5`: the `agy-` prefix routes them to `agy acp`, and `resolveAgyModelId()` strips it before `session/set_model`. They support Low/Medium/High effort, count as separate actor tiers (`AGY Opus`, `AGY Sonnet`), and switching between the CC and AGY variants is a cross-provider switch. In the gear selector Claude Code models show `(CC)` and these show `(AGY)`.

### Actor assignment by AGY quota

`/usage` reports two shared quota groups: **Gemini Models** and **Claude and GPT models** (third-party). When an actor task is assigned from an AGY gear, Threadex reads the effective AGY account's quota (`src/server/agyQuotaRouting.ts`; snapshots older than 10 minutes re-run the zero-token `/usage`). If Gemini's remaining quota (the tighter of 5-hour and weekly) is lower than the third-party group's, the execution ladder switches from Gemini (Hydrogen → Neon → Carbon) to AGY Claude matched to the Claude Code tier list (Sonnet → Opus; AGY has no Haiku or Fable). Actors not permitted to use AGY Sonnet/Opus, unknown quota, or a failed read keep the Gemini ladder. Explicitly requested models are unaffected.

## How it works

- `src/server/promptRunner.ts` dispatches turns whose model belongs to the `agy` provider (`gemini-*` / `agy-*`) to `runAgyRunnerTurn()`.
- `src/server/agyRunner.ts` spawns `agy acp` over stdio JSON-RPC (ACP v1), passes Threadex instructions via `_meta.antigravity.systemPrompt.append`, selects the requested model + reasoning effort (`session/set_model`), maps Threadex approval policies onto ACP modes (`session/set_mode`), and forwards `session/request_permission` prompts to Threadex approvals (`/api/approvals`).
- `src/server/agyEvents.ts` translates ACP `session/update` notifications into Threadex `StreamItem`s: `agent_message_chunk` → `agent_message`, `agent_thought_chunk` → `reasoning`, `tool_call`/`tool_call_update` → `command_execution`, `file_change` (with ACP `diff` content), `web_search` or `subagent`, `plan` → `todo_list`, and `usage_update` → context usage.
- `src/server/agyOneShot.ts` runs isolated non-interactive `agy acp` sessions for Side chat (with persistent `session/resume` per speaker), Roundtable, Session summarizer and Turn griller.
- Thread IDs are stored as `agy:<session id>`, so Antigravity sessions resume via `session/resume` and never collide with Codex or Claude threads. `session_provider_thread` tracks Codex, Claude Code and Antigravity threads separately and builds cross-provider handoffs automatically when switching models in the same session.

| Threadex setting | Antigravity (`agy acp`) behaviour |
| --- | --- |
| Approval `on-request` / `untrusted` | `modeId: "default"` with `--sandbox`; tool permission prompts appear as Threadex approval cards |
| Approval `granular` | `modeId: "auto"` with `--sandbox`; Antigravity approves safe actions and asks on irreversible ones |
| Approval `never` ("Full access") | `modeId: "accept-edits"` with `--dangerously-skip-permissions` |
| Plan mode, force-plan, read-only sandbox | `modeId: "plan"` with `--sandbox`; mutating permission requests are declined |
| Approve session | Selects `allow_always` when offered and remembers the tool kind for this turn |
| Steer while running | Queued and sent as a follow-up `session/prompt` in the same warm ACP session |

## Environment variables

| Variable | Effect |
| --- | --- |
| `THREADEX_AGY_PATH` | Path to the `agy` executable (default: `/opt/homebrew/bin/agy`, `/usr/local/bin/agy`, `~/.local/bin/agy`, or `agy` on `PATH`) |

## Focused verification

```sh
node --import tsx --test src/modelCatalog.test.ts src/server/agyEvents.test.ts src/server/agyRunner.test.ts src/server/agyOneShot.test.ts src/server/globalAgentTools.test.ts
```

## Notes

- Antigravity runs use the local `agy` CLI login (`~/.gemini/antigravity-cli`); their usage is recorded in `token_usage` with `accountId: null` and never touches the Codex account pool or Claude account store.
- Concurrent native forks remain Codex-only (Antigravity workers start a fresh session seeded with prior context when not using native forks).
