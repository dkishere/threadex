import assert from "node:assert/strict";
import test from "node:test";
import type { AgyAccountRecord, AgyQuotaSnapshot } from "./agyAccountStore";
import { AGY_QUOTA_ROUTING_MAX_AGE_MS, resetAgyQuotaRoutingCache, resolveAgyActorQuotaGroup, type AgyQuotaRoutingStore } from "./agyQuotaRouting";

const window = (usedPercent: number) => ({ usedPercent, resetsAt: null });
const geminiLow: AgyQuotaSnapshot = { weekly: window(62), thirdParty: { weekly: window(1) } };
const geminiHigh: AgyQuotaSnapshot = { weekly: window(5), thirdParty: { weekly: window(50) } };
const now = Date.parse("2026-11-23T16:00:00Z");

function account(snapshot: AgyQuotaSnapshot | null, quotaUpdatedAt: string | null): AgyAccountRecord {
  return { id: "agy-1", name: "AGY", configDir: "/tmp/agy-1", email: null, subscriptionType: null, authMethod: null, loggedIn: true,
    quotaSnapshot: snapshot, quotaUpdatedAt, quotaError: null, created: "", updated: "", lastUsed: null };
}

function fakeStore(record: AgyAccountRecord | null) {
  const merges: AgyQuotaSnapshot[] = [];
  const store: AgyQuotaRoutingStore = {
    resolveAgyAccount: async () => record,
    mergeAgyAccountQuota: async (_id, patch) => { merges.push(patch); return record && { ...record, quotaSnapshot: { ...record.quotaSnapshot, ...patch } }; }
  };
  return { store, merges };
}

test("fresh stored quota decides without re-running /usage", async () => {
  const { store, merges } = fakeStore(account(geminiLow, new Date(now - 60_000).toISOString()));
  const group = await resolveAgyActorQuotaGroup(store, { workspaceId: "w" }, { now: () => now, fetchUsage: async () => { throw new Error("should not fetch"); } });
  assert.equal(group, "thirdParty");
  assert.equal(merges.length, 0);
});

test("stale or pre-third-party quota refreshes through /usage and persists it", async () => {
  const fetched: string[] = [];
  const { store, merges } = fakeStore(account({ weekly: window(90) }, new Date(now - AGY_QUOTA_ROUTING_MAX_AGE_MS - 1).toISOString()));
  const group = await resolveAgyActorQuotaGroup(store, { workspaceId: "w" }, { now: () => now, fetchUsage: async dir => { fetched.push(dir); return geminiHigh; } });
  assert.equal(group, "gemini");
  assert.deepEqual(fetched, ["/tmp/agy-1"]);
  assert.equal(merges.length, 1);
});

test("a failed refresh falls back to the stored snapshot, and the default login is fetched and cached", async () => {
  const { store } = fakeStore(account(geminiLow, null));
  assert.equal(await resolveAgyActorQuotaGroup(store, { workspaceId: "w" }, { now: () => now, fetchUsage: async () => { throw new Error("offline"); } }), "thirdParty");

  resetAgyQuotaRoutingCache();
  const fetched: string[] = [];
  const noAccount = fakeStore(null).store;
  const options = { now: () => now, fetchUsage: async (dir: string) => { fetched.push(dir); return geminiLow; } };
  assert.equal(await resolveAgyActorQuotaGroup(noAccount, { workspaceId: "w" }, options), "thirdParty");
  assert.equal(await resolveAgyActorQuotaGroup(noAccount, { workspaceId: "w" }, options), "thirdParty");
  assert.deepEqual(fetched, [""], "the computer-default login snapshot is cached");
  resetAgyQuotaRoutingCache();
});
