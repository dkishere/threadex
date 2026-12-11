import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import { createKiroAccountRouter, type KiroAccountOps, type KiroAccountStoreApi } from "./kiroAccountRoutes";
import type { KiroAccountRecord } from "./kiroAccountStore";
import type { KiroLogin } from "./kiroAccounts";

function memoryStore(): KiroAccountStoreApi {
  const accounts = new Map<string, KiroAccountRecord>();
  const workspaceSelected = new Map<string, string | null>();
  const sessionSelected = new Map<string, string>();
  const patch = (id: string, change: Partial<KiroAccountRecord>) => {
    const existing = accounts.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...change };
    accounts.set(id, updated);
    return updated;
  };
  return {
    async listKiroAccounts() { return [...accounts.values()]; },
    async getKiroAccount(id) { return accounts.get(id) ?? null; },
    async createKiroAccount(input) {
      const record: KiroAccountRecord = {
        ...input, email: null, authMethod: null, loggedIn: false, statusError: null, limitResetsAt: null,
        quotaSnapshot: null, quotaUpdatedAt: null,
        created: "now", updated: "now", lastUsed: null
      };
      accounts.set(record.id, record);
      return record;
    },
    async renameKiroAccount(id, name) { return patch(id, { name }); },
    async updateKiroAccountStatus(id, update) {
      const existing = accounts.get(id);
      return patch(id, {
        loggedIn: update.loggedIn,
        email: update.email ?? existing?.email ?? null,
        authMethod: update.authMethod ?? existing?.authMethod ?? null,
        statusError: update.statusError ?? null
      });
    },
    async setKiroAccountLimit(id, limitResetsAt, statusError) { return patch(id, { limitResetsAt, statusError }); },
    async saveKiroAccountQuota(id, snapshot, statusError) {
      return patch(id, snapshot ? { quotaSnapshot: snapshot, quotaUpdatedAt: new Date().toISOString(), statusError } : { statusError });
    },
    async deleteKiroAccount(id) { return accounts.delete(id); },
    async getWorkspaceKiroAccountId(workspaceId) { return workspaceSelected.get(workspaceId) ?? null; },
    async setWorkspaceKiroAccount(workspaceId, accountId) { workspaceSelected.set(workspaceId, accountId); },
    async getSessionKiroAccountId(sessionId) { return sessionSelected.get(sessionId) ?? null; },
    async setSessionKiroAccount(sessionId, accountId) {
      if (!accountId) sessionSelected.delete(sessionId);
      else sessionSelected.set(sessionId, accountId);
    },
    async resolveKiroAccount({ workspaceId, sessionId }) {
      const preferred = [sessionId ? sessionSelected.get(sessionId) ?? null : null, workspaceSelected.get(workspaceId) ?? null];
      for (const id of preferred) if (id && accounts.has(id)) return accounts.get(id)!;
      return [...accounts.values()].find((account) => account.loggedIn) ?? null;
    },
    async getActiveWorkspace() { return { id: "ws-default" }; }
  };
}

test("kiro account routes cover device login, computer login, selection, run reports and delete", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "threadex-kiro-routes-"));
  const store = memoryStore();
  const logins = new Map<string, KiroLogin>();
  const logouts: string[] = [];
  const cleared: unknown[] = [];
  let loggedIn = true;
  let usageCalls = 0;
  let usedCredits = 10;
  const ops: KiroAccountOps = {
    async fetchUsage() {
      usageCalls += 1;
      return { planName: "KIRO PRO", resetsAt: 4_102_444_800_000, credits: { used: usedCredits, limit: 1000, usedPercent: usedCredits / 10 }, source: "usage" };
    },
    async readStatus() {
      return loggedIn
        ? { loggedIn: true, authMethod: "BuilderId", email: "dev@example.com", error: null }
        : { loggedIn: false, authMethod: null, email: null, error: "Not logged in." };
    },
    startLogin(accountId, configDir) {
      mkdirSync(configDir, { recursive: true });
      const login: KiroLogin = {
        id: `login-${accountId}`, accountId, configDir, child: { kill() {} } as KiroLogin["child"],
        output: "Code: ABCD-EFGH\nOpen this URL: https://view.awsapps.com/start/#/device?user_code=ABCD-EFGH",
        loginUrl: "https://view.awsapps.com/start/#/device?user_code=ABCD-EFGH", userCode: "ABCD-EFGH",
        exited: false, exitCode: null, startedAt: Date.now()
      };
      logins.set(login.id, login);
      return login;
    },
    getLogin: (loginId) => logins.get(loginId) ?? null,
    finishLogin: (loginId) => { logins.delete(loginId); },
    async logout(configDir) { logouts.push(configDir); }
  };

  const app = express();
  app.use(express.json());
  app.use(createKiroAccountRouter({ store, dataDir, ops, onLimitWaitClear: (scope) => cleared.push(scope) }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = async (path: string, body: unknown = {}) => (await fetch(`${base}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  })).json();

  try {
    const created = await post("/api/kiro-accounts", { name: "Kiro Work" });
    assert.equal(created.login.userCode, "ABCD-EFGH");
    assert.match(created.login.loginUrl, /^https:\/\/view\.awsapps\.com/);
    assert.equal(created.account.configDir, join(dataDir, "account-kiro-homes", created.account.id));
    assert.equal(created.workspaceAccountId, created.account.id);

    const pendingLogin = await (await fetch(`${base}/api/kiro-accounts/login/${created.login.loginId}`)).json();
    assert.equal(pendingLogin.complete, false);

    const login = logins.get(created.login.loginId)!;
    login.exited = true;
    login.exitCode = 0;
    const finished = await (await fetch(`${base}/api/kiro-accounts/login/${created.login.loginId}`)).json();
    assert.equal(finished.complete, true);
    assert.equal(finished.account.loggedIn, true);
    assert.equal(finished.account.email, "dev@example.com");
    assert.equal(finished.account.quotaSnapshot.credits.used, 10);
    assert.equal(usageCalls, 1);
    assert.ok(cleared.some((scope) => (scope as { accountId: string }).accountId === created.account.id));

    const local = await post("/api/kiro-accounts", { useDefaultLogin: true });
    assert.equal(local.account.name, "Kiro (Local)");
    assert.equal(local.account.configDir, "");
    assert.equal(local.login, null);
    assert.equal(local.account.loggedIn, true);
    const localRelogin = await fetch(`${base}/api/kiro-accounts/${local.account.id}/login`, { method: "POST" });
    assert.equal(localRelogin.status, 400);

    const pinned = await post("/api/kiro-accounts/select", { accountId: local.account.id, scope: "session", sessionId: "s-1" });
    assert.equal(pinned.sessionAccountId, local.account.id);
    assert.equal(pinned.effectiveAccountId, local.account.id);

    await post("/api/kiro-accounts/report", { accountId: created.account.id, kind: "rate_limit", info: { message: "Too many requests", resetsAt: 4_102_444_800_000 } });
    assert.equal((await store.getKiroAccount(created.account.id))?.limitResetsAt, 4_102_444_800_000);
    await post("/api/kiro-accounts/report", { accountId: created.account.id, kind: "turn_completed" });
    assert.equal((await store.getKiroAccount(created.account.id))?.limitResetsAt, null);

    // Exhausted plan credits make an unreported limit wait for the billing period reset.
    usedCredits = 1000;
    await post(`/api/kiro-accounts/${created.account.id}/usage`);
    await post("/api/kiro-accounts/report", { accountId: created.account.id, kind: "rate_limit", info: { message: "out of credits" } });
    assert.equal((await store.getKiroAccount(created.account.id))?.limitResetsAt, 4_102_444_800_000);
    await post("/api/kiro-accounts/report", { accountId: created.account.id, kind: "turn_completed" });
    await post("/api/kiro-accounts/report", { accountId: created.account.id, kind: "auth_failed", info: {} });
    assert.equal((await store.getKiroAccount(created.account.id))?.loggedIn, false);

    loggedIn = false;
    const refreshed = await post(`/api/kiro-accounts/${local.account.id}/refresh`);
    assert.equal(refreshed.account.loggedIn, false);
    assert.equal(refreshed.account.statusError, "Not logged in.");

    const deleted = await (await fetch(`${base}/api/kiro-accounts/${created.account.id}`, { method: "DELETE" })).json();
    assert.deepEqual(logouts, [created.account.configDir]);
    assert.equal(existsSync(created.account.configDir), false);
    assert.deepEqual(deleted.accounts.map((account: KiroAccountRecord) => account.id), [local.account.id]);

    await fetch(`${base}/api/kiro-accounts/${local.account.id}`, { method: "DELETE" });
    assert.deepEqual(logouts, [created.account.configDir]);
  } finally {
    server.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
