const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_PORTS = [9222, 9223];
const DISCOVERY_TIMEOUT_MS = 350;
const COMMAND_TIMEOUT_MS = 3000;
const CLICK_HOLD_MS = 18;

function isLoopbackHost(host) {
  const value = String(host || "")
    .trim()
    .toLowerCase();
  return (
    value === "127.0.0.1" ||
    value === "localhost" ||
    value === "[::1]" ||
    value === "::1"
  );
}

function isLoopbackEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    if (!["ws:", "wss:", "http:", "https:"].includes(url.protocol))
      return false;
    return isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}

function withTimeout(promise, timeoutMs, onTimeout) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (onTimeout) onTimeout();
      reject(new Error("timeout"));
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fetchWithTimeout(fetchImpl, url, timeoutMs) {
  const controller =
    typeof AbortController === "function" ? new AbortController() : null;
  const work = (async () => {
    const options = controller ? { signal: controller.signal } : {};
    return fetchImpl(url, options);
  })();
  return withTimeout(work, timeoutMs, () => {
    if (controller) controller.abort();
  });
}

function managedBrowserArgs(
  port = 9222,
  profileDir = path.join(os.tmpdir(), "proskydive-browser-profile"),
) {
  return [
    "--start-maximized",
    `--remote-debugging-port=${port}`,
    "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
  ];
}

function formatDomElements(snapshot, maxChars = 1400) {
  const elements = Array.isArray(snapshot)
    ? snapshot
    : Array.isArray(snapshot && snapshot.elements)
      ? snapshot.elements
      : [];
  const lines = [];
  let total = 0;
  const limit = Number.isFinite(Number(maxChars))
    ? Math.max(0, Math.floor(Number(maxChars)))
    : 1400;
  for (const element of elements) {
    if (!element) continue;
    const id = element.id ?? element.ref ?? element.index;
    if (id === undefined || id === null) continue;
    const tag = String(
      element.tag || element.tagName || element.role || "element",
    ).toLowerCase();
    const rawLabel =
      element.text ||
      element.label ||
      element.ariaLabel ||
      element.placeholder ||
      element.title ||
      element.name ||
      "";
    const label = String(rawLabel)
      .replace(/\s+/g, " ")
      .replace(/"/g, '\\"')
      .trim()
      .slice(0, 80);
    let line = `[#${id}] ${tag}`;
    if (label) line += ` "${label}"`;
    const separator = lines.length > 0 ? 1 : 0;
    if (total + separator + line.length > limit) {
      if (lines.length === 0 && limit > 0) {
        return line.slice(0, limit);
      }
      break;
    }
    lines.push(line);
    total += separator + line.length;
  }
  return lines.join("\n");
}

function buildSnapshotExpression(maxElements) {
  return `(() => {
  function __proskydiveSnapshotCollect() {
    const limit = ${Math.max(0, Math.floor(Number(maxElements) || 0))};
    const refs = window.__proskydiveDomRefs || (window.__proskydiveDomRefs = { next: 1, map: new Map() });
    const elements = [];
    const selector = 'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="tab"], [role="menuitem"], [role="option"], [contenteditable="true"], [onclick], [tabindex]:not([tabindex="-1"])';
    const nodes = document.querySelectorAll(selector);
    const viewW = window.innerWidth || document.documentElement.clientWidth || 0;
    const viewH = window.innerHeight || document.documentElement.clientHeight || 0;
    for (const el of nodes) {
      if (elements.length >= limit) break;
      const tag = String(el.tagName || "").toLowerCase();
      const rawType = String((el.getAttribute && el.getAttribute("type")) || "").toLowerCase();
      if (tag === "input" && (rawType === "password" || rawType === "hidden")) continue;
      if (el.disabled || (el.getAttribute && el.getAttribute("aria-hidden") === "true")) continue;
      const rect = el.getBoundingClientRect();
      if (!rect || rect.width < 1 || rect.height < 1) continue;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      if (cx < 0 || cy < 0 || cx > viewW || cy > viewH) continue;
      const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (style && (style.visibility === "hidden" || style.display === "none" || style.opacity === "0")) continue;
      let ref = el.__proskydiveRef;
      if (!ref || !refs.map.has(ref)) {
        ref = String(refs.next++);
        el.__proskydiveRef = ref;
      }
      refs.map.set(ref, el);
      const readAttr = (name) => (el.getAttribute ? el.getAttribute(name) || "" : "");
      let text = "";
      if (tag === "input" || tag === "textarea" || tag === "select") {
        text = readAttr("aria-label") || readAttr("placeholder") || readAttr("title") || readAttr("name");
      } else {
        text = String(el.innerText || el.textContent || "").trim() || readAttr("aria-label") || readAttr("title");
      }
      text = text.replace(/\\s+/g, " ").slice(0, 80);
      elements.push({
        id: ref,
        tag,
        type: rawType,
        text,
        placeholder: readAttr("placeholder"),
        ariaLabel: readAttr("aria-label"),
        title: readAttr("title"),
        name: readAttr("name"),
        x: cx,
        y: cy,
        width: rect.width,
        height: rect.height
      });
    }
    return {
      url: String(window.location ? window.location.href : document.URL || ""),
      title: String(document.title || ""),
      elements
    };
  }
  return __proskydiveSnapshotCollect();
})()`;
}

function buildResolveExpression(elementId, focus) {
  return `(() => {
  function __proskydiveResolveTarget() {
    const id = ${JSON.stringify(String(elementId))};
    const refs = window.__proskydiveDomRefs;
    const el = refs && refs.map ? refs.map.get(id) : null;
    if (!el || !el.isConnected) return { ok: false, error: "stale_dom_target" };
    const tag = String(el.tagName || "").toLowerCase();
    const rawType = String((el.getAttribute && el.getAttribute("type")) || "").toLowerCase();
    if (tag === "input" && rawType === "password") return { ok: false, error: "stale_dom_target" };
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width < 1 || rect.height < 1) return { ok: false, error: "stale_dom_target" };
    const viewW = window.innerWidth || document.documentElement.clientWidth || 0;
    const viewH = window.innerHeight || document.documentElement.clientHeight || 0;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > viewW || y > viewH) return { ok: false, error: "stale_dom_target" };
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.visibility === "hidden" || style.display === "none" || style.opacity === "0")) {
      return { ok: false, error: "stale_dom_target" };
    }
    if (${focus ? "true" : "false"} && typeof el.focus === "function") el.focus();
    return { ok: true, x, y };
  }
  return __proskydiveResolveTarget();
})()`;
}

class BrowserCdpClient {
  constructor(options = {}) {
    this.fetch = options.fetch || globalThis.fetch;
    this.WebSocket = options.WebSocket || require("ws");
    this.readFile =
      options.readFile ||
      ((file, encoding) => fs.promises.readFile(file, encoding));
    this.ports = Array.isArray(options.ports)
      ? options.ports.slice()
      : DEFAULT_PORTS.slice();
    this.localAppData =
      options.localAppData !== undefined
        ? options.localAppData
        : process.env.LOCALAPPDATA || "";
    this.endpoint = options.endpoint || null;
    this.timeoutMs = Number.isFinite(options.timeoutMs)
      ? options.timeoutMs
      : COMMAND_TIMEOUT_MS;
    this.discoveryTimeoutMs = Number.isFinite(options.discoveryTimeoutMs)
      ? options.discoveryTimeoutMs
      : DISCOVERY_TIMEOUT_MS;
    this.clickHoldMs = Number.isFinite(options.clickHoldMs)
      ? options.clickHoldMs
      : CLICK_HOLD_MS;
    this.sleep =
      options.sleep ||
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.ws = null;
    this.connected = false;
    this.nextId = 1;
    this.pending = new Map();
    this.sessionId = null;
  }

  formatDomElements(snapshot, maxChars = 1400) {
    return formatDomElements(snapshot, maxChars);
  }

  activePortFiles() {
    if (!this.localAppData) return [];
    return [
      path.join(
        this.localAppData,
        "Google",
        "Chrome",
        "User Data",
        "DevToolsActivePort",
      ),
      path.join(
        this.localAppData,
        "Microsoft",
        "Edge",
        "User Data",
        "DevToolsActivePort",
      ),
    ];
  }

  async readActivePort(file) {
    try {
      const raw = await this.readFile(file, "utf8");
      const lines = String(raw)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (!lines.length) return null;
      const port = Number(lines[0]);
      if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
      const wsPath = lines[1] || "";
      if (wsPath.startsWith("/")) {
        const endpoint = `ws://127.0.0.1:${port}${wsPath}`;
        return isLoopbackEndpoint(endpoint) ? endpoint : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  async probePort(port) {
    const numericPort = Number(port);
    if (!Number.isInteger(numericPort) || numericPort <= 0) return null;
    if (typeof this.fetch !== "function") return null;
    const url = `http://127.0.0.1:${numericPort}/json/list`;
    const controller =
      typeof AbortController === "function" ? new AbortController() : null;
    const work = (async () => {
      const res = await this.fetch(
        url,
        controller ? { signal: controller.signal } : {},
      );
      if (!res || res.ok === false) return null;
      const data = typeof res.json === "function" ? await res.json() : res;
      if (!Array.isArray(data)) return null;
      const page = data.find(
        (item) =>
          item &&
          item.type === "page" &&
          typeof item.webSocketDebuggerUrl === "string" &&
          isLoopbackEndpoint(item.webSocketDebuggerUrl),
      );
      return page ? page.webSocketDebuggerUrl : null;
    })();
    try {
      return await withTimeout(work, this.discoveryTimeoutMs, () => {
        if (controller) controller.abort();
      });
    } catch {
      return null;
    }
  }

  async discoverEndpoint() {
    for (const file of this.activePortFiles()) {
      const endpoint = await this.readActivePort(file);
      if (endpoint) return endpoint;
    }
    for (const port of this.ports) {
      const endpoint = await this.probePort(port);
      if (endpoint) return endpoint;
    }
    return null;
  }

  async listTabs() {
    try {
      let endpoint = this.endpoint;
      if (!endpoint) {
        endpoint = await this.discoverEndpoint();
        if (!endpoint) return { ok: false, error: "cdp_unreachable" };
      }
      if (!isLoopbackEndpoint(endpoint)) {
        return { ok: false, error: "non_loopback_endpoint" };
      }
      const parsed = new URL(endpoint);
      const host = parsed.hostname;
      const port =
        parsed.port ||
        (parsed.protocol === "https:" || parsed.protocol === "wss:"
          ? "443"
          : "80");
      const url = `http://${host}:${port}/json/list`;
      const res = await fetchWithTimeout(
        this.fetch,
        url,
        this.discoveryTimeoutMs,
      );
      if (!res || res.ok === false)
        return { ok: false, error: "cdp_unreachable" };
      const data = typeof res.json === "function" ? await res.json() : res;
      if (!Array.isArray(data)) return { ok: false, error: "invalid_tabs" };
      const tabs = data.map((item) => {
        const tab = {
          id: item.id,
          type: item.type,
          title: item.title || "",
          url: item.url || "",
        };
        if (
          typeof item.webSocketDebuggerUrl === "string" &&
          isLoopbackEndpoint(item.webSocketDebuggerUrl)
        ) {
          tab.webSocketDebuggerUrl = item.webSocketDebuggerUrl;
        }
        return tab;
      });
      return { ok: true, tabs };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
      };
    }
  }

  async connect() {
    if (this.ws && this.connected) return this.ws;
    if (!this.endpoint) {
      const endpoint = await this.discoverEndpoint();
      if (!endpoint) throw new Error("cdp_unreachable");
      this.endpoint = endpoint;
    }
    if (!isLoopbackEndpoint(this.endpoint)) {
      throw new Error("non_loopback_endpoint");
    }
    return this.openSocket(this.endpoint);
  }

  openSocket(endpoint) {
    const Socket = this.WebSocket;
    return new Promise((resolve, reject) => {
      let ws;
      try {
        ws = new Socket(endpoint);
      } catch (err) {
        reject(err);
        return;
      }
      this.ws = ws;
      this.sessionId = null;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.connected = false;
        try {
          if (typeof ws.close === "function") ws.close();
        } catch {}
        reject(new Error("cdp_connect_timeout"));
      }, this.timeoutMs);
      const onOpen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connected = true;
        resolve(ws);
      };
      const onError = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connected = false;
        reject(
          err instanceof Error
            ? err
            : new Error(err && err.message ? err.message : "cdp_connect_error"),
        );
      };
      const onClose = () => {
        this.connected = false;
        this.rejectPending("cdp_closed");
      };
      const onMessage = (data) => this.handleMessage(data);
      ws.on("open", onOpen);
      ws.on("message", onMessage);
      ws.on("error", onError);
      ws.on("close", onClose);
      const openState =
        typeof ws.readyState === "number" && ws.readyState === 1;
      if (openState) onOpen();
    });
  }

  handleMessage(raw) {
    let message;
    try {
      const text =
        typeof raw === "string"
          ? raw
          : raw && typeof raw.toString === "function"
            ? raw.toString()
            : String(raw);
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (!message || message.id === undefined) return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) {
      const error = new Error(message.error.message || "cdp_error");
      error.code = message.error.code;
      entry.reject(error);
      return;
    }
    entry.resolve(message.result || {});
  }

  rejectPending(errorCode) {
    const error = new Error(errorCode);
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  async send(method, params = {}, sessionId) {
    await this.connect();
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("cdp_timeout"));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        const ws = this.ws;
        if (ws && typeof ws.readyState === "number" && ws.readyState !== 1) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new Error("cdp_closed"));
          return;
        }
        ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  isBrowserEndpoint() {
    return /\/devtools\/browser\//.test(String(this.endpoint || ""));
  }

  async ensurePageSession() {
    if (!this.isBrowserEndpoint()) return null;
    if (this.sessionId) return this.sessionId;
    const result = await this.send("Target.getTargets", {});
    const targets = (result && result.targetInfos) || [];
    const pages = targets.filter((target) => target.type === "page");
    const page =
      pages.find(
        (target) => !String(target.url || "").startsWith("devtools://"),
      ) || pages[0];
    if (!page) throw new Error("no_page_target");
    const attached = await this.send("Target.attachToTarget", {
      targetId: page.targetId,
      flatten: true,
    });
    if (!attached || !attached.sessionId) throw new Error("attach_failed");
    this.sessionId = attached.sessionId;
    return this.sessionId;
  }

  async pageCall(method, params = {}) {
    const sessionId = await this.ensurePageSession();
    return this.send(method, params, sessionId);
  }

  async evaluate(expression) {
    const result = await this.pageCall("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: false,
    });
    if (result && result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.text ||
          result.exceptionDetails.exception?.description ||
          "evaluate_failed",
      );
    }
    return result && result.result ? result.result.value : undefined;
  }

  async navigate(url) {
    try {
      const target = String(url || "");
      const result = await this.pageCall("Page.navigate", { url: target });
      if (result && result.errorText) {
        return { ok: false, error: result.errorText };
      }
      return { ok: true, url: target };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
      };
    }
  }

  async snapshotDom(maxElements = 80) {
    try {
      const limit = Number.isFinite(Number(maxElements))
        ? Math.max(0, Math.floor(Number(maxElements)))
        : 80;
      const value = await this.evaluate(buildSnapshotExpression(limit));
      if (!value || !Array.isArray(value.elements)) {
        return { ok: false, error: "invalid_snapshot" };
      }
      return {
        ok: true,
        url: String(value.url || ""),
        title: String(value.title || ""),
        elements: value.elements.slice(0, limit),
      };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
      };
    }
  }

  async resolveTarget(elementId, focus) {
    const value = await this.evaluate(buildResolveExpression(elementId, focus));
    if (!value || value.ok !== true) {
      return {
        ok: false,
        error: (value && value.error) || "stale_dom_target",
      };
    }
    const x = Number(value.x);
    const y = Number(value.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { ok: false, error: "stale_dom_target" };
    }
    return { ok: true, x, y };
  }

  async clickAt(x, y) {
    await this.pageCall("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none",
      buttons: 0,
    });
    await this.pageCall("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await this.sleep(this.clickHoldMs);
    await this.pageCall("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
  }

  async clickDom(elementId) {
    try {
      const target = await this.resolveTarget(elementId, false);
      if (!target.ok) return { ok: false, error: target.error };
      await this.clickAt(target.x, target.y);
      return {
        ok: true,
        elementId: String(elementId),
        x: target.x,
        y: target.y,
      };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
      };
    }
  }

  async typeDom(elementId, text, submit = false) {
    try {
      const target = await this.resolveTarget(elementId, true);
      if (!target.ok) return { ok: false, error: target.error };
      await this.clickAt(target.x, target.y);
      await this.pageCall("Input.insertText", { text: String(text ?? "") });
      if (submit === true) {
        await this.pageCall("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          text: "\r",
          unmodifiedText: "\r",
        });
        await this.pageCall("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        });
      }
      return {
        ok: true,
        elementId: String(elementId),
        submitted: submit === true,
      };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
      };
    }
  }

  close() {
    this.rejectPending("cdp_closed");
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    this.sessionId = null;
    if (ws && typeof ws.close === "function") {
      try {
        ws.close();
      } catch {}
    }
  }
}

const defaultClient = new BrowserCdpClient();

module.exports = {
  BrowserCdpClient,
  managedBrowserArgs,
  discoverEndpoint: (...args) => defaultClient.discoverEndpoint(...args),
  listTabs: (...args) => defaultClient.listTabs(...args),
  navigate: (...args) => defaultClient.navigate(...args),
  snapshotDom: (...args) => defaultClient.snapshotDom(...args),
  clickDom: (...args) => defaultClient.clickDom(...args),
  typeDom: (...args) => defaultClient.typeDom(...args),
  formatDomElements: (...args) => defaultClient.formatDomElements(...args),
  close: () => defaultClient.close(),
};
