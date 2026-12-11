import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { AgyQuotaSnapshot, AgyQuotaWindow } from "./agyAccountStore";
import { agyEnvironment, agyExecutable, spawnAgyAcpTransport } from "./agyRunner";

/**
 * Antigravity (`agy`) account operations: per-account Google OAuth login
 * (`agy acp --login`), status/tier probe via ACP `session/new`, Google model
 * quota fetch (`agy -p "/usage" --output-format json`), and logout.
 *
 * When `configDir` is non-empty, `HOME` is pointed at `configDir` so each
 * account keeps an isolated Antigravity credential store under
 * `data/account-agy-homes/<id>`. An empty `configDir` uses the host login.
 */

const LOGIN_TTL_MS = 15 * 60 * 1000;
const STATUS_TIMEOUT_MS = 25_000;
const USAGE_TIMEOUT_MS = 30_000;

export type AgyAuthStatus = {
  loggedIn: boolean;
  authMethod: string | null;
  email: string | null;
  subscriptionType: string | null;
  error: string | null;
};

export type AgyLogin = {
  id: string;
  accountId: string;
  configDir: string;
  child: ChildProcessWithoutNullStreams;
  output: string;
  loginUrl: string | null;
  exited: boolean;
  exitCode: number | null;
  startedAt: number;
};

const pendingLogins = new Map<string, AgyLogin>();

export function agyAccountEnv(configDir: string | null | undefined, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return agyEnvironment(base, {}, configDir);
}

export function manualAgyLoginCommand(configDir: string, platform: NodeJS.Platform = process.platform) {
  const cli = agyExecutable();
  if (!configDir.trim()) return `${cli} acp --login`;
  const sshPrefix = platform === "darwin" ? "SSH_CONNECTION='127.0.0.1 0 127.0.0.1 22' " : "";
  return `${sshPrefix}HOME=${shellQuote(configDir)} ${cli} acp --login`;
}

export function extractAgyLoginUrl(output: string) {
  const match = stripAnsi(output).match(/https:\/\/accounts\.google\.com\/[^\s"'<>]+|https:\/\/[^\s"'<>]+/);
  return match ? match[0].replace(/[).,]+$/, "") : null;
}

export function startAgyLogin(accountId: string, configDir: string): AgyLogin {
  cleanupAgyLogins();
  for (const login of pendingLogins.values()) {
    if (login.accountId === accountId && !login.exited) return login;
  }
  if (configDir.trim()) mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const env = { ...agyAccountEnv(configDir), BROWSER: "false" };
  const child = spawn(agyExecutable(env), ["acp", "--login"], {
    env,
    stdio: ["pipe", "pipe", "pipe"]
  });
  const login: AgyLogin = {
    id: randomUUID(),
    accountId,
    configDir,
    child,
    output: "",
    loginUrl: null,
    exited: false,
    exitCode: null,
    startedAt: Date.now()
  };
  const onData = (chunk: Buffer | string) => {
    login.output = `${login.output}${String(chunk)}`.slice(-8000);
    login.loginUrl ??= extractAgyLoginUrl(login.output);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("error", (error) => {
    login.output = `${login.output}\n${error.message}`.slice(-8000);
    login.exited = true;
  });
  child.on("exit", (code) => {
    login.exited = true;
    login.exitCode = code;
  });
  pendingLogins.set(login.id, login);
  return login;
}

export function getAgyLogin(loginId: string) {
  cleanupAgyLogins();
  return pendingLogins.get(loginId) ?? null;
}

export function sendAgyLoginCode(loginId: string, code: string) {
  const login = getAgyLogin(loginId);
  if (!login || login.exited) throw new Error("Login session not found or already finished.");
  login.child.stdin.write(`${code.trim()}\n`);
}

export function finishAgyLogin(loginId: string) {
  const login = pendingLogins.get(loginId);
  if (!login) return;
  pendingLogins.delete(loginId);
  if (!login.exited) login.child.kill("SIGTERM");
}

export function agyLoginOutputTail(login: AgyLogin) {
  return stripAnsi(login.output).split("\n").map((line) => line.trimEnd()).filter(Boolean).slice(-6).join("\n");
}

function cleanupAgyLogins() {
  const now = Date.now();
  for (const [id, login] of pendingLogins) {
    if (now - login.startedAt > LOGIN_TTL_MS) finishAgyLogin(id);
  }
}

/**
 * Probes `agy acp` with `initialize` + `session/new` to verify authentication
 * and read the active subscription tier (`_meta.antigravity.tier.name`).
 */
export async function readAgyAuthStatus(configDir: string): Promise<AgyAuthStatus> {
  if (configDir.trim()) mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const workdir = resolve(tmpdir(), "threadex-agy-status");
  mkdirSync(workdir, { recursive: true });
  const env = agyAccountEnv(configDir);
  const client = spawnAgyAcpTransport({
    cwd: workdir,
    args: ["acp"],
    env,
    onUpdate: () => undefined,
    onPermissionRequest: async () => ({ outcome: "cancelled" }),
    onStderr: () => undefined
  });
  const timer = setTimeout(() => { void client.close(); }, STATUS_TIMEOUT_MS);
  timer.unref();
  try {
    await client.request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "threadex-status", version: "0.1.0" },
      clientCapabilities: {}
    });
    const session = await client.request("session/new", { cwd: workdir, mcpServers: [] });
    const meta = (session._meta as { antigravity?: { tier?: { name?: string }; email?: string } } | undefined)?.antigravity;
    return {
      loggedIn: true,
      authMethod: "oauth-personal",
      email: typeof meta?.email === "string" && meta.email ? meta.email : null,
      subscriptionType: typeof meta?.tier?.name === "string" && meta.tier.name ? meta.tier.name : null,
      error: null
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const notLoggedIn = /authentication required|unauthenticated|not logged in|-32000/i.test(message);
    return {
      loggedIn: false,
      authMethod: null,
      email: null,
      subscriptionType: null,
      error: notLoggedIn ? "Not logged in." : message.slice(0, 300)
    };
  } finally {
    clearTimeout(timer);
    await client.close();
  }
}

/** Best-effort ACP logout for an isolated Antigravity account. */
export async function logoutAgy(configDir: string): Promise<void> {
  if (!configDir.trim()) return;
  const workdir = resolve(tmpdir(), "threadex-agy-status");
  mkdirSync(workdir, { recursive: true });
  const client = spawnAgyAcpTransport({
    cwd: workdir,
    args: ["acp"],
    env: agyAccountEnv(configDir),
    onUpdate: () => undefined,
    onPermissionRequest: async () => ({ outcome: "cancelled" }),
    onStderr: () => undefined
  });
  const timer = setTimeout(() => { void client.close(); }, 10_000);
  timer.unref();
  try {
    await client.request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "threadex-logout", version: "0.1.0" },
      clientCapabilities: {}
    });
    await client.request("logout", {}).catch(() => undefined);
  } finally {
    clearTimeout(timer);
    await client.close();
  }
}

/**
 * Runs `agy -p "/usage" --output-format json` (a local slash command that uses
 * zero model tokens) and extracts the Google / Gemini model quota windows.
 */
export async function fetchAgyUsage(configDir: string): Promise<AgyQuotaSnapshot> {
  if (configDir.trim()) mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const workdir = resolve(tmpdir(), "threadex-agy-status");
  mkdirSync(workdir, { recursive: true });
  const env = { ...agyAccountEnv(configDir), BROWSER: "false" };
  const cli = agyExecutable(env);

  const stdout = await new Promise<string>((resolveRun, rejectRun) => {
    const child = spawn(cli, ["-p", "/usage", "--output-format", "json"], {
      cwd: workdir,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "";
    let err = "";
    let settled = false;
    const finish = (error: Error | null, value = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) rejectRun(error);
      else resolveRun(value);
    };
    const checkUnauthenticated = (chunk: string) => {
      if (/authentication required|please visit the url to log in|not logged in/i.test(chunk)) {
        child.kill("SIGTERM");
        finish(new Error("Not logged in."));
      }
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(new Error("agy /usage timed out."));
    }, USAGE_TIMEOUT_MS);
    timer.unref();
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      out += text;
      checkUnauthenticated(text);
    });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      err += text;
      checkUnauthenticated(text);
    });
    child.on("error", (error) => {
      finish(new Error(`Cannot run ${cli}: ${error.message}`));
    });
    child.on("exit", (code) => {
      if (settled) return;
      if (code !== 0) {
        const detail = stripAnsi(err || out).trim().slice(0, 300);
        finish(new Error(detail || `agy /usage exited with ${code ?? "unknown"}.`));
        return;
      }
      finish(null, out);
    });
  });

  return parseAgyUsageOutput(stdout);
}

/**
 * Parses `agy -p "/usage" --output-format json` output and extracts Google
 * (Gemini Models) 5-hour and weekly quota windows plus the third-party
 * ("Claude and GPT models") windows under `thirdParty`; the separate Argon bucket is ignored.
 */
export function parseAgyUsageOutput(stdout: string): AgyQuotaSnapshot {
  const payload = parseJsonPayload(stdout);
  const reportText = typeof payload?.response === "string" && payload.response.trim()
    ? payload.response.trim().slice(0, 2000)
    : undefined;

  const command = toRecord(payload?.command);
  const data = toRecord(command?.data);
  const groups = Array.isArray(data?.groups) ? data.groups.map(toRecord).filter((g): g is Record<string, unknown> => g !== null) : [];

  const windows = groupQuotaWindows(selectPrimaryGoogleModelGroup(groups));
  const thirdPartyGroup = groups.find((group) => typeof group.name === "string" && /claude|gpt/i.test(group.name))
    ?? groups.find((group) => Array.isArray(group.buckets) && group.buckets.some((bucket) => /^3p-/i.test(String(toRecord(bucket)?.id ?? ""))))
    ?? null;
  let thirdParty = groupQuotaWindows(thirdPartyGroup);

  if (!windows.fiveHour && !windows.weekly && reportText) {
    Object.assign(windows, parseAgyUsageResponseText(reportText, isGoogleModelGroupName));
  }
  if (!thirdParty.fiveHour && !thirdParty.weekly && reportText) {
    thirdParty = parseAgyUsageResponseText(reportText, (name) => /claude|gpt/i.test(name));
  }

  return {
    ...windows,
    ...(thirdParty.fiveHour || thirdParty.weekly ? { thirdParty } : {}),
    ...(reportText ? { reportText } : {}),
    source: "usage"
  };
}

type QuotaWindows = Pick<AgyQuotaSnapshot, "fiveHour" | "weekly">;

function groupQuotaWindows(group: Record<string, unknown> | null): QuotaWindows {
  const windows: QuotaWindows = {};
  if (!group || !Array.isArray(group.buckets)) return windows;
  for (const rawBucket of group.buckets) {
    const bucket = toRecord(rawBucket);
    if (!bucket) continue;
    const windowKind = classifyBucketWindow(bucket);
    const window = bucketToQuotaWindow(bucket);
    if (!window) continue;
    if (windowKind === "fiveHour" && !windows.fiveHour) windows.fiveHour = window;
    else if (windowKind === "weekly" && !windows.weekly) windows.weekly = window;
  }
  return windows;
}

function isGoogleModelGroupName(name: string) {
  return /(gemini|google)/i.test(name) && !/argon|claude|gpt/i.test(name);
}

function selectPrimaryGoogleModelGroup(groups: Record<string, unknown>[]): Record<string, unknown> | null {
  const exactGemini = groups.find((group) => typeof group.name === "string" && /^gemini\s+models$/i.test(group.name.trim()));
  if (exactGemini) return exactGemini;

  const googleNonArgon = groups.find((group) => {
    const name = typeof group.name === "string" ? group.name.trim() : "";
    if (!/(gemini|google)/i.test(name) || /argon|claude|gpt/i.test(name)) return false;
    return Array.isArray(group.buckets) && group.buckets.length > 0;
  });
  if (googleNonArgon) return googleNonArgon;

  return groups.find((group) => {
    const buckets = Array.isArray(group.buckets) ? group.buckets.map(toRecord) : [];
    return buckets.some((bucket) => typeof bucket?.id === "string" && /^gemini-(5h|weekly)$/i.test(bucket.id));
  }) ?? null;
}

function classifyBucketWindow(bucket: Record<string, unknown>): "fiveHour" | "weekly" | null {
  const windowField = typeof bucket.window === "string" ? bucket.window.trim().toLowerCase() : "";
  const id = typeof bucket.id === "string" ? bucket.id.trim().toLowerCase() : "";
  const name = typeof bucket.name === "string" ? bucket.name.trim().toLowerCase() : "";

  if (windowField === "5h" || windowField === "five_hour" || /5h|five.?hour/.test(id) || /five\s+hour|5-?hour|5h/.test(name)) {
    return "fiveHour";
  }
  if (windowField === "weekly" || windowField === "7d" || /weekly|7d/.test(id) || /weekly|7-?day/.test(name)) {
    return "weekly";
  }
  return null;
}

function bucketToQuotaWindow(bucket: Record<string, unknown>): AgyQuotaWindow | null {
  const remainingFraction = typeof bucket.remaining_fraction === "number" && Number.isFinite(bucket.remaining_fraction)
    ? Math.max(0, Math.min(1, bucket.remaining_fraction))
    : null;
  const usedPercent = remainingFraction === null
    ? null
    : Math.round((1 - remainingFraction) * 1000) / 10;
  const resetsAt = parseEpochMs(bucket.reset_time ?? bucket.resets_at ?? bucket.resetsAt);
  if (usedPercent === null && resetsAt === null) return null;
  return { usedPercent, resetsAt };
}

/**
 * Fallback parser for tab-separated lines in `response`:
 * `Gemini Models\tFive Hour Limit Remaining\t51%\t2026-11-21T14:35:38Z`
 */
function parseAgyUsageResponseText(text: string, matchesGroup: (groupName: string) => boolean): QuotaWindows {
  const result: QuotaWindows = {};
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split("\t").map((part) => part.trim());
    if (parts.length < 3) continue;
    const [groupName, bucketName, percentRaw, resetRaw] = parts;
    if (!matchesGroup(groupName)) continue;
    const pctMatch = /^(\d+(?:\.\d+)?)%$/.exec(percentRaw);
    const remainingPercent = pctMatch ? Math.max(0, Math.min(100, Number(pctMatch[1]))) : null;
    const usedPercent = remainingPercent === null ? null : Math.round((100 - remainingPercent) * 10) / 10;
    const resetsAt = parseEpochMs(resetRaw);
    if (usedPercent === null && resetsAt === null) continue;
    if (/five\s+hour|5-?hour|5h/i.test(bucketName) && !result.fiveHour) {
      result.fiveHour = { usedPercent, resetsAt };
    } else if (/weekly|7-?day/i.test(bucketName) && !result.weekly) {
      result.weekly = { usedPercent, resetsAt };
    }
  }
  return result;
}

function parseJsonPayload(stdout: string): Record<string, unknown> | null {
  const cleaned = stripAnsi(stdout).trim();
  if (!cleaned) return null;
  try {
    return toRecord(JSON.parse(cleaned));
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return toRecord(JSON.parse(cleaned.slice(start, end + 1)));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseEpochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stripAnsi(value: string) {
  // eslint-disable-next-line no-control-regex
  return value.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g, "");
}

function shellQuote(value: string) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
