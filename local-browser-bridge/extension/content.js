"use strict";
// Chrome may run this file once through the manifest and again while the
// background worker restores content scripts after an extension reload. Keep
// every runtime binding private to this evaluation so the second run does not
// conflict with the first script's global lexical declarations.
(() => {
    const contentGlobal = globalThis;
    const contextKeyPrefix = "codex-browser-bridge:context:";
    const receiverAttribute = "data-local-browser-bridge-context-receiver";
    const injectionEvent = "local-browser-bridge:inject-context";
    const injectionResultEvent = "local-browser-bridge:inject-context-result";
    // Tells a page that this extension is installed and the page itself is served
    // from this computer, so local-only conveniences (such as revealing a file in
    // Finder) can be offered. It is a UI hint, not a security boundary: servers
    // must still verify that requests come from loopback.
    const loopbackPageAttribute = "data-local-browser-bridge-loopback-page";
    const loopbackHostnames = new Set(["localhost", "127.0.0.1", "[::1]"]);
    let active = true;
    let menuHost;
    let highlightHost;
    let highlightedElement;
    const menuInteractionEvents = [
        "auxclick",
        "click",
        "dblclick",
        "focusin",
        "focusout",
        "keydown",
        "keypress",
        "keyup",
        "mousedown",
        "mouseup",
        "pointerdown",
        "pointerup",
        "pointercancel",
        "touchstart",
        "touchend",
        "touchcancel",
        "wheel"
    ];
    try {
        contentGlobal.__localBrowserBridgeContent?.dispose();
    }
    catch { /* A reloaded extension invalidates the previous runtime object. */ }
    for (const stale of document.querySelectorAll("[data-local-browser-bridge-menu],[data-local-browser-bridge-highlight],[data-local-browser-bridge-selection],[data-codex-browser-bridge-menu]"))
        stale.remove();
    const controller = { dispose };
    contentGlobal.__localBrowserBridgeContent = controller;
    markLoopbackPage();
    chrome.runtime.onMessage.addListener(onExtensionMessage);
    void initialize();
    function markLoopbackPage() {
        if (window === window.top && loopbackHostnames.has(location.hostname))
            document.documentElement.setAttribute(loopbackPageAttribute, "1");
    }
    function dispose() {
        if (!active)
            return;
        active = false;
        try {
            chrome.runtime.onMessage.removeListener(onExtensionMessage);
        }
        catch { /* Previous extension runtime may already be invalid. */ }
        document.removeEventListener("contextmenu", onContextMenu, { capture: true });
        document.removeEventListener("pointerdown", onPointerDown, { capture: true });
        document.removeEventListener("keydown", onKeyDown, { capture: true });
        closeMenu();
        if (window === window.top)
            document.documentElement.removeAttribute(loopbackPageAttribute);
        if (contentGlobal.__localBrowserBridgeContent === controller)
            delete contentGlobal.__localBrowserBridgeContent;
    }
    function onExtensionMessage(message, _sender, sendResponse) {
        const record = message && typeof message === "object" && !Array.isArray(message) ? message : null;
        if (record?.type === "browserContextReceiver") {
            sendResponse({ name: document.documentElement.getAttribute(receiverAttribute) });
            return;
        }
        if (record?.type !== "injectBrowserContext")
            return;
        const receiverName = document.documentElement.getAttribute(receiverAttribute);
        const context = record.context;
        if (!receiverName || !context || typeof context !== "object" || Array.isArray(context)) {
            sendResponse({ ok: false });
            return;
        }
        const requestId = crypto.randomUUID();
        const timeout = setTimeout(() => finish({ ok: false, error: "Threadex did not confirm the attachment. Check its tab before trying again." }), 60_000);
        function onResult(event) {
            if (!(event instanceof CustomEvent) || typeof event.detail !== "string")
                return;
            try {
                const result = JSON.parse(event.detail);
                if (result.requestId === requestId)
                    finish(result);
            }
            catch { /* Ignore unrelated page events. */ }
        }
        function finish(result) {
            clearTimeout(timeout);
            document.removeEventListener(injectionResultEvent, onResult);
            sendResponse({ ok: result.ok === true, error: result.error });
        }
        document.addEventListener(injectionResultEvent, onResult);
        document.dispatchEvent(new CustomEvent(injectionEvent, { detail: JSON.stringify({ requestId, context }) }));
        return true;
    }
    async function initialize() {
        try {
            const enabled = await send({ type: "pageSelectionAvailable" });
            if (!active || !enabled)
                return;
            document.addEventListener("contextmenu", onContextMenu, { capture: true });
            document.addEventListener("pointerdown", onPointerDown, { capture: true });
            document.addEventListener("keydown", onKeyDown, { capture: true });
        }
        catch {
            // Extension reloads and service-worker wakeups are retried by the next injection.
        }
    }
    function onContextMenu(event) {
        if (menuHost?.contains(event.target)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        if (!event.shiftKey)
            return;
        event.preventDefault();
        event.stopImmediatePropagation();
        // Let Chrome route the gesture to the document under the pointer before
        // looking for disabled controls within that document.
        const element = selectionTarget(event.clientX, event.clientY);
        void captureAndShowContextMenu(event.clientX, event.clientY, element);
    }
    async function captureAndShowContextMenu(x, y, element) {
        closeMenu();
        let screenshot;
        try {
            screenshot = await send({ type: "captureContextScreenshot" });
        }
        catch {
            // A denied or unavailable screenshot must not block page-context capture.
        }
        if (active)
            await showContextMenu(x, y, element.isConnected ? element : document.documentElement, screenshot);
    }
    function onPointerDown(event) {
        if (event.shiftKey && event.button === 2 && !menuHost?.contains(event.target)) {
            // Stop the host page from turning a Shift+right-click gesture into a text
            // selection or another page-owned pointer interaction before contextmenu.
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
        }
        if (!menuHost)
            return;
        if (!menuHost.contains(event.target)) {
            closeMenu();
            return;
        }
        // Let controls in the shadow tree receive focus. The host's own listeners
        // stop their events before they bubble into the page UI.
    }
    function onKeyDown(event) {
        if (!menuHost || event.key !== "Escape")
            return;
        event.preventDefault();
        event.stopImmediatePropagation();
        closeMenu();
    }
    function selectionTarget(x, y) {
        const hit = document.elementFromPoint(x, y) ?? document.documentElement;
        // Disabled controls often opt out of hit testing. Only consider controls
        // beneath the hit's ancestry, so unrelated overlapping UI cannot win.
        const controls = [...document.querySelectorAll(":disabled,[aria-disabled='true']")];
        const candidates = controls.filter((element) => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return hit.contains(element) && style.visibility !== "hidden" && style.display !== "none" &&
                rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
        });
        candidates.sort((a, b) => {
            const left = a.getBoundingClientRect();
            const right = b.getBoundingClientRect();
            return left.width * left.height - right.width * right.height;
        });
        return hit.closest(":disabled,[aria-disabled='true']") ?? candidates[0] ?? hit;
    }
    async function showContextMenu(x, y, element, screenshot) {
        closeMenu();
        showElementHighlight(element);
        const loading = createMenu(x, y, element);
        loading.shadowRoot?.append(createStatus("Loading page context…"));
        positionMenu(loading, x, y, element);
        try {
            const config = await send({ type: "pageInjectionConfig" });
            if (!config.enabled) {
                closeMenu();
                return;
            }
            const capturedContext = await captureContext(config, element, screenshot);
            const context = await send({ type: "enrichPageContext", context: capturedContext });
            const shadow = menuHost?.shadowRoot;
            if (!shadow || menuHost !== loading)
                return;
            shadow.replaceChildren(menuStyle());
            const panel = document.createElement("section");
            panel.className = "panel";
            const header = document.createElement("header");
            const title = document.createElement("strong");
            title.textContent = "Add page context";
            const target = document.createElement("span");
            target.className = "target";
            target.textContent = describeElement(element);
            header.append(title, target);
            const label = document.createElement("label");
            label.textContent = "Comment (optional)";
            const comment = document.createElement("textarea");
            comment.rows = 3;
            comment.placeholder = "What should the agent look at?";
            comment.setAttribute("aria-label", "Comment (optional)");
            label.append(comment);
            const actions = document.createElement("div");
            actions.className = "actions";
            const contextWithComment = () => {
                const value = comment.value.trim();
                return value ? { ...context, "user-comment": value } : context;
            };
            if (config.receiver) {
                const addLabel = `Add to ${config.receiver.name}`;
                actions.append(createButton(addLabel, async (button) => {
                    setButtonState(button, "Adding…", true);
                    try {
                        await send({ type: "submitPageContext", context: contextWithComment(), receiverTabId: config.receiver.tabId });
                        setButtonState(button, "Added to Threadex", true);
                        showMenuNotice("Page context attached in Threadex. You can keep browsing here.");
                    }
                    catch (error) {
                        setButtonState(button, addLabel, false);
                        showMenuNotice(errorMessage(error), true);
                    }
                }));
            }
            actions.append(createButton("Copy", async (button) => {
                setButtonState(button, "Copying…", true);
                try {
                    await copyText(JSON.stringify(contextWithComment()));
                    setButtonState(button, "Copied", true);
                    setTimeout(closeMenu, 500);
                }
                catch (error) {
                    setButtonState(button, "Copy", false);
                    showError(error);
                }
            }));
            panel.append(header, label, actions);
            shadow.append(panel);
            positionMenu(menuHost, x, y, element);
        }
        catch (error) {
            if (menuHost !== loading)
                return;
            const shadow = loading.shadowRoot;
            if (shadow) {
                shadow.replaceChildren(menuStyle());
                shadow.append(createStatus(errorMessage(error)));
                positionMenu(loading, x, y, element);
            }
        }
    }
    function summarizeElementInnerText(element) {
        const text = ("innerText" in element && typeof element.innerText === "string" ? element.innerText : "").replace(/\s+/gu, " ").trim();
        let summary = "";
        let length = 0;
        // Count Unicode code points, retaining whole graphemes (including emoji sequences).
        for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
            const size = Array.from(segment).length;
            if (length + size > 128)
                break;
            summary += segment;
            length += size;
        }
        return summary.trimEnd();
    }
    async function captureContext(config, element, screenshot) {
        const capturedAt = new Date().toISOString();
        const selector = cssPath(element);
        const elementMetadata = {
            tagName: element.tagName.toLowerCase(),
            id: element.id || null,
            className: typeof element.className === "string" ? element.className : null,
            role: element.getAttribute("role"),
            ariaLabel: element.getAttribute("aria-label"),
            innerText: summarizeElementInnerText(element)
        };
        const pageValues = pageValuesForUrl(location.href, config.mappings);
        const contextKey = screenshot?.key ?? `${contextKeyPrefix}${config.tabId}:${generateContextUuid()}`;
        const snapshot = {
            kind: "browser-bridge-context-snapshot",
            capturedAt,
            tabId: config.tabId,
            url: location.href,
            ...config.frame,
            title: document.title,
            selector,
            selectedText: (getSelection()?.toString().trim() || "").slice(0, 20_000),
            element: { ...elementMetadata, text: (element.textContent || "").trim().slice(0, 20_000), outerHTML: element.outerHTML.slice(0, 50_000) },
            ...(pageValues ? { "page-values": pageValues.values, "match-by-url": pageValues.matchedPrefixes } : {})
        };
        await send({ type: "storePageSnapshot", key: contextKey, snapshot });
        return {
            kind: "browser-bridge-context",
            capturedAt,
            tabId: config.tabId,
            url: location.href,
            ...config.frame,
            title: document.title,
            selector,
            element: elementMetadata,
            "extension-context-key": contextKey,
            ...(pageValues ? { "page-values": pageValues.values, "match-by-url": pageValues.matchedPrefixes } : {})
        };
    }
    function pageValuesForUrl(url, mappings) {
        const values = {};
        const matchedPrefixes = [];
        for (const mapping of [...mappings].sort((left, right) => left.urlPrefix.length - right.urlPrefix.length)) {
            if (!url.startsWith(mapping.urlPrefix))
                continue;
            matchedPrefixes.push(mapping.urlPrefix);
            Object.assign(values, mapping.values);
        }
        return Object.keys(values).length ? { values, matchedPrefixes } : null;
    }
    // Prefer rare class names: they are both stable selectors and useful code-search
    // terms. Utility classes such as `flex` are too common to qualify.
    const maxAnchorClassCount = 5;
    function cssPath(element) {
        return semanticCssPath(element) ?? structuralCssPath(element);
    }
    function semanticCssPath(element) {
        const parts = [];
        for (let node = element; node && parts.length < 8; node = node.parentElement) {
            if (node.id) {
                parts.unshift(`#${CSS.escape(node.id)}`);
                break;
            }
            const anchorClass = rarestClass(node);
            let part = node.tagName.toLowerCase() + (anchorClass ? `.${CSS.escape(anchorClass)}` : "");
            const siblings = node.parentElement ? [...node.parentElement.children].filter((sibling) => sibling.matches(part)) : [];
            if (siblings.length > 1)
                part += `:nth-of-type(${nthOfType(node)})`;
            parts.unshift(part);
            if (anchorClass && matchesOnly(parts.join(" > "), element))
                break;
        }
        const selector = parts.join(" > ");
        return selector && matchesOnly(selector, element) ? selector : null;
    }
    function structuralCssPath(element) {
        const parts = [];
        for (let node = element; node && parts.length < 8; node = node.parentElement) {
            if (node.id) {
                parts.unshift(`#${CSS.escape(node.id)}`);
                break;
            }
            let part = node.tagName.toLowerCase();
            const siblings = node.parentElement ? [...node.parentElement.children].filter((sibling) => sibling.tagName === node.tagName) : [];
            if (siblings.length > 1)
                part += `:nth-of-type(${nthOfType(node)})`;
            parts.unshift(part);
        }
        return parts.join(" > ") || null;
    }
    function rarestClass(node) {
        let best = null;
        for (const name of node.classList) {
            if (name.startsWith("local-browser-bridge"))
                continue;
            const count = document.getElementsByClassName(name).length;
            if (count <= maxAnchorClassCount && (!best || count < best.count))
                best = { name, count };
        }
        return best?.name ?? null;
    }
    function nthOfType(node) {
        let index = 1;
        for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
            if (sibling.tagName === node.tagName)
                index += 1;
        }
        return index;
    }
    function matchesOnly(selector, element) {
        try {
            const matches = document.querySelectorAll(selector);
            return matches.length === 1 && matches[0] === element;
        }
        catch {
            return false;
        }
    }
    function createMenu(x, y, element) {
        const host = document.createElement("div");
        host.dataset.localBrowserBridgeMenu = "1";
        Object.assign(host.style, {
            all: "initial",
            position: "fixed",
            display: "block",
            boxSizing: "border-box",
            margin: "0",
            padding: "0",
            border: "0",
            right: "auto",
            bottom: "auto",
            overflow: "visible",
            background: "transparent",
            zIndex: "2147483647",
            left: `${x}px`,
            top: `${y}px`
        });
        const shadow = host.attachShadow({ mode: "open" });
        shadow.append(menuStyle());
        for (const eventName of menuInteractionEvents) {
            host.addEventListener(eventName, interceptMenuEvent);
        }
        // Focus traps also inspect focusout on the page's previously focused control.
        // Keep the retargeted shadow host inside the selected element's dialog so
        // that transfer is allowed before the textarea can receive focusin.
        const dialog = element.closest('dialog, [role="dialog"], [role="alertdialog"]');
        const container = dialog ?? document.documentElement;
        if ("popover" in host && typeof host.showPopover === "function") {
            // A top-layer popover retains DOM ancestry for focus traps while escaping
            // ancestor transforms, filters, clipping, and stacking contexts.
            host.popover = "manual";
            container.append(host);
            try {
                host.showPopover();
            }
            catch {
                // Fallback to fixed positioning when top-layer popover cannot open.
            }
        }
        else {
            container.append(host);
        }
        menuHost = host;
        addEventListener("resize", clampOpenMenuToViewport);
        window.visualViewport?.addEventListener("resize", clampOpenMenuToViewport);
        window.visualViewport?.addEventListener("scroll", clampOpenMenuToViewport);
        return host;
    }
    function windowViewportBounds(win) {
        const vv = win.visualViewport;
        if (vv && Number.isFinite(vv.width) && vv.width > 0 && Number.isFinite(vv.height) && vv.height > 0) {
            const left = Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
            const top = Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
            return { left, top, right: left + vv.width, bottom: top + vv.height, width: vv.width, height: vv.height };
        }
        const docWidth = win.document?.documentElement?.clientWidth ?? 0;
        const docHeight = win.document?.documentElement?.clientHeight ?? 0;
        const fallbackWidth = Number.isFinite(win.innerWidth) && win.innerWidth > 0 ? win.innerWidth : 0;
        const fallbackHeight = Number.isFinite(win.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 0;
        const width = docWidth > 0 ? (fallbackWidth > 0 ? Math.min(docWidth, fallbackWidth) : docWidth) : fallbackWidth;
        const height = docHeight > 0 ? (fallbackHeight > 0 ? Math.min(docHeight, fallbackHeight) : docHeight) : fallbackHeight;
        return { left: 0, top: 0, right: width, bottom: height, width, height };
    }
    function getVisibleViewportBounds() {
        let bounds = windowViewportBounds(window);
        try {
            let current = window;
            let offsetX = 0;
            let offsetY = 0;
            while (current !== current.top) {
                const frame = current.frameElement;
                const parentWin = current.parent;
                if (!frame || !parentWin || parentWin === current)
                    break;
                const frameRect = frame.getBoundingClientRect();
                const parentBounds = windowViewportBounds(parentWin);
                offsetX += frameRect.left + (frame.clientLeft || 0);
                offsetY += frameRect.top + (frame.clientTop || 0);
                const nextLeft = Math.max(bounds.left, parentBounds.left - offsetX);
                const nextTop = Math.max(bounds.top, parentBounds.top - offsetY);
                const nextRight = Math.min(bounds.right, parentBounds.right - offsetX);
                const nextBottom = Math.min(bounds.bottom, parentBounds.bottom - offsetY);
                if (nextRight > nextLeft && nextBottom > nextTop) {
                    bounds = { left: nextLeft, top: nextTop, right: nextRight, bottom: nextBottom, width: nextRight - nextLeft, height: nextBottom - nextTop };
                }
                current = parentWin;
            }
        }
        catch {
            // Cross-origin or sandboxed iframes cannot inspect parent window geometry.
        }
        return bounds;
    }
    function viewportMargin(viewport) {
        return Math.min(12, Math.max(0, Math.floor(Math.min(viewport.width, viewport.height) / 20)));
    }
    function applyMenuViewportConstraints(host, viewport) {
        const margin = viewportMargin(viewport);
        const maxWidth = Math.max(0, viewport.width - margin * 2);
        const maxHeight = Math.max(0, viewport.height - margin * 2);
        host.style.maxWidth = `${maxWidth}px`;
        host.style.maxHeight = `${maxHeight}px`;
        host.style.setProperty("--lbb-max-width", `${maxWidth}px`);
        host.style.setProperty("--lbb-max-height", `${maxHeight}px`);
        return { margin, maxWidth, maxHeight };
    }
    function positionMenu(host, x, y, element) {
        if (!host)
            return;
        const viewport = getVisibleViewportBounds();
        const { margin, maxWidth, maxHeight } = applyMenuViewportConstraints(host, viewport);
        const gap = 10;
        // Reset to the viewport origin before measuring so proximity to the right or
        // bottom edge never causes shrink-to-fit distortion before placement.
        host.style.left = `${viewport.left}px`;
        host.style.top = `${viewport.top}px`;
        const rect = host.getBoundingClientRect();
        const width = Math.min(rect.width, maxWidth);
        const height = Math.min(rect.height, maxHeight);
        const target = element.getBoundingClientRect();
        const pointerX = Number.isFinite(x) ? x : viewport.left + margin;
        const pointerY = Number.isFinite(y) ? y : viewport.top + margin;
        const minLeft = viewport.left + margin;
        const maxLeft = Math.max(minLeft, viewport.right - width - margin);
        const minTop = viewport.top + margin;
        const maxTop = Math.max(minTop, viewport.bottom - height - margin);
        const clampLeft = (left) => Math.max(minLeft, Math.min(left, maxLeft));
        const clampTop = (top) => Math.max(minTop, Math.min(top, maxTop));
        const candidates = [
            { left: target.right + gap, top: clampTop(pointerY) },
            { left: target.left - width - gap, top: clampTop(pointerY) },
            { left: clampLeft(pointerX), top: target.bottom + gap },
            { left: clampLeft(pointerX), top: target.top - height - gap }
        ];
        const fits = ({ left, top }) => left >= minLeft && top >= minTop && left + width <= viewport.right - margin && top + height <= viewport.bottom - margin;
        const overlapArea = ({ left, top }) => Math.max(0, Math.min(left + width, target.right) - Math.max(left, target.left)) *
            Math.max(0, Math.min(top + height, target.bottom) - Math.max(top, target.top));
        const pointerDistanceSq = ({ left, top }) => {
            const dx = left + width / 2 - pointerX;
            const dy = top + height / 2 - pointerY;
            return dx * dx + dy * dy;
        };
        const fallbacks = [...candidates, { left: pointerX, top: pointerY }]
            .map(({ left, top }) => ({ left: clampLeft(left), top: clampTop(top) }))
            .sort((left, right) => overlapArea(left) - overlapArea(right) || pointerDistanceSq(left) - pointerDistanceSq(right));
        const position = candidates.find(fits) ?? fallbacks[0];
        host.style.left = `${position.left}px`;
        host.style.top = `${position.top}px`;
    }
    function clampOpenMenuToViewport() {
        if (!menuHost)
            return;
        const viewport = getVisibleViewportBounds();
        const { margin, maxWidth, maxHeight } = applyMenuViewportConstraints(menuHost, viewport);
        const rect = menuHost.getBoundingClientRect();
        const width = Math.min(rect.width, maxWidth);
        const height = Math.min(rect.height, maxHeight);
        const minLeft = viewport.left + margin;
        const maxLeft = Math.max(minLeft, viewport.right - width - margin);
        const minTop = viewport.top + margin;
        const maxTop = Math.max(minTop, viewport.bottom - height - margin);
        const currentLeft = Number.parseFloat(menuHost.style.left);
        const currentTop = Number.parseFloat(menuHost.style.top);
        const left = Math.max(minLeft, Math.min(Number.isFinite(currentLeft) ? currentLeft : rect.left, maxLeft));
        const top = Math.max(minTop, Math.min(Number.isFinite(currentTop) ? currentTop : rect.top, maxTop));
        menuHost.style.left = `${left}px`;
        menuHost.style.top = `${top}px`;
    }
    function interceptMenuEvent(event) {
        // Let the target button handle its own event first, then prevent it from
        // reaching the page UI outside this extension-owned shadow tree.
        event.stopPropagation();
    }
    function menuStyle() {
        const style = document.createElement("style");
        style.textContent = `:host{display:block;color:#e8eaed;font:13px/1.4 Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.panel,.status{box-sizing:border-box;max-width:var(--lbb-max-width,calc(100vw - 24px));max-height:var(--lbb-max-height,calc(100vh - 24px));overflow:auto;overscroll-behavior:contain;color:#e8eaed;font:13px/1.4 Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#202124;border:1px solid #5f6368;border-radius:12px;box-shadow:0 18px 48px #0009}.panel{width:min(340px,var(--lbb-max-width,calc(100vw - 24px)));padding:14px}header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:14px}strong{font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:14px;color:#fff}.target{max-width:155px;overflow:hidden;color:#9aa0a6;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;text-overflow:ellipsis;white-space:nowrap}label{display:grid;gap:7px;color:#bdc1c6;font-size:12px}textarea{box-sizing:border-box;width:100%;min-height:72px;resize:vertical;padding:9px 10px;color:#f1f3f4;background:#292a2d;border:1px solid #5f6368;border-radius:7px;outline:none;font:13px/1.4 inherit}textarea:focus{border-color:#8ab4f8;box-shadow:0 0 0 2px #8ab4f833}textarea::placeholder{color:#80868b}.actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:14px}button{min-width:0;padding:8px 12px;color:#e8eaed;background:#3c4043;border:1px solid transparent;border-radius:7px;font:600 13px inherit;cursor:pointer}button:first-child{color:#202124;background:#8ab4f8}button:hover{filter:brightness(1.12)}button:focus-visible{outline:2px solid #8ab4f8;outline-offset:2px}button:disabled{cursor:default;filter:none;opacity:.72}.notice{margin:10px 0 0;font-size:12px}.status{width:fit-content;max-width:min(280px,var(--lbb-max-width,calc(100vw - 24px)));padding:12px 14px}`;
        return style;
    }
    function describeElement(element) {
        const id = element.id ? `#${element.id}` : "";
        const className = typeof element.className === "string" ? element.className.trim().split(/\s+/).filter(Boolean)[0] : "";
        return `${element.tagName.toLowerCase()}${id}${!id && className ? `.${className}` : ""}`;
    }
    function showElementHighlight(element) {
        highlightedElement = element;
        const host = document.createElement("div");
        host.dataset.localBrowserBridgeHighlight = "1";
        Object.assign(host.style, { all: "initial", position: "fixed", inset: "0", zIndex: "2147483646", pointerEvents: "none" });
        const shadow = host.attachShadow({ mode: "open" });
        const indicator = document.createElement("div");
        indicator.className = "indicator";
        const badge = document.createElement("span");
        badge.textContent = describeElement(element);
        indicator.append(badge);
        const style = document.createElement("style");
        style.textContent = `.indicator{position:fixed;box-sizing:border-box;border:2px solid #8ab4f8;border-radius:4px;background:#8ab4f81f;box-shadow:0 0 0 1px #20212499,0 0 18px #8ab4f855;transition:inset .06s linear}.indicator span{position:absolute;left:-2px;bottom:100%;max-width:240px;overflow:hidden;padding:3px 6px;color:#202124;background:#8ab4f8;border-radius:4px 4px 4px 0;font:600 11px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;text-overflow:ellipsis;white-space:nowrap}`;
        shadow.append(style, indicator);
        document.documentElement.append(host);
        highlightHost = host;
        updateElementHighlight();
        addEventListener("scroll", updateElementHighlight, true);
        addEventListener("resize", updateElementHighlight);
    }
    function updateElementHighlight() {
        const indicator = highlightHost?.shadowRoot?.querySelector(".indicator");
        if (!indicator || !highlightedElement?.isConnected)
            return;
        const rect = highlightedElement.getBoundingClientRect();
        Object.assign(indicator.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
        const badge = indicator.querySelector("span");
        if (badge)
            Object.assign(badge.style, rect.top < 28 ? { top: "0", bottom: "auto" } : { top: "auto", bottom: "100%" });
    }
    function createButton(label, action) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.addEventListener("click", () => void action(button));
        return button;
    }
    function createStatus(text) { const status = document.createElement("div"); status.className = "status"; status.textContent = text; return status; }
    function setButtonState(button, text, disabled) { button.textContent = text; button.disabled = disabled; }
    function closeMenu() {
        menuHost?.remove();
        menuHost = undefined;
        highlightHost?.remove();
        highlightHost = undefined;
        highlightedElement = undefined;
        removeEventListener("scroll", updateElementHighlight, true);
        removeEventListener("resize", updateElementHighlight);
        removeEventListener("resize", clampOpenMenuToViewport);
        window.visualViewport?.removeEventListener("resize", clampOpenMenuToViewport);
        window.visualViewport?.removeEventListener("scroll", clampOpenMenuToViewport);
    }
    function showError(error) { window.alert(`Local Browser Bridge: ${errorMessage(error)}`); }
    function showMenuNotice(message, error = false) {
        const panel = menuHost?.shadowRoot?.querySelector(".panel");
        if (!panel)
            return;
        let notice = panel.querySelector(".notice");
        if (!notice) {
            notice = document.createElement("p");
            notice.className = "notice";
            notice.setAttribute("role", "status");
            panel.append(notice);
        }
        notice.textContent = message;
        notice.style.color = error ? "#f28b82" : "#81c995";
        clampOpenMenuToViewport();
    }
    function errorMessage(error) { return error instanceof Error ? error.message : String(error); }
    async function copyText(value) {
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(value);
                return;
            }
            catch { /* The frame's clipboard policy can reject the async API. */ }
        }
        const textarea = document.createElement("textarea");
        textarea.value = value;
        textarea.style.cssText = "position:fixed;opacity:0;pointer-events:none";
        document.body.append(textarea);
        textarea.select();
        const copied = document.execCommand("copy");
        textarea.remove();
        if (!copied)
            throw new Error("Clipboard access was denied.");
    }
    function generateContextUuid() {
        if (typeof crypto?.randomUUID === "function")
            return crypto.randomUUID();
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    async function send(message) {
        const response = await chrome.runtime.sendMessage(message);
        if (!response?.ok)
            throw new Error(response?.error || "Extension request failed.");
        return response.result;
    }
})();
