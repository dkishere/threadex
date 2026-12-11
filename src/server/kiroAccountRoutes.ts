import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { Router, type Request, type Response } from "express";
import type { KiroAccountRecord, KiroAccountStatusUpdate, KiroQuotaSnapshot } from "./kiroAccountStore";
import { kiroCreditsExhausted } from "./kiroAccountStore";
import {
  fetchKiroUsage,
  finishKiroLogin,
  getKiroLogin,
  kiroLoginOutputTail,
  logoutKiro,
  manualKiroLoginCommand,
  readKiroAuthStatus,
  startKiroLogin,
  type KiroAuthStatus,
  type KiroLogin
} from "./kiroAccounts";

export type KiroLimitWaitClearScope = { accountId: string; workspaceId?: string; sessionId?: string };

export type KiroAccountStoreApi = {
  listKiroAccounts(): Promise<KiroAccountRecord[]>;
  getKiroAccount(id: string): Promise<KiroAccountRecord | null>;
  createKiroAccount(input: { id: string; name: string; configDir: string }): Promise<KiroAccountRecord>;
  renameKiroAccount(id: string, name: string): Promise<KiroAccountRecord | null>;
  updateKiroAccountStatus(id: string, update: KiroAccountStatusUpdate): Promise<KiroAccountRecord | null>;
  setKiroAccountLimit(id: string, limitResetsAt: number | null, statusError: string | null): Promise<KiroAccountRecord | null>;
  saveKiroAccountQuota(id: string, snapshot: KiroQuotaSnapshot | null, statusError: string | null): Promise<KiroAccountRecord | null>;
  deleteKiroAccount(id: string): Promise<boolean>;
  getWorkspaceKiroAccountId(workspaceId: string): Promise<string | null>;
  setWorkspaceKiroAccount(workspaceId: string, accountId: string | null): Promise<void>;
  getSessionKiroAccountId(sessionId: string): Promise<string | null>;
  setSessionKiroAccount(sessionId: string, accountId: string | null): Promise<void>;
  resolveKiroAccount(input: { workspaceId: string; sessionId?: string | null }): Promise<KiroAccountRecord | null>;
  getActiveWorkspace(): Promise<{ id: string }>;
};

export type KiroAccountOps = {
  readStatus(configDir: string): Promise<KiroAuthStatus>;
  fetchUsage(configDir: string): Promise<KiroQuotaSnapshot>;
  startLogin(accountId: string, configDir: string): KiroLogin;
  getLogin(loginId: string): KiroLogin | null;
  finishLogin(loginId: string): void;
  logout(configDir: string): Promise<void>;
};

const defaultOps: KiroAccountOps = {
  readStatus: readKiroAuthStatus,
  fetchUsage: fetchKiroUsage,
  startLogin: startKiroLogin,
  getLogin: getKiroLogin,
  finishLogin: finishKiroLogin,
  logout: logoutKiro
};

/** A finished Kiro turn re-reads `/usage` at most once per account in this window. */
export const KIRO_TURN_USAGE_REFRESH_MIN_AGE_MS = 2 * 60_000;

export function createKiroAccountRouter(input: {
  store: KiroAccountStoreApi;
  dataDir: string;
  ops?: Partial<KiroAccountOps>;
  onLimitWaitClear?: (scope: KiroLimitWaitClearScope) => void;
}) {
  const { store } = input;
  const ops: KiroAccountOps = { ...defaultOps, ...input.ops };
  const homesDir = resolve(input.dataDir, "account-kiro-homes");
  const router = Router();
  const usageRefreshInFlight = new Map<string, Promise<KiroAccountRecord | null>>();

  async function listing(workspaceId?: string | null, sessionId?: string | null) {
    const resolvedWorkspaceId = workspaceId || (await store.getActiveWorkspace()).id;
    const [accounts, workspaceAccountId, sessionAccountId, effective] = await Promise.all([
      store.listKiroAccounts(),
      store.getWorkspaceKiroAccountId(resolvedWorkspaceId),
      sessionId ? store.getSessionKiroAccountId(sessionId) : Promise.resolve(null),
      store.resolveKiroAccount({ workspaceId: resolvedWorkspaceId, sessionId })
    ]);
    return {
      accounts,
      workspaceId: resolvedWorkspaceId,
      workspaceAccountId,
      sessionAccountId,
      effectiveAccountId: effective?.id ?? null
    };
  }

  async function applyStatus(account: KiroAccountRecord, status: KiroAuthStatus) {
    const updated = await store.updateKiroAccountStatus(account.id, {
      loggedIn: status.loggedIn,
      email: status.email,
      authMethod: status.authMethod,
      statusError: status.loggedIn ? null : status.error ?? "Not logged in."
    });
    if (status.loggedIn) input.onLimitWaitClear?.({ accountId: account.id });
    return updated;
  }

  /** Status plus a usage read when logged in. */
  async function applyStatusAndUsage(account: KiroAccountRecord, status: KiroAuthStatus) {
    const updated = await applyStatus(account, status);
    return status.loggedIn && updated ? (await refreshUsage(updated)) ?? updated : updated;
  }

  function refreshUsage(account: KiroAccountRecord) {
    const pending = usageRefreshInFlight.get(account.id);
    if (pending) return pending;
    const refresh = ops.fetchUsage(account.configDir)
      .then((snapshot) => store.saveKiroAccountQuota(account.id, snapshot, null))
      .catch((error) => store.saveKiroAccountQuota(account.id, null, `Usage unavailable: ${errorMessage(error)}`.slice(0, 300)))
      .finally(() => usageRefreshInFlight.delete(account.id));
    usageRefreshInFlight.set(account.id, refresh);
    return refresh;
  }

  function refreshUsageAfterTurn(account: KiroAccountRecord) {
    const updatedAt = account.quotaUpdatedAt ? Date.parse(account.quotaUpdatedAt) : Number.NaN;
    if (!account.loggedIn || (Number.isFinite(updatedAt) && Date.now() - updatedAt < KIRO_TURN_USAGE_REFRESH_MIN_AGE_MS)) return;
    void refreshUsage(account).catch((error) => console.warn(`Could not save Kiro usage after a turn: ${errorMessage(error)}`));
  }

  function loginPayload(login: KiroLogin) {
    return {
      loginId: login.id,
      loginUrl: login.loginUrl,
      userCode: login.userCode,
      manualCommand: manualKiroLoginCommand(login.configDir),
      output: kiroLoginOutputTail(login),
      exited: login.exited
    };
  }

  router.get("/api/kiro-accounts", handle(async (req, res) => {
    res.json(await listing(queryString(req.query.workspaceId), queryString(req.query.sessionId)));
  }));

  router.post("/api/kiro-accounts", handle(async (req, res) => {
    const useDefaultLogin = req.body?.useDefaultLogin === true;
    const name = bodyString(req.body?.name) ?? (useDefaultLogin ? "Kiro (Local)" : null);
    if (!name) return void res.status(400).json({ error: "Account name is required." });
    const id = `${slug(name)}-${randomUUID().slice(0, 8)}`;
    const configDir = useDefaultLogin ? "" : resolve(homesDir, id);
    const created = await store.createKiroAccount({ id, name, configDir });
    const workspaceId = bodyString(req.body?.workspaceId) || (await store.getActiveWorkspace()).id;
    if (!(await store.getWorkspaceKiroAccountId(workspaceId))) {
      await store.setWorkspaceKiroAccount(workspaceId, created.id);
    }
    if (useDefaultLogin) {
      const updated = (await applyStatusAndUsage(created, await ops.readStatus(configDir))) ?? created;
      res.json({ account: updated, login: null, ...(await listing(workspaceId, bodyString(req.body?.sessionId))) });
      return;
    }
    const login = ops.startLogin(created.id, created.configDir);
    res.json({ account: created, login: loginPayload(login), ...(await listing(workspaceId, bodyString(req.body?.sessionId))) });
  }));

  router.post("/api/kiro-accounts/select", handle(async (req, res) => {
    const workspaceId = bodyString(req.body?.workspaceId) || (await store.getActiveWorkspace()).id;
    const sessionId = bodyString(req.body?.sessionId);
    const accountId = bodyString(req.body?.accountId);
    const scope = req.body?.scope === "session" ? "session" : "workspace";
    if (accountId && !(await store.getKiroAccount(accountId))) {
      return void res.status(404).json({ error: `Kiro account not found: ${accountId}` });
    }
    if (scope === "session" && !sessionId) {
      return void res.status(400).json({ error: "sessionId is required for a session selection." });
    }
    const effectiveFor = { workspaceId, sessionId: scope === "session" ? sessionId : null };
    const previous = await store.resolveKiroAccount(effectiveFor);
    if (scope === "session") {
      await store.setSessionKiroAccount(sessionId!, accountId);
    } else {
      await store.setWorkspaceKiroAccount(workspaceId, accountId);
    }
    const next = await store.resolveKiroAccount(effectiveFor);
    if (next && next.id !== previous?.id) {
      input.onLimitWaitClear?.(scope === "session"
        ? { accountId: next.id, workspaceId, sessionId: sessionId! }
        : { accountId: next.id, workspaceId });
    }
    res.json(await listing(workspaceId, sessionId));
  }));

  router.post("/api/kiro-accounts/report", handle(async (req, res) => {
    const accountId = bodyString(req.body?.accountId);
    const account = accountId ? await store.getKiroAccount(accountId) : null;
    if (!account) return void res.status(404).json({ error: "Kiro account not found." });
    const info = req.body?.info && typeof req.body.info === "object" ? req.body.info as Record<string, unknown> : {};
    if (req.body?.kind === "auth_failed") {
      await store.updateKiroAccountStatus(account.id, {
        loggedIn: false,
        statusError: `Login failed (${String(info.error ?? "authentication_required")}). Log in again.`
      });
    } else if (req.body?.kind === "rate_limit") {
      // Runs rarely report a reset time; exhausted credits reset with the billing period.
      const reported = typeof info.resetsAt === "number" && Number.isFinite(info.resetsAt) ? info.resetsAt : null;
      const periodReset = kiroCreditsExhausted(account.quotaSnapshot) ? account.quotaSnapshot?.resetsAt ?? null : null;
      await store.setKiroAccountLimit(
        account.id,
        reported ?? periodReset,
        typeof info.message === "string" && info.message ? info.message.slice(0, 300) : "Usage limit reached."
      );
      void refreshUsage(account).catch(() => undefined);
    } else if (req.body?.kind === "turn_completed") {
      if (account.limitResetsAt !== null || account.statusError) await store.setKiroAccountLimit(account.id, null, null);
      refreshUsageAfterTurn(account);
    }
    res.json({ ok: true });
  }));

  router.get("/api/kiro-accounts/login/:loginId", handle(async (req, res) => {
    const login = ops.getLogin(String(req.params.loginId));
    if (!login) return void res.status(404).json({ error: "Login session not found or expired." });
    const account = await store.getKiroAccount(login.accountId);
    if (!account) {
      ops.finishLogin(login.id);
      return void res.status(404).json({ error: "Kiro account was deleted." });
    }
    if (!login.exited || login.exitCode !== 0) {
      return void res.json({ complete: false, account, ...loginPayload(login) });
    }
    const status = await ops.readStatus(account.configDir);
    if (status.loggedIn) {
      ops.finishLogin(login.id);
      return void res.json({ complete: true, account: await applyStatusAndUsage(account, status), ...loginPayload(login) });
    }
    res.json({ complete: false, account, ...loginPayload(login) });
  }));

  router.post("/api/kiro-accounts/:id/login", handle(async (req, res) => {
    const account = await store.getKiroAccount(String(req.params.id));
    if (!account) return void res.status(404).json({ error: "Kiro account not found." });
    if (!account.configDir) {
      return void res.status(400).json({ error: `This account uses the computer's Kiro login. Run "${manualKiroLoginCommand("")}" in Terminal, then refresh.` });
    }
    res.json({ account, login: loginPayload(ops.startLogin(account.id, account.configDir)) });
  }));

  router.post("/api/kiro-accounts/:id/refresh", handle(async (req, res) => {
    const account = await store.getKiroAccount(String(req.params.id));
    if (!account) return void res.status(404).json({ error: "Kiro account not found." });
    res.json({ account: await applyStatusAndUsage(account, await ops.readStatus(account.configDir)) });
  }));

  router.post("/api/kiro-accounts/:id/usage", handle(async (req, res) => {
    const account = await store.getKiroAccount(String(req.params.id));
    if (!account) return void res.status(404).json({ error: "Kiro account not found." });
    res.json({ account: account.loggedIn ? await refreshUsage(account) : account });
  }));

  router.post("/api/kiro-accounts/:id/rename", handle(async (req, res) => {
    const name = bodyString(req.body?.name);
    if (!name) return void res.status(400).json({ error: "Account name is required." });
    const account = await store.renameKiroAccount(String(req.params.id), name);
    if (!account) return void res.status(404).json({ error: "Kiro account not found." });
    res.json({ account });
  }));

  router.delete("/api/kiro-accounts/:id", handle(async (req, res) => {
    const account = await store.getKiroAccount(String(req.params.id));
    if (!account) return void res.status(404).json({ error: "Kiro account not found." });
    const isolated = account.configDir.startsWith(`${homesDir}/`);
    if (isolated) await ops.logout(account.configDir).catch(() => undefined);
    await store.deleteKiroAccount(account.id);
    if (isolated) rmSync(account.configDir, { recursive: true, force: true });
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
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "kiro";
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
