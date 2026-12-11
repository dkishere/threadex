import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HeaderAccountQuotaGroups, buildHeaderAccountQuotaGroups, formatHeaderAccountQuotaGroup, formatHeaderAccountQuotaTitle } from "./headerAccountQuotaGroups";

const NOW = 1_800_000_000_000;
const FUTURE_RESET_SECONDS = NOW / 1000 + 3600;
// Claude / Antigravity listings report resets in epoch milliseconds.
const FUTURE_RESET_MS = NOW + 3_600_000;

function codexAccount(name: string, fiveHourRemaining: number | null, weeklyRemaining: number | null) {
  const window = (windowDurationMins: number, remaining: number) => ({ usedPercent: 100 - remaining, resetsAt: FUTURE_RESET_SECONDS, windowDurationMins });
  return {
    id: name.toLowerCase(),
    name,
    hasAuth: true,
    quotaError: null,
    quotaSnapshot: {
      planType: "plus",
      primary: fiveHourRemaining === null ? null : window(300, fiveHourRemaining),
      secondary: weeklyRemaining === null ? null : window(10_080, weeklyRemaining)
    }
  };
}

function providerAccount(id: string, fiveHourUsed: number | null, weeklyUsed: number | null, overrides: Record<string, unknown> = {}) {
  const window = (usedPercent: number | null) => usedPercent === null ? undefined : { usedPercent, resetsAt: FUTURE_RESET_MS };
  return {
    id,
    name: id,
    configDir: "",
    email: null,
    organization: null,
    subscriptionType: null,
    authMethod: null,
    loggedIn: true,
    quotaSnapshot: { fiveHour: window(fiveHourUsed), weekly: window(weeklyUsed) },
    quotaUpdatedAt: null,
    quotaError: null,
    updated: "",
    ...overrides
  } as any;
}

test("shows 5h and W remaining for GPT, CC and AGY effective accounts", () => {
  const groups = buildHeaderAccountQuotaGroups({
    codexActiveAccount: codexAccount("dillion", 80, 93),
    codexWorkspaceAccounts: [],
    codexUsesLoadBalance: false,
    claudeListing: { accounts: [providerAccount("cc-other", 0, 0), providerAccount("cc-main", 40, 30)], effectiveAccountId: "cc-main" },
    agyListing: { accounts: [providerAccount("agy-main", 10, 5)], effectiveAccountId: "agy-main" },
    now: NOW
  });
  assert.deepEqual(groups.map(formatHeaderAccountQuotaGroup), ["GPT 5h 80% W 93%", "CC 5h 60% W 70%", "AGY 5h 90% W 95%"]);
  assert.equal(formatHeaderAccountQuotaTitle(groups), "GPT (dillion): 5h 80% · W 93%\nCC (cc-main): 5h 60% · W 70%\nAGY (agy-main): 5h 90% · W 95%");
});

test("marks missing windows and groups without leaking other groups' values", () => {
  const groups = buildHeaderAccountQuotaGroups({
    codexActiveAccount: codexAccount("dillion", null, 93),
    codexWorkspaceAccounts: [],
    codexUsesLoadBalance: false,
    claudeListing: { accounts: [providerAccount("cc-main", 40, 30)], effectiveAccountId: null },
    // AGY windows come from Google models only; a missing 5h window stays missing.
    agyListing: { accounts: [providerAccount("agy-main", null, 20)], effectiveAccountId: "agy-main" },
    now: NOW
  });
  assert.deepEqual(groups.map(formatHeaderAccountQuotaGroup), ["GPT W 93%", "CC no account", "AGY W 80%"]);
});

test("treats expired windows as unknown and flags logged-out or limited accounts", () => {
  const groups = buildHeaderAccountQuotaGroups({
    codexActiveAccount: null,
    codexWorkspaceAccounts: [],
    codexUsesLoadBalance: false,
    claudeListing: { accounts: [providerAccount("cc-main", 40, 30, { loggedIn: false })], effectiveAccountId: "cc-main" },
    agyListing: {
      accounts: [providerAccount("agy-main", 100, 50, { quotaSnapshot: { status: "rejected", limitResetsAt: NOW + 60_000, fiveHour: { usedPercent: 100, resetsAt: NOW - 10_000 }, weekly: { usedPercent: 50, resetsAt: FUTURE_RESET_MS } } })],
      effectiveAccountId: "agy-main"
    },
    now: NOW
  });
  assert.deepEqual(groups.map(formatHeaderAccountQuotaGroup), ["GPT no account", "CC login", "AGY limited"]);
  assert.match(formatHeaderAccountQuotaTitle(groups), /AGY \(agy-main\): limited · 5h — · W 50%/);
});

test("uses the load-balance totals for GPT when the workspace load balances", () => {
  const team = codexAccount("Team", 100, 50);
  const groups = buildHeaderAccountQuotaGroups({
    codexActiveAccount: team,
    codexWorkspaceAccounts: [team, codexAccount("Plus", 50, 100)],
    codexUsesLoadBalance: true,
    claudeListing: null,
    agyListing: null,
    now: NOW
  });
  assert.equal(formatHeaderAccountQuotaGroup(groups[0]), "GPT 5h 75% W 75%");
  assert.equal(groups[0].accountLabel, "LB: Team");
});

test("does not display previous AGY percentages after a usage refresh fails", () => {
  const groups = buildHeaderAccountQuotaGroups({
    codexActiveAccount: null,
    codexWorkspaceAccounts: [],
    codexUsesLoadBalance: false,
    claudeListing: null,
    agyListing: {
      accounts: [providerAccount("agy-main", 10, 20, { quotaError: "Usage timed out" })],
      effectiveAccountId: "agy-main"
    },
    now: NOW
  });
  assert.equal(formatHeaderAccountQuotaGroup(groups[2]), "AGY usage unavailable");
  assert.match(formatHeaderAccountQuotaTitle(groups), /AGY \(agy-main\): usage unavailable · 5h — · W —/);
});

test("renders one labelled segment per group with a full tooltip", () => {
  const groups = buildHeaderAccountQuotaGroups({ codexActiveAccount: codexAccount("dillion", 80, 93), codexWorkspaceAccounts: [], codexUsesLoadBalance: false, claudeListing: null, agyListing: null, now: NOW });
  const html = renderToStaticMarkup(<HeaderAccountQuotaGroups groups={groups} />);
  assert.match(html, /data-group="gpt">GPT 5h 80% W 93%</);
  assert.match(html, /data-group="cc" data-unavailable="true">CC no account</);
  assert.match(html, /title="GPT \(dillion\): 5h 80% · W 93%/);
});
