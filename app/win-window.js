const MAX_WINDOWS = 30;
const WM_CLOSE = 0x0010;
const SW_MAXIMIZE = 3;
const SW_MINIMIZE = 6;
const SW_RESTORE = 9;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TOKEN_QUERY = 0x0008;
const TOKEN_ELEVATION = 20;
const ERROR_ACCESS_DENIED = 5;

const ALIASES = {
  browser: ["chrome.exe", "msedge.exe", "firefox.exe", "brave.exe"],
  浏览器: ["chrome.exe", "msedge.exe", "firefox.exe", "brave.exe"],
  chrome: ["chrome.exe"],
  edge: ["msedge.exe"],
  notepad: ["notepad.exe"],
  记事本: ["notepad.exe"],
  calculator: ["calculatorapp.exe", "calc.exe"],
  计算器: ["calculatorapp.exe", "calc.exe"],
  files: ["explorer.exe"],
  文件: ["explorer.exe"],
};

const PROTECTED_PATTERN = /(proskydive|opensky|t3[\s_-]?code)/i;

function unsupportedBackend(reason) {
  const fail = () => {
    throw Error(reason || "Window management is only supported on Windows.");
  };
  return {
    supported: false,
    reason: reason || "Window management is only supported on Windows.",
    getForegroundWindow: () => null,
    enumWindows: () => [],
    isWindowVisible: () => false,
    getWindowText: fail,
    getClassName: fail,
    getWindowRect: () => null,
    getExtendedFrameBounds: () => null,
    getWindowPid: () => 0,
    getProcessName: () => "",
    isIconic: () => false,
    isZoomed: () => false,
    isWindow: () => false,
    showWindow: () => false,
    setForegroundWindow: () => false,
    postMessage: () => false,
  };
}

function rectFromBuffer(buf) {
  const left = buf.readInt32LE(0);
  const top = buf.readInt32LE(4);
  const right = buf.readInt32LE(8);
  const bottom = buf.readInt32LE(12);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function createWin32Backend() {
  const ffi = require("koffi");
  const user32 = ffi.load("user32.dll");
  const kernel32 = ffi.load("kernel32.dll");
  const dwmapi = ffi.load("dwmapi.dll");

  const enumProc = ffi.proto(
    "int __stdcall SkyEnumWindowsProc(uintptr_t hwnd, intptr_t lParam)",
  );
  const EnumWindows = user32.func(
    "int EnumWindows(SkyEnumWindowsProc *callback, intptr_t lParam)",
  );
  const IsWindowVisible = user32.func("int IsWindowVisible(uintptr_t hwnd)");
  const IsWindow = user32.func("int IsWindow(uintptr_t hwnd)");
  const IsIconic = user32.func("int IsIconic(uintptr_t hwnd)");
  const IsZoomed = user32.func("int IsZoomed(uintptr_t hwnd)");
  const GetForegroundWindow = user32.func("uintptr_t GetForegroundWindow()");
  const GetWindowTextW = user32.func(
    "int GetWindowTextW(uintptr_t hwnd, void *buffer, int maxCount)",
  );
  const GetClassNameW = user32.func(
    "int GetClassNameW(uintptr_t hwnd, void *buffer, int maxCount)",
  );
  const GetWindowRect = user32.func(
    "int GetWindowRect(uintptr_t hwnd, void *rect)",
  );
  const GetWindowThreadProcessId = user32.func(
    "uint32_t GetWindowThreadProcessId(uintptr_t hwnd, void *pid)",
  );
  const ShowWindow = user32.func("int ShowWindow(uintptr_t hwnd, int cmd)");
  const SetForegroundWindow = user32.func(
    "int SetForegroundWindow(uintptr_t hwnd)",
  );
  const PostMessageW = user32.func(
    "int PostMessageW(uintptr_t hwnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)",
  );
  const OpenProcess = kernel32.func(
    "uintptr_t OpenProcess(uint32_t access, int inherit, uint32_t pid)",
  );
  const advapi32 = ffi.load("advapi32.dll");
  const OpenProcessToken = advapi32.func(
    "int OpenProcessToken(uintptr_t process, uint32_t access, void *token)",
  );
  const GetTokenInformation = advapi32.func(
    "int GetTokenInformation(uintptr_t token, int infoClass, void *info, uint32_t length, void *returnLength)",
  );
  const QueryFullProcessImageNameW = kernel32.func(
    "int QueryFullProcessImageNameW(uintptr_t process, uint32_t flags, void *buffer, void *size)",
  );
  const CloseHandle = kernel32.func("int CloseHandle(uintptr_t handle)");
  const DwmGetWindowAttribute = dwmapi.func(
    "int32_t DwmGetWindowAttribute(uintptr_t hwnd, uint32_t attribute, void *value, uint32_t size)",
  );

  const toHandle = (hwnd) => Number(hwnd);
  const toHwndString = (hwnd) => String(hwnd);

  function readText(fn, hwnd, chars) {
    const buffer = Buffer.alloc(chars * 2);
    const length = fn(toHandle(hwnd), buffer, chars);
    if (!length || length <= 0) return "";
    return buffer.toString("utf16le", 0, Math.min(length, chars) * 2);
  }

  return {
    supported: true,
    getForegroundWindow() {
      const hwnd = GetForegroundWindow();
      return hwnd ? toHwndString(hwnd) : null;
    },
    enumWindows() {
      const handles = [];
      EnumWindows((hwnd) => {
        handles.push(toHwndString(hwnd));
        return 1;
      }, 0);
      return handles;
    },
    isWindowVisible: (hwnd) => Boolean(IsWindowVisible(toHandle(hwnd))),
    getWindowText: (hwnd) => readText(GetWindowTextW, hwnd, 512).trim(),
    getClassName: (hwnd) => readText(GetClassNameW, hwnd, 256).trim(),
    getWindowRect(hwnd) {
      const buffer = Buffer.alloc(16);
      if (!GetWindowRect(toHandle(hwnd), buffer)) return null;
      return rectFromBuffer(buffer);
    },
    getExtendedFrameBounds(hwnd) {
      const buffer = Buffer.alloc(16);
      const hr = DwmGetWindowAttribute(
        toHandle(hwnd),
        DWMWA_EXTENDED_FRAME_BOUNDS,
        buffer,
        16,
      );
      if (hr !== 0) return null;
      return rectFromBuffer(buffer);
    },
    getWindowPid(hwnd) {
      const buffer = Buffer.alloc(4);
      buffer.writeUInt32LE(0);
      GetWindowThreadProcessId(toHandle(hwnd), buffer);
      return buffer.readUInt32LE(0);
    },
    getProcessName(pid) {
      if (!pid || pid <= 0) return "";
      const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
      if (!handle) return "";
      try {
        const sizeBuffer = Buffer.alloc(4);
        sizeBuffer.writeUInt32LE(1024);
        const pathBuffer = Buffer.alloc(1024 * 2);
        if (!QueryFullProcessImageNameW(handle, 0, pathBuffer, sizeBuffer))
          return "";
        const length = Math.min(sizeBuffer.readUInt32LE(0), 1024);
        const fullPath = pathBuffer.toString("utf16le", 0, length * 2);
        const parts = fullPath.split(/[\\/]/);
        return parts[parts.length - 1] || "";
      } finally {
        CloseHandle(handle);
      }
    },
    isProcessElevated(pid) {
      if (!pid || pid <= 0) return false;
      const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
      if (!handle) return ffi.lastError() === ERROR_ACCESS_DENIED;
      try {
        const tokenBuffer = Buffer.alloc(8);
        if (!OpenProcessToken(handle, TOKEN_QUERY, tokenBuffer))
          return ffi.lastError() === ERROR_ACCESS_DENIED;
        const token = tokenBuffer.readBigUInt64LE(0);
        if (!token) return false;
        try {
          const infoBuffer = Buffer.alloc(4);
          const returnBuffer = Buffer.alloc(4);
          if (
            !GetTokenInformation(
              token,
              TOKEN_ELEVATION,
              infoBuffer,
              4,
              returnBuffer,
            )
          )
            return false;
          return infoBuffer.readUInt32LE(0) !== 0;
        } finally {
          CloseHandle(token);
        }
      } finally {
        CloseHandle(handle);
      }
    },
    isIconic: (hwnd) => Boolean(IsIconic(toHandle(hwnd))),
    isZoomed: (hwnd) => Boolean(IsZoomed(toHandle(hwnd))),
    isWindow: (hwnd) => Boolean(IsWindow(toHandle(hwnd))),
    showWindow(hwnd, cmd) {
      ShowWindow(toHandle(hwnd), cmd);
      return true;
    },
    setForegroundWindow: (hwnd) => Boolean(SetForegroundWindow(toHandle(hwnd))),
    postMessage: (hwnd, msg, wParam, lParam) =>
      Boolean(PostMessageW(toHandle(hwnd), msg, wParam, lParam)),
  };
}

let win32Backend = null;

function defaultBackend() {
  if (process.platform !== "win32")
    return unsupportedBackend(
      `Window management is not supported on ${process.platform}.`,
    );
  if (win32Backend) return win32Backend;
  try {
    win32Backend = createWin32Backend();
    return win32Backend;
  } catch (error) {
    return unsupportedBackend(
      `Failed to initialize Windows window management: ${error.message}`,
    );
  }
}

function createWindowManager(ffiBackend, options = {}) {
  const backend = ffiBackend || defaultBackend();
  const supported = backend.supported !== false;
  const sleep =
    options.sleep ||
    ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = options.now || (() => Date.now());
  const pollMs = options.pollMs ?? 25;
  const focusTimeoutMs = options.focusTimeoutMs ?? 500;
  const stateTimeoutMs = options.stateTimeoutMs ?? 500;
  const closeTimeoutMs = options.closeTimeoutMs ?? 1500;
  const waitIntervalMs = options.waitIntervalMs ?? 100;
  const unsupportedMessage =
    backend.reason || "Window management is only supported on Windows.";

  function hasQuery(query) {
    return query !== undefined && query !== null && String(query).trim() !== "";
  }

  function queryText(query) {
    return query === undefined || query === null ? "" : String(query).trim();
  }

  function sameHwnd(a, b) {
    if (a === undefined || a === null || b === undefined || b === null)
      return false;
    return String(a) === String(b);
  }

  function readWindow(hwnd, foregroundHwnd) {
    const id = String(hwnd);
    const title = String(backend.getWindowText(id) || "").trim();
    const className = String(backend.getClassName(id) || "").trim();
    const pid = Number(backend.getWindowPid(id)) || 0;
    const process = pid ? String(backend.getProcessName(pid) || "") : "";
    let rect = null;
    try {
      rect = backend.getExtendedFrameBounds(id);
    } catch {
      rect = null;
    }
    if (!rect) {
      try {
        rect = backend.getWindowRect(id);
      } catch {
        rect = null;
      }
    }
    const window = {
      hwnd: id,
      pid,
      process,
      title,
      className,
      rect: rect || { x: 0, y: 0, width: 0, height: 0 },
      minimized: Boolean(backend.isIconic(id)),
      maximized: Boolean(backend.isZoomed(id)),
      foreground: sameHwnd(foregroundHwnd, id),
    };
    if (typeof backend.isProcessElevated === "function") {
      let elevated = false;
      try {
        elevated = pid > 0 ? Boolean(backend.isProcessElevated(pid)) : false;
      } catch {
        elevated = false;
      }
      window.elevated = elevated;
    }
    return window;
  }

  function isSelfOverlay(window) {
    const process = String(window.process || "").toLowerCase();
    const title = String(window.title || "")
      .trim()
      .toLowerCase();
    if (process.includes("proskydive") || process.includes("opensky"))
      return true;
    return (
      title === "proskydive" ||
      title === "opensky" ||
      title === "opensky overlay"
    );
  }

  function isProtectedWindow(window) {
    const text = `${window.process || ""} ${window.title || ""} ${
      window.className || ""
    }`;
    return PROTECTED_PATTERN.test(text);
  }

  function describeWindow(window) {
    const flags = [];
    if (window.foreground) flags.push("foreground");
    if (window.minimized) flags.push("minimized");
    if (window.maximized) flags.push("maximized");
    const rect = window.rect || { x: 0, y: 0, width: 0, height: 0 };
    const title =
      window.title && window.title.length > 100
        ? `${window.title.slice(0, 97)}...`
        : window.title || "";
    const parts = [
      `"${title}"`,
      window.process || "unknown",
      `hwnd=${window.hwnd}`,
      `rect=${rect.x},${rect.y} ${rect.width}x${rect.height}`,
    ];
    if (flags.length) parts.push(`[${flags.join(", ")}]`);
    if (window.elevated === true) parts.push("[ADMIN/UIPI]");
    return parts.join(" | ");
  }

  function listWindows() {
    if (!supported) return [];
    const foregroundHwnd = backend.getForegroundWindow();
    const seen = new Set();
    const windows = [];
    for (const raw of backend.enumWindows()) {
      if (windows.length >= MAX_WINDOWS) break;
      const hwnd = String(raw);
      if (seen.has(hwnd)) continue;
      seen.add(hwnd);
      let visible = false;
      try {
        visible = Boolean(backend.isWindowVisible(hwnd));
      } catch {
        visible = false;
      }
      if (!visible) continue;
      let title = "";
      try {
        title = String(backend.getWindowText(hwnd) || "").trim();
      } catch {
        title = "";
      }
      if (!title) continue;
      let window;
      try {
        window = readWindow(hwnd, foregroundHwnd);
      } catch {
        continue;
      }
      if (isSelfOverlay(window)) continue;
      windows.push(window);
    }
    return windows;
  }

  function foregroundWindow() {
    if (!supported) return null;
    let hwnd;
    try {
      hwnd = backend.getForegroundWindow();
    } catch {
      return null;
    }
    if (!hwnd) return null;
    try {
      const window = readWindow(hwnd, hwnd);
      if (!window.title) return null;
      return window;
    } catch {
      return null;
    }
  }

  function findWindow(query) {
    if (!supported || !hasQuery(query)) return null;
    const raw = queryText(query);
    const q = raw.toLowerCase();
    const qBase = q.replace(/\.exe$/i, "");
    const aliases = ALIASES[q];
    let best = null;
    let bestScore = Infinity;
    for (const window of listWindows()) {
      const process = String(window.process || "").toLowerCase();
      const processBase = process.replace(/\.exe$/i, "");
      const title = String(window.title || "").toLowerCase();
      let matchScore = null;
      if (window.hwnd === raw) {
        matchScore = 0;
      } else if (aliases) {
        if (
          aliases.includes(process) ||
          aliases.includes(processBase) ||
          aliases.some((alias) => alias.replace(/\.exe$/i, "") === processBase)
        )
          matchScore = 1;
      } else if (
        process === q ||
        process === `${q}.exe` ||
        processBase === qBase
      ) {
        matchScore = 1;
      } else if (
        (q && process.includes(q)) ||
        (qBase && processBase.includes(qBase))
      ) {
        matchScore = 2;
      } else if (title.includes(q)) {
        matchScore = 3;
      }
      if (matchScore === null) continue;
      const score =
        matchScore * 10 +
        (window.foreground ? 0 : 5) +
        (window.minimized ? 3 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = window;
      }
    }
    return best;
  }

  async function pollUntil(predicate, timeoutMs, intervalMs = pollMs) {
    const start = now();
    const limit = Math.max(0, timeoutMs);
    for (;;) {
      let matched = false;
      try {
        matched = Boolean(predicate());
      } catch {
        matched = false;
      }
      if (matched) return true;
      if (now() - start >= limit) return false;
      const remaining = limit - (now() - start);
      await sleep(Math.max(1, Math.min(intervalMs, remaining)));
    }
  }

  function refreshWindow(target) {
    try {
      const foregroundHwnd = backend.getForegroundWindow();
      const refreshed = readWindow(target.hwnd, foregroundHwnd);
      if (!refreshed.title) return target;
      return refreshed;
    } catch {
      return target;
    }
  }

  function resolveTarget(query) {
    if (!hasQuery(query)) {
      const window = foregroundWindow();
      if (!window) return { error: "No foreground window" };
      return { window };
    }
    const window = findWindow(query);
    if (!window) return { error: `Window not found: ${queryText(query)}` };
    return { window };
  }

  async function focusWindow(query) {
    if (!supported) return { ok: false, error: unsupportedMessage };
    const target = findWindow(query);
    if (!target)
      return { ok: false, error: `Window not found: ${queryText(query)}` };
    if (target.minimized) backend.showWindow(target.hwnd, SW_RESTORE);
    backend.setForegroundWindow(target.hwnd);
    const ok = await pollUntil(
      () => sameHwnd(backend.getForegroundWindow(), target.hwnd),
      focusTimeoutMs,
    );
    const window = refreshWindow(target);
    if (ok) return { ok: true, window };
    return {
      ok: false,
      window,
      error: `Failed to focus window: ${describeWindow(target)}`,
    };
  }

  async function maximizeWindow(query) {
    if (!supported) return { ok: false, error: unsupportedMessage };
    const resolved = resolveTarget(query);
    if (resolved.error) return { ok: false, error: resolved.error };
    const target = resolved.window;
    backend.showWindow(target.hwnd, SW_MAXIMIZE);
    const ok = await pollUntil(
      () => backend.isZoomed(target.hwnd),
      stateTimeoutMs,
    );
    const window = refreshWindow(target);
    if (ok) return { ok: true, window };
    return {
      ok: false,
      window,
      error: `Failed to maximize window: ${describeWindow(target)}`,
    };
  }

  async function minimizeWindow(query) {
    if (!supported) return { ok: false, error: unsupportedMessage };
    const resolved = resolveTarget(query);
    if (resolved.error) return { ok: false, error: resolved.error };
    const target = resolved.window;
    backend.showWindow(target.hwnd, SW_MINIMIZE);
    const ok = await pollUntil(
      () => backend.isIconic(target.hwnd),
      stateTimeoutMs,
    );
    const window = refreshWindow(target);
    if (ok) return { ok: true, window };
    return {
      ok: false,
      window,
      error: `Failed to minimize window: ${describeWindow(target)}`,
    };
  }

  async function closeWindow(query) {
    if (!hasQuery(query))
      return {
        ok: false,
        closed: null,
        error: "closeWindow requires a non-empty window query",
      };
    if (!supported)
      return { ok: false, closed: null, error: unsupportedMessage };
    const target = findWindow(query);
    if (!target)
      return {
        ok: false,
        closed: null,
        error: `Window not found: ${queryText(query)}`,
      };
    if (isProtectedWindow(target))
      return {
        ok: false,
        closed: null,
        window: target,
        error: `Refusing to close protected window: ${describeWindow(target)}`,
      };
    if (!backend.postMessage(target.hwnd, WM_CLOSE, 0, 0))
      return {
        ok: false,
        closed: null,
        window: target,
        error: `Failed to send close message: ${describeWindow(target)}`,
      };
    const closed = await pollUntil(
      () => !backend.isWindow(target.hwnd),
      closeTimeoutMs,
    );
    if (closed) return { ok: true, closed: target };
    return {
      ok: false,
      closed: null,
      window: target,
      error: `Window did not close within ${closeTimeoutMs}ms: ${describeWindow(
        target,
      )}`,
    };
  }

  async function waitForWindow(query, timeoutMs = 4000) {
    if (!supported || !hasQuery(query)) return null;
    const limit = Math.max(
      0,
      timeoutMs === undefined || timeoutMs === null
        ? 4000
        : Number(timeoutMs) || 0,
    );
    const start = now();
    for (;;) {
      const found = findWindow(query);
      if (found) return found;
      const elapsed = now() - start;
      if (elapsed >= limit) return null;
      const remaining = limit - elapsed;
      await sleep(Math.max(1, Math.min(waitIntervalMs, remaining)));
    }
  }

  function windowSummaryText(limit = 10) {
    if (!supported) return "No visible windows.";
    const numericLimit = Number(limit);
    const max = Number.isFinite(numericLimit)
      ? Math.max(0, Math.floor(numericLimit))
      : 10;
    const foreground = foregroundWindow();
    const windows = listWindows();
    const lines = [
      foreground
        ? `Foreground: ${describeWindow(foreground)}`
        : "Foreground: none",
    ];
    const shown = windows.slice(0, max);
    if (!shown.length) {
      lines.push("Visible windows: none");
      return lines.join("\n");
    }
    lines.push(`Visible windows (${shown.length}):`);
    shown.forEach((window, index) => {
      lines.push(`${index + 1}. ${describeWindow(window)}`);
    });
    return lines.join("\n");
  }

  return {
    listWindows,
    foregroundWindow,
    findWindow,
    focusWindow,
    maximizeWindow,
    minimizeWindow,
    closeWindow,
    waitForWindow,
    windowSummaryText,
  };
}

let defaultManager = null;

function manager() {
  if (!defaultManager) defaultManager = createWindowManager();
  return defaultManager;
}

module.exports = {
  createWindowManager,
  listWindows: () => manager().listWindows(),
  foregroundWindow: () => manager().foregroundWindow(),
  findWindow: (query) => manager().findWindow(query),
  focusWindow: (query) => manager().focusWindow(query),
  maximizeWindow: (query) => manager().maximizeWindow(query),
  minimizeWindow: (query) => manager().minimizeWindow(query),
  closeWindow: (query) => manager().closeWindow(query),
  waitForWindow: (query, timeoutMs) =>
    manager().waitForWindow(query, timeoutMs),
  windowSummaryText: (limit) => manager().windowSummaryText(limit),
};
