import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { Router, type Request, type Response } from "express";
import type { AgyAccountRecord, AgyAccountStatusUpdate, AgyQuotaSnapshot } from "./agyAccountStore";
import {
  agyLoginOutputTail,
  fetchAgyUsage,
  finishAgyLogin,
  getAgyLogin,
  logoutAgy,
  manualAgyLoginCommand,
  readAgyAuthStatus,
  sendAgyLoginCode,
  startAgyLogin,
  type AgyAuthStatus,
  type AgyLogin
} from "./agyAccounts";

export type AgyLimitWaitClearScope = { accountId: string; workspaceId?: string; sessionId?: string };

export type AgyAccountStoreApi = {
  listAgyAccounts(): Promise<AgyAccountRecord[]>;
  getAgyAccount(id: string): Promise<AgyAccountRecord | null>;
  createAgyAccount(input: { id: string; name: string; configDir: string }): Promise<AgyAccountRecord>;
  renameAgyAccount(id: string, name: string): Promise<AgyAccountRecord | null>;
  updateAgyAccountStatus(id: string, update: AgyAccountStatusUpdate): Promise<AgyAccountRecord | null>;
  mergeAgyAccountQuota(id: string, patch: AgyQuotaSnapshot, quotaError?: string | null): Promise<AgyAccountRecord | null>;
  deleteAgyAccount(id: string): Promise<boolean>;
  getWorkspaceAgyAccountId(workspaceId: string): Promise<string | null>;
  setWorkspaceAgyAccount(workspaceId: string, accountId: string | null): Promise<void>;
  getSessionAgyAccountId(sessionId: string): Promise<string | null>;
  setSessionAgyAccount(sessionId: string, accountId: string | null): Promise<void>;
  resolveAgyAccount(input: { workspaceId: string; sessionId?: string | null }): Promise<AgyAccountRecord | null>;
  getActiveWorkspace(): Promise<{ id: string }>;
};

export type AgyAccountOps = {
  readStatus(configDir: string): Promise<AgyAuthStatus>;
  fetchUsage(configDir: string): Promise<AgyQuotaSnapshot>;
  startLogin(accountId: string, configDir: string): AgyLogin;
  getLogin(loginId: string): AgyLogin | null;
  finishLogin(loginId: string): void;
  sendLoginCode(loginId: string, code: string): void;
  logout(configDir: string): Promise<void>;
};

const defaultOps: AgyAccountOps = {
  readStatus: readAgyAuthStatus,
  fetchUsage: fetchAgyUsage,
  startLogin: startAgyLogin,
  getLogin: getAgyLogin,
  finishLogin: finishAgyLogin,
  sendLoginCode: sendAgyLoginCode,
  logout: logoutAgy
};

/**
 * A finished AGY turn re-reads `/usage` (zero model tokens) so the header and popover
 * reflect the run, at most once per account in this window.
 */
export const AGY_TURN_USAGE_REFRESH_MIN_AGE_MS = 2 * 60_000;

export function createAgyAccountRouter(input: {
  store: AgyAccountStoreApi;
  dataDir: string;
  ops?: Partial<AgyAccountOps>;
  onLimitWaitClear?: (scope: AgyLimitWaitClearScope) => void;
}) {
  const { store } = input;
  const ops: AgyAccountOps = { ...defaultOps, ...input.ops };
  const homesDir = resolve(input.dataDir, "account-agy-homes");
  const router = Router();
  const usageRefreshInFlight = new Map<string, Promise<AgyAccountRecord | null>>();

  /** Background usage refresh after a run; skipped while one is running or the snapshot is recent. */
  function refreshUsageAfterTurn(account: AgyAccountRecord) {
    const updatedAt = account.quotaUpdatedAt ? Date.parse(account.quotaUpdatedAt) : Number.NaN;
    const recent = Number.isFinite(updatedAt) && Date.now() - updatedAt < AGY_TURN_USAGE_REFRESH_MIN_AGE_MS;
    if (!account.loggedIn || recent) return;
    void refreshUsage(account).catch((error) => {
      console.warn(`Could not save Antigravity usage after a turn: ${errorMessage(error)}`);
    });
  }

  async function listing(workspaceId?: string | null, sessionId?: string | null) {
    const resolvedWorkspaceId = workspaceId || (await store.getActiveWorkspace()).id;
    const [accounts, workspaceAccountId, sessionAccountId, effective] = await Promise.all([
      store.listAgyAccounts(),
      store.getWorkspaceAgyAccountId(resolvedWorkspaceId),
      sessionId ? store.getSessionAgyAccountId(sessionId) : Promise.resolve(null),
      store.resolveAgyAccount({ workspaceId: resolvedWorkspaceId, sessionId })
    ]);
    return {
      accounts,
      workspaceId: resolvedWorkspaceId,
      workspaceAccountId,
      sessionAccountId,
      effectiveAccountId: effective?.id ?? null
    };
  }

  async function applyStatus(account: AgyAccountRecord, status: AgyAuthStatus) {
    return store.updateAgyAccountStatus(account.id, {
      loggedIn: status.loggedIn,
      email: status.email,
      subscriptionType: status.subscriptionType,
      authMethod: status.authMethod,
      quotaError: status.loggedIn ? null : status.error ?? "Not logged in."
    });
  }

  function refreshUsage(account: AgyAccountRecord) {
    const pending = usageRefreshInFlight.get(account.id);
    if (pending) return pending;
    const refresh = fetchAndSaveUsage(account).finally(() => usageRefreshInFlight.delete(account.id));
    usageRefreshInFlight.set(account.id, refresh);
    return refresh;
  }

  async function fetchAndSaveUsage(account: AgyAccountRecord) {
    try {
      const quota = await ops.fetchUsage(account.configDir);
      const hasWindows = Boolean(quota.fiveHour || quota.weekly);
      return await store.mergeAgyAccountQuota(
        account.id,
        hasWindows ? { ...quota, status: "allowed", limitResetsAt: null } : quota,
        null
      );
    } catch (error) {
      return store.mergeAgyAccountQuota(account.id, {}, errorMessage(error));
    }
  }

  function loginPayload(login: AgyLogin) {
    return {
      loginId: login.id,
      loginUrl: login.loginUrl,
      manualCommand: manualAgyLoginCommand(login.configDir),
      output: agyLoginOutputTail(login),
      exited: login.exited
    };
  }

  router.get("/api/agy-accounts", handle(async (req, res) => {
    res.json(await listing(queryString(req.query.workspaceId), queryString(req.query.sessionId)));
  }));

  router.post("/api/agy-accounts", handle(async (req, res) => {
    const useDefaultLogin = req.body?.useDefaultLogin === true;
    const name = bodyString(req.body?.name) ?? (useDefaultLogin ? "Antigravity (Local)" : null);
    if (!name) return void res.status(400).json({ error: "Account name is required." });
    const id = `${slug(name)}-${randomUUID().slice(0, 8)}`;
    const configDir = useDefaultLogin ? "" : resolve(homesDir, id);
    const created = await store.createAgyAccount({ id, name, configDir });
    const workspaceId = bodyString(req.body?.workspaceId) || (await store.getActiveWorkspace()).id;
    if (!(await store.getWorkspaceAgyAccountId(workspaceId))) {
      await store.setWorkspaceAgyAccount(workspaceId, created.id);
    }
    if (useDefaultLogin) {
      const status = await ops.readStatus(configDir);
      const updated = (await applyStatus(created, status)) ?? created;
      const withUsage = status.loggedIn ? ((await refreshUsage(updated)) ?? updated) : updated;
      if (status.loggedIn) input.onLimitWaitClear?.({ accountId: withUsage.id });
      res.json({ account: withUsage, login: null, ...(await listing(workspaceId, bodyString(req.body?.sessionId))) });
      return;
    }
    const login = ops.startLogin(created.id, created.configDir);
    res.json({ account: created, login: loginPayload(login), ...(await listing(workspaceId, bodyString(req.body?.sessionId))) });
  }));

  router.post("/api/agy-accounts/select", handle(async (req, res) => {
    const workspaceId = bodyString(req.body?.workspaceId) || (await store.getActiveWorkspace()).id;
    const sessionId = bodyString(req.body?.sessionId);
    const accountId = bodyString(req.body?.accountId);
    const scope = req.body?.scope === "session" ? "session" : "workspace";
    if (accountId && !(await store.getAgyAccount(accountId))) {
      return void res.status(404).json({ error: `Antigravity account not found: ${accountId}` });
    }
    if (scope === "session" && !sessionId) {
      return void res.status(400).json({ error: "sessionId is required for a session selection." });
    }
    const effectiveFor = { workspaceId, sessionId: scope === "session" ? sessionId : null };
    const previous = await store.resolveAgyAccount(effectiveFor);
    if (scope === "session") {
      await store.setSessionAgyAccount(sessionId!, accountId);
    } else {
      await store.setWorkspaceAgyAccount(workspaceId, accountId);
    }
    const next = await store.resolveAgyAccount(effectiveFor);
    if (next && next.id !== previous?.id) {
      input.onLimitWaitClear?.(scope === "session"
        ? { accountId: next.id, workspaceId, sessionId: sessionId! }
        : { accountId: next.id, workspaceId });
    }
    res.json(await listing(workspaceId, sessionId));
  }));

  router.post("/api/agy-accounts/report", handle(async (req, res) => {
    const accountId = bodyString(req.body?.accountId);
    const account = accountId ? await store.getAgyAccount(accountId) : null;
    if (!account) return void res.status(404).json({ error: "Antigravity account not found." });
    const info = req.body?.info && typeof req.body.info === "object" ? req.body.info as Record<string, unknown> : {};
    if (req.body?.kind === "auth_failed") {
      await store.updateAgyAccountStatus(account.id, {
        loggedIn: false,
        quotaError: `Login failed (${String(info.error ?? "authentication_required")}). Log in again.`
      });
    } else if (req.body?.kind === "rate_limit") {
      const limitResetsAt = typeof info.resetsAt === "number" && Number.isFinite(info.resetsAt)
        ? info.resetsAt
        : typeof info.retryAt === "number" && Number.isFinite(info.retryAt)
          ? info.retryAt
          : null;
      await store.mergeAgyAccountQuota(
        account.id,
        { status: "rejected", limitResetsAt, source: "run" },
        typeof info.message === "string" && info.message ? info.message.slice(0, 300) : "Rate limit reached."
      );
    } else if (req.body?.kind === "turn_completed") {
      refreshUsageAfterTurn(account);
    }
    res.json({ ok: true });
  }));

  router.get("/api/agy-accounts/login/:loginId", handle(async (req, res) => {
    const login = ops.getLogin(String(req.params.loginId));
    if (!login) return void res.status(404).json({ error: "Login session not found or expired." });
    const account = await store.getAgyAccount(login.accountId);
    if (!account) {
      ops.finishLogin(login.id);
      return void res.status(404).json({ error: "Antigravity account was deleted." });
    }
    if (!login.exited || login.exitCode !== 0) {
      return void res.json({ complete: false, account, ...loginPayload(login) });
    }
    const status = await ops.readStatus(account.configDir);
    if (status.loggedIn) {
      ops.finishLogin(login.id);
      const updated = await applyStatus(account, status);
      const withUsage = updated ? await refreshUsage(updated) : null;
      if (updated) input.onLimitWaitClear?.({ accountId: updated.id });
      return void res.json({ complete: true, account: withUsage ?? updated, ...loginPayload(login) });
    }
    res.json({ complete: false, account, ...loginPayload(login) });
  }));

  router.post("/api/agy-accounts/login/:loginId/code", handle(async (req, res) => {
    const code = bodyString(req.body?.code);
    if (!code) return void res.status(400).json({ error: "code is required." });
    ops.sendLoginCode(String(req.params.loginId), code);
    res.json({ ok: true });
  }));

  router.post("/api/agy-accounts/:id/login", handle(async (req, res) => {
    const account = await store.getAgyAccount(String(req.params.id));
    if (!account) return void res.status(404).json({ error: "Antigravity account not found." });
    res.json({ account, login: loginPayload(ops.startLogin(account.id, account.configDir)) });
  }));

  router.post("/api/agy-accounts/:id/refresh", handle(async (req, res) => {
    const account = await store.getAgyAccount(String(req.params.id));
    if (!account) return void res.status(404).json({ error: "Antigravity account not found." });
    const status = await ops.readStatus(account.configDir);
    const updated = await applyStatus(account, status);
    const refreshed = status.loggedIn && updated ? await refreshUsage(updated) : updated;
    if (status.loggedIn && refreshed) input.onLimitWaitClear?.({ accountId: refreshed.id });
    res.json({ account: refreshed });
  }));

  router.post("/api/agy-accounts/:id/usage", handle(async (req, res) => {
    const account = await store.getAgyAccount(String(req.params.id));
    if (!account) return void res.status(404).json({ error: "Antigravity account not found." });
    res.json({ account: account.loggedIn ? await refreshUsage(account) : account });
  }));

  router.post("/api/agy-accounts/:id/rename", handle(async (req, res) => {
    const name = bodyString(req.body?.name);
    if (!name) return void res.status(400).json({ error: "Account name is required." });
    const account = await store.renameAgyAccount(String(req.params.id), name);
    if (!account) return void res.status(404).json({ error: "Antigravity account not found." });
    res.json({ account });
  }));

  router.delete("/api/agy-accounts/:id", handle(async (req, res) => {
    const account = await store.getAgyAccount(String(req.params.id));
    if (!account) return void res.status(404).json({ error: "Antigravity account not found." });
    if (account.configDir.startsWith(`${homesDir}/`)) {
      await ops.logout(account.configDir).catch(() => undefined);
    }
    await store.deleteAgyAccount(account.id);
    if (account.configDir.startsWith(`${homesDir}/`)) rmSync(account.configDir, { recursive: true, force: true });
    res.json(await listing(queryString(req.query.workspaceId), queryString(req.query.sessionId)));
  }));

  return router;
}

function handle(operation: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response) => {
    operation(req, res).catch((error) => {
      if (!res.headersSent) res.status(500).json({ error: errorMessage(error) });
    });
  };
}

function bodyString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function queryString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function slug(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "agy";
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
