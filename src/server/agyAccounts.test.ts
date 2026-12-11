import assert from "node:assert/strict";
import test from "node:test";
import { manualAgyLoginCommand, parseAgyUsageOutput } from "./agyAccounts";
import { mergeAgyQuotaSnapshot, preferredAgyQuotaGroup } from "./agyAccountStore";
import {
  agyQuotaWindow,
  agyUsageNeedsRefresh,
  formatAgyRemaining,
  formatAgyReset,
  formatAgyStatus,
  type AgyAccount
} from "../client/AgyAccountsSection";

test("manualAgyLoginCommand includes SSH_CONNECTION only for isolated macOS homes", () => {
  const macIsolated = manualAgyLoginCommand("/tmp/agy home", "darwin");
  assert.match(macIsolated, /^SSH_CONNECTION='127\.0\.0\.1 0 127\.0\.0\.1 22' HOME='\/tmp\/agy home' .+ acp --login$/);

  const macDefault = manualAgyLoginCommand("", "darwin");
  assert.doesNotMatch(macDefault, /SSH_CONNECTION|HOME=/);

  const linuxIsolated = manualAgyLoginCommand("/tmp/agy-home", "linux");
  assert.doesNotMatch(linuxIsolated, /SSH_CONNECTION/);
  assert.match(linuxIsolated, /^HOME='\/tmp\/agy-home' .+ acp --login$/);
});

test("parseAgyUsageOutput extracts Gemini and third-party (Claude/GPT) windows separately and ignores Argon", () => {
  const raw = JSON.stringify({
    conversation_id: "",
    status: "SUCCESS",
    response: [
      "Gemini Models\tWeekly Limit Remaining\t86%\t2026-11-28T09:35:38Z",
      "Gemini Models\tFive Hour Limit Remaining\t51%\t2026-11-21T14:35:38Z",
      "Claude and GPT models\tWeekly Limit Remaining\t10%\t2026-11-28T11:43:32Z",
      "Claude and GPT models\tFive Hour Limit Remaining\t5%\t2026-11-21T16:43:32Z",
      "Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t20%\t2026-11-28T11:43:32Z"
    ].join("\n"),
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Claude and GPT models",
            buckets: [
              { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.1, reset_time: "2026-11-28T11:43:32Z" },
              { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.05, reset_time: "2026-11-21T16:43:32Z" }
            ]
          },
          {
            name: "Gemini Models",
            buckets: [
              { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.8581693768501282, reset_time: "2026-11-28T09:35:38Z" },
              { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.5135927200317383, reset_time: "2026-11-21T14:35:38Z" }
            ]
          },
          {
            name: "Gemini 4 Argon",
            buckets: [
              { id: "gemini-argon-wtu-weekly", name: "Gemini 4 Argon Weekly Limit", window: "weekly", remaining_fraction: 0.2, reset_time: "2026-11-28T11:43:32Z" }
            ]
          }
        ]
      }
    }
  });

  const snapshot = parseAgyUsageOutput(raw);
  assert.equal(snapshot.source, "usage");
  assert.deepEqual(snapshot.fiveHour, {
    usedPercent: 48.6,
    resetsAt: Date.parse("2026-11-21T14:35:38Z")
  });
  assert.deepEqual(snapshot.weekly, {
    usedPercent: 14.2,
    resetsAt: Date.parse("2026-11-28T09:35:38Z")
  });
  assert.deepEqual(snapshot.thirdParty, {
    weekly: { usedPercent: 90, resetsAt: Date.parse("2026-11-28T11:43:32Z") },
    fiveHour: { usedPercent: 95, resetsAt: Date.parse("2026-11-21T16:43:32Z") }
  });
  // Gemini has 51% left, third-party only 5%: keep Gemini.
  assert.equal(preferredAgyQuotaGroup(snapshot), "gemini");
});

test("preferredAgyQuotaGroup uses third-party models only when Gemini has less remaining quota", () => {
  const window = (usedPercent: number | null) => ({ usedPercent, resetsAt: null });
  // Mirrors a live /usage: Gemini weekly 38% left, Claude/GPT 99% left.
  assert.equal(preferredAgyQuotaGroup({ weekly: window(62), fiveHour: window(7), thirdParty: { weekly: window(1), fiveHour: window(1) } }), "thirdParty");
  assert.equal(preferredAgyQuotaGroup({ weekly: window(10), thirdParty: { weekly: window(10) } }), "gemini");
  assert.equal(preferredAgyQuotaGroup({ weekly: window(90) }), "gemini");
  assert.equal(preferredAgyQuotaGroup({ thirdParty: { weekly: window(0) } }), "gemini");
  assert.equal(preferredAgyQuotaGroup(null), "gemini");
});

test("parseAgyUsageOutput falls back to tab-separated response text when structured groups are absent", () => {
  const raw = JSON.stringify({
    status: "SUCCESS",
    response: [
      "Claude and GPT models\tFive Hour Limit Remaining\t12%\t2026-11-21T16:00:00Z",
      "Gemini Models\tWeekly Limit Remaining\t80%\t2026-11-28T09:00:00Z",
      "Gemini Models\tFive Hour Limit Remaining\t64%\t2026-11-21T14:00:00Z"
    ].join("\n")
  });

  const snapshot = parseAgyUsageOutput(raw);
  assert.deepEqual(snapshot.fiveHour, {
    usedPercent: 36,
    resetsAt: Date.parse("2026-11-21T14:00:00Z")
  });
  assert.deepEqual(snapshot.weekly, {
    usedPercent: 20,
    resetsAt: Date.parse("2026-11-28T09:00:00Z")
  });
  assert.deepEqual(snapshot.thirdParty, { fiveHour: { usedPercent: 88, resetsAt: Date.parse("2026-11-21T16:00:00Z") } });
});

test("mergeAgyQuotaSnapshot preserves existing windows when a run-time error patch arrives", () => {
  const initial = {
    fiveHour: { usedPercent: 40, resetsAt: 2_000_000 },
    weekly: { usedPercent: 15, resetsAt: 9_000_000 },
    source: "usage" as const
  };
  const merged = mergeAgyQuotaSnapshot(initial, { status: "rejected", limitResetsAt: 2_000_000, source: "run" });
  assert.deepEqual(merged.fiveHour, initial.fiveHour);
  assert.deepEqual(merged.weekly, initial.weekly);
  assert.equal(merged.status, "rejected");
  assert.equal(merged.limitResetsAt, 2_000_000);
});

test("a new usage report supersedes omitted or unknown Google percentages", () => {
  const fiveHour = { usedPercent: 40, resetsAt: 2_000_000 };
  const weekly = { usedPercent: 15, resetsAt: 9_000_000 };
  const unknownWeekly = { ...weekly, usedPercent: null };
  const merged = mergeAgyQuotaSnapshot({ fiveHour, weekly }, { source: "usage", weekly: unknownWeekly });
  assert.equal(merged.fiveHour, undefined);
  assert.deepEqual(merged.weekly, unknownWeekly);
});

test("AgyAccountsSection formatters display Google model remaining %, reset time, and auto-refresh state", () => {
  const now = Date.parse("2026-11-21T12:00:00Z");
  const fiveHourReset = Date.parse("2026-11-21T14:35:38Z");
  const weeklyReset = Date.parse("2026-11-28T09:35:38Z");

  const account: AgyAccount = {
    id: "tein-2b10c0f4",
    name: "tein",
    configDir: "/tmp/agy",
    email: null,
    subscriptionType: "Google AI Pro",
    authMethod: "oauth-personal",
    loggedIn: true,
    quotaSnapshot: {
      fiveHour: { usedPercent: 48.6, resetsAt: fiveHourReset },
      weekly: { usedPercent: 14.2, resetsAt: weeklyReset },
      status: "allowed"
    },
    quotaUpdatedAt: "2026-11-21T11:55:00Z",
    quotaError: null,
    updated: "2026-11-21T11:55:00Z"
  };

  assert.equal(formatAgyRemaining(account, now), "51%");
  assert.equal(agyUsageNeedsRefresh(account, now), false);
  assert.equal(agyUsageNeedsRefresh(account, now + 5 * 60_000), true);
  assert.equal(agyUsageNeedsRefresh({ ...account, loggedIn: false }, now + 5 * 60_000), false);
  assert.equal(formatAgyRemaining({ ...account, quotaError: "Usage failed" }, now), "Error");
  assert.equal(formatAgyStatus(account, account.id, now), "Active");
  assert.notEqual(formatAgyReset(account, now), "Unknown");
  assert.deepEqual(agyQuotaWindow(account.quotaSnapshot!.fiveHour!, now), {
    remaining: 51.4,
    resetAt: fiveHourReset
  });

  // Expired window triggers refresh and drops out of remaining calculation
  const afterFiveHour = fiveHourReset + 60_000;
  assert.equal(agyUsageNeedsRefresh(account, afterFiveHour), true);
  assert.equal(agyQuotaWindow(account.quotaSnapshot!.fiveHour!, afterFiveHour), null);
  assert.equal(formatAgyRemaining(account, afterFiveHour), "86%");

  // Missing quotaSnapshot triggers auto-refresh for logged-in accounts
  const unrefreshed: AgyAccount = { ...account, quotaSnapshot: null, quotaUpdatedAt: null };
  assert.equal(agyUsageNeedsRefresh(unrefreshed, now), true);
  assert.equal(formatAgyRemaining(unrefreshed, now), "Unknown");

  // Logged-out account shows dashes and does not auto-refresh
  const loggedOut: AgyAccount = { ...unrefreshed, loggedIn: false };
  assert.equal(agyUsageNeedsRefresh(loggedOut, now), false);
  assert.equal(formatAgyRemaining(loggedOut, now), "—");
  assert.equal(formatAgyReset(loggedOut, now), "—");
  assert.equal(formatAgyStatus(loggedOut, account.id, now), "Logged out");
});
