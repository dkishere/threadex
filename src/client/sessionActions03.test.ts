import assert from "node:assert/strict";
import test from "node:test";
import { accountIdentityLabel, accountResetCredits, earliestExpiringResetCredit, resetOutcomeLabel } from "./accountFormatters";
import { applyAccountPayload, resetAccountRateLimit } from "./sessionActions03";

function sampleAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: "acc-1",
    name: "dillion",
    email: "dillion@example.com",
    quotaSnapshot: {
      rateLimitResetCredits: {
        availableCount: 2,
        credits: [
          { id: "credit-late", status: "available", expiresAt: 1_900_000_000 },
          { id: "credit-early", status: "available", expiresAt: 1_800_000_000 }
        ]
      }
    },
    ...overrides
  };
}

test("resetAccountRateLimit executes without window.confirm, sends earliest credit, and records success feedback", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  const capturedBodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedBodies.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(
      JSON.stringify({
        outcome: "reset",
        accounts: [sampleAccount({ quotaSnapshot: { rateLimitResetCredits: { availableCount: 1, credits: [] } } })],
        runningAccountIds: []
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const resettingTransitions: Array<string | null> = [];
    const confirmingTransitions: Array<string | null> = [];
    const toasts: Array<{ message: string; durationMs?: number }> = [];
    const statuses: string[] = [];
    const appliedPayloads: Array<Record<string, unknown>> = [];
    let feedback: Record<string, { tone: string; message: string }> = {
      "acc-1": { tone: "error", message: "stale error" }
    };

    await resetAccountRateLimit(
      {
        accountIdentityLabel,
        accountResetCredits,
        applyAccountPayload: (payload: Record<string, unknown>) => {
          appliedPayloads.push(payload);
        },
        earliestExpiringResetCredit,
        resetOutcomeLabel,
        resettingAccountId: null,
        setConfirmingResetAccountId: (value: string | null) => confirmingTransitions.push(value),
        setAccountResetFeedback: (updater: (current: typeof feedback) => typeof feedback) => {
          feedback = updater(feedback);
        },
        setResettingAccountId: (value: string | null) => resettingTransitions.push(value),
        setStatus: (value: string) => statuses.push(value),
        showToast: (message: string, durationMs?: number) => toasts.push({ message, durationMs })
      },
      sampleAccount()
    );

    const capturedBody = capturedBodies[0];
    const appliedPayload = appliedPayloads[0];
    assert.equal(capturedUrl, "/api/accounts/reset-rate-limit");
    assert.equal(capturedBody?.accountId, "acc-1");
    assert.equal(capturedBody?.creditId, "credit-early");
    assert.equal(typeof capturedBody?.idempotencyKey, "string");
    assert.ok((capturedBody?.idempotencyKey as string).length > 0);
    assert.deepEqual(confirmingTransitions, [null]);
    assert.deepEqual(resettingTransitions, ["acc-1", null]);
    assert.equal(appliedPayload?.outcome, "reset");
    assert.deepEqual(feedback["acc-1"], {
      tone: "success",
      message: "Rate limit reset successfully"
    });
    assert.equal(statuses.at(-1), "Rate limit reset successfully");
    assert.equal(toasts.at(-1)?.message, "Rate limit reset successfully");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resetAccountRateLimit surfaces 409 running-turn error inline on the account card", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        error: "Wait for the account's running turn to finish before resetting its rate limit."
      }),
      { status: 409, headers: { "Content-Type": "application/json" } }
    )) as typeof fetch;

  try {
    const resettingTransitions: Array<string | null> = [];
    const toasts: Array<{ message: string; durationMs?: number }> = [];
    let feedback: Record<string, { tone: string; message: string }> = {};

    await resetAccountRateLimit(
      {
        accountIdentityLabel,
        accountResetCredits,
        applyAccountPayload: () => {
          throw new Error("should not apply payload on 409");
        },
        earliestExpiringResetCredit,
        resetOutcomeLabel,
        resettingAccountId: null,
        setConfirmingResetAccountId: () => undefined,
        setAccountResetFeedback: (updater: (current: typeof feedback) => typeof feedback) => {
          feedback = updater(feedback);
        },
        setResettingAccountId: (value: string | null) => resettingTransitions.push(value),
        setStatus: () => undefined,
        showToast: (message: string, durationMs?: number) => toasts.push({ message, durationMs })
      },
      sampleAccount()
    );

    assert.deepEqual(resettingTransitions, ["acc-1", null]);
    assert.deepEqual(feedback["acc-1"], {
      tone: "error",
      message: "Wait for the account's running turn to finish before resetting its rate limit."
    });
    assert.equal(
      toasts.at(-1)?.message,
      "Reset failed: Wait for the account's running turn to finish before resetting its rate limit."
    );
    assert.equal(toasts.at(-1)?.durationMs, 5000);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resetAccountRateLimit records info tone for non-reset outcomes like nothingToReset", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ outcome: "nothingToReset" }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    })) as typeof fetch;

  try {
    let feedback: Record<string, { tone: string; message: string }> = {};
    await resetAccountRateLimit(
      {
        accountIdentityLabel,
        accountResetCredits,
        applyAccountPayload: () => undefined,
        earliestExpiringResetCredit,
        resetOutcomeLabel,
        resettingAccountId: null,
        setConfirmingResetAccountId: () => undefined,
        setAccountResetFeedback: (updater: (current: typeof feedback) => typeof feedback) => {
          feedback = updater(feedback);
        },
        setResettingAccountId: () => undefined,
        setStatus: () => undefined,
        showToast: () => undefined
      },
      sampleAccount()
    );

    assert.deepEqual(feedback["acc-1"], {
      tone: "info",
      message: "Nothing currently needs resetting"
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("applyAccountPayload updates runningAccountIds alongside account lists", () => {
  let accounts: unknown[] = [];
  let workspaceAccounts: unknown[] = [];
  let workspaceAccountIds: string[] = [];
  let runningAccountIds: string[] = [];
  let activeAccount: unknown = null;
  let loadBalance = false;

  applyAccountPayload(
    {
      setAccountList: (value: unknown[]) => {
        accounts = value;
      },
      setWorkspaceAccountList: (value: unknown[]) => {
        workspaceAccounts = value;
      },
      setWorkspaceAccountIds: (value: string[]) => {
        workspaceAccountIds = value;
      },
      setRunningAccountIds: (value: string[]) => {
        runningAccountIds = value;
      },
      setActiveAccount: (value: unknown) => {
        activeAccount = value;
      },
      setUseLoadBalanceInWorkspace: (value: boolean) => {
        loadBalance = value;
      }
    },
    {
      accounts: [{ id: "acc-2" }, { id: "acc-1" }],
      workspaceAccounts: [{ id: "acc-1" }],
      workspaceAccountIds: ["acc-1"],
      runningAccountIds: ["acc-1"],
      activeAccount: { id: "acc-1" },
      loadBalanceInWorkspace: true
    }
  );

  assert.deepEqual(
    accounts.map((item) => (item as { id: string }).id),
    ["acc-1", "acc-2"]
  );
  assert.deepEqual(workspaceAccounts, [{ id: "acc-1" }]);
  assert.deepEqual(workspaceAccountIds, ["acc-1"]);
  assert.deepEqual(runningAccountIds, ["acc-1"]);
  assert.deepEqual(activeAccount, { id: "acc-1" });
  assert.equal(loadBalance, true);
});
