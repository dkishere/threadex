# Kiro models in Threadex

Threadex can run session turns, side chats, round tables, consultations, actor rooms and background helpers (session summarizer, turn griller) on Kiro (`kiro-cli acp`) alongside Codex, Claude Code and Antigravity. Pick **Auto (Kiro)**, **Opus 5.5 (Kiro)**, **Sonnet 5.5 (Kiro)** or **Haiku 5.5 (Kiro)** in the model gear selector under the **Kiro** group. Transcripts, approvals, steering, `session-inspector` tools and global MCP servers/skills use the same runner events as the other providers.

## Setup

1. Install Kiro CLI (`kiro-cli` with `acp` support, tested with 3.10.2).
2. Add a Kiro account in **Settings › Accounts › Add account › Kiro login**:
   - **Use computer login** registers this computer's existing `kiro-cli` login (whatever `kiro-cli whoami` reports) immediately, or
   - enter an account name and choose **Sign in with device code**. Threadex creates an isolated home under `data/account-kiro-homes/<id>`, runs `kiro-cli login --use-device-flow`, and shows the verification link and code. Confirm the code in the browser; Threadex sees the CLI finish and marks the account logged in. Nothing has to be pasted back.
   Without any saved Kiro account, Kiro models use this computer's own `kiro-cli` login.
3. Restart the Threadex server if you set `THREADEX_KIRO_PATH`.

## Kiro accounts

- Each isolated account runs `kiro-cli` with `HOME` set to `data/account-kiro-homes/<id>`, so its login database, `~/.kiro` sessions and settings are separate. Isolated accounts therefore do not see the host's `~/.kiro` agents, steering or MCP config; Threadex global MCP servers and skills still apply.
- Accounts are stored in `kiro_accounts`, `workspace_kiro_account` and `session_kiro_account`, and never join the Codex load-balancing pool or the Claude/Antigravity accounts.
- Resolution order: account pinned to the session ("Use in this session") → workspace Kiro account → most recently used logged-in account → computer login. Session turns and every helper use the same order.
- Refresh runs `kiro-cli whoami -f json` (login state, provider, email) and Kiro's local `/usage` command (`kiro-cli chat --no-interactive /usage`, no model call) for the plan name, plan credits, bonus/trial grants and the billing reset date. Usage also refreshes after a finished Kiro turn (at most every 2 minutes) and every 10 minutes while Threadex is open. Each `/usage` read is recorded by Kiro as a session for the private `threadex-kiro-usage` temp directory.
- Removing an isolated account runs `kiro-cli logout` and deletes its directory. Removing the computer-login entry leaves the host login untouched. Relogin is only offered for isolated accounts; for the computer login run `kiro-cli login` yourself.

## Quota display and limits

- Settings › Accounts and the header account dropdown show remaining plan credits (or unexpired bonus credits when the plan has none) and the reset date. The header adds a **Kiro** segment once a Kiro account exists, e.g. `Kiro 87%`.
- Kiro meters credits per billing period rather than in 5-hour or weekly windows, and has a single credit pool for every model, so there is no in-provider quota switch like AGY's Gemini/third-party routing.
- When a run hits a usage limit, the turn waits. It retries at the reset time the error reports; if the error has none and `/usage` shows every credit grant used up, it waits for the billing-period reset; otherwise it uses the standard retry backoff. Selecting another Kiro account, or a successful refresh, releases the wait.

## Actor routing

Kiro Haiku, Sonnet and Opus are workload tiers light, medium and Sol/Opus (Kiro has no Astra/Fable-class model). Actor tasks assigned from a Kiro gear stay on the Kiro ladder (Haiku → Sonnet → Opus), capped at the gear's tier; a Kiro Auto gear allows the whole ladder. Actor permissions have separate `Kiro Haiku`, `Kiro Sonnet` and `Kiro Opus` buckets. Like Antigravity, Kiro sessions cannot host Threadex native actor sub-agents, so splits and handoffs from a Kiro host use separate sessions.

## How it works

- `src/server/promptRunner.ts` dispatches turns whose model starts with `kiro-` to `runAcpRunnerTurn("kiro")`.
- `src/server/kiroRunner.ts` describes Kiro as an `AcpAgentProfile` for the ACP turn loop shared with Antigravity (`runAcpTurn` in `agyRunner.ts`):
  - spawns `kiro-cli acp`, strips the `kiro-` prefix (`kiro-claude-opus-5.5` → `claude-opus-5.5`, `kiro-auto` → `auto`) and selects it with `session/set_config_option` (`model`, then `effortLevel`) on the default v3 engine, or `session/set_model` on the v2 engine;
  - prepends Threadex instructions to the first message of a new session, because Kiro has no ACP system prompt channel; they include `KIRO_PROGRESS_INSTRUCTIONS`, the Claude Code style progress guidance (one intent sentence per group of related tool calls) that feeds the commentary summarizer; resumed turns repeat only that progress guidance as a short `Reminder for this turn`;
  - resumes with `session/load` and drops the history it replays;
  - leaves Kiro's own mode alone and answers every `session/request_permission` from the Threadex approval policy (Full access approves all; read-only declines mutating tools).
- `src/server/kiroOneShot.ts` runs helpers (side chat with a persistent session per speaker, round tables, consultations, actor rooms, summaries, turn grilling). It starts `kiro-cli acp --trust-tools=` so the user's own Kiro trust settings cannot let a helper change the host: every mutating tool asks, and Threadex allows only scratch-directory writes and approved inspector, Browser Bridge and GitHub read commands. Kiro reads files without asking. That flag selects Kiro's v2 engine for helpers.
- `src/server/kiroEvents.ts` fills Kiro-specific gaps before the shared ACP mapper: tool names from `_meta.kiro.toolName`, command output sent before the `completed` update, `rawOutput.items` exit status, and the missing `kind` on permission requests.
- Thread IDs are stored as `kiro:<session id>`; `session_provider_thread` tracks Kiro threads separately and builds cross-provider handoffs when switching models in a session.
- Kiro reports credits, not tokens, so Kiro runs record zero token usage.

## Not supported yet

- Concurrent native forks are Codex-only; Kiro workers start a fresh session seeded with prior context.
- Effort (Low to Max) applies on Kiro's v3 engine for models that support it; Auto and the v2 engine (helpers) ignore it.
- Identity Center (`--license pro`) login from Settings; run `HOME=<account dir> kiro-cli login --license pro …` manually and press Refresh.

## Environment variables

| Variable | Effect |
| --- | --- |
| `THREADEX_KIRO_PATH` | Path to the `kiro-cli` executable (default: `~/.local/bin/kiro-cli`, `/opt/homebrew/bin/kiro-cli`, `/usr/local/bin/kiro-cli`, or `kiro-cli` on `PATH`) |

## Focused verification

```sh
node --import tsx --test src/server/kiroRunner.test.ts src/server/kiroOneShot.test.ts src/server/kiroAccounts.test.ts src/server/kiroAccountRoutes.test.ts src/server/domainActorModelSelection.test.ts src/client/KiroAccountsSection.test.tsx src/server/agyRunner.test.ts
```
