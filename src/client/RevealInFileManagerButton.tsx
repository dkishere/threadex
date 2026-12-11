import { useState, useSyncExternalStore } from "react";
import { FolderSearch } from "lucide-react";

/** Set by the Local Browser Bridge content script on top-level localhost / 127.0.0.1 / [::1] pages. */
export const localBrowserBridgeLoopbackPageAttribute = "data-local-browser-bridge-loopback-page";

export function isLocalBrowserBridgeLoopbackPage(root: Element = document.documentElement) {
  return root.getAttribute(localBrowserBridgeLoopbackPageAttribute) === "1";
}

function subscribeToLoopbackPageAttribute(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [localBrowserBridgeLoopbackPageAttribute] });
  return () => observer.disconnect();
}

/**
 * True only while the Browser Bridge extension reports that this page is
 * served from this computer. A UI hint only; the server still enforces loopback.
 */
export function useLocalBrowserBridgeLoopbackPage() {
  return useSyncExternalStore(subscribeToLoopbackPageAttribute, () => isLocalBrowserBridgeLoopbackPage(), () => false);
}

export function fileManagerName(platformDescription: string) {
  if (/mac/i.test(platformDescription)) return "Finder";
  if (/win/i.test(platformDescription)) return "Explorer";
  return "file manager";
}

function browserPlatformDescription() {
  const userAgentData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return userAgentData?.platform || navigator.platform || navigator.userAgent;
}

export function RevealInFileManagerButton({ sessionId, path }: { sessionId?: string | null; path: string }) {
  const isLoopbackPage = useLocalBrowserBridgeLoopbackPage();
  const [revealError, setRevealError] = useState<string | null>(null);
  if (!isLoopbackPage || !sessionId) return null;

  const revealLabel = `Show in ${fileManagerName(browserPlatformDescription())}`;
  const label = revealError ? `${revealLabel} failed: ${revealError}` : revealLabel;
  return (
    <>
    {revealError && <span className="file-change-reveal-error" role="status">{revealError}</span>}
    <button
      className="file-change-copy file-change-reveal"
      type="button"
      title={label}
      aria-label={label}
      data-state={revealError ? "error" : undefined}
      onClick={async (event) => {
        event.stopPropagation();
        setRevealError(null);
        try {
          const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/reveal-in-file-manager`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path })
          });
          if (!response.ok) {
            const body = await response.json().catch(() => null) as { error?: string } | null;
            setRevealError(body?.error ?? `Request failed (${response.status}).`);
          }
        } catch (error) {
          setRevealError(error instanceof Error ? error.message : String(error));
        }
      }}
    >
      <FolderSearch aria-hidden="true" />
    </button>
    </>
  );
}
