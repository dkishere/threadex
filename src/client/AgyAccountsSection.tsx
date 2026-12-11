import { Loader2, RefreshCw, Trash2, UserPlus } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { formatQuotaPercent, formatQuotaWindowReset } from "./accountFormatters";
import { formatTimestampShort } from "./formatters";

type QuotaWindow = { usedPercent: number | null; resetsAt: number | null };

export type AgyAccount = {
  id: string;
  name: string;
  configDir: string;
  email: string | null;
  subscriptionType: string | null;
  authMethod: string | null;
  loggedIn: boolean;
  quotaSnapshot: {
    fiveHour?: QuotaWindow;
    weekly?: QuotaWindow;
    status?: string;
    limitResetsAt?: number | null;
    reportText?: string;
  } | null;
  quotaUpdatedAt: string | null;
  quotaError: string | null;
  updated: string;
};

type Listing = {
  accounts: AgyAccount[];
  workspaceId: string;
  workspaceAccountId: string | null;
  sessionAccountId: string | null;
  effectiveAccountId: string | null;
};

type LoginState = {
  accountId: string;
  loginId: string;
  loginUrl: string | null;
  manualCommand: string;
  output: string;
  exited: boolean;
};

export const AGY_NO_LOAD_BALANCE = "Antigravity accounts are used for Antigravity models and can't join load balancing.";

const AGY_USAGE_AUTO_REFRESH_MS = 10 * 60_000;
/** Shared by every mounted listing so the header and Settings do not refresh twice. */
const autoRefreshedAt = new Map<string, number>();

/** Shared Antigravity account listing for Settings › Accounts and the header account popover. */
export function useAgyAccounts(workspaceId: string | null, sessionId: string | null) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const query = new URLSearchParams({ ...(workspaceId ? { workspaceId } : {}), ...(sessionId ? { sessionId } : {}) }).toString();

  const load = useCallback(async () => {
    try {
      setListing(await request<Listing>(`/api/agy-accounts?${query}`));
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
    const stale = (listing?.accounts ?? []).filter((account) => agyUsageNeedsRefresh(account, now)
      && now - (autoRefreshedAt.get(account.id) ?? 0) >= AGY_USAGE_AUTO_REFRESH_MS);
    if (stale.length === 0) return;
    for (const account of stale) autoRefreshedAt.set(account.id, now);
    void Promise.allSettled(stale.map((account) => request(`/api/agy-accounts/${encodeURIComponent(account.id)}/usage`, { method: "POST" })))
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
      setListing(await request<Listing>("/api/agy-accounts/select", {
        method: "POST",
        body: JSON.stringify({ accountId, scope, workspaceId, sessionId })
      }));
    }),
    refresh: (account: AgyAccount) => run(account.id, async () => {
      await request(`/api/agy-accounts/${encodeURIComponent(account.id)}/refresh`, { method: "POST" });
      await load();
    }),
    remove: (account: AgyAccount) => {
      const suffix = account.configDir ? " This logs it out and removes its isolated Antigravity directory." : " Your computer's default Antigravity login stays intact.";
      if (!window.confirm(`Remove Antigravity account ${account.name}?${suffix}`)) return Promise.resolve();
      return run(account.id, async () => {
        setListing(await request<Listing>(`/api/agy-accounts/${encodeURIComponent(account.id)}?${query}`, { method: "DELETE" }));
      });
    }
  };
}

export type AgyAccounts = ReturnType<typeof useAgyAccounts>;

/** "Antigravity login" tab of the Settings › Accounts add/login panel. */
export function AgyLoginForm({ agy, accountName, onAccountNameChange, targetAccount, onComplete }: {
  agy: AgyAccounts;
  accountName: string;
  onAccountNameChange: (name: string) => void;
  targetAccount: AgyAccount | null;
  onComplete: () => void;
}) {
  const [login, setLogin] = useState<LoginState | null>(null);
  const [loginCode, setLoginCode] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const autoStartedFor = useRef<string | null>(null);

  async function startLogin(useDefaultLogin = false) {
    setStarting(true);
    setError("");
    try {
      if (targetAccount) {
        const result = await request<{ login: Omit<LoginState, "accountId"> }>(`/api/agy-accounts/${encodeURIComponent(targetAccount.id)}/login`, { method: "POST" });
        setLogin({ ...result.login, accountId: targetAccount.id });
      } else {
        const result = await request<Listing & { account: AgyAccount; login: Omit<LoginState, "accountId"> | null }>("/api/agy-accounts", {
          method: "POST",
          body: JSON.stringify({
            name: accountName.trim() || (useDefaultLogin ? "Antigravity (Local)" : ""),
            workspaceId: agy.workspaceId,
            sessionId: agy.sessionId,
            useDefaultLogin
          })
        });
        agy.setListing(result);
        if (useDefaultLogin) {
          if (result.account.loggedIn) {
            onComplete();
          } else {
            setError(result.account.quotaError ?? "No active Antigravity login was found on this computer. Sign in with Google instead.");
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
    const finish = async () => {
      await agy.load();
      if (!cancelled) onComplete();
    };
    const poll = async () => {
      try {
        const status = await request<{ complete: boolean } & LoginState>(`/api/agy-accounts/login/${encodeURIComponent(login.loginId)}`);
        if (cancelled) return;
        if (status.complete) {
          await finish();
          return;
        }
        setLogin((current) => current && current.loginId === login.loginId
          ? { ...current, loginUrl: status.loginUrl, output: status.output, exited: status.exited }
          : current);
      } catch (pollError) {
        if (cancelled) return;
        if (pollError instanceof ApiError && pollError.status === 404) {
          if (await accountLoggedIn(login.accountId)) {
            await finish();
            return;
          }
          if (cancelled) return;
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

  async function sendCode(event: FormEvent) {
    event.preventDefault();
    if (!login || !loginCode.trim()) return;
    try {
      await request(`/api/agy-accounts/login/${encodeURIComponent(login.loginId)}/code`, { method: "POST", body: JSON.stringify({ code: loginCode }) });
      setLoginCode("");
    } catch (codeError) {
      setError(messageOf(codeError));
    }
  }

  return (
    <div className="account-login-form">
      <label>
        <span>Account name</span>
        <input value={targetAccount?.name ?? accountName} onChange={(event) => onAccountNameChange(event.target.value)} placeholder="Antigravity Pro" readOnly={Boolean(targetAccount)} autoFocus />
      </label>
      {login && (
        <div className="login-link-panel claude-login-panel">
          <span>Login link</span>
          {login.loginUrl
            ? <a href={login.loginUrl} target="_blank" rel="noreferrer">{login.loginUrl}</a>
            : <span>Waiting for the Google login link… If nothing appears, run this in Terminal:</span>}
          {!login.loginUrl && <code>{login.manualCommand}</code>}
          {login.exited && login.output && <pre>{login.output}</pre>}
          <form className="device-code-row" onSubmit={(event) => void sendCode(event)}>
            <span>Complete Google sign-in in the browser, then paste the authorization code or callback URL here.</span>
            <input value={loginCode} onChange={(event) => setLoginCode(event.target.value)} placeholder="Authorization code or callback URL" aria-label="Antigravity login code" />
            <button className="secondary" type="submit" disabled={!loginCode.trim()}>Send</button>
          </form>
        </div>
      )}
      {error && <p className="claude-login-error" role="alert">{error}</p>}
      <div className="account-login-actions">
        {!targetAccount && !login && (
          <button className="secondary" type="button" onClick={() => void startLogin(true)} disabled={starting}>
            Use computer login
          </button>
        )}
        <button className="secondary" type="button" onClick={() => void startLogin(false)} disabled={(!targetAccount && !accountName.trim()) || starting || Boolean(login)}>
          {starting ? <Loader2 className="spin" aria-hidden="true" /> : <UserPlus aria-hidden="true" />}
          Sign in with Google
        </button>
      </div>
    </div>
  );
}

/** Antigravity rows of the Settings › Workspace accounts table. */
export function AgyAccountRows({ agy, onRelogin }: { agy: AgyAccounts; onRelogin: (account: AgyAccount) => void }) {
  return (
    <>
      {agy.accounts.map((account) => {
        const busy = agy.busyId === account.id;
        return (
          <div key={account.id} className="load-balance-row agy-account-row" role="row">
            <span className="claude-account-no-lb" title={AGY_NO_LOAD_BALANCE} aria-label={AGY_NO_LOAD_BALANCE}>—</span>
            <span>
              <strong>{account.name}</strong>
              <small>Antigravity · {account.email ?? (account.loggedIn ? (account.configDir ? "Isolated login" : "Local login") : "Not logged in")}{account.subscriptionType ? ` · ${account.subscriptionType}` : ""}</small>
            </span>
            <span>{formatAgyRemaining(account)}</span>
            <span>{formatAgyReset(account)}</span>
            <span>{formatAgyStatus(account, agy.listing?.effectiveAccountId ?? null)}</span>
            <span className="settings-account-actions">
              <button className="secondary" type="button" onClick={() => onRelogin(account)} disabled={Boolean(agy.busyId)} aria-label={`Relogin ${account.name}`}>Relogin</button>
              <button className="settings-delete-account" type="button" onClick={() => void agy.remove(account)} disabled={Boolean(agy.busyId)} title={`Delete ${account.name}`} aria-label={`Delete ${account.name}`}>
                {busy ? <Loader2 className="spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
              </button>
            </span>
          </div>
        );
      })}
      {agy.error && <p className="claude-login-error" role="alert">{agy.error}</p>}
    </>
  );
}

/** Header account popover: choose which Antigravity account runs Antigravity models. */
export function AgyAccountsSection({ agy, onLogin }: { agy: AgyAccounts; onLogin: (account: AgyAccount) => void }) {
  const { listing, accounts, busyId, sessionId } = agy;
  return (
    <section className="agy-accounts-section" aria-label="Antigravity accounts">
      <header className="agy-accounts-header">
        <strong>Antigravity</strong>
        <small>Used for Gemini / AGY models · not in load balancing</small>
      </header>
      <div className="claude-accounts-list">
        {accounts.map((account) => {
          const effective = listing?.effectiveAccountId === account.id;
          const pinned = listing?.sessionAccountId === account.id;
          const quota = account.quotaSnapshot;
          const limited = isAgyLimited(account);
          return (
            <article key={account.id} className="account-popover-card agy-account-card" data-selected={effective}>
              <button type="button" className="account-popover-select" onClick={() => void agy.select(account.id, "workspace")} disabled={busyId === account.id} title="Use for Antigravity models in this workspace">
                <span className="account-popover-identity">
                  <strong>{account.name}{pinned ? " · this session" : listing?.workspaceAccountId === account.id ? " · workspace" : ""}</strong>
                  <small>{account.email ?? (account.loggedIn ? (account.configDir ? "Isolated login" : "Local login") : "Not logged in")}{account.subscriptionType ? ` · ${account.subscriptionType}` : ""}</small>
                </span>
                <span className="account-popover-quota">
                  {limited && <span>Limit <strong>0%</strong><small>Reset: {formatQuotaWindowReset({ resetAt: quota?.limitResetsAt ?? null }, "relative")}</small></span>}
                  {!limited && !account.quotaError && quota?.fiveHour && <span>5hr <strong>{formatQuotaPercent(agyQuotaWindow(quota.fiveHour))}</strong><small>Auto reset: {formatQuotaWindowReset({ resetAt: quota.fiveHour.resetsAt }, "relative")}</small></span>}
                  {!limited && !account.quotaError && quota?.weekly && <span>Weekly <strong>{formatQuotaPercent(agyQuotaWindow(quota.weekly))}</strong><small>Reset: {formatQuotaWindowReset({ resetAt: quota.weekly.resetsAt }, "dateTime")}</small></span>}
                  {!limited && (account.quotaError || (!quota?.fiveHour && !quota?.weekly)) && <span title={account.quotaError ?? quota?.reportText}>{account.loggedIn ? "Usage unavailable" : "—"}</span>}
                </span>
              </button>
              <div className="claude-account-actions">
                {!account.loggedIn && <button type="button" className="account-popover-login" onClick={() => onLogin(account)}>Log in</button>}
                {sessionId && (pinned
                  ? <button type="button" onClick={() => void agy.select(null, "session")} disabled={Boolean(busyId)}>Unpin session</button>
                  : <button type="button" onClick={() => void agy.select(account.id, "session")} disabled={Boolean(busyId)}>Use in this session</button>)}
                <button type="button" className="ghost-icon" onClick={() => void agy.refresh(account)} disabled={busyId === account.id} title="Refresh login and usage" aria-label={`Refresh ${account.name}`}>
                  <RefreshCw className={busyId === account.id ? "spin" : undefined} aria-hidden="true" />
                </button>
              </div>
              {account.quotaError && <small className="account-popover-error claude-account-error">{account.quotaError}</small>}
            </article>
          );
        })}
        {listing && accounts.length === 0 && (
          <p className="account-popover-empty">No Antigravity accounts. Add one in Settings › Accounts; until then Antigravity models use this computer's default `agy` login.</p>
        )}
      </div>
      {agy.error && <small className="account-popover-error claude-account-error">{agy.error}</small>}
    </section>
  );
}

function isAgyLimited(account: AgyAccount, now = Date.now()) {
  const quota = account.quotaSnapshot;
  return quota?.status === "rejected" && (quota.limitResetsAt ?? 0) > now;
}

function agyWindows(account: AgyAccount) {
  const quota = account.quotaSnapshot;
  return [quota?.fiveHour, quota?.weekly].filter((window): window is QuotaWindow => Boolean(window));
}

function isQuotaWindowExpired(window: QuotaWindow, now: number) {
  return window.resetsAt !== null && window.resetsAt <= now;
}

/** A known Google quota can change before its reset, so refresh old snapshots as well. */
export function agyUsageNeedsRefresh(account: AgyAccount, now = Date.now()) {
  if (!account.loggedIn) return false;
  const updatedAt = Date.parse(account.quotaUpdatedAt ?? "");
  const windows = agyWindows(account);
  return !Number.isFinite(updatedAt)
    || now - updatedAt >= AGY_USAGE_AUTO_REFRESH_MS
    || windows.length === 0
    || windows.every((window) => window.usedPercent === null)
    || windows.some((window) => isQuotaWindowExpired(window, now));
}

export function formatAgyRemaining(account: AgyAccount, now = Date.now()) {
  if (!account.loggedIn) return "—";
  if (isAgyLimited(account, now)) return "0%";
  if (account.quotaError) return "Error";
  const used = agyWindows(account).flatMap((window) => window.usedPercent === null || isQuotaWindowExpired(window, now) ? [] : [window.usedPercent]);
  if (used.length === 0) return "Unknown";
  return `${Math.round(Math.max(0, 100 - Math.max(...used)))}%`;
}

export function formatAgyReset(account: AgyAccount, now = Date.now()) {
  if (!account.loggedIn) return "—";
  const resetAt = isAgyLimited(account, now)
    ? account.quotaSnapshot?.limitResetsAt ?? null
    : Math.min(...agyWindows(account).flatMap((window) => window.resetsAt ? [window.resetsAt] : []));
  if (resetAt && Number.isFinite(resetAt)) return formatTimestampShort(new Date(resetAt).toISOString());
  return account.quotaUpdatedAt ? formatTimestampShort(account.quotaUpdatedAt) : "Unknown";
}

export function formatAgyStatus(account: AgyAccount, effectiveAccountId: string | null, now = Date.now()) {
  if (!account.loggedIn) return "Logged out";
  if (isAgyLimited(account, now)) return "Limited";
  if (account.quotaError) return agyWindows(account).length > 0 ? "Stale" : "Error";
  return account.id === effectiveAccountId ? "Active" : "Ready";
}

/** Adapts an Antigravity window to the Codex/Claude quota-window shape for the account popover. */
export function agyQuotaWindow(window: QuotaWindow, now = Date.now()) {
  return window.usedPercent === null || isQuotaWindowExpired(window, now)
    ? null
    : { remaining: Math.max(0, Math.min(100, 100 - window.usedPercent)), resetAt: window.resetsAt };
}

async function accountLoggedIn(accountId: string) {
  try {
    const result = await request<{ account: AgyAccount | null }>(`/api/agy-accounts/${encodeURIComponent(accountId)}/refresh`, { method: "POST" });
    return Boolean(result.account?.loggedIn);
  } catch {
    return false;
  }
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
