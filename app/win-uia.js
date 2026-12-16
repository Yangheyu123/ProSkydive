const childProcess = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const CSC_PATH = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
const HELPER_PREFIX = "proskydive-uia-helper-";
const DEFAULT_IDLE_MS = 180000;
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_CACHE_TTL_MS = 15000;
const MAX_CACHE_ENTRIES = 12;
const CUSTOM_DRAWN_PROCESSES = new Set(["wechat", "weixin", "qq"]);
const MAX_COMMAND_CHARS = 14;
const COMPOUND_PATTERN = /(?:然后|并且|并|再|\b(?:and|then)\b)/i;
const CLICK_VERB_ZH =
  /^(?:请|麻烦你|麻烦|帮我|劳驾|能不能|可以|给我)?(?:点击|单击|点一下|点下|点|按一下|按下|按)/u;
const CLICK_VERB_EN =
  /^(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+|will\s+you\s+|help\s+me\s+)?(?:click|press|tap|push|hit)\s+(?:on\s+|at\s+|the\s+|a\s+|an\s+)*/i;
const TARGET_LEADING_ZH = /^(?:这个|那个|该|一下)+/u;
const TARGET_TRAILING_ZH =
  /(?:按钮|按键|控件|图标|这个|那个|一下|吧|啊|呀|哦|呗|了)+$/u;
const TARGET_TRAILING_EN =
  /\s+(?:button|btn|icon|link|menu|tab|item|key|element)$/i;
const NOISE_TARGETS = new Set([
  "it",
  "this",
  "that",
  "them",
  "here",
  "there",
  "它",
  "他",
  "她",
  "这里",
  "那里",
]);
const INTERACTIVE_ROLES = new Set([
  "button",
  "edit",
  "hyperlink",
  "menuitem",
  "tabitem",
  "listitem",
  "checkbox",
  "radiobutton",
  "combobox",
  "treeitem",
  "slider",
  "document",
  "toolbar",
]);
const CLICKABLE_PATTERNS = new Set([
  "invoke",
  "toggle",
  "selectionitem",
  "expandcollapse",
]);
const HELPER_REFERENCES = [
  ["System.dll", ""],
  ["System.Core.dll", ""],
  ["WindowsBase.dll", "WPF"],
  ["UIAutomationClient.dll", "WPF"],
  ["UIAutomationTypes.dll", "WPF"],
  ["System.Web.Extensions.dll", ""],
];

function truncateText(value, max) {
  const text = String(value ?? "");
  return text.length <= max ? text : text.slice(0, max);
}

function escapeText(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, " ");
}

function formatElements(snapshot, maxChars = 1800) {
  if (!snapshot || snapshot.ok !== true || !Array.isArray(snapshot.elements))
    return "";
  if (!Number.isFinite(maxChars) || maxChars <= 0) return "";
  const lines = [];
  let total = 0;
  if (snapshot.elevated === true) {
    const header =
      "[ADMIN/UIPI] Elevated window: interactions may require an administrator-privileged helper.";
    const clipped = header.slice(0, maxChars);
    lines.push(clipped);
    total += clipped.length;
  }
  for (const element of snapshot.elements) {
    if (!element || !Number.isInteger(element.id)) continue;
    const role = element.role || "control";
    const label = element.name
      ? `"${escapeText(truncateText(element.name, 80))}"`
      : element.automationId
        ? `#${escapeText(truncateText(element.automationId, 60))}`
        : '""';
    let line = `#${element.id} ${role} ${label}`;
    if (typeof element.value === "string" && element.value.length > 0)
      line += ` = "${escapeText(truncateText(element.value, 60))}"`;
    if (element.enabled === false) line += " (disabled)";
    if (element.hasFocus === true) line += " *";
    const extra = lines.length ? 1 : 0;
    if (total + extra + line.length > maxChars) {
      if (lines.length === 0) lines.push(line.slice(0, maxChars));
      break;
    }
    lines.push(line);
    total += extra + line.length;
  }
  return lines.join("\n");
}

function isCustomDrawnProcess(processName) {
  const raw = String(processName ?? "")
    .normalize("NFC")
    .trim()
    .toLowerCase();
  if (!raw) return false;
  const base = raw.split(/[\\/]/).pop() || "";
  const stem = base.replace(/\.exe$/, "");
  return CUSTOM_DRAWN_PROCESSES.has(stem);
}

function normalizeUtterance(value) {
  return String(value ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function stripWakePrefix(text) {
  return text.replace(/^(?:(?:hey|ok|okay)\s+)?(?:open\s*sky|opensky)\s+/, "");
}

function extractClickTarget(normalized) {
  let rest = null;
  const zhMatch = CLICK_VERB_ZH.exec(normalized);
  if (zhMatch) {
    rest = normalized.slice(zhMatch[0].length);
  } else {
    const enMatch = CLICK_VERB_EN.exec(normalized);
    if (enMatch) rest = normalized.slice(enMatch[0].length);
  }
  if (rest == null) return null;
  rest = rest.replace(TARGET_LEADING_ZH, "").trim();
  rest = rest.replace(TARGET_TRAILING_ZH, "").trim();
  rest = rest.replace(TARGET_TRAILING_EN, "").trim();
  if (!rest || NOISE_TARGETS.has(rest)) return null;
  return rest;
}

function interactiveElements(snapshot) {
  if (!snapshot || snapshot.ok !== true || !Array.isArray(snapshot.elements))
    return [];
  const result = [];
  for (const element of snapshot.elements) {
    if (!element || !Number.isInteger(element.id)) continue;
    if (element.enabled === false) continue;
    const patterns = Array.isArray(element.patterns) ? element.patterns : [];
    const role = typeof element.role === "string" ? element.role : "";
    const clickable =
      patterns.some((pattern) => CLICKABLE_PATTERNS.has(pattern)) ||
      INTERACTIVE_ROLES.has(role);
    if (!clickable) continue;
    result.push(element);
  }
  return result;
}

function findClickMatch(target, elements) {
  const needle = String(target ?? "")
    .trim()
    .toLowerCase();
  if (!needle) return null;
  const exact = [];
  const prefix = [];
  const contains = [];
  for (const element of elements) {
    const name = String(element.name ?? "")
      .trim()
      .toLowerCase();
    if (!name) continue;
    if (name === needle) exact.push(element);
    else if (name.startsWith(needle)) prefix.push(element);
    else if (name.includes(needle)) contains.push(element);
  }
  const tier = exact.length ? exact : prefix.length ? prefix : contains;
  if (tier.length !== 1) return null;
  const match = tier[0];
  return {
    action: "click_element",
    element: match.id,
    name: match.name,
    role: match.role,
  };
}

function matchElementCommand(utterance, snapshot) {
  const normalized = stripWakePrefix(normalizeUtterance(utterance));
  if (!normalized) return null;
  if (COMPOUND_PATTERN.test(normalized)) return null;
  if ([...normalized].length > MAX_COMMAND_CHARS) return null;
  const target = extractClickTarget(normalized);
  if (!target) return null;
  return findClickMatch(target, interactiveElements(snapshot));
}

class UiaClient {
  constructor(options = {}) {
    this.platform = options.platform || process.platform;
    this.spawn = options.spawn || childProcess.spawn;
    this.execFile = options.execFile || childProcess.execFile;
    this.csPath = options.csPath || path.join(__dirname, "win-uia-helper.cs");
    this.tmpdir = options.tmpdir || os.tmpdir();
    this.cscPath = options.cscPath || CSC_PATH;
    this.frameworkDir = options.frameworkDir || path.dirname(this.cscPath);
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.helperPath = options.helperPath || null;
    this.compileHelper = options.compileHelper || null;
    this.compilePromise = null;
    this.ensuringProcess = null;
    this.proc = null;
    this.pending = new Map();
    this.nextId = 1;
    this.stdoutBuffer = "";
    this.idleTimer = null;
    this.unsupported = false;
    this.lastError = null;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.cache = new Map();
    this.warmingUp = new Map();
  }

  ensureHelper() {
    if (this.helperPath) return Promise.resolve(this.helperPath);
    if (!this.compilePromise) this.compilePromise = this._compileHelper();
    return this.compilePromise;
  }

  async _compileHelper() {
    if (this.compileHelper) return this.compileHelper();
    if (this.platform !== "win32") throw new Error("Windows only");
    const source = await fs.promises.readFile(this.csPath);
    const hash = crypto
      .createHash("sha256")
      .update(source)
      .digest("hex")
      .slice(0, 16);
    const exePath = path.join(this.tmpdir, `${HELPER_PREFIX}${hash}.exe`);
    if (fs.existsSync(exePath)) return exePath;
    if (!fs.existsSync(this.cscPath)) throw new Error("csc.exe not found");
    const tmpExe = `${exePath}.${process.pid}.${Date.now()}.tmp.exe`;
    const args = [
      "/nologo",
      "/target:exe",
      "/optimize+",
      "/platform:anycpu",
      ...HELPER_REFERENCES.map(([name, subdir]) => {
        const base = subdir
          ? path.join(this.frameworkDir, subdir)
          : this.frameworkDir;
        const nested = path.join(base, name);
        const direct = path.join(this.frameworkDir, name);
        return `/r:${fs.existsSync(nested) ? nested : direct}`;
      }),
      `/out:${tmpExe}`,
      this.csPath,
    ];
    try {
      await this._runCompiler(args);
      if (!fs.existsSync(tmpExe)) throw new Error("compile produced no output");
      try {
        await fs.promises.rename(tmpExe, exePath);
      } catch (error) {
        if (!fs.existsSync(exePath)) throw error;
        await fs.promises.rm(tmpExe, { force: true });
      }
      return exePath;
    } catch (error) {
      await fs.promises.rm(tmpExe, { force: true }).catch(() => {});
      throw error;
    }
  }

  _runCompiler(args) {
    return new Promise((resolve, reject) => {
      this.execFile(
        this.cscPath,
        args,
        { windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) {
            const detail = String(
              stderr || stdout || error.message || "",
            ).trim();
            reject(new Error(detail || "csc.exe failed"));
            return;
          }
          resolve();
        },
      );
    });
  }

  async _ensureProcess() {
    if (this.platform !== "win32") return null;
    if (this.proc && this.proc.exitCode == null && !this.proc.killed)
      return this.proc;
    if (this.ensuringProcess) return this.ensuringProcess;
    this.ensuringProcess = this._spawnProcess();
    try {
      return await this.ensuringProcess;
    } finally {
      this.ensuringProcess = null;
    }
  }

  async _spawnProcess() {
    let exePath;
    try {
      exePath = await this.ensureHelper();
    } catch (error) {
      this.unsupported = true;
      this.lastError = error && error.message ? error.message : String(error);
      return null;
    }
    if (this.proc && this.proc.exitCode == null && !this.proc.killed)
      return this.proc;
    this.proc = null;
    let child;
    try {
      child = this.spawn(exePath, [], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      this.lastError = error && error.message ? error.message : String(error);
      return null;
    }
    this._attach(child);
    return child;
  }

  _attach(proc) {
    this.proc = proc;
    this.stdoutBuffer = "";
    if (proc.stdout) {
      proc.stdout.on("data", (chunk) => {
        if (this.proc !== proc) return;
        this._onStdout(chunk);
      });
    }
    if (proc.stderr) proc.stderr.on("data", () => {});
    if (proc.stdin && typeof proc.stdin.on === "function")
      proc.stdin.on("error", () => {});
    const onGone = (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this._clearIdle();
      this._failPending("helper_crashed");
      if (code === "ENOENT") this.compilePromise = null;
    };
    proc.on("exit", (code) => onGone(code));
    proc.on("error", (error) => {
      if (error && error.code === "ENOENT") this.compilePromise = null;
      onGone(error && error.code);
    });
  }

  _onStdout(chunk) {
    this.stdoutBuffer += chunk.toString("utf8");
    let index;
    while ((index = this.stdoutBuffer.indexOf("\n")) >= 0) {
      const line = this.stdoutBuffer.slice(0, index).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(index + 1);
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (!message || typeof message.id !== "number") continue;
      const entry = this.pending.get(message.id);
      if (!entry) continue;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      entry.resolve(message);
    }
    this._scheduleIdle();
  }

  _scheduleIdle() {
    this._clearIdle();
    if (
      !this.proc ||
      this.pending.size > 0 ||
      !Number.isFinite(this.idleMs) ||
      this.idleMs <= 0
    )
      return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size === 0) this._stopProcess("idle_closed");
    }, this.idleMs);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  _clearIdle() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  _failPending(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, error });
    }
    this.pending.clear();
  }

  _stopProcess(reason) {
    const proc = this.proc;
    this._clearIdle();
    this.proc = null;
    if (proc) {
      try {
        if (proc.stdin && typeof proc.stdin.end === "function")
          proc.stdin.end();
      } catch {}
      try {
        if (typeof proc.kill === "function") proc.kill();
      } catch {}
    }
    this._failPending(reason || "closed");
  }

  async _request(payload) {
    if (this.platform !== "win32") return { ok: false, unsupported: true };
    const proc = await this._ensureProcess();
    if (!proc) {
      if (this.unsupported) return { ok: false, unsupported: true };
      return { ok: false, error: "helper_unavailable" };
    }
    if (this.proc !== proc) return { ok: false, error: "helper_crashed" };
    const id = this.nextId++;
    this._clearIdle();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        entry.resolve({ ok: false, error: "timeout" });
        this._scheduleIdle();
      }, this.timeoutMs);
      this.pending.set(id, { resolve, timer });
      try {
        proc.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ ok: false, error: "helper_crashed" });
        this._scheduleIdle();
      }
    });
  }

  snapshot(options = {}) {
    if (isCustomDrawnProcess(options.processName))
      return Promise.resolve({ ok: false, skipped: "custom_drawn" });
    const payload = {
      cmd: "snapshot",
      hwnd: options.hwnd == null ? "" : String(options.hwnd),
    };
    if (Number.isFinite(options.maxNodes))
      payload.maxNodes = Math.trunc(options.maxNodes);
    if (Number.isFinite(options.maxDepth))
      payload.maxDepth = Math.trunc(options.maxDepth);
    return this._request(payload);
  }

  invoke(options = {}) {
    const hwnd = options.hwnd == null ? "" : String(options.hwnd);
    return this._request({
      cmd: "invoke",
      hwnd,
      element: Math.trunc(Number(options.element) || 0),
    }).then((result) => {
      if (result && result.ok === true) this.cache.delete(hwnd);
      return result;
    });
  }

  setValue(options = {}) {
    const hwnd = options.hwnd == null ? "" : String(options.hwnd);
    return this._request({
      cmd: "setValue",
      hwnd,
      element: Math.trunc(Number(options.element) || 0),
      text: options.text == null ? "" : String(options.text),
    }).then((result) => {
      if (result && result.ok === true) this.cache.delete(hwnd);
      return result;
    });
  }

  async preload() {
    if (this.platform !== "win32") return false;
    try {
      await this._ensureProcess();
    } catch {
      return false;
    }
    return Boolean(
      this.proc && this.proc.exitCode == null && !this.proc.killed,
    );
  }

  warmup(hwnd, { processName } = {}) {
    const key = String(hwnd ?? "").trim();
    if (!key || key === "0") return Promise.resolve(false);
    if (isCustomDrawnProcess(processName)) return Promise.resolve(false);
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < this.cacheTtlMs)
      return Promise.resolve(true);
    const inFlight = this.warmingUp.get(key);
    if (inFlight) return inFlight;
    const promise = (async () => {
      try {
        const snapshot = await this.snapshot({ hwnd: key });
        if (snapshot && snapshot.ok === true) {
          this.cache.set(key, { at: Date.now(), snapshot });
          this._pruneCache();
          return true;
        }
        this.cache.delete(key);
        return false;
      } catch {
        return false;
      } finally {
        this.warmingUp.delete(key);
      }
    })();
    this.warmingUp.set(key, promise);
    return promise;
  }

  getCachedSnapshot(hwnd, maxAgeMs = this.cacheTtlMs) {
    const key = String(hwnd ?? "").trim();
    if (!key) return null;
    const entry = this.cache.get(key);
    if (!entry) return null;
    const maxAge = Number.isFinite(maxAgeMs) ? maxAgeMs : this.cacheTtlMs;
    if (Date.now() - entry.at > maxAge) return null;
    return entry.snapshot;
  }

  invalidateCache(hwnd) {
    const key = String(hwnd ?? "").trim();
    if (!key) {
      this.cache.clear();
      return;
    }
    this.cache.delete(key);
  }

  _pruneCache(maxEntries = MAX_CACHE_ENTRIES) {
    if (this.cache.size <= maxEntries) return;
    const oldest = [...this.cache.entries()]
      .sort((a, b) => a[1].at - b[1].at)
      .slice(0, this.cache.size - maxEntries);
    for (const [key] of oldest) this.cache.delete(key);
  }

  close() {
    this._clearIdle();
    this._stopProcess("closed");
    return Promise.resolve();
  }

  formatElements(snapshot, maxChars = 1800) {
    return formatElements(snapshot, maxChars);
  }
}

const defaultClient = new UiaClient();

module.exports = {
  UiaClient,
  defaultClient,
  formatElements,
  matchElementCommand,
  interactiveElements,
  isCustomDrawnProcess,
  snapshot: (options) => defaultClient.snapshot(options),
  invoke: (options) => defaultClient.invoke(options),
  setValue: (options) => defaultClient.setValue(options),
  preload: () => defaultClient.preload(),
  warmup: (hwnd, options) => defaultClient.warmup(hwnd, options),
  getCachedSnapshot: (hwnd, maxAgeMs) =>
    defaultClient.getCachedSnapshot(hwnd, maxAgeMs),
  invalidateCache: (hwnd) => defaultClient.invalidateCache(hwnd),
  close: () => defaultClient.close(),
};
