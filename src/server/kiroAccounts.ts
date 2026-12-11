import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { KiroQuotaSnapshot } from "./kiroAccountStore";
import { kiroEnvironment, kiroExecutable } from "./kiroRunner";

/**
 * Kiro account operations: device-flow login (`kiro-cli login --use-device-flow`), status probe
 * (`kiro-cli whoami -f json`), credit usage (`/usage`) and logout (`kiro-cli logout`).
 *
 * When `configDir` is non-empty, `HOME` points at it so each account keeps an isolated Kiro
 * login under `data/account-kiro-homes/<id>`. An empty `configDir` uses the computer's login.
 */

const LOGIN_TTL_MS = 15 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 20_000;
const USAGE_TIMEOUT_MS = 45_000;

export type KiroAuthStatus = {
  loggedIn: boolean;
  authMethod: string | null;
  email: string | null;
  error: string | null;
};

export type KiroLogin = {
  id: string;
  accountId: string;
  configDir: string;
  child: ChildProcessWithoutNullStreams;
  output: string;
  loginUrl: string | null;
  userCode: string | null;
  exited: boolean;
  exitCode: number | null;
  startedAt: number;
};

const pendingLogins = new Map<string, KiroLogin>();

export function kiroAccountEnv(configDir: string | null | undefined, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...kiroEnvironment(base, {}, configDir), BROWSER: "false" };
}

export function manualKiroLoginCommand(configDir: string) {
  const cli = kiroExecutable();
  if (!configDir.trim()) return `${cli} login --use-device-flow`;
  return `HOME=${shellQuote(configDir)} ${cli} login --use-device-flow`;
}

/** Reads the device verification URL and user code `kiro-cli login --use-device-flow` prints. */
export function parseKiroLoginOutput(output: string): { loginUrl: string | null; userCode: string | null } {
  const text = stripAnsi(output);
  const url = text.match(/https:\/\/[^\s"'<>]+/)?.[0]?.replace(/[).,]+$/, "") ?? null;
  const userCode = text.match(/\bCode:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/)?.[1] ?? null;
  return { loginUrl: url, userCode };
}

export function startKiroLogin(accountId: string, configDir: string): KiroLogin {
  cleanupKiroLogins();
  for (const login of pendingLogins.values()) {
    if (login.accountId === accountId && !login.exited) return login;
  }
  if (configDir.trim()) mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const env = kiroAccountEnv(configDir);
  const child = spawn(kiroExecutable(env), ["login", "--use-device-flow"], {
    env,
    stdio: ["pipe", "pipe", "pipe"]
  });
  const login: KiroLogin = {
    id: randomUUID(),
    accountId,
    configDir,
    child,
    output: "",
    loginUrl: null,
    userCode: null,
    exited: false,
    exitCode: null,
    startedAt: Date.now()
  };
  const onData = (chunk: Buffer | string) => {
    login.output = `${login.output}${String(chunk)}`.slice(-8000);
    const parsed = parseKiroLoginOutput(login.output);
    login.loginUrl ??= parsed.loginUrl;
    login.userCode ??= parsed.userCode;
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

export function getKiroLogin(loginId: string) {
  cleanupKiroLogins();
  return pendingLogins.get(loginId) ?? null;
}

export function finishKiroLogin(loginId: string) {
  const login = pendingLogins.get(loginId);
  if (!login) return;
  pendingLogins.delete(loginId);
  if (!login.exited) login.child.kill("SIGTERM");
}

/** Last lines of login output without the spinner frames. */
export function kiroLoginOutputTail(login: KiroLogin) {
  return stripAnsi(login.output)
    .split(/\r|\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line && !/Logging in/.test(line))
    .slice(-6)
    .join("\n");
}

function cleanupKiroLogins() {
  const now = Date.now();
  for (const [id, login] of pendingLogins) {
    if (now - login.startedAt > LOGIN_TTL_MS) finishKiroLogin(id);
  }
}

/** Parses `kiro-cli whoami -f json`; anything else (e.g. "Not logged in") counts as logged out. */
export function parseKiroWhoami(stdout: string): KiroAuthStatus {
  const text = stripAnsi(stdout).trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      const email = typeof parsed.email === "string" && parsed.email ? parsed.email : null;
      const provider = typeof parsed.provider === "string" && parsed.provider ? parsed.provider : null;
      const accountType = typeof parsed.accountType === "string" && parsed.accountType ? parsed.accountType : null;
      return { loggedIn: true, authMethod: provider ?? accountType, email, error: null };
    } catch {
      // Fall through to the logged-out result.
    }
  }
  return {
    loggedIn: false,
    authMethod: null,
    email: null,
    error: /not logged in/i.test(text) || !text ? "Not logged in." : text.slice(0, 300)
  };
}

export async function readKiroAuthStatus(configDir: string): Promise<KiroAuthStatus> {
  if (configDir.trim()) mkdirSync(configDir, { recursive: true, mode: 0o700 });
  try {
    const { stdout } = await runKiroCommand(configDir, ["whoami", "-f", "json"]);
    return parseKiroWhoami(stdout);
  } catch (error) {
    return { loggedIn: false, authMethod: null, email: null, error: errorMessage(error).slice(0, 300) };
  }
}

/** Logs out an isolated Kiro account. The computer's own login is never touched. */
export async function logoutKiro(configDir: string): Promise<void> {
  if (!configDir.trim()) return;
  await runKiroCommand(configDir, ["logout"]);
}

/**
 * Runs Kiro's local `/usage` command (`kiro-cli chat --no-interactive /usage`), which reads the
 * credit balance without a model call, and parses its text report. It runs in a private
 * scratch directory because Kiro records each run as a session for its working directory.
 */
export async function fetchKiroUsage(configDir: string): Promise<KiroQuotaSnapshot> {
  if (configDir.trim()) mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const workdir = resolve(tmpdir(), "threadex-kiro-usage");
  mkdirSync(workdir, { recursive: true });
  const { stdout, code } = await runKiroCommand(configDir, ["chat", "--no-interactive", "/usage"], { cwd: workdir, timeoutMs: USAGE_TIMEOUT_MS });
  const snapshot = parseKiroUsageOutput(stdout);
  if (!snapshot.credits && !snapshot.bonuses?.length) {
    const detail = stripAnsi(stdout).trim().split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 300);
    throw new Error(/not logged in|log ?in/i.test(detail) ? "Not logged in." : detail || `kiro-cli /usage exited with ${code ?? "unknown"}.`);
  }
  return snapshot;
}

/**
 * Parses Kiro's `/usage` report, for example:
 * `Estimated Usage | resets on 2027-01-01 | KIRO PRO`,
 * `Credits (73.58 of 984 covered in plan), 7.5%` and
 * `Trial credits: 0.00/500 credits used, expires in 354 days`.
 */
export function parseKiroUsageOutput(stdout: string, now = Date.now()): KiroQuotaSnapshot {
  const text = stripAnsi(stdout).replace(/\r/g, "");
  const snapshot: KiroQuotaSnapshot = { source: "usage" };
  const header = /Estimated Usage\s*\|\s*resets on\s+(\d{4}-\d{2}-\d{2})\s*(?:\|\s*([^\n]+))?/i.exec(text);
  if (header) {
    const resetsAt = Date.parse(`${header[1]}T00:00:00Z`);
    if (Number.isFinite(resetsAt)) snapshot.resetsAt = resetsAt;
    const planName = header[2]?.trim();
    if (planName) snapshot.planName = planName;
  }
  const credits = /^Credits\s*\(\s*([\d.,]+)\s+of\s+([\d.,]+)[^)]*\)\s*,?\s*([\d.]+)%/im.exec(text);
  if (credits) {
    const used = readAmount(credits[1]);
    const limit = readAmount(credits[2]);
    const percent = Number(credits[3]);
    if (used !== null && limit !== null) {
      snapshot.credits = { used, limit, usedPercent: Number.isFinite(percent) ? percent : limit > 0 ? Math.round((used / limit) * 1000) / 10 : null };
    }
  }
  const bonuses: NonNullable<KiroQuotaSnapshot["bonuses"]> = [];
  for (const match of text.matchAll(/^\s*([^\n]+?credits):\s*([\d.,]+)\s*\/\s*([\d.,]+)\s+credits used(?:,\s*expires in\s+(\d+)\s+days?)?/gim)) {
    const used = readAmount(match[2]);
    const limit = readAmount(match[3]);
    if (used === null || limit === null) continue;
    bonuses.push({
      name: match[1].trim(),
      used,
      limit,
      expiresAt: match[4] ? now + Number(match[4]) * 24 * 60 * 60 * 1000 : null
    });
  }
  if (bonuses.length) snapshot.bonuses = bonuses;
  const reportText = text.trim().slice(0, 2000);
  if (reportText) snapshot.reportText = reportText;
  return snapshot;
}

function readAmount(value: string) {
  const amount = Number(value.replace(/,/g, ""));
  return Number.isFinite(amount) ? amount : null;
}

function runKiroCommand(configDir: string, args: string[], options: { cwd?: string; timeoutMs?: number } = {}): Promise<{ stdout: string; code: number | null }> {
  const env = kiroAccountEnv(configDir);
  const cli = kiroExecutable(env);
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(cli, args, { env, stdio: ["ignore", "pipe", "pipe"], ...(options.cwd ? { cwd: options.cwd } : {}) });
    let out = "";
    let settled = false;
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(new Error(`kiro-cli ${args[0]} timed out.`));
    }, options.timeoutMs ?? COMMAND_TIMEOUT_MS);
    timer.unref();
    function finish(error: Error | null, code: number | null = null) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) rejectRun(error);
      else resolveRun({ stdout: out, code });
    }
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    child.stderr.on("data", (chunk) => { out += String(chunk); });
    child.on("error", (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      finish(new Error(code === "ENOENT"
        ? `Kiro CLI ("${cli}") was not found. Install Kiro CLI or set THREADEX_KIRO_PATH.`
        : `Cannot run ${cli}: ${error.message}`));
    });
    child.on("exit", (code) => finish(null, code));
  });
}

function stripAnsi(value: string) {
  // eslint-disable-next-line no-control-regex
  return value.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g, "");
}

function shellQuote(value: string) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
