import { Loader2, RefreshCw, Trash2, UserPlus } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { formatQuotaWindowReset } from "./accountFormatters";
import { formatTimestampShort } from "./formatters";

export type KiroAccount = {
  id: string;
  name: string;
  configDir: string;
  email: string | null;
  authMethod: string | null;
  loggedIn: boolean;
  statusError: string | null;
  limitResetsAt: number | null;
  quotaSnapshot: {
    planName?: string;
    resetsAt?: number;
    credits?: { used: number; limit: number; usedPercent: number | null };
    bonuses?: Array<{ name: string; used: number; limit: number; expiresAt: number | null }>;
    reportText?: string;
  } | null;
  quotaUpdatedAt: string | null;
  updated: string;
};

type Listing = {
  accounts: KiroAccount[];
  workspaceId: string;
  workspaceAccountId: string | null;
  sessionAccountId: string | null;
  effectiveAccountId: string | null;
};

type LoginState = {
  accountId: string;
  loginId: string;
  loginUrl: string | null;
  userCode: string | null;
  manualCommand: string;
  output: string;
  exited: boolean;
};

export const KIRO_NO_LOAD_BALANCE = "Kiro accounts are used for Kiro models and can't join load balancing.";

const KIRO_USAGE_AUTO_REFRESH_MS = 10 * 60_000;
/** Shared by every mounted listing so the header and Settings do not refresh twice. */
const autoRefreshedAt = new Map<string, number>();

/** Shared Kiro account listing for Settings › Accounts and the header account popover. */
export function useKiroAccounts(workspaceId: string | null, sessionId: string | null) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const query = new URLSearchParams({ ...(workspaceId ? { workspaceId } : {}), ...(sessionId ? { sessionId } : {}) }).toString();

  const load = useCallback(async () => {
    try {
      setListing(await request<Listing>(`/api/kiro-accounts?${query}`));
      setError("");
    } catch (loadError) {
      setError(messageOf(loadError));
    }
  }, [query]);

  useEffect(() => {
    void load();
  }, [load]);

  const reloadAfterUsageRefresh = useEffectEvent(() => void load());

  useEffect(() => {
    const now = Date.now();
    const stale = (listing?.accounts ?? []).filter((account) => kiroUsageNeedsRefresh(account, now)
      && now - (autoRefreshedAt.get(account.id) ?? 0) >= KIRO_USAGE_AUTO_REFRESH_MS);
    if (stale.length === 0) return;
    for (const account of stale) autoRefreshedAt.set(account.id, now);
    void Promise.allSettled(stale.map((account) => request(`/api/kiro-accounts/${encodeURIComponent(account.id)}/usage`, { method: "POST" })))
      .then(() => reloadAfterUsageRefresh());
  }, [listing]);

  async function run(id: string, operation: () => Promise<void>) {
    setBusyId(id);
    try {
      await operation();
      setError("");
    } catch (operationError) {
      setError(messageOf(operationError));
    } finally {
      setBusyId(null);
    }
  }

  return {
    listing,
    accounts: listing?.accounts ?? [],
    error,
    busyId,
    workspaceId,
    sessionId,
    load,
    setListing,
    select: (accountId: string | null, scope: "workspace" | "session") => run(accountId ?? "__clear__", async () => {
      setListing(await request<Listing>("/api/kiro-accounts/select", {
        method: "POST",
        body: JSON.stringify({ accountId, scope, workspaceId, sessionId })
      }));
    }),
    refresh: (account: KiroAccount) => run(account.id, async () => {
      await request(`/api/kiro-accounts/${encodeURIComponent(account.id)}/refresh`, { method: "POST" });
      await load();
    }),
    remove: (account: KiroAccount) => {
      const suffix = account.configDir ? " This logs it out and removes its isolated Kiro directory." : " Your computer's own Kiro login stays intact.";
      if (!window.confirm(`Remove Kiro account ${account.name}?${suffix}`)) return Promise.resolve();
      return run(account.id, async () => {
        setListing(await request<Listing>(`/api/kiro-accounts/${encodeURIComponent(account.id)}?${query}`, { method: "DELETE" }));
      });
    }
  };
}

export type KiroAccounts = ReturnType<typeof useKiroAccounts>;

/** "Kiro login" tab of the Settings › Accounts add/login panel. */
export function KiroLoginForm({ kiro, accountName, onAccountNameChange, targetAccount, onComplete }: {
  kiro: KiroAccounts;
  accountName: string;
  onAccountNameChange: (name: string) => void;
  targetAccount: KiroAccount | null;
  onComplete: () => void;
}) {
  const [login, setLogin] = useState<LoginState | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const autoStartedFor = useRef<string | null>(null);

  async function startLogin(useDefaultLogin = false) {
    setStarting(true);
    setError("");
    try {
      if (targetAccount) {
        const result = await request<{ login: Omit<LoginState, "accountId"> }>(`/api/kiro-accounts/${encodeURIComponent(targetAccount.id)}/login`, { method: "POST" });
        setLogin({ ...result.login, accountId: targetAccount.id });
      } else {
        const result = await request<Listing & { account: KiroAccount; login: Omit<LoginState, "accountId"> | null }>("/api/kiro-accounts", {
          method: "POST",
          body: JSON.stringify({
            name: accountName.trim() || (useDefaultLogin ? "Kiro (Local)" : ""),
            workspaceId: kiro.workspaceId,
            sessionId: kiro.sessionId,
            useDefaultLogin
          })
        });
        kiro.setListing(result);
        if (useDefaultLogin) {
          if (result.account.loggedIn) {
            onComplete();
          } else {
            setError(result.account.statusError ?? "No Kiro login was found on this computer. Sign in with the device flow instead.");
          }
        } else if (result.login) {
          setLogin({ ...result.login, accountId: result.account.id });
        }
      }
    } catch (startError) {
      setError(messageOf(startError));
    } finally {
      setStarting(false);
    }
  }

  useEffect(() => {
    if (!targetAccount || autoStartedFor.current === targetAccount.id) return;
    autoStartedFor.current = targetAccount.id;
    void startLogin(false);
  }, [targetAccount?.id]);

  useEffect(() => {
    if (!login) return;
    let timer: number | null = null;
    let cancelled = false;
    const poll = async () => {
      try {
        const status = await request<{ complete: boolean } & LoginState>(`/api/kiro-accounts/login/${encodeURIComponent(login.loginId)}`);
        if (cancelled) return;
        if (status.complete) {
          await kiro.load();
          if (!cancelled) onComplete();
          return;
        }
        setLogin((current) => current && current.loginId === login.loginId
          ? { ...current, loginUrl: status.loginUrl, userCode: status.userCode, output: status.output, exited: status.exited }
          : current);
        if (status.exited) return;
      } catch (pollError) {
        if (cancelled) return;
        if (pollError instanceof ApiError && pollError.status === 404) {
          setError("The login session ended before Threadex saw it finish. Sign in again.");
          setLogin(null);
          return;
        }
      }
      timer = window.setTimeout(() => void poll(), 2000);
    };
    timer = window.setTimeout(() => void poll(), 1500);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [login?.loginId]);

  return (
    <div className="account-login-form">
      <label>
        <span>Account name</span>
        <input value={targetAccount?.name ?? accountName} onChange={(event) => onAccountNameChange(event.target.value)} placeholder="Kiro Pro" readOnly={Boolean(targetAccount)} autoFocus />
      </label>
      {login && (
        <div className="login-link-panel claude-login-panel">
          <span>Login link</span>
          {login.loginUrl
            ? <a href={login.loginUrl} target="_blank" rel="noreferrer">{login.loginUrl}</a>
            : <span>Waiting for the Kiro device login link… If nothing appears, run this in Terminal:</span>}
          {!login.loginUrl && <code>{login.manualCommand}</code>}
          {login.userCode && <span>Confirm code <strong>{login.userCode}</strong> in the browser. Threadex finishes the login automatically.</span>}
          {login.exited && login.output && <pre>{login.output}</pre>}
        </div>
      )}
      {error && <p className="claude-login-error" role="alert">{error}</p>}
      <div className="account-login-actions">
        {!targetAccount && !login && (
          <button className="secondary" type="button" onClick={() => void startLogin(true)} disabled={starting}>
            Use computer login
          </button>
        )}
        <button className="secondary" type="button" onClick={() => void startLogin(false)} disabled={(!targetAccount && !accountName.trim()) || starting || Boolean(login && !login.exited)}>
          {starting ? <Loader2 className="spin" aria-hidden="true" /> : <UserPlus aria-hidden="true" />}
          Sign in with device code
        </button>
      </div>
    </div>
  );
}

/** Kiro rows of the Settings › Workspace accounts table. */
export function KiroAccountRows({ kiro, onRelogin }: { kiro: KiroAccounts; onRelogin: (account: KiroAccount) => void }) {
  return (
    <>
      {kiro.accounts.map((account) => {
        const busy = kiro.busyId === account.id;
        return (
          <div key={account.id} className="load-balance-row agy-account-row" role="row">
            <span className="claude-account-no-lb" title={KIRO_NO_LOAD_BALANCE} aria-label={KIRO_NO_LOAD_BALANCE}>—</span>
            <span>
              <strong>{account.name}</strong>
              <small>Kiro · {kiroIdentity(account)}</small>
            </span>
            <span>{formatKiroRemaining(account)}</span>
            <span>{formatKiroReset(account)}</span>
            <span>{formatKiroStatus(account, kiro.listing?.effectiveAccountId ?? null)}</span>
            <span className="settings-account-actions">
              {account.configDir && (
                <button className="secondary" type="button" onClick={() => onRelogin(account)} disabled={Boolean(kiro.busyId)} aria-label={`Relogin ${account.name}`}>Relogin</button>
              )}
              <button className="settings-delete-account" type="button" onClick={() => void kiro.remove(account)} disabled={Boolean(kiro.busyId)} title={`Delete ${account.name}`} aria-label={`Delete ${account.name}`}>
                {busy ? <Loader2 className="spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
              </button>
            </span>
          </div>
        );
      })}
      {kiro.error && <p className="claude-login-error" role="alert">{kiro.error}</p>}
    </>
  );
}

/** Header account popover: choose which Kiro account runs Kiro models. */
export function KiroAccountsSection({ kiro, onLogin }: { kiro: KiroAccounts; onLogin: (account: KiroAccount) => void }) {
  const { listing, accounts, busyId, sessionId } = kiro;
  return (
    <section className="agy-accounts-section" aria-label="Kiro accounts">
      <header className="agy-accounts-header">
        <strong>Kiro</strong>
        <small>Used for Kiro models · not in load balancing</small>
      </header>
      <div className="claude-accounts-list">
        {accounts.map((account) => {
          const creditBalance = kiroCreditBalance(account);
          const effective = listing?.effectiveAccountId === account.id;
          const pinned = listing?.sessionAccountId === account.id;
          return (
            <article key={account.id} className="account-popover-card agy-account-card" data-selected={effective}>
              <button type="button" className="account-popover-select" onClick={() => void kiro.select(account.id, "workspace")} disabled={busyId === account.id} title="Use for Kiro models in this workspace">
                <span className="account-popover-identity">
                  <strong>{account.name}{pinned ? " · this session" : listing?.workspaceAccountId === account.id ? " · workspace" : ""}</strong>
                  <small>{kiroIdentity(account)}</small>
                </span>
                <span className="account-popover-quota">
                  {isKiroLimited(account)
                    ? <span>Limit <strong>0</strong><small>Reset: {formatQuotaWindowReset({ resetAt: account.limitResetsAt }, "relative")}</small></span>
                    : creditBalance !== null
                      ? <span title={account.quotaSnapshot?.reportText}>Credits <strong>{formatKiroCredits(creditBalance.remaining)}</strong> / {formatKiroCredits(creditBalance.limit)}<small>Reset: {formatQuotaWindowReset({ resetAt: account.quotaSnapshot?.resetsAt ?? null }, "dateTime")}</small></span>
                      : <span title={account.quotaSnapshot?.reportText}>{account.loggedIn ? "Usage unavailable" : "—"}</span>}
                </span>
              </button>
              <div className="claude-account-actions">
                {!account.loggedIn && account.configDir && <button type="button" className="account-popover-login" onClick={() => onLogin(account)}>Log in</button>}
                {sessionId && (pinned
                  ? <button type="button" onClick={() => void kiro.select(null, "session")} disabled={Boolean(busyId)}>Unpin session</button>
                  : <button type="button" onClick={() => void kiro.select(account.id, "session")} disabled={Boolean(busyId)}>Use in this session</button>)}
                <button type="button" className="ghost-icon" onClick={() => void kiro.refresh(account)} disabled={busyId === account.id} title="Refresh login and usage" aria-label={`Refresh ${account.name}`}>
                  <RefreshCw className={busyId === account.id ? "spin" : undefined} aria-hidden="true" />
                </button>
              </div>
              {account.statusError && <small className="account-popover-error claude-account-error">{account.statusError}</small>}
            </article>
          );
        })}
        {listing && accounts.length === 0 && (
          <p className="account-popover-empty">No Kiro accounts. Add one in Settings › Accounts; until then Kiro models use this computer's own `kiro-cli` login.</p>
        )}
      </div>
      {kiro.error && <small className="account-popover-error claude-account-error">{kiro.error}</small>}
    </section>
  );
}

function kiroIdentity(account: KiroAccount) {
  const who = account.email ?? (account.loggedIn ? (account.configDir ? "Isolated login" : "Local login") : "Not logged in");
  const plan = account.quotaSnapshot?.planName;
  return [who, account.authMethod, plan].filter(Boolean).join(" · ");
}

export function isKiroLimited(account: KiroAccount, now = Date.now()) {
  return account.limitResetsAt !== null && account.limitResetsAt > now;
}

export type KiroCreditBalance = { remaining: number; limit: number };

/** Remaining plan credits as a credit count, falling back to unexpired bonus credits when the plan has none. */
export function kiroCreditBalance(account: KiroAccount, now = Date.now()): KiroCreditBalance | null {
  const quota = account.quotaSnapshot;
  const plan = quota?.credits;
  if (plan && plan.limit > 0) {
    const used = Number.isFinite(plan.used) ? plan.used : ((plan.usedPercent ?? 0) / 100) * plan.limit;
    return { remaining: clampCredits(plan.limit - used, plan.limit), limit: plan.limit };
  }
  const bonuses = (quota?.bonuses ?? []).filter((bonus) => bonus.limit > 0 && (bonus.expiresAt === null || bonus.expiresAt > now));
  if (!bonuses.length) return null;
  const limit = bonuses.reduce((sum, bonus) => sum + bonus.limit, 0);
  const used = bonuses.reduce((sum, bonus) => sum + bonus.used, 0);
  return { remaining: clampCredits(limit - used, limit), limit };
}

/** Remaining credits in percent of the same pool `kiroCreditBalance` reports. */
export function kiroCreditsRemaining(account: KiroAccount, now = Date.now()): number | null {
  const balance = kiroCreditBalance(account, now);
  return balance ? (balance.remaining / balance.limit) * 100 : null;
}

/** Compact credit count: whole credits below 1,000, then thousands with one decimal ("1.1k", "12k"). */
export function formatKiroCredits(credits: number) {
  const value = Math.max(0, credits);
  const whole = Math.round(value);
  if (whole < 1000) return String(whole);
  return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
}

function clampCredits(value: number, limit: number) {
  return Math.max(0, Math.min(limit, value));
}

/** Refresh old snapshots and snapshots whose billing period has reset. */
export function kiroUsageNeedsRefresh(account: KiroAccount, now = Date.now()) {
  if (!account.loggedIn) return false;
  const updatedAt = Date.parse(account.quotaUpdatedAt ?? "");
  const resetsAt = account.quotaSnapshot?.resetsAt;
  return !Number.isFinite(updatedAt)
    || now - updatedAt >= KIRO_USAGE_AUTO_REFRESH_MS
    || (typeof resetsAt === "number" && resetsAt <= now);
}

export function formatKiroRemaining(account: KiroAccount, now = Date.now()) {
  if (!account.loggedIn) return "—";
  if (isKiroLimited(account, now)) return "0 credits";
  const balance = kiroCreditBalance(account, now);
  return balance === null ? "Unknown" : `${formatKiroCredits(balance.remaining)} credits`;
}

export function formatKiroReset(account: KiroAccount, now = Date.now()) {
  if (!account.loggedIn) return "—";
  const resetAt = isKiroLimited(account, now) ? account.limitResetsAt : account.quotaSnapshot?.resetsAt ?? null;
  if (resetAt && Number.isFinite(resetAt)) return formatTimestampShort(new Date(resetAt).toISOString());
  return account.quotaUpdatedAt ? formatTimestampShort(account.quotaUpdatedAt) : "Unknown";
}

export function formatKiroStatus(account: KiroAccount, effectiveAccountId: string | null, now = Date.now()) {
  if (!account.loggedIn) return "Logged out";
  if (isKiroLimited(account, now)) return "Limited";
  if (account.statusError) return "Error";
  return account.id === effectiveAccountId ? "Active" : "Ready";
}

class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init.headers ?? {}) } });
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw new ApiError(body?.error ?? `API returned ${response.status}`, response.status);
  return body as T;
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
