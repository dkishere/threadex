import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import { createAgyAccountRouter, type AgyAccountOps, type AgyAccountStoreApi } from "./agyAccountRoutes";
import { mergeAgyQuotaSnapshot, type AgyAccountRecord } from "./agyAccountStore";
import type { AgyLogin } from "./agyAccounts";

function memoryStore(): AgyAccountStoreApi {
  const accounts = new Map<string, AgyAccountRecord>();
  const workspaceSelected = new Map<string, string | null>();
  const sessionSelected = new Map<string, string>();

  return {
    async listAgyAccounts() {
      return [...accounts.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    },
    async getAgyAccount(id) {
      return accounts.get(id) ?? null;
    },
    async createAgyAccount(input) {
      const now = new Date().toISOString();
      const record: AgyAccountRecord = {
        id: input.id,
        name: input.name,
        configDir: input.configDir,
        email: null,
        subscriptionType: null,
        authMethod: null,
        loggedIn: false,
        quotaSnapshot: null,
        quotaUpdatedAt: null,
        quotaError: null,
        created: now,
        updated: now,
        lastUsed: null
      };
      accounts.set(record.id, record);
      return record;
    },
    async renameAgyAccount(id, name) {
      const existing = accounts.get(id);
      if (!existing) return null;
      const updated = { ...existing, name };
      accounts.set(id, updated);
      return updated;
    },
    async updateAgyAccountStatus(id, update) {
      const existing = accounts.get(id);
      if (!existing) return null;
      const updated: AgyAccountRecord = {
        ...existing,
        loggedIn: update.loggedIn,
        email: update.email ?? existing.email,
        subscriptionType: update.subscriptionType ?? existing.subscriptionType,
        authMethod: update.authMethod ?? existing.authMethod,
        quotaError: update.quotaError ?? null
      };
      accounts.set(id, updated);
      return updated;
    },
    async mergeAgyAccountQuota(id, patch, quotaError = null) {
      const existing = accounts.get(id);
      if (!existing) return null;
      const updated: AgyAccountRecord = {
        ...existing,
        quotaSnapshot: mergeAgyQuotaSnapshot(existing.quotaSnapshot, patch),
        quotaUpdatedAt: new Date().toISOString(),
        quotaError
      };
      accounts.set(id, updated);
      return updated;
    },
    async deleteAgyAccount(id) {
      for (const [sid, aid] of sessionSelected) if (aid === id) sessionSelected.delete(sid);
      for (const [wid, aid] of workspaceSelected) if (aid === id) workspaceSelected.set(wid, null);
      return accounts.delete(id);
    },
    async getWorkspaceAgyAccountId(workspaceId) {
      return workspaceSelected.get(workspaceId) ?? null;
    },
    async setWorkspaceAgyAccount(workspaceId, accountId) {
      workspaceSelected.set(workspaceId, accountId);
    },
    async getSessionAgyAccountId(sessionId) {
      return sessionSelected.get(sessionId) ?? null;
    },
    async setSessionAgyAccount(sessionId, accountId) {
      if (!accountId) sessionSelected.delete(sessionId);
      else sessionSelected.set(sessionId, accountId);
    },
    async resolveAgyAccount({ workspaceId, sessionId }) {
      const preferred = [sessionId ? sessionSelected.get(sessionId) ?? null : null, workspaceSelected.get(workspaceId) ?? null];
      for (const id of preferred) if (id && accounts.has(id)) return accounts.get(id)!;
      return [...accounts.values()].find((account) => account.loggedIn) ?? null;
    },
    async getActiveWorkspace() {
      return { id: "ws-default" };
    }
  };
}

test("agy account routes support Google OAuth login, code submission, default login, selection, and delete", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "threadex-agy-routes-"));
  const store = memoryStore();
  const logins = new Map<string, AgyLogin>();
  const sentCodes: Array<{ loginId: string; code: string }> = [];
  const clearedScopes: unknown[] = [];
  let readStatusCalls = 0;
  let fetchUsageCalls = 0;
  let usedPercentAfterRun: number | null = null;

  const ops: AgyAccountOps = {
    async readStatus() {
      readStatusCalls += 1;
      return { loggedIn: true, authMethod: "oauth-personal", email: "dev@example.com", subscriptionType: "Google AI Pro", error: null };
    },
    async fetchUsage() {
      fetchUsageCalls += 1;
      return {
        fiveHour: { usedPercent: 48.6, resetsAt: Date.parse("2026-11-21T14:35:38Z") },
        weekly: { usedPercent: usedPercentAfterRun ?? 14.2, resetsAt: Date.parse("2026-11-28T09:35:38Z") },
        source: "usage"
      };
    },
    startLogin(accountId, configDir) {
      const login: AgyLogin = {
        id: `login-${accountId}`,
        accountId,
        configDir,
        child: { kill() {} } as AgyLogin["child"],
        output: "Open this link: https://accounts.google.com/o/oauth2/auth?state=abc",
        loginUrl: "https://accounts.google.com/o/oauth2/auth?state=abc",
        exited: false,
        exitCode: null,
        startedAt: Date.now()
      };
      logins.set(login.id, login);
      return login;
    },
    getLogin(loginId) {
      return logins.get(loginId) ?? null;
    },
    finishLogin(loginId) {
      logins.delete(loginId);
    },
    sendLoginCode(loginId, code) {
      sentCodes.push({ loginId, code });
      const login = logins.get(loginId);
      if (login) {
        login.exited = true;
        login.exitCode = 0;
      }
    },
    async logout() {}
  };

  const app = express();
  app.use(express.json());
  app.use(createAgyAccountRouter({ store, dataDir, ops, onLimitWaitClear: (scope) => clearedScopes.push(scope) }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  try {
    // 1. Create isolated OAuth account
    const created = await (await fetch(`${base}/api/agy-accounts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Google Personal" })
    })).json();
    assert.equal(created.account.name, "Google Personal");
    assert.equal(created.login.loginUrl, "https://accounts.google.com/o/oauth2/auth?state=abc");
    assert.equal(created.workspaceAccountId, created.account.id);

    // 2. Submit pasted OAuth code and poll completion
    const codeRes = await fetch(`${base}/api/agy-accounts/login/${encodeURIComponent(created.login.loginId)}/code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "4/test-auth-code" })
    });
    assert.equal(codeRes.status, 200);
    assert.deepEqual(sentCodes, [{ loginId: created.login.loginId, code: "4/test-auth-code" }]);

    const polled = await (await fetch(`${base}/api/agy-accounts/login/${encodeURIComponent(created.login.loginId)}`)).json();
    assert.equal(polled.complete, true);
    assert.equal(polled.account.loggedIn, true);
    assert.equal(polled.account.subscriptionType, "Google AI Pro");
    assert.equal(polled.account.quotaSnapshot?.fiveHour?.usedPercent, 48.6);
    assert.equal(polled.account.quotaSnapshot?.weekly?.usedPercent, 14.2);

    // 3. Add a computer-default login account and pin it to a session
    const local = await (await fetch(`${base}/api/agy-accounts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Local AGY", useDefaultLogin: true })
    })).json();
    assert.equal(local.login, null);
    assert.equal(local.account.configDir, "");
    assert.equal(local.account.loggedIn, true);
    assert.equal(local.account.quotaSnapshot?.fiveHour?.usedPercent, 48.6);

    const refreshed = await (await fetch(`${base}/api/agy-accounts/${encodeURIComponent(local.account.id)}/refresh`, {
      method: "POST"
    })).json();
    assert.equal(refreshed.account.quotaSnapshot?.weekly?.usedPercent, 14.2);
    assert.equal(refreshed.account.quotaSnapshot?.status, "allowed");

    const pinned = await (await fetch(`${base}/api/agy-accounts/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: local.account.id, scope: "session", sessionId: "sess-1" })
    })).json();
    assert.equal(pinned.sessionAccountId, local.account.id);
    assert.equal(pinned.effectiveAccountId, local.account.id);

    // 3b. A finished AGY turn re-reads usage once; a recent snapshot is not re-read.
    usedPercentAfterRun = 30;
    const before = fetchUsageCalls;
    const report = (accountId: string) => fetch(`${base}/api/agy-accounts/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId, kind: "turn_completed", info: {} })
    });
    const staleRecord = await store.getAgyAccount(local.account.id);
    (staleRecord as AgyAccountRecord).quotaUpdatedAt = new Date(Date.now() - 10 * 60_000).toISOString();
    assert.equal((await report(local.account.id)).status, 200);
    for (let attempt = 0; attempt < 50 && fetchUsageCalls === before; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(fetchUsageCalls, before + 1);
    assert.equal((await store.getAgyAccount(local.account.id))?.quotaSnapshot?.weekly?.usedPercent, 30);
    await report(local.account.id);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(fetchUsageCalls, before + 1);

    // A quota-only refresh updates the listing without rechecking login or clearing limit waits.
    const beforeUsageOnly = { readStatusCalls, clearedScopes: clearedScopes.length };
    usedPercentAfterRun = 40;
    const usageResponse = await fetch(`${base}/api/agy-accounts/${encodeURIComponent(local.account.id)}/usage`, { method: "POST" });
    assert.equal(usageResponse.status, 200);
    const listingResponse = await (await fetch(`${base}/api/agy-accounts?sessionId=sess-1`)).json();
    assert.equal(listingResponse.accounts.find((account: AgyAccountRecord) => account.id === listingResponse.effectiveAccountId).quotaSnapshot?.weekly?.usedPercent, 40);
    assert.equal(readStatusCalls, beforeUsageOnly.readStatusCalls);
    assert.equal(clearedScopes.length, beforeUsageOnly.clearedScopes);

    // 4. Delete isolated account
    const deleted = await (await fetch(`${base}/api/agy-accounts/${encodeURIComponent(created.account.id)}`, {
      method: "DELETE"
    })).json();
    assert.equal(deleted.accounts.length, 1);
    assert.ok(clearedScopes.length >= 2);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    rmSync(dataDir, { recursive: true, force: true });
  }
});
