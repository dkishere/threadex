import type { SessionDbConnection } from "./sessionDb";

/**
 * Antigravity (`agy`) accounts live in their own tables so Codex and Claude
 * account pools never see them. Each isolated account owns a `configDir` used as
 * its HOME (empty string means the machine's default Antigravity login).
 */

export type AgyAccountRecord = {
  id: string;
  name: string;
  configDir: string;
  email: string | null;
  subscriptionType: string | null;
  authMethod: string | null;
  loggedIn: boolean;
  quotaSnapshot: AgyQuotaSnapshot | null;
  quotaUpdatedAt: string | null;
  quotaError: string | null;
  created: string;
  updated: string;
  lastUsed: string | null;
};

export type AgyQuotaWindow = {
  /** 0-100 when known. */
  usedPercent: number | null;
  /** Epoch milliseconds. */
  resetsAt: number | null;
};

export type AgyQuotaSnapshot = {
  /** Gemini Models group (Neon, Hydrogen, Orchestrator, Flash). */
  fiveHour?: AgyQuotaWindow;
  weekly?: AgyQuotaWindow;
  /** "Claude and GPT models" group (third-party Opus/Sonnet 5.5, GPT-OSS). */
  thirdParty?: { fiveHour?: AgyQuotaWindow; weekly?: AgyQuotaWindow };
  /** Latest limit state ("allowed", "rejected"). */
  status?: string;
  /** Epoch milliseconds when the currently limiting window resets. */
  limitResetsAt?: number | null;
  /** Plain /usage report text, kept for diagnostics/tooltips. */
  reportText?: string;
  source?: "usage" | "run";
};

export type AgyAccountStatusUpdate = {
  loggedIn: boolean;
  email?: string | null;
  subscriptionType?: string | null;
  authMethod?: string | null;
  quotaError?: string | null;
};

const ACCOUNT_COLUMNS = `
  id, name, config_dir, email, subscription_type, auth_method, logged_in,
  CAST(quota_snapshot AS VARCHAR) AS quota_snapshot,
  CAST(quota_updated_at AS VARCHAR) AS quota_updated_at,
  quota_error,
  CAST(created AS VARCHAR) AS created,
  CAST(updated AS VARCHAR) AS updated,
  CAST(last_used AS VARCHAR) AS last_used
`;

export async function ensureAgyAccountSchema(connection: SessionDbConnection) {
  await connection.run(`
    CREATE TABLE IF NOT EXISTS agy_accounts (
      id VARCHAR PRIMARY KEY,
      name VARCHAR NOT NULL,
      config_dir VARCHAR NOT NULL,
      email VARCHAR,
      subscription_type VARCHAR,
      auth_method VARCHAR,
      logged_in BOOLEAN NOT NULL DEFAULT FALSE,
      quota_snapshot JSON,
      quota_updated_at TIMESTAMPTZ,
      quota_error VARCHAR,
      created TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_used TIMESTAMPTZ
    )
  `);
  await connection.run("ALTER TABLE agy_accounts ADD COLUMN IF NOT EXISTS quota_snapshot JSON");
  await connection.run("ALTER TABLE agy_accounts ADD COLUMN IF NOT EXISTS quota_updated_at TIMESTAMPTZ");
  await connection.run(`
    CREATE TABLE IF NOT EXISTS workspace_agy_account (
      workspace_id VARCHAR PRIMARY KEY,
      account_id VARCHAR,
      updated TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await connection.run(`
    CREATE TABLE IF NOT EXISTS session_agy_account (
      session_id VARCHAR PRIMARY KEY,
      account_id VARCHAR NOT NULL,
      updated TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

export async function listAgyAccounts(connection: SessionDbConnection): Promise<AgyAccountRecord[]> {
  const result = await connection.run(`SELECT ${ACCOUNT_COLUMNS} FROM agy_accounts ORDER BY lower(name), id`);
  return (await result.getRowObjectsJS()).map(toAgyAccountRecord);
}

export async function getAgyAccount(connection: SessionDbConnection, id: string): Promise<AgyAccountRecord | null> {
  const result = await connection.run(`SELECT ${ACCOUNT_COLUMNS} FROM agy_accounts WHERE id = $id`, { id });
  const row = (await result.getRowObjectsJS())[0];
  return row ? toAgyAccountRecord(row) : null;
}

export async function createAgyAccount(
  connection: SessionDbConnection,
  input: { id: string; name: string; configDir: string }
): Promise<AgyAccountRecord> {
  await connection.run(
    `INSERT INTO agy_accounts (id, name, config_dir, created, updated)
     VALUES ($id, $name, $configDir, now(), now())`,
    input
  );
  const account = await getAgyAccount(connection, input.id);
  if (!account) throw new Error(`Failed to create Antigravity account ${input.id}.`);
  return account;
}

export async function renameAgyAccount(connection: SessionDbConnection, id: string, name: string) {
  await connection.run("UPDATE agy_accounts SET name = $name, updated = now() WHERE id = $id", { id, name });
  return getAgyAccount(connection, id);
}

export async function updateAgyAccountStatus(
  connection: SessionDbConnection,
  id: string,
  update: AgyAccountStatusUpdate
) {
  await connection.run(
    `UPDATE agy_accounts SET
       logged_in = $loggedIn,
       email = COALESCE($email, email),
       subscription_type = COALESCE($subscriptionType, subscription_type),
       auth_method = COALESCE($authMethod, auth_method),
       quota_error = $quotaError,
       updated = now()
     WHERE id = $id`,
    {
      id,
      loggedIn: update.loggedIn,
      email: update.email ?? null,
      subscriptionType: update.subscriptionType ?? null,
      authMethod: update.authMethod ?? null,
      quotaError: update.quotaError ?? null
    }
  );
  return getAgyAccount(connection, id);
}

export async function touchAgyAccount(connection: SessionDbConnection, id: string) {
  await connection.run("UPDATE agy_accounts SET last_used = now() WHERE id = $id", { id });
}

/** Merges a partial quota snapshot so run-time limit events keep the last /usage windows. */
export async function mergeAgyAccountQuota(
  connection: SessionDbConnection,
  id: string,
  patch: AgyQuotaSnapshot,
  quotaError: string | null = null
) {
  const current = await getAgyAccount(connection, id);
  if (!current) return null;
  const merged = mergeAgyQuotaSnapshot(current.quotaSnapshot, patch);
  await connection.run(
    `UPDATE agy_accounts SET quota_snapshot = $quota::JSON, quota_updated_at = now(), quota_error = $quotaError, updated = now()
     WHERE id = $id`,
    { id, quota: JSON.stringify(merged), quotaError }
  );
  return getAgyAccount(connection, id);
}

export function mergeAgyQuotaSnapshot(current: AgyQuotaSnapshot | null, patch: AgyQuotaSnapshot): AgyQuotaSnapshot {
  const merged: AgyQuotaSnapshot = { ...(current ?? {}), ...stripUndefined(patch) };
  // A /usage response supersedes the Google windows. Partial run updates retain them.
  if (patch.source === "usage") {
    if (!patch.fiveHour) delete merged.fiveHour;
    if (!patch.weekly) delete merged.weekly;
  }
  return merged;
}

/** Which AGY quota group actor assignment should spend. */
export type AgyQuotaGroup = "gemini" | "thirdParty";

/** Remaining percent of the tighter window, or null when neither window reports usage. */
function agyRemainingPercent(windows: { fiveHour?: AgyQuotaWindow; weekly?: AgyQuotaWindow } | undefined): number | null {
  const remaining = [windows?.fiveHour, windows?.weekly]
    .flatMap(window => window && window.usedPercent !== null ? [100 - window.usedPercent] : []);
  return remaining.length ? Math.min(...remaining) : null;
}

/** Third-party (Claude) models when the Gemini group has less remaining quota; Gemini otherwise or when unknown. */
export function preferredAgyQuotaGroup(snapshot: AgyQuotaSnapshot | null | undefined): AgyQuotaGroup {
  const gemini = agyRemainingPercent(snapshot ?? undefined);
  const thirdParty = agyRemainingPercent(snapshot?.thirdParty);
  return gemini !== null && thirdParty !== null && gemini < thirdParty ? "thirdParty" : "gemini";
}

export async function deleteAgyAccount(connection: SessionDbConnection, id: string) {
  await connection.run("DELETE FROM session_agy_account WHERE account_id = $id", { id });
  await connection.run("UPDATE workspace_agy_account SET account_id = NULL, updated = now() WHERE account_id = $id", { id });
  const result = await connection.run("DELETE FROM agy_accounts WHERE id = $id", { id });
  return result.rowCount > 0;
}

export async function getWorkspaceAgyAccountId(connection: SessionDbConnection, workspaceId: string) {
  const result = await connection.run("SELECT account_id FROM workspace_agy_account WHERE workspace_id = $workspaceId", { workspaceId });
  const value = (await result.getRowObjectsJS())[0]?.account_id;
  return typeof value === "string" && value ? value : null;
}

export async function setWorkspaceAgyAccount(connection: SessionDbConnection, workspaceId: string, accountId: string | null) {
  await connection.run(
    `INSERT INTO workspace_agy_account (workspace_id, account_id, updated)
     VALUES ($workspaceId, $accountId, now())
     ON CONFLICT (workspace_id) DO UPDATE SET account_id = excluded.account_id, updated = now()`,
    { workspaceId, accountId }
  );
}

export async function getSessionAgyAccountId(connection: SessionDbConnection, sessionId: string) {
  const result = await connection.run("SELECT account_id FROM session_agy_account WHERE session_id = $sessionId", { sessionId });
  const value = (await result.getRowObjectsJS())[0]?.account_id;
  return typeof value === "string" && value ? value : null;
}

export async function setSessionAgyAccount(connection: SessionDbConnection, sessionId: string, accountId: string | null) {
  if (!accountId) {
    await connection.run("DELETE FROM session_agy_account WHERE session_id = $sessionId", { sessionId });
    return;
  }
  await connection.run(
    `INSERT INTO session_agy_account (session_id, account_id, updated)
     VALUES ($sessionId, $accountId, now())
     ON CONFLICT (session_id) DO UPDATE SET account_id = excluded.account_id, updated = now()`,
    { sessionId, accountId }
  );
}

/**
 * Session override, then workspace selection, then most recently used logged-in account.
 * Null means use the machine's default Antigravity login.
 */
export async function resolveAgyAccount(
  connection: SessionDbConnection,
  input: { workspaceId: string; sessionId?: string | null }
): Promise<AgyAccountRecord | null> {
  const preferredIds = [
    input.sessionId ? await getSessionAgyAccountId(connection, input.sessionId) : null,
    await getWorkspaceAgyAccountId(connection, input.workspaceId)
  ];
  for (const id of preferredIds) {
    const account = id ? await getAgyAccount(connection, id) : null;
    if (account) return account;
  }
  const accounts = await listAgyAccounts(connection);
  return accounts
    .filter((account) => account.loggedIn)
    .sort((first, second) => (second.lastUsed ?? "").localeCompare(first.lastUsed ?? ""))[0] ?? null;
}

export function toAgyAccountRecord(row: Record<string, unknown>): AgyAccountRecord {
  return {
    id: String(row.id ?? ""),
    name: typeof row.name === "string" && row.name ? row.name : "Antigravity",
    configDir: typeof row.config_dir === "string" ? row.config_dir : "",
    email: nullableString(row.email),
    subscriptionType: nullableString(row.subscription_type),
    authMethod: nullableString(row.auth_method),
    loggedIn: row.logged_in === true,
    quotaSnapshot: parseQuota(row.quota_snapshot),
    quotaUpdatedAt: nullableString(row.quota_updated_at),
    quotaError: nullableString(row.quota_error),
    created: String(row.created ?? ""),
    updated: String(row.updated ?? ""),
    lastUsed: nullableString(row.last_used)
  };
}

function parseQuota(value: unknown): AgyQuotaSnapshot | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as AgyQuotaSnapshot;
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as AgyQuotaSnapshot : null;
  } catch {
    return null;
  }
}

function nullableString(value: unknown) {
  return typeof value === "string" && value ? value : null;
}

function stripUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;
}
