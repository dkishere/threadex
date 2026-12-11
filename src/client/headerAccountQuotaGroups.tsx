import { accountIdentityLabel, accountNeedsLogin, combinedQuotaPercent, quotaWindowsByDuration } from "./accountFormatters";
import { agyQuotaWindow, type AgyAccount } from "./AgyAccountsSection";
import { claudeQuotaWindow, type ClaudeAccount } from "./ClaudeAccountsSection";
import { formatKiroCredits, isKiroLimited, kiroCreditBalance, type KiroAccount } from "./KiroAccountsSection";

type ProviderQuotaWindow = { usedPercent: number | null; resetsAt: number | null };
type ProviderAccount = {
  id: string;
  name: string;
  email: string | null;
  loggedIn: boolean;
  quotaError?: string | null;
  quotaSnapshot: { fiveHour?: ProviderQuotaWindow; weekly?: ProviderQuotaWindow; status?: string; limitResetsAt?: number | null } | null;
};
type ProviderListing<Account extends ProviderAccount> = { accounts: Account[]; effectiveAccountId: string | null } | null;

export type HeaderAccountQuotaGroupKey = "gpt" | "cc" | "agy" | "kiro";

/** Remaining percentages for one model group; null means that window is not known. */
export type HeaderAccountQuotaGroup = {
  key: HeaderAccountQuotaGroupKey;
  label: string;
  accountLabel: string | null;
  fiveHourRemaining: number | null;
  weeklyRemaining: number | null;
  /** Kiro meters plan credits per billing period instead of 5-hour and weekly windows; these are credit counts. */
  creditsRemaining?: number | null;
  creditsLimit?: number | null;
  /** Short state shown instead of percentages, e.g. "login" or "limited". */
  unavailableReason: string | null;
};

export type HeaderAccountQuotaInputs = {
  codexActiveAccount: any;
  codexWorkspaceAccounts: any[];
  codexUsesLoadBalance: boolean;
  claudeListing: ProviderListing<ClaudeAccount>;
  agyListing: ProviderListing<AgyAccount>;
  kiroListing?: { accounts: KiroAccount[]; effectiveAccountId: string | null } | null;
  now?: number;
};

const MISSING_VALUE = "—";

/**
 * Builds the GPT / CC / AGY / Kiro summaries shown on the header account button.
 * GPT follows the existing selection: the load-balance total over workspace candidates, or the manually active account.
 * CC, AGY and Kiro use each listing's effective account (session, then workspace choice), the same one marked Active in the dropdown.
 * AGY windows already cover Google models only, so no other AGY model usage is counted.
 * Kiro appears only once a Kiro account exists.
 */
export function buildHeaderAccountQuotaGroups(inputs: HeaderAccountQuotaInputs): HeaderAccountQuotaGroup[] {
  const now = inputs.now ?? Date.now();
  return [
    codexQuotaGroup(inputs.codexActiveAccount, inputs.codexWorkspaceAccounts, inputs.codexUsesLoadBalance),
    providerQuotaGroup("cc", "CC", inputs.claudeListing, claudeQuotaWindow, now),
    providerQuotaGroup("agy", "AGY", inputs.agyListing, agyQuotaWindow, now),
    ...(inputs.kiroListing?.accounts.length ? [kiroQuotaGroup(inputs.kiroListing, now)] : [])
  ];
}

function kiroQuotaGroup(listing: { accounts: KiroAccount[]; effectiveAccountId: string | null }, now: number): HeaderAccountQuotaGroup {
  const base = { key: "kiro" as const, label: "Kiro", fiveHourRemaining: null, weeklyRemaining: null };
  const account = listing.accounts.find((candidate) => candidate.id === listing.effectiveAccountId) ?? null;
  if (!account) return { ...base, accountLabel: null, creditsRemaining: null, creditsLimit: null, unavailableReason: "no account" };
  const balance = kiroCreditBalance(account, now);
  return {
    ...base,
    accountLabel: account.name || account.email || account.id,
    creditsRemaining: balance?.remaining ?? null,
    creditsLimit: balance?.limit ?? null,
    unavailableReason: !account.loggedIn ? "login" : isKiroLimited(account, now) ? "limited" : balance === null ? "usage unavailable" : null
  };
}

function codexQuotaGroup(activeAccount: any, workspaceAccounts: any[], usesLoadBalance: boolean): HeaderAccountQuotaGroup {
  const base = { key: "gpt" as const, label: "GPT" };
  if (usesLoadBalance) {
    const candidates = Array.isArray(workspaceAccounts) ? workspaceAccounts : [];
    const activeCandidate = candidates.find((account) => account.id === activeAccount?.id) ?? null;
    return {
      ...base,
      accountLabel: activeCandidate ? `LB: ${accountIdentityLabel(activeCandidate)}` : `LB: ${candidates.length} candidate${candidates.length === 1 ? "" : "s"}`,
      fiveHourRemaining: roundPercent(combinedQuotaPercent(candidates, "fiveHour")),
      weeklyRemaining: roundPercent(combinedQuotaPercent(candidates, "weekly")),
      unavailableReason: candidates.length === 0 ? "no account" : null
    };
  }
  if (!activeAccount) return { ...base, accountLabel: null, fiveHourRemaining: null, weeklyRemaining: null, unavailableReason: "no account" };
  const windows = quotaWindowsByDuration(activeAccount);
  return {
    ...base,
    accountLabel: accountIdentityLabel(activeAccount),
    fiveHourRemaining: roundPercent(windows.fiveHour?.remaining ?? null),
    weeklyRemaining: roundPercent(windows.weekly?.remaining ?? null),
    unavailableReason: accountNeedsLogin(activeAccount) ? "login" : null
  };
}

function providerQuotaGroup<Account extends ProviderAccount>(
  key: HeaderAccountQuotaGroupKey,
  label: string,
  listing: ProviderListing<Account>,
  toQuotaWindow: (window: ProviderQuotaWindow, now: number) => { remaining: number } | null,
  now: number
): HeaderAccountQuotaGroup {
  const account = listing?.accounts.find((candidate) => candidate.id === listing.effectiveAccountId) ?? null;
  if (!account) return { key, label, accountLabel: null, fiveHourRemaining: null, weeklyRemaining: null, unavailableReason: "no account" };
  const quota = account.quotaSnapshot;
  const limited = quota?.status === "rejected" && (quota.limitResetsAt ?? 0) > now;
  const usageUnavailable = Boolean(account.quotaError) && !limited;
  const remainingOf = (window: ProviderQuotaWindow | undefined) => roundPercent(window ? toQuotaWindow(window, now)?.remaining ?? null : null);
  return {
    key,
    label,
    accountLabel: account.name || account.email || account.id,
    fiveHourRemaining: usageUnavailable ? null : remainingOf(quota?.fiveHour),
    weeklyRemaining: usageUnavailable ? null : remainingOf(quota?.weekly),
    unavailableReason: !account.loggedIn ? "login" : limited ? "limited" : usageUnavailable ? "usage unavailable" : null
  };
}

function roundPercent(value: number | null) {
  return value === null || !Number.isFinite(value) ? null : Math.round(value);
}

function formatRemaining(value: number | null) {
  return value === null ? MISSING_VALUE : `${value}%`;
}

function formatCredits(value: number | null | undefined) {
  return value === null || value === undefined ? MISSING_VALUE : formatKiroCredits(value);
}

/** Compact button text for one group, e.g. "GPT 5h 80% W 93%" or "Kiro 1.1k"; an unknown 5h window is left out. */
export function formatHeaderAccountQuotaGroup(group: HeaderAccountQuotaGroup) {
  if (group.unavailableReason) return `${group.label} ${group.unavailableReason}`;
  if (group.creditsRemaining !== undefined) return `${group.label} ${formatCredits(group.creditsRemaining)}`;
  const fiveHour = group.fiveHourRemaining === null ? "" : ` 5h ${formatRemaining(group.fiveHourRemaining)}`;
  return `${group.label}${fiveHour} W ${formatRemaining(group.weeklyRemaining)}`;
}

/** Full tooltip listing each group's account and both windows; "—" marks a window the provider did not report. */
export function formatHeaderAccountQuotaTitle(groups: HeaderAccountQuotaGroup[]) {
  return groups.map((group) => {
    const account = group.accountLabel ? ` (${group.accountLabel})` : "";
    const windows = group.creditsRemaining !== undefined
      ? `credits ${formatCredits(group.creditsRemaining)} / ${formatCredits(group.creditsLimit)} left`
      : `5h ${formatRemaining(group.fiveHourRemaining)} · W ${formatRemaining(group.weeklyRemaining)}`;
    return `${group.label}${account}: ${group.unavailableReason ? `${group.unavailableReason} · ` : ""}${windows}`;
  }).join("\n");
}

/** Header account button label: one compact segment per model group. */
export function HeaderAccountQuotaGroups({ groups }: { groups: HeaderAccountQuotaGroup[] }) {
  return (
    <span className="header-account-quota-groups" title={formatHeaderAccountQuotaTitle(groups)}>
      {groups.map((group) => (
        <span key={group.key} className="header-account-quota-group" data-group={group.key} data-unavailable={group.unavailableReason ? "true" : undefined}>
          {formatHeaderAccountQuotaGroup(group)}
        </span>
      ))}
    </span>
  );
}
