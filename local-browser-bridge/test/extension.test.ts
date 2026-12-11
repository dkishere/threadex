import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("selected element innerText survives compact context serialization with a 128 character limit", async () => {
  const content = await readFile("extension/content.js", "utf8");
  const captureSource = content.slice(content.indexOf("    function summarizeElementInnerText("), content.indexOf("    function pageValuesForUrl("));
  const stored: unknown[] = [];
  const capture = runInNewContext(`${captureSource}\ncaptureContext`, {
    Intl,
    location: { href: "https://example.com/" },
    document: { title: "Selected element test" },
    getSelection: () => null,
    cssPath: () => "main > p",
    pageValuesForUrl: () => null,
    send: async (message: unknown) => { stored.push(message); return {}; },
  });
  const cases = [
    { input: "", expected: "" },
    { input: " \n\t ", expected: "" },
    { input: " Hello\n\t world\u00a0! ", expected: "Hello world !" },
    { input: "a".repeat(128), expected: "a".repeat(128) },
    { input: "a".repeat(129), expected: "a".repeat(128) },
    { input: "中".repeat(129), expected: "中".repeat(128) },
    { input: "😀".repeat(129), expected: "😀".repeat(128) },
    { input: "a".repeat(127) + "👩🏽‍💻", expected: "a".repeat(127) },
    { input: "a".repeat(124) + "👩🏽‍💻!", expected: "a".repeat(124) + "👩🏽‍💻" },
    { input: "a".repeat(127) + "e\u0301", expected: "a".repeat(127) },
    { input: undefined, expected: "" },
  ];
  for (const { input, expected } of cases) {
    const context = await capture({ tabId: 42, mappings: [] }, {
      tagName: "P", id: "", className: "example", getAttribute: () => null,
      innerText: input, textContent: "Hidden text must not leak into the summary", outerHTML: "<p>example</p>",
    }, { key: "context-key" });
    // Copy and Add to Threadex share this captured context; both serialize it as JSON.
    const serialized = JSON.parse(JSON.stringify(context));
    assert.equal(serialized.element.innerText, expected);
    assert.ok(Array.from(serialized.element.innerText).length <= 128);
    assert.equal(serialized.selector, "main > p");
    assert.equal(serialized["extension-context-key"], "context-key");
    assert.equal(serialized.element.className, "example");
    const snapshot = (stored.at(-1) as { snapshot: { element: { innerText: string } } }).snapshot;
    assert.equal(snapshot.element.innerText, expected);
  }
});

test("manifest installs the automatic HTTP(S) page context content script", async () => {
  const manifest = JSON.parse(await readFile("extension/manifest.json", "utf8")) as { permissions?: string[]; content_scripts?: Array<{ matches?: string[]; js?: string[] }> };
  assert.ok(manifest.permissions?.includes("scripting"));
  assert.ok(manifest.permissions?.includes("cookies"));
  assert.ok(manifest.permissions?.includes("downloads"));
  assert.deepEqual(manifest.content_scripts, [{ matches: ["http://*/*", "https://*/*"], js: ["content.js"], run_at: "document_idle", all_frames: true, match_origin_as_fallback: true }]);
  const content = await readFile("extension/content.js", "utf8");
  assert.match(content, /pageInjectionConfig/);
  assert.match(content, /browserContextReceiver/);
  assert.match(content, /injectBrowserContext/);
  assert.match(content, /data-local-browser-bridge-context-receiver/);
  assert.match(content, /Add to/);
  assert.match(content, /extension-context-key/);
  assert.doesNotMatch(content, /localStorage\./);
  assert.doesNotMatch(content, /extension-(?:page-snapshot|webp-screenshot)-key/);
  assert.match(content, /captureContextScreenshot/);
  assert.match(content, /function onPointerDown/);
  assert.match(content, /try\s*\{\s*contentGlobal\.__localBrowserBridgeContent\?\.dispose\(\);\s*\}\s*catch/);
  assert.match(content, /function dispose\(\)/);
  assert.match(content, /chrome\.runtime\.onMessage\.removeListener\(onExtensionMessage\)/);
  assert.match(content, /event\.shiftKey && event\.button === 2/);
  assert.match(content, /target\.right \+ gap/);
  assert.match(content, /function interceptMenuEvent/);
  assert.match(content, /Comment \(optional\)/);
  assert.match(content, /"user-comment": value/);
  assert.match(content, /createButton\("Copy"/);
  assert.doesNotMatch(content, /Copy to chat/);
  assert.match(content, /JSON\.stringify\(contextWithComment\(\)\)/);
  assert.doesNotMatch(content, /JSON\.stringify\(contextWithComment\(\), null, 2\)/);
  assert.match(content, /function showElementHighlight/);
  assert.match(content, /localBrowserBridgeHighlight/);
  assert.match(content, /host\.addEventListener\(eventName, interceptMenuEvent\)/);
  assert.match(content, /event\.stopImmediatePropagation\(\)/);
  assert.match(content, /\(\(\) => \{/);
  assert.doesNotMatch(content, /^export\s/m);
  const background = await readFile("extension/background.js", "utf8");
  assert.match(background, /listWindows/);
  assert.match(background, /listTargets/);
  assert.match(background, /chromeApi/);
  assert.match(background, /case "reactInspect"/);
  assert.match(background, /reactInspectExpression/);
  assert.match(background, /withReactComponents/);
  assert.match(background, /reactContextMetadata/);
  assert.match(background, /enrichPageContext/);
  assert.match(background, /"injectBrowserContext", context \}, \{ frameId: 0 \}/);
  assert.match(background, /chrome\.tabs\.captureVisibleTab/);
  assert.match(background, /contextScreenshotRetentionMs = 7 \* 24 \* 60 \* 60 \* 1_000/);
  assert.match(background, /convertToBlob\(\{ type: "image\/webp"/);
  assert.match(background, /getContextScreenshot/);
  assert.match(background, /storePageSnapshot/);
  assert.match(background, /getPageSnapshot/);
  assert.match(background, /pageSnapshotRetentionMs = 7 \* 24 \* 60 \* 60 \* 1_000/);
  assert.match(background, /chrome\.alarms\.create\(contextStorageCleanupAlarm/);
  assert.match(background, /indexedDB\.open\(contextStorageDatabaseName/);
  assert.match(background, /case "cdp"/);
  assert.match(background, /debuggerIdleTimeoutMs = 5_000/);
  assert.match(background, /chrome\.debugger\.detach/);
  assert.match(background, /scheduleDebuggerDetach\(tabId\)/);
  assert.match(background, /chrome\.debugger\.onDetach/);
  assert.match(background, /receiver: currentTabReceiver \?\? await findInjectionReceiver\(source\.tabId\)/);
  assert.doesNotMatch(background, /enabled: false, tabId: tabId, mappings: \[\], receiver: null/);
  assert.doesNotMatch(background, /contextApiUrl/);
});

test("content script marks only top-level loopback pages for local-only page features", async () => {
  const content = await readFile("extension/content.js", "utf8");
  const marker = content.slice(content.indexOf("    function markLoopbackPage("), content.indexOf("    function dispose("));
  assert.match(content, /const loopbackPageAttribute = "data-local-browser-bridge-loopback-page"/);
  assert.match(content, /document\.documentElement\.removeAttribute\(loopbackPageAttribute\)/);
  const cases = [
    { hostname: "localhost", topLevel: true, marked: true },
    { hostname: "127.0.0.1", topLevel: true, marked: true },
    { hostname: "[::1]", topLevel: true, marked: true },
    { hostname: "localhost.example.com", topLevel: true, marked: false },
    { hostname: "192.168.1.20", topLevel: true, marked: false },
    { hostname: "localhost", topLevel: false, marked: false },
  ];
  for (const { hostname, topLevel, marked } of cases) {
    const attributes = new Map<string, string>();
    const window = { top: null as unknown };
    window.top = topLevel ? window : {};
    runInNewContext(`${marker}\nmarkLoopbackPage();`, {
      window,
      location: { hostname },
      loopbackPageAttribute: "data-local-browser-bridge-loopback-page",
      loopbackHostnames: new Set(["localhost", "127.0.0.1", "[::1]"]),
      document: { documentElement: { setAttribute: (name: string, value: string) => attributes.set(name, value) } },
    });
    assert.equal(attributes.get("data-local-browser-bridge-loopback-page"), marked ? "1" : undefined, `${hostname} top=${topLevel}`);
  }
});

test("Shift+right-click selects in the receiving document and stores a frame-local reference", async () => {
  const content = await readFile("extension/content.js", "utf8");
  const background = await readFile("extension/background.js", "utf8");
  const handler = content.slice(content.indexOf("    function onContextMenu("), content.indexOf("    async function captureAndShowContextMenu("));
  const hitTesting = content.slice(content.indexOf("    function selectionTarget("), content.indexOf("    async function showContextMenu("));
  const capture = content.slice(content.indexOf("    function summarizeElementInnerText("), content.indexOf("    function pageValuesForUrl("));
  const source = background.slice(background.indexOf("function isHttpPage("), background.indexOf("async function pageInjectionConfig("));
  const store = background.slice(background.indexOf("async function storePageSnapshot("), background.indexOf("async function submitPageContext("));
  const documents = [
    { frameId: 0, url: "http://localhost:8080/", id: "top-level" },
    { frameId: 7, url: "http://localhost:8080/frame", id: "same-origin" },
    { frameId: 12, url: "http://localhost:8081/frame", id: "cross-origin" },
    { frameId: 15, url: "about:srcdoc", id: "sandboxed-srcdoc" },
    { frameId: 18, url: "about:blank", id: "about-blank" },
    { frameId: 21, url: "blob:http://localhost:8080/4e3c5a5a-0000-4000-8000-000000000001", id: "blob-frame" },
  ];
  for (const { frameId, url, id } of documents) {
    const sender = { frameId, url, tab: { id: 42, url: "http://localhost:8080/" } };
    const key = "codex-browser-bridge:context:42:test";
    const element = {
      id, tagName: "BUTTON", className: "", getAttribute: () => null,
      closest: () => null, innerText: id, textContent: id, outerHTML: `<button id="${id}">${id}</button>`,
    };
    const stored: unknown[] = [];
    const script = runInNewContext(`${source}\n${store}\n${handler}\n${hitTesting}\n${capture}
      let captured;
      function captureAndShowContextMenu(x, y, element) {
        captured = captureContext(pageContextSource(sender), element, { key });
      }
      async function send(message) {
        return storePageSnapshot(message.key, message.snapshot, sender);
      }
      ({ onContextMenu, captured: () => captured, storePageSnapshot })
    `, {
      Blob,
      Intl,
      URL,
      key,
      sender,
      location: { href: url },
      document: { title: id, elementFromPoint: () => element, querySelectorAll: () => [] },
      menuHost: undefined,
      getSelection: () => null,
      cssPath: () => `#${id}`,
      pageValuesForUrl: () => null,
      contextKeyPrefix: "codex-browser-bridge:context:",
      pageSnapshotRetentionMs: 60_000,
      record: (value: unknown) => typeof value === "object" && value !== null,
      string: (value: unknown) => String(value),
      putPageSnapshot: async (value: unknown) => { stored.push(value); },
      cleanupContextStorage: () => {},
    });
    let prevented = false;
    let stopped = false;
    const ordinaryEvent = {
      shiftKey: false, clientX: 10, clientY: 20, target: element,
      preventDefault: () => { prevented = true; },
      stopImmediatePropagation: () => { stopped = true; },
    };
    script.onContextMenu(ordinaryEvent);
    assert.equal(prevented, false);
    assert.equal(stopped, false);
    assert.equal(script.captured(), undefined);

    script.onContextMenu({ ...ordinaryEvent, shiftKey: true });
    assert.equal(prevented, true);
    assert.equal(stopped, true);
    const context = await script.captured();
    assert.equal(context.selector, `#${id}`);
    assert.equal(context.element.id, id);
    assert.equal(context.url, url);
    assert.equal(context.frameId ?? 0, frameId);
    assert.equal(context["extension-context-key"], key);
    assert.equal(stored.length, 1);
    const { snapshot } = stored[0] as { snapshot: { url: string; frameId?: number; selector: string } };
    assert.equal(snapshot.url, url);
    assert.equal(snapshot.frameId ?? 0, frameId);
    assert.equal(snapshot.selector, context.selector);
    if (frameId) {
      assert.equal(context.tabUrl, sender.tab.url);
      await assert.rejects(script.storePageSnapshot(key, { ...snapshot, frameId: undefined }, sender), /Invalid page snapshot payload/);
      if (!url.startsWith("http") || new URL(url).origin !== new URL(sender.tab.url).origin) {
        await assert.rejects(script.storePageSnapshot(key, { ...snapshot, url: sender.tab.url }, sender), /Invalid page snapshot payload/);
      }
    }
  }
});

test("storePageSnapshot and enrichPageContext accept same-origin SPA/hash URL updates and reject cross-origin spoofing", async () => {
  const background = await readFile("extension/background.js", "utf8");
  const source = background.slice(background.indexOf("function isHttpPage("), background.indexOf("async function pageInjectionConfig("));
  const store = background.slice(background.indexOf("async function storePageSnapshot("), background.indexOf("async function submitPageContext("));
  const enrich = background.slice(background.indexOf("async function enrichPageContext("), background.indexOf("async function withReactComponents("));
  const stored: Array<{ key: string; snapshot: Record<string, unknown> }> = [];
  const api = runInNewContext(`${source}\n${store}\n${enrich}\n({ storePageSnapshot, enrichPageContext })`, {
    Blob,
    URL,
    contextKeyPrefix: "codex-browser-bridge:context:",
    pageSnapshotRetentionMs: 60_000,
    record: (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value),
    string: (value: unknown) => String(value),
    putPageSnapshot: async (value: { key: string; snapshot: Record<string, unknown> }) => { stored.push(value); },
    cleanupContextStorage: () => {},
    withReactComponents: async (context: Record<string, unknown>) => context,
  });

  const sender = { frameId: 0, url: "https://app.example.com/inbox", tab: { id: 7, url: "https://app.example.com/inbox" } };
  const key = "codex-browser-bridge:context:7:spa-test";
  const sameOriginUrls = [
    "https://app.example.com/settings?tab=billing#plan",
    "https://app.example.com/inbox#section-2",
    "https://app.example.com/inbox#",
  ];
  for (const liveUrl of sameOriginUrls) {
    const snapshot = { kind: "browser-bridge-context-snapshot", tabId: 7, url: liveUrl, selector: "#save" };
    await api.storePageSnapshot(key, snapshot, sender);
    assert.equal(stored.at(-1)?.snapshot.url, liveUrl);

    const enriched = await api.enrichPageContext({ kind: "browser-bridge-context", tabId: 7, url: liveUrl, selector: "#save" }, sender);
    assert.equal(enriched.url, liveUrl);
  }

  const invalidUrls = [
    "https://evil.example.com/inbox",
    "http://app.example.com/inbox",
    "https://app.example.com:8443/inbox",
    "about:srcdoc",
    "about:blank",
    "javascript:alert(1)",
    "not-a-url",
  ];
  for (const badUrl of invalidUrls) {
    await assert.rejects(
      api.storePageSnapshot(key, { kind: "browser-bridge-context-snapshot", tabId: 7, url: badUrl }, sender),
      /Invalid page snapshot payload/
    );
    const enriched = await api.enrichPageContext({ kind: "browser-bridge-context", tabId: 7, url: badUrl }, sender);
    assert.equal(enriched.url, sender.url);
  }

  const srcdocSender = { frameId: 9, url: "about:srcdoc", tab: { id: 7, url: "http://127.0.0.1:8184/__bdd/#explore&tab=patch" } };
  await api.storePageSnapshot(key, { kind: "browser-bridge-context-snapshot", tabId: 7, frameId: 9, url: "about:srcdoc#node-1", selector: "#node-1" }, srcdocSender);
  assert.equal(stored.at(-1)?.snapshot.url, "about:srcdoc#node-1");
  const enrichedSrcdoc = await api.enrichPageContext({ kind: "browser-bridge-context", tabId: 7, url: "about:srcdoc#node-1", selector: "#node-1" }, srcdocSender);
  assert.equal(enrichedSrcdoc.url, "about:srcdoc#node-1");
  assert.equal(enrichedSrcdoc.frameId, 9);
  assert.equal(enrichedSrcdoc.tabUrl, "http://127.0.0.1:8184/__bdd/#explore&tab=patch");

  for (const badSubframeUrl of ["about:blank", "http://127.0.0.1:8184/__bdd/", "https://evil.example.com/", "file:///etc/passwd"]) {
    await assert.rejects(
      api.storePageSnapshot(key, { kind: "browser-bridge-context-snapshot", tabId: 7, frameId: 9, url: badSubframeUrl }, srcdocSender),
      /Invalid page snapshot payload/
    );
    const fallback = await api.enrichPageContext({ kind: "browser-bridge-context", tabId: 7, url: badSubframeUrl }, srcdocSender);
    assert.equal(fallback.url, "about:srcdoc");
  }

  const topLevelSrcdocSender = { frameId: 0, url: "about:srcdoc", tab: { id: 7, url: "http://127.0.0.1:8184/__bdd/" } };
  await assert.rejects(
    api.storePageSnapshot(key, { kind: "browser-bridge-context-snapshot", tabId: 7, url: "about:srcdoc" }, topLevelSrcdocSender),
    /Page snapshot requires an HTTP\(S\) page/
  );
});

test("Shift+right-click context menu stays inside the visible viewport across edges, corners, small viewports, visualViewport, and iframes", async () => {
  const content = await readFile("extension/content.js", "utf8");
  const positioningSource = content.slice(
    content.indexOf("    function windowViewportBounds("),
    content.indexOf("    function interceptMenuEvent(")
  );
  assert.ok(positioningSource.includes("function positionMenu("));
  assert.ok(positioningSource.includes("function clampOpenMenuToViewport("));
  assert.match(content, /overflow:auto;overscroll-behavior:contain/);
  assert.match(content, /flex-wrap:wrap/);
  assert.match(content, /positionMenu\(loading, x, y, element\)/);

  type FakeStyle = {
    left: string;
    top: string;
    maxWidth: string;
    maxHeight: string;
    vars: Map<string, string>;
    setProperty: (name: string, value: string) => void;
  };
  const makeHost = (menuWidth: number, menuHeight: number, opts?: { initialLeft?: number; initialTop?: number; shrinkNearRight?: number }) => {
    const vars = new Map<string, string>();
    const style: FakeStyle = {
      left: `${opts?.initialLeft ?? 0}px`,
      top: `${opts?.initialTop ?? 0}px`,
      maxWidth: "",
      maxHeight: "",
      vars,
      setProperty: (name: string, value: string) => { vars.set(name, value); },
    };
    const host = {
      style,
      getBoundingClientRect: () => {
        const left = Number.parseFloat(style.left) || 0;
        const top = Number.parseFloat(style.top) || 0;
        const maxW = Number.parseFloat(style.maxWidth);
        const maxH = Number.parseFloat(style.maxHeight);
        // Simulate browser shrink-to-fit distortion if left wasn't reset before measuring.
        const availableRight = opts?.shrinkNearRight ? Math.max(80, opts.shrinkNearRight - left) : Infinity;
        const width = Math.min(menuWidth, Number.isFinite(maxW) ? maxW : Infinity, availableRight);
        const height = Math.min(menuHeight, Number.isFinite(maxH) ? maxH : Infinity);
        return { left, top, right: left + width, bottom: top + height, width, height };
      },
    };
    return host;
  };

  const makeTarget = (left: number, top: number, width: number, height: number) => ({
    getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
  });

  // 1. All 4 corners, 4 mid-edges, and full-viewport target on a standard viewport with scrollbars.
  {
    const win: Record<string, unknown> = {
      innerWidth: 1015,
      innerHeight: 615,
      document: { documentElement: { clientWidth: 1000, clientHeight: 600 } },
    };
    win.top = win;
    win.parent = win;
    const api = runInNewContext(`let menuHost;\n${positioningSource}\n({ positionMenu, clampOpenMenuToViewport, setMenuHost: (h) => { menuHost = h; } })`, { window: win });
    const scenarios = [
      { name: "top-left", x: 10, y: 10, target: makeTarget(2, 2, 40, 30) },
      { name: "top-right", x: 990, y: 10, target: makeTarget(958, 2, 40, 30) },
      { name: "bottom-left", x: 10, y: 590, target: makeTarget(2, 568, 40, 30) },
      { name: "bottom-right", x: 990, y: 590, target: makeTarget(958, 568, 40, 30) },
      { name: "top-mid", x: 500, y: 8, target: makeTarget(480, 2, 40, 30) },
      { name: "bottom-mid", x: 500, y: 592, target: makeTarget(480, 568, 40, 30) },
      { name: "left-mid", x: 8, y: 300, target: makeTarget(2, 285, 40, 30) },
      { name: "right-mid", x: 992, y: 300, target: makeTarget(958, 285, 40, 30) },
      { name: "full-viewport-left-click", x: 24, y: 24, target: makeTarget(0, 0, 1000, 600) },
      { name: "full-viewport-right-click", x: 980, y: 580, target: makeTarget(0, 0, 1000, 600) },
    ];
    for (const s of scenarios) {
      const host = makeHost(340, 220, { initialLeft: s.x, initialTop: s.y, shrinkNearRight: 1000 });
      api.positionMenu(host, s.x, s.y, s.target);
      const left = Number.parseFloat(host.style.left);
      const top = Number.parseFloat(host.style.top);
      assert.ok(left >= 12, `${s.name} left=${left}`);
      assert.ok(top >= 12, `${s.name} top=${top}`);
      assert.ok(left + 340 <= 1000 - 12, `${s.name} right=${left + 340}`);
      assert.ok(top + 220 <= 600 - 12, `${s.name} bottom=${top + 220}`);
    }
    // Full-viewport left-side click should stay near the pointer instead of jumping to the far right edge.
    const fullLeftHost = makeHost(340, 220);
    api.positionMenu(fullLeftHost, 24, 24, makeTarget(0, 0, 1000, 600));
    assert.ok(Number.parseFloat(fullLeftHost.style.left) < 100);
  }

  // 2. Small viewport where menu natural size exceeds viewport width & height.
  {
    const win: Record<string, unknown> = {
      innerWidth: 260,
      innerHeight: 160,
      document: { documentElement: { clientWidth: 260, clientHeight: 160 } },
    };
    win.top = win;
    win.parent = win;
    const api = runInNewContext(`let menuHost;\n${positioningSource}\n({ positionMenu })`, { window: win });
    const host = makeHost(340, 260, { initialLeft: 250, initialTop: 150 });
    api.positionMenu(host, 250, 150, makeTarget(220, 130, 36, 26));
    const rect = host.getBoundingClientRect();
    assert.ok(rect.left >= 0 && rect.right <= 260, `small width rect=${JSON.stringify(rect)}`);
    assert.ok(rect.top >= 0 && rect.bottom <= 160, `small height rect=${JSON.stringify(rect)}`);
    assert.equal(host.style.vars.get("--lbb-max-width"), "244px");
    assert.equal(host.style.vars.get("--lbb-max-height"), "144px");
  }

  // 3. Pinch-zoomed & panned visualViewport.
  {
    const win: Record<string, unknown> = {
      innerWidth: 1200,
      innerHeight: 800,
      document: { documentElement: { clientWidth: 1200, clientHeight: 800 } },
      visualViewport: { offsetLeft: 200, offsetTop: 150, width: 500, height: 320 },
    };
    win.top = win;
    win.parent = win;
    const api = runInNewContext(`let menuHost;\n${positioningSource}\n({ positionMenu })`, { window: win });
    const host = makeHost(340, 210);
    api.positionMenu(host, 690, 460, makeTarget(660, 440, 30, 24));
    const left = Number.parseFloat(host.style.left);
    const top = Number.parseFloat(host.style.top);
    assert.ok(left >= 212 && left + 340 <= 700 - 12, `visualViewport X left=${left}`);
    assert.ok(top >= 162 && top + 210 <= 470 - 12, `visualViewport Y top=${top}`);
  }

  // 4. Tall same-origin iframe scrolled inside parent window.
  {
    const parentWin: Record<string, unknown> = {
      innerWidth: 900,
      innerHeight: 500,
      document: { documentElement: { clientWidth: 900, clientHeight: 500 } },
    };
    parentWin.top = parentWin;
    parentWin.parent = parentWin;
    const childWin: Record<string, unknown> = {
      innerWidth: 800,
      innerHeight: 1600,
      document: { documentElement: { clientWidth: 800, clientHeight: 1600 } },
      top: parentWin,
      parent: parentWin,
      frameElement: {
        clientLeft: 0,
        clientTop: 0,
        getBoundingClientRect: () => ({ left: 0, top: -600, right: 800, bottom: 1000, width: 800, height: 1600 }),
      },
    };
    const api = runInNewContext(`let menuHost;\n${positioningSource}\n({ positionMenu })`, { window: childWin });
    const host = makeHost(340, 210);
    api.positionMenu(host, 750, 1080, makeTarget(720, 1050, 60, 30));
    const left = Number.parseFloat(host.style.left);
    const top = Number.parseFloat(host.style.top);
    // Visible slice of childWin in parentWin is y in [600, 1100], x in [0, 800].
    assert.ok(left >= 12 && left + 340 <= 800 - 12, `iframe X left=${left}`);
    assert.ok(top >= 612 && top + 210 <= 1100 - 12, `iframe Y top=${top}`);
  }

  // 5. Sandboxed/cross-origin iframe where frameElement throws falls back safely to own viewport.
  {
    const childWin: Record<string, unknown> = {
      innerWidth: 600,
      innerHeight: 400,
      document: { documentElement: { clientWidth: 600, clientHeight: 400 } },
      top: {},
      parent: {},
    };
    Object.defineProperty(childWin, "frameElement", { get() { throw new Error("SecurityError"); } });
    const api = runInNewContext(`let menuHost;\n${positioningSource}\n({ positionMenu })`, { window: childWin });
    const host = makeHost(340, 210);
    api.positionMenu(host, 590, 390, makeTarget(560, 360, 30, 30));
    const left = Number.parseFloat(host.style.left);
    const top = Number.parseFloat(host.style.top);
    assert.ok(left >= 12 && left + 340 <= 600 - 12, `cross-origin X left=${left}`);
    assert.ok(top >= 12 && top + 210 <= 400 - 12, `cross-origin Y top=${top}`);
  }

  // 6. clampOpenMenuToViewport re-clamps when menu grows (e.g. notice appended) or viewport shrinks.
  {
    const win: Record<string, unknown> = {
      innerWidth: 1000,
      innerHeight: 600,
      document: { documentElement: { clientWidth: 1000, clientHeight: 600 } },
    };
    win.top = win;
    win.parent = win;
    const api = runInNewContext(`let menuHost;\n${positioningSource}\n({ clampOpenMenuToViewport, setMenuHost: (h) => { menuHost = h; } })`, { window: win });
    // Menu was sitting at bottom edge (top=368, height=220 -> bottom=588), then notice adds 60px (height=280).
    const host = makeHost(340, 280, { initialLeft: 648, initialTop: 368 });
    api.setMenuHost(host);
    api.clampOpenMenuToViewport();
    assert.equal(Number.parseFloat(host.style.top), 600 - 280 - 12);
    assert.equal(Number.parseFloat(host.style.left), 648);
  }
});

test("React inspection only reports component and source metadata", async () => {
  const source = await readFile("extension-src/reactInspect.ts", "utf8");
  assert.match(source, /__reactFiber\$/);
  assert.match(source, /_debugSource/);
  assert.match(source, /_debugStack/);
  assert.match(source, /elementSourceStack/);
  assert.match(source, /creationSource/);
  assert.doesNotMatch(source, /fetch\(/);
  assert.match(source, /sourceLocationAvailable/);
  assert.doesNotMatch(source, /memoizedProps/);
  assert.doesNotMatch(source, /memoizedState/);
});
