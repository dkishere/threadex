import assert from "node:assert/strict";
import test from "node:test";
import { buildHeaderAccountQuotaGroups, formatHeaderAccountQuotaGroup, formatHeaderAccountQuotaTitle } from "./headerAccountQuotaGroups";
import { formatKiroCredits, formatKiroRemaining, kiroCreditBalance, kiroCreditsRemaining, kiroUsageNeedsRefresh, type KiroAccount } from "./KiroAccountsSection";

const NOW = Date.parse("2026-12-11T00:00:00Z");

function account(overrides: Partial<KiroAccount> = {}): KiroAccount {
  return {
    id: "k1", name: "Kiro Work", configDir: "", email: "me@example.com", authMethod: "Google", loggedIn: true,
    statusError: null, limitResetsAt: null, updated: "",
    quotaSnapshot: { planName: "KIRO PRO", resetsAt: Date.parse("2027-01-01T00:00:00Z"), credits: { used: 73.58, limit: 984, usedPercent: 7.5 } },
    quotaUpdatedAt: new Date(NOW - 60_000).toISOString(),
    ...overrides
  };
}

test("Kiro credits remaining uses plan credits, then unexpired bonus grants", () => {
  const plan = kiroCreditBalance(account(), NOW)!;
  assert.equal(plan.limit, 984);
  assert.ok(Math.abs(plan.remaining - 910.42) < 1e-9);
  assert.ok(Math.abs(kiroCreditsRemaining(account(), NOW)! - (910.42 / 984) * 100) < 1e-9);
  assert.equal(formatKiroRemaining(account(), NOW), "910 credits");
  const bonusAccount = account({ quotaSnapshot: { bonuses: [
    { name: "Trial credits", used: 100, limit: 500, expiresAt: null },
    { name: "Old", used: 0, limit: 500, expiresAt: NOW - 1 }
  ] } });
  assert.deepEqual(kiroCreditBalance(bonusAccount, NOW), { remaining: 400, limit: 500 });
  assert.equal(kiroCreditsRemaining(bonusAccount, NOW), 80);
  assert.equal(kiroCreditBalance(account({ quotaSnapshot: null }), NOW), null);
  assert.equal(formatKiroRemaining(account({ quotaSnapshot: null }), NOW), "Unknown");
  assert.equal(formatKiroRemaining(account({ limitResetsAt: NOW + 1000 }), NOW), "0 credits");
});

test("Kiro credit counts switch to thousands with one decimal", () => {
  assert.equal(formatKiroCredits(7.4), "7");
  assert.equal(formatKiroCredits(910.42), "910");
  assert.equal(formatKiroCredits(999.6), "1k");
  assert.equal(formatKiroCredits(1000), "1k");
  assert.equal(formatKiroCredits(1100), "1.1k");
  assert.equal(formatKiroCredits(1149), "1.1k");
  assert.equal(formatKiroCredits(12_000), "12k");
  assert.equal(formatKiroCredits(-5), "0");
});

test("Kiro usage refreshes when stale or past the billing reset", () => {
  assert.equal(kiroUsageNeedsRefresh(account(), NOW), false);
  assert.equal(kiroUsageNeedsRefresh(account({ quotaUpdatedAt: new Date(NOW - 11 * 60_000).toISOString() }), NOW), true);
  assert.equal(kiroUsageNeedsRefresh(account({ quotaSnapshot: { resetsAt: NOW - 1 } }), NOW), true);
  assert.equal(kiroUsageNeedsRefresh(account({ loggedIn: false }), NOW), false);
});

test("header shows a Kiro credits group only when a Kiro account exists", () => {
  const base = { codexActiveAccount: null, codexWorkspaceAccounts: [], codexUsesLoadBalance: false, claudeListing: null, agyListing: null, now: NOW };
  assert.deepEqual(buildHeaderAccountQuotaGroups(base).map((group) => group.key), ["gpt", "cc", "agy"]);
  const groups = buildHeaderAccountQuotaGroups({ ...base, kiroListing: { accounts: [account()], effectiveAccountId: "k1" } });
  const kiro = groups.find((group) => group.key === "kiro")!;
  assert.equal(formatHeaderAccountQuotaGroup(kiro), "Kiro 910");
  assert.match(formatHeaderAccountQuotaTitle(groups), /Kiro \(Kiro Work\): credits 910 \/ 984 left/);
  const large = buildHeaderAccountQuotaGroups({ ...base, kiroListing: { accounts: [account({ quotaSnapshot: { credits: { used: 900, limit: 2000, usedPercent: 45 } } })], effectiveAccountId: "k1" } });
  assert.equal(formatHeaderAccountQuotaGroup(large.at(-1)!), "Kiro 1.1k");
  const limited = buildHeaderAccountQuotaGroups({ ...base, kiroListing: { accounts: [account({ limitResetsAt: NOW + 1000 })], effectiveAccountId: "k1" } });
  assert.equal(formatHeaderAccountQuotaGroup(limited.at(-1)!), "Kiro limited");
});
