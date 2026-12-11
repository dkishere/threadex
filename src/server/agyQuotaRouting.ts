import { fetchAgyUsage } from "./agyAccounts";
import { preferredAgyQuotaGroup, type AgyAccountRecord, type AgyQuotaGroup, type AgyQuotaSnapshot } from "./agyAccountStore";

/** A stored snapshot younger than this is trusted for actor routing; older ones re-run `/usage` (zero model tokens). */
export const AGY_QUOTA_ROUTING_MAX_AGE_MS = 10 * 60_000;

export type AgyQuotaRoutingStore = {
  resolveAgyAccount(input: { workspaceId: string; sessionId?: string | null }): Promise<AgyAccountRecord | null>;
  mergeAgyAccountQuota(id: string, patch: AgyQuotaSnapshot, quotaError?: string | null): Promise<AgyAccountRecord | null>;
};

type DefaultLoginSnapshot = { snapshot: AgyQuotaSnapshot; fetchedAt: number };
let defaultLoginSnapshot: DefaultLoginSnapshot | null = null;

/**
 * Picks the AGY quota group for actor assignment from the account the task would run on:
 * third-party (Claude) models when the Gemini group has less remaining quota.
 * Unknown or failed quota reads keep the Gemini default.
 */
export async function resolveAgyActorQuotaGroup(
  store: AgyQuotaRoutingStore,
  input: { workspaceId: string; sessionId?: string | null },
  options: { fetchUsage?: (configDir: string) => Promise<AgyQuotaSnapshot>; now?: () => number } = {}
): Promise<AgyQuotaGroup> {
  const fetchUsage = options.fetchUsage ?? fetchAgyUsage;
  const now = options.now ?? Date.now;
  try {
    const account = await store.resolveAgyAccount(input);
    if (!account) {
      if (!defaultLoginSnapshot || now() - defaultLoginSnapshot.fetchedAt > AGY_QUOTA_ROUTING_MAX_AGE_MS) {
        defaultLoginSnapshot = { snapshot: await fetchUsage(""), fetchedAt: now() };
      }
      return preferredAgyQuotaGroup(defaultLoginSnapshot.snapshot);
    }
    const updatedAt = account.quotaUpdatedAt ? Date.parse(account.quotaUpdatedAt) : Number.NaN;
    const fresh = account.quotaSnapshot?.thirdParty && Number.isFinite(updatedAt) && now() - updatedAt <= AGY_QUOTA_ROUTING_MAX_AGE_MS;
    if (fresh) return preferredAgyQuotaGroup(account.quotaSnapshot);
    try {
      const quota = await fetchUsage(account.configDir);
      const hasWindows = Boolean(quota.fiveHour || quota.weekly);
      const updated = await store.mergeAgyAccountQuota(account.id, hasWindows ? { ...quota, status: "allowed", limitResetsAt: null } : quota, null);
      return preferredAgyQuotaGroup(updated?.quotaSnapshot ?? quota);
    } catch {
      return preferredAgyQuotaGroup(account.quotaSnapshot);
    }
  } catch {
    return "gemini";
  }
}

/** Test hook: forget the cached computer-default login snapshot. */
export function resetAgyQuotaRoutingCache() {
  defaultLoginSnapshot = null;
}
