import type { SessionDbConnection } from "./sessionDb";

/**
 * Kiro accounts live in their own tables so the Codex, Claude and Antigravity pools never see
 * them. Each isolated account owns a `configDir` used as its HOME (an empty string means the
 * computer's own `kiro-cli` login).
 */

export type KiroAccountRecord = {
  id: string;
  name: string;
  configDir: string;
  email: string | null;
  /** Login provider reported by `kiro-cli whoami`, e.g. "BuilderId", "Google", "IdentityCenter". */
  authMethod: string | null;
  loggedIn: boolean;
  /** Latest login or run problem, shown in Settings and the header popover. */
  statusError: string | null;
  /** Epoch milliseconds until which a run reported a usage limit. */
  limitResetsAt: number | null;
  quotaSnapshot: KiroQuotaSnapshot | null;
  quotaUpdatedAt: string | null;
  created: string;
  updated: string;
  lastUsed: string | null;
};

/** Parsed `/usage` report. Kiro meters credits per billing period, not time windows. */
export type KiroQuotaSnapshot = {
  planName?: string;
  /** Epoch milliseconds when the plan's credits reset. */
  resetsAt?: number;
  /** Plan credits for the current period. */
  credits?: { used: number; limit: number; usedPercent: number | null };
  /** Bonus and trial credit grants, spent alongside the plan. */
  bonuses?: Array<{ name: string; used: number; limit: number; expiresAt: number | null }>;
  reportText?: string;
  source?: "usage";
};

/** Every credit grant in the snapshot is used up; null when the snapshot has no credit data. */
export function kiroCreditsExhausted(snapshot: KiroQuotaSnapshot | null | undefined, now = Date.now()): boolean | null {
  const plan = snapshot?.credits;
  const bonuses = (snapshot?.bonuses ?? []).filter((bonus) => bonus.expiresAt === null || bonus.expiresAt > now);
  if (!plan && !bonuses.length) return null;
  const planLeft = plan ? plan.used < plan.limit : false;
  return !planLeft && bonuses.every((bonus) => bonus.used >= bonus.limit);
}

export type KiroAccountStatusUpdate = {
  loggedIn: boolean;
  email?: string | null;
  authMethod?: string | null;
  statusError?: string | null;
};

const ACCOUNT_COLUMNS = `
  id, name, config_dir, email, auth_method, logged_in, status_error, limit_resets_at,
  CAST(quota_snapshot AS VARCHAR) AS quota_snapshot,
  CAST(quota_updated_at AS VARCHAR) AS quota_updated_at,
  CAST(created AS VARCHAR) AS created,
  CAST(updated AS VARCHAR) AS updated,
  CAST(last_used AS VARCHAR) AS last_used
`;

export async function ensureKiroAccountSchema(connection: SessionDbConnection) {
  await connection.run(`
    CREATE TABLE IF NOT EXISTS kiro_accounts (
      id VARCHAR PRIMARY KEY,
      name VARCHAR NOT NULL,
      config_dir VARCHAR NOT NULL,
      email VARCHAR,
      auth_method VARCHAR,
      logged_in BOOLEAN NOT NULL DEFAULT FALSE,
      status_error VARCHAR,
      limit_resets_at BIGINT,
      created TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_used TIMESTAMPTZ
    )
  `);
  await connection.run("ALTER TABLE kiro_accounts ADD COLUMN IF NOT EXISTS quota_snapshot JSON");
  await connection.run("ALTER TABLE kiro_accounts ADD COLUMN IF NOT EXISTS quota_updated_at TIMESTAMPTZ");
  await connection.run(`
    CREATE TABLE IF NOT EXISTS workspace_kiro_account (
      workspace_id VARCHAR PRIMARY KEY,
      account_id VARCHAR,
      updated TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await connection.run(`
    CREATE TABLE IF NOT EXISTS session_kiro_account (
      session_id VARCHAR PRIMARY KEY,
      account_id VARCHAR NOT NULL,
      updated TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

export async function listKiroAccounts(connection: SessionDbConnection): Promise<KiroAccountRecord[]> {
  const result = await connection.run(`SELECT ${ACCOUNT_COLUMNS} FROM kiro_accounts ORDER BY lower(name), id`);
  return (await result.getRowObjectsJS()).map(toKiroAccountRecord);
}

export async function getKiroAccount(connection: SessionDbConnection, id: string): Promise<KiroAccountRecord | null> {
  const result = await connection.run(`SELECT ${ACCOUNT_COLUMNS} FROM kiro_accounts WHERE id = $id`, { id });
  const row = (await result.getRowObjectsJS())[0];
  return row ? toKiroAccountRecord(row) : null;
}

export async function createKiroAccount(
  connection: SessionDbConnection,
  input: { id: string; name: string; configDir: string }
): Promise<KiroAccountRecord> {
  await connection.run(
    `INSERT INTO kiro_accounts (id, name, config_dir, created, updated)
     VALUES ($id, $name, $configDir, now(), now())`,
    input
  );
  const account = await getKiroAccount(connection, input.id);
  if (!account) throw new Error(`Failed to create Kiro account ${input.id}.`);
  return account;
}

export async function renameKiroAccount(connection: SessionDbConnection, id: string, name: string) {
  await connection.run("UPDATE kiro_accounts SET name = $name, updated = now() WHERE id = $id", { id, name });
  return getKiroAccount(connection, id);
}

export async function updateKiroAccountStatus(connection: SessionDbConnection, id: string, update: KiroAccountStatusUpdate) {
  await connection.run(
    `UPDATE kiro_accounts SET
       logged_in = $loggedIn,
       email = COALESCE($email, email),
       auth_method = COALESCE($authMethod, auth_method),
       status_error = $statusError,
       limit_resets_at = CASE WHEN $loggedIn THEN limit_resets_at ELSE NULL END,
       updated = now()
     WHERE id = $id`,
    {
      id,
      loggedIn: update.loggedIn,
      email: update.email ?? null,
      authMethod: update.authMethod ?? null,
      statusError: update.statusError ?? null
    }
  );
  return getKiroAccount(connection, id);
}

/** Records a usage limit reported by a run; `null` clears it. */
export async function setKiroAccountLimit(
  connection: SessionDbConnection,
  id: string,
  limitResetsAt: number | null,
  statusError: string | null
) {
  await connection.run(
    "UPDATE kiro_accounts SET limit_resets_at = $limitResetsAt, status_error = $statusError, updated = now() WHERE id = $id",
    { id, limitResetsAt: limitResetsAt === null ? null : Math.round(limitResetsAt), statusError }
  );
  return getKiroAccount(connection, id);
}

export async function touchKiroAccount(connection: SessionDbConnection, id: string) {
  await connection.run("UPDATE kiro_accounts SET last_used = now() WHERE id = $id", { id });
}

/** Saves a `/usage` snapshot; a failed read keeps the previous snapshot and records the error. */
export async function saveKiroAccountQuota(
  connection: SessionDbConnection,
  id: string,
  snapshot: KiroQuotaSnapshot | null,
  statusError: string | null
) {
  if (snapshot) {
    await connection.run(
      `UPDATE kiro_accounts SET quota_snapshot = $quota::JSON, quota_updated_at = now(), status_error = $statusError, updated = now()
       WHERE id = $id`,
      { id, quota: JSON.stringify(snapshot), statusError }
    );
  } else {
    await connection.run("UPDATE kiro_accounts SET status_error = $statusError, updated = now() WHERE id = $id", { id, statusError });
  }
  return getKiroAccount(connection, id);
}

export async function deleteKiroAccount(connection: SessionDbConnection, id: string) {
  await connection.run("DELETE FROM session_kiro_account WHERE account_id = $id", { id });
  await connection.run("UPDATE workspace_kiro_account SET account_id = NULL, updated = now() WHERE account_id = $id", { id });
  const result = await connection.run("DELETE FROM kiro_accounts WHERE id = $id", { id });
  return result.rowCount > 0;
}

export async function getWorkspaceKiroAccountId(connection: SessionDbConnection, workspaceId: string) {
  const result = await connection.run("SELECT account_id FROM workspace_kiro_account WHERE workspace_id = $workspaceId", { workspaceId });
  const value = (await result.getRowObjectsJS())[0]?.account_id;
  return typeof value === "string" && value ? value : null;
}

export async function setWorkspaceKiroAccount(connection: SessionDbConnection, workspaceId: string, accountId: string | null) {
  await connection.run(
    `INSERT INTO workspace_kiro_account (workspace_id, account_id, updated)
     VALUES ($workspaceId, $accountId, now())
     ON CONFLICT (workspace_id) DO UPDATE SET account_id = excluded.account_id, updated = now()`,
    { workspaceId, accountId }
  );
}

export async function getSessionKiroAccountId(connection: SessionDbConnection, sessionId: string) {
  const result = await connection.run("SELECT account_id FROM session_kiro_account WHERE session_id = $sessionId", { sessionId });
  const value = (await result.getRowObjectsJS())[0]?.account_id;
  return typeof value === "string" && value ? value : null;
}

export async function setSessionKiroAccount(connection: SessionDbConnection, sessionId: string, accountId: string | null) {
  if (!accountId) {
    await connection.run("DELETE FROM session_kiro_account WHERE session_id = $sessionId", { sessionId });
    return;
  }
  await connection.run(
    `INSERT INTO session_kiro_account (session_id, account_id, updated)
     VALUES ($sessionId, $accountId, now())
     ON CONFLICT (session_id) DO UPDATE SET account_id = excluded.account_id, updated = now()`,
    { sessionId, accountId }
  );
}

/**
 * Session override, then workspace selection, then most recently used logged-in account.
 * Null means use the computer's own Kiro login.
 */
export async function resolveKiroAccount(
  connection: SessionDbConnection,
  input: { workspaceId: string; sessionId?: string | null }
): Promise<KiroAccountRecord | null> {
  const preferredIds = [
    input.sessionId ? await getSessionKiroAccountId(connection, input.sessionId) : null,
    await getWorkspaceKiroAccountId(connection, input.workspaceId)
  ];
  for (const id of preferredIds) {
    const account = id ? await getKiroAccount(connection, id) : null;
    if (account) return account;
  }
  const accounts = await listKiroAccounts(connection);
  return accounts
    .filter((account) => account.loggedIn)
    .sort((first, second) => (second.lastUsed ?? "").localeCompare(first.lastUsed ?? ""))[0] ?? null;
}

export function toKiroAccountRecord(row: Record<string, unknown>): KiroAccountRecord {
  const limit = typeof row.limit_resets_at === "bigint" ? Number(row.limit_resets_at) : row.limit_resets_at;
  return {
    id: String(row.id ?? ""),
    name: typeof row.name === "string" && row.name ? row.name : "Kiro",
    configDir: typeof row.config_dir === "string" ? row.config_dir : "",
    email: nullableString(row.email),
    authMethod: nullableString(row.auth_method),
    loggedIn: row.logged_in === true,
    statusError: nullableString(row.status_error),
    limitResetsAt: typeof limit === "number" && Number.isFinite(limit) ? limit : null,
    quotaSnapshot: parseQuota(row.quota_snapshot),
    quotaUpdatedAt: nullableString(row.quota_updated_at),
    created: String(row.created ?? ""),
    updated: String(row.updated ?? ""),
    lastUsed: nullableString(row.last_used)
  };
}

function parseQuota(value: unknown): KiroQuotaSnapshot | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as KiroQuotaSnapshot;
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as KiroQuotaSnapshot : null;
  } catch {
    return null;
  }
}

function nullableString(value: unknown) {
  return typeof value === "string" && value ? value : null;
}
